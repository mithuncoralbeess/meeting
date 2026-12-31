import { db } from './db.mjs';
import { createNotificationEvent, getSettings, getUsersMap } from './workflow.mjs';

export function normalizePhone(raw, defaultCountryCode = '91') {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  const cc = String(defaultCountryCode || '91').replace(/\D/g, '') || '91';
  // If local 10-digit number (e.g. India), prepend default country code
  if (digits.length === 10) return `${cc}${digits}`;
  // Strip leading 00 international prefix if present
  if (digits.startsWith('00') && digits.length > 10) return digits.slice(2);
  // Strip single leading 0 on 11-digit local numbers
  if (digits.startsWith('0') && digits.length === 11) return `${cc}${digits.slice(1)}`;
  return digits;
}

export function buildMeetingJoinMessage({ orgName, meeting, hostName, joinUrl }) {
  const isOffline = meeting.meeting_mode === 'offline';
  const typeLabel =
    Number(meeting.hod_only) === 1
      ? 'All Department Heads Only'
      : Number(meeting.gm_hod_only) === 1
      ? 'GM & Department Head Only'
      : `Layer ${meeting.layer} Meeting`;

  const when = new Date(meeting.scheduled_at).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const lines = [
    `*${orgName || 'MeetGov'} — ${isOffline ? 'In-Person Meeting Invitation' : 'Meeting Invitation'}*`,
    ``,
    `*${meeting.title}*`,
    `Type: ${typeLabel}${isOffline ? ' (Offline / In-Person)' : ''}`,
    `When: ${when}`,
  ];
  if (isOffline && meeting.location) lines.push(`Location: ${meeting.location}`);
  if (hostName) lines.push(`Host: ${hostName}`);
  lines.push(``, isOffline ? `Notes & Tasks: ${joinUrl}` : `Join now: ${joinUrl}`);
  return lines.join('\n');
}

export function buildWhatsAppShareUrl(phone, text, defaultCountryCode = '91') {
  const normalized = normalizePhone(phone, defaultCountryCode);
  const encoded = encodeURIComponent(text || '');
  return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function resolveMeetingRecipients(meeting, explicitParticipantIds = null) {
  const usersMap = getUsersMap();
  const invitedIds = Array.isArray(explicitParticipantIds)
    ? explicitParticipantIds
    : db
        .prepare('SELECT user_id FROM meeting_participants WHERE meeting_id = ?')
        .all(meeting.id)
        .map((r) => r.user_id);

  const idSet = new Set(invitedIds.filter(Boolean));

  if (Number(meeting.hod_only) === 1) {
    // Include all Department Heads
    const hods = db
      .prepare(`
        SELECT DISTINCT u.id FROM users u
        LEFT JOIN departments d ON d.hod_user_id = u.id
        WHERE u.org_role = 'HOD' OR d.id IS NOT NULL
      `)
      .all();
    for (const h of hods) idSet.add(h.id);
  } else if (Number(meeting.gm_hod_only) === 1) {
    const gms = db.prepare("SELECT id FROM users WHERE org_role = 'GM'").all();
    for (const g of gms) idSet.add(g.id);
    if (meeting.department_id) {
      const dept = db.prepare('SELECT hod_user_id FROM departments WHERE id = ?').get(meeting.department_id);
      if (dept?.hod_user_id) idSet.add(dept.hod_user_id);
    }
  } else if (idSet.size === 0 && meeting.department_id) {
    // Default to everyone in that department if no specific participants were picked
    const deptUsers = db
      .prepare('SELECT id FROM users WHERE department_id = ?')
      .all(meeting.department_id);
    for (const u of deptUsers) idSet.add(u.id);
  }

  return [...idSet].map((id) => usersMap.get(id)).filter(Boolean);
}

async function sendViaMetaCloudApi({ phoneNumberId, accessToken, to, text }) {
  const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { preview_url: true, body: text },
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`WhatsApp API ${resp.status}: ${errText.slice(0, 160)}`);
  }
  return resp.json().catch(() => ({}));
}

export async function sendMeetingWhatsAppInvites({ meeting, origin, explicitParticipantIds = null, logEvent = true }) {
  const settings = getSettings();
  const usersMap = getUsersMap();
  const host = usersMap.get(meeting.host_id);
  const baseUrl = (settings.public_app_url || origin || 'http://localhost:4000').replace(/\/+$/, '');
  const joinUrl = `${baseUrl}/?meeting=${encodeURIComponent(meeting.id)}`;
  const countryCode = settings.whatsapp_default_country_code || '91';
  const message = buildMeetingJoinMessage({
    orgName: settings.org_name,
    meeting,
    hostName: host?.name || '',
    joinUrl,
  });

  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || settings.whatsapp_phone_number_id || '').trim();
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || settings.whatsapp_access_token || '').trim();
  const apiEnabled = Boolean(
    (Number(settings.whatsapp_enabled) === 1 || process.env.WHATSAPP_ACCESS_TOKEN) &&
      phoneNumberId &&
      accessToken
  );

  const recipients = resolveMeetingRecipients(meeting, explicitParticipantIds);
  const invites = [];
  let sentCount = 0;
  let failedCount = 0;

  for (const user of recipients) {
    const normalized = normalizePhone(user.phone, countryCode);
    const waLink = buildWhatsAppShareUrl(user.phone, message, countryCode);

    if (!normalized) {
      invites.push({
        user_id: user.id,
        name: user.name,
        org_role: user.org_role,
        phone: '',
        status: 'no_phone',
        wa_link: waLink,
      });
      continue;
    }

    if (apiEnabled) {
      try {
        await sendViaMetaCloudApi({ phoneNumberId, accessToken, to: normalized, text: message });
        sentCount += 1;
        invites.push({
          user_id: user.id,
          name: user.name,
          org_role: user.org_role,
          phone: normalized,
          status: 'sent',
          wa_link: waLink,
        });
      } catch (err) {
        failedCount += 1;
        invites.push({
          user_id: user.id,
          name: user.name,
          org_role: user.org_role,
          phone: normalized,
          status: 'failed',
          error: err?.message || 'Send failed',
          wa_link: waLink,
        });
      }
    } else {
      invites.push({
        user_id: user.id,
        name: user.name,
        org_role: user.org_role,
        phone: normalized,
        status: 'ready',
        wa_link: waLink,
      });
    }
  }

  if (logEvent && recipients.length > 0) {
    createNotificationEvent({
      dedupKey: `wa-mtg:${meeting.id}:${Date.now()}`,
      eventType: 'WhatsApp Invite',
      meetingId: meeting.id,
      recipients: recipients.map((r) => r.email || r.name),
      channel: apiEnabled ? 'WhatsApp Cloud API' : 'WhatsApp (1-Click Link)',
      subject: `WhatsApp Meeting Invite: ${meeting.title}`,
      body: message,
    });
  }

  return {
    configured: apiEnabled,
    sent: sentCount,
    failed: failedCount,
    total: invites.length,
    join_url: joinUrl,
    message,
    invites,
  };
}
