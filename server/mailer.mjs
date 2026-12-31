import { db } from './db.mjs';

function getEmailSettings() {
  const row = db
    .prepare('SELECT org_name, email_enabled, email_from, resend_api_key FROM org_settings WHERE id = 1')
    .get();
  const apiKey = (process.env.RESEND_API_KEY || row?.resend_api_key || '').trim();
  const from = (process.env.EMAIL_FROM || row?.email_from || 'MeetGov <onboarding@resend.dev>').trim();
  const enabled = Boolean((Number(row?.email_enabled) === 1 || process.env.RESEND_API_KEY) && apiKey);
  return {
    orgName: row?.org_name || 'MeetGov',
    apiKey,
    from,
    enabled,
  };
}

export function isEmailDeliveryEnabled() {
  return getEmailSettings().enabled;
}

export async function sendEmail({ to, subject, text, html, attachments = [] }) {
  const cfg = getEmailSettings();
  if (!cfg.enabled) {
    return { sent: false, reason: 'Email delivery is not configured.' };
  }
  const recipients = (Array.isArray(to) ? to : [to])
    .map((e) => String(e || '').trim())
    .filter((e) => e.includes('@'));
  if (recipients.length === 0) {
    return { sent: false, reason: 'No valid recipient email addresses.' };
  }

  const formattedAttachments = (Array.isArray(attachments) ? attachments : [])
    .filter((att) => att?.filename && att?.content)
    .map((att) => ({
      filename: att.filename,
      content: Buffer.isBuffer(att.content)
        ? att.content.toString('base64')
        : Buffer.from(String(att.content), 'utf8').toString('base64'),
      ...(att.contentType ? { content_type: att.contentType } : {}),
    }));

  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: cfg.from,
        to: recipients,
        subject: String(subject || `${cfg.orgName} Notification`),
        text: String(text || ''),
        ...(html ? { html } : {}),
        ...(formattedAttachments.length > 0 ? { attachments: formattedAttachments } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      return { sent: false, reason: `Resend HTTP ${resp.status}: ${errBody.slice(0, 140)}` };
    }
    const data = await resp.json().catch(() => ({}));
    return { sent: true, id: data.id || null };
  } catch (err) {
    return { sent: false, reason: err?.message || 'Email request failed.' };
  }
}

export function queueEmailDelivery({ to, subject, text, html, attachments = [] }) {
  if (!isEmailDeliveryEnabled()) return;
  // Fire-and-forget so API responses stay fast
  sendEmail({ to, subject, text, html, attachments }).catch(() => {});
}
