import { db } from './db.mjs';

export function isSuperAdmin(user) {
  return Boolean(user && user.org_role === 'GM');
}

export function isExecutiveRole(user) {
  return Boolean(user && ['Board', 'GM', 'Coordinator'].includes(user.org_role));
}

export function isDepartmentHeadOf(user, departmentId) {
  if (!user || !departmentId) return false;
  if (user.org_role === 'HOD' && user.department_id === departmentId) return true;
  const dept = db.prepare('SELECT hod_user_id FROM departments WHERE id = ?').get(departmentId);
  return Boolean(dept && dept.hod_user_id === user.id);
}

export function isAnyDepartmentHead(user) {
  if (!user) return false;
  if (user.org_role === 'HOD') return true;
  const row = db.prepare('SELECT id FROM departments WHERE hod_user_id = ? LIMIT 1').get(user.id);
  return Boolean(row);
}

export function getMeetingParticipantIds(meetingId) {
  return db
    .prepare('SELECT user_id FROM meeting_participants WHERE meeting_id = ?')
    .all(meetingId)
    .map((r) => r.user_id);
}

export function canUserAccessMeeting(user, meeting, participantIds = null) {
  if (!user || !meeting) return false;

  // Management / executive roles (Board, GM, Coordinator) have org-wide oversight
  if (isExecutiveRole(user)) return true;

  // All-Department Heads Only meeting: every Department Head (HOD) can join; regular employees are blocked
  if (Number(meeting.hod_only) === 1) {
    return isAnyDepartmentHead(user);
  }

  // GM & HOD 1-on-1 meeting: GM/Executive + ONLY the selected department's Head; regular employees & other depts blocked
  if (Number(meeting.gm_hod_only) === 1) {
    if (!isAnyDepartmentHead(user)) return false;
    if (meeting.department_id) {
      return isDepartmentHeadOf(user, meeting.department_id);
    }
    const invited = participantIds || getMeetingParticipantIds(meeting.id);
    return user.id === meeting.host_id || user.id === meeting.coordinator_id || invited.includes(user.id);
  }

  // Strict department isolation: one department cannot view another department's meetings or data
  if (meeting.department_id) {
    if (!user.department_id || meeting.department_id !== user.department_id) {
      return false;
    }
    // Department Head (HOD) sees all meetings belonging to their own department
    if (isDepartmentHeadOf(user, meeting.department_id)) return true;
    // Employee (Member) sees own department's meetings if host, coordinator, invited, or Layer 4 team meeting
    if (user.id === meeting.host_id || user.id === meeting.coordinator_id) return true;
    const invited = participantIds || getMeetingParticipantIds(meeting.id);
    if (invited.includes(user.id)) return true;
    return meeting.layer === 4;
  }

  // Meetings without a department (org-wide): only if host, coordinator, or explicitly invited
  if (user.id === meeting.host_id || user.id === meeting.coordinator_id) return true;
  const invited = participantIds || getMeetingParticipantIds(meeting.id);
  return invited.includes(user.id);
}

export function canUserAccessAction(user, action) {
  if (!user || !action) return false;

  // Management / executive roles (Board, GM, Coordinator) have org-wide oversight
  if (isExecutiveRole(user)) return true;

  // Assigned employee can view their own assigned task
  if (action.owner_id === user.id) return true;

  // Owner's department head (HOD) can view tasks assigned within their own department
  const ownerDeptId = action.owner?.department_id || null;
  if (ownerDeptId && isDepartmentHeadOf(user, ownerDeptId)) return true;

  // Strict isolation: coworkers and other departments cannot see this task
  return false;
}

export function getVisibleUsersFor(user, allUsers) {
  if (!user) return [];
  if (isExecutiveRole(user)) return allUsers;
  if (!user.department_id) return allUsers.filter((u) => u.id === user.id);
  return allUsers.filter((u) => u.department_id === user.department_id || u.id === user.id);
}

export function getVisibleDepartmentsFor(user, allDepartments) {
  if (!user) return [];
  if (isExecutiveRole(user)) return allDepartments;
  if (!user.department_id) return [];
  return allDepartments.filter((d) => d.id === user.department_id);
}

export function computeNextOccurrenceIso(scheduledAtIso, recurrence) {
  const d = new Date(scheduledAtIso);
  if (Number.isNaN(d.getTime())) return null;
  if (recurrence === 'Weekly') {
    d.setDate(d.getDate() + 7);
    return d.toISOString();
  }
  if (recurrence === 'Twice Monthly') {
    d.setDate(d.getDate() + 14);
    return d.toISOString();
  }
  if (recurrence === 'Monthly') {
    d.setMonth(d.getMonth() + 1);
    return d.toISOString();
  }
  return null;
}

function escapeIcs(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function formatIcsUtc(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    'T' +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  );
}

export function buildIcsCalendar(meeting, origin) {
  const start = new Date(meeting.scheduled_at);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const joinUrl = `${origin}/?meeting=${meeting.id}`;
  const agenda = JSON.parse(meeting.agenda_items_json || '[]');
  const agendaText = agenda.length
    ? `Agenda:\n${agenda.map((a, i) => `${i + 1}. ${a.title} (${a.durationMin}m)`).join('\n')}`
    : 'Agenda to be finalized.';
  const desc = `Layer ${meeting.layer} Meeting (${meeting.cadence})\nJoin Video Call: ${joinUrl}\n\n${agendaText}`;

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MeetGov//Meeting Governance Hub//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${meeting.id}@meetgov.local`,
    `DTSTAMP:${formatIcsUtc(new Date())}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcs(`[Layer ${meeting.layer}] ${meeting.title}`)}`,
    `DESCRIPTION:${escapeIcs(desc)}`,
    `LOCATION:${escapeIcs(joinUrl)}`,
    `URL:${joinUrl}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n');
}

function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDuration(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${r}s` : `${r}s`;
}

export function buildMinutesHtml({ orgName, meeting, notes, tasks, attendance, recordings }) {
  const sched = new Date(meeting.scheduled_at).toLocaleString();
  const ended = meeting.ended_at ? new Date(meeting.ended_at).toLocaleString() : 'Active / Scheduled';
  const agendaRows = (meeting.agenda_items || [])
    .map(
      (ag) =>
        `<li><span style="font-weight:700;color:${ag.done ? '#16a34a' : '#64748b'};">${ag.done ? '✓' : '○'}</span> ${escHtml(ag.title)} <span style="color:#64748b;font-size:11px;">(${ag.durationMin} min)</span></li>`
    )
    .join('');

  const attendanceRows = attendance.length
    ? attendance
        .map(
          (a) => `
          <tr>
            <td><strong>${escHtml(a.user?.name || 'Participant')}</strong></td>
            <td>${escHtml(a.user?.title || a.user?.org_role || '')}</td>
            <td>${escHtml(new Date(a.joined_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>
            <td>${a.left_at ? escHtml(new Date(a.left_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : 'In call'}</td>
            <td>${fmtDuration(a.duration_sec)}</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="5" style="text-align:center;color:#64748b;">No video attendance logged yet.</td></tr>';

  const noteRows = notes.length
    ? notes
        .map(
          (n) => `
          <div class="note-card">
            <div class="note-meta"><span class="pill">${escHtml(n.note_type)}</span> · ${escHtml(n.author?.name || '')} · ${escHtml(new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</div>
            <div class="note-body">${escHtml(n.content)}</div>
          </div>`
        )
        .join('')
    : '<p class="muted">No notes recorded for this meeting.</p>';

  const taskRows = tasks.length
    ? tasks
        .map(
          (t) => `
          <tr>
            <td style="font-family:Consolas,monospace;font-weight:700;color:#0E72ED;">${escHtml(t.id)}</td>
            <td>${escHtml(t.description)}</td>
            <td>${escHtml(t.owner?.name || '')}</td>
            <td>${escHtml(t.priority)}</td>
            <td>${escHtml(t.effective_due_date)}</td>
            <td><strong>${escHtml(t.status)}</strong> (${t.percent_complete}%)</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="6" style="text-align:center;color:#64748b;">No tasks assigned during this meeting.</td></tr>';

  const recRows = recordings.length
    ? `<ul>${recordings.map((r) => `<li><strong>${escHtml(r.title)}</strong> — ${fmtDuration(r.duration_sec)} (Recorded by ${escHtml(r.recorded_by?.name || 'Host')})</li>`).join('')}</ul>`
    : '<p class="muted">No recordings attached.</p>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Meeting Minutes — ${escHtml(meeting.title)}</title>
  <style>
    @page { size: A4; margin: 16mm; }
    body { font-family: "Segoe UI", -apple-system, sans-serif; color: #0f172a; margin: 0; padding: 24px; max-width: 860px; margin-inline: auto; font-size: 13px; line-height: 1.5; }
    .no-print { display: flex; justify-content: space-between; align-items: center; background: #f4f6fc; padding: 12px 16px; border-radius: 12px; margin-bottom: 20px; }
    .print-btn { background: #0E72ED; color: #fff; border: none; border-radius: 999px; padding: 9px 18px; font-weight: 700; cursor: pointer; font-size: 12px; }
    .header { border-bottom: 2px solid #0E72ED; padding-bottom: 14px; margin-bottom: 18px; }
    .badge { display: inline-block; background: #eff6ff; color: #0E72ED; border-radius: 999px; padding: 3px 10px; font-size: 11px; font-weight: 700; }
    h1 { margin: 8px 0 4px 0; font-size: 22px; }
    h2 { font-size: 14px; color: #0E72ED; text-transform: uppercase; letter-spacing: 0.04em; margin: 22px 0 8px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .meta { color: #475569; font-size: 12px; }
    .summary-box { background: #f0fdf4; border-left: 4px solid #16a34a; padding: 10px 14px; border-radius: 0 8px 8px 0; margin: 14px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
    th { background: #f4f6fc; text-align: left; padding: 7px 9px; border-bottom: 1px solid #cbd5e1; color: #475569; font-size: 11px; text-transform: uppercase; }
    td { padding: 7px 9px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .note-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; background: #f8fafc; }
    .note-meta { font-size: 11px; color: #64748b; margin-bottom: 4px; }
    .pill { font-weight: 700; color: #0E72ED; text-transform: uppercase; }
    .muted { color: #64748b; font-style: italic; }
    @media print { .no-print { display: none; } body { padding: 0; } }
  </style>
</head>
<body>
  <div class="no-print">
    <span style="font-size:12px;color:#475569;">Ready to save as PDF or print official meeting minutes.</span>
    <button class="print-btn" onclick="window.print()">Save / Print as PDF</button>
  </div>
  <div class="header">
    <span class="badge">${escHtml(orgName)} · Layer ${meeting.layer} · ${escHtml(meeting.status)}</span>
    <h1>${escHtml(meeting.title)}</h1>
    <div class="meta">
      <strong>Scheduled:</strong> ${escHtml(sched)} &nbsp;|&nbsp;
      <strong>Ended:</strong> ${escHtml(ended)} &nbsp;|&nbsp;
      <strong>Host:</strong> ${escHtml(meeting.host?.name || '')} &nbsp;|&nbsp;
      <strong>Coordinator:</strong> ${escHtml(meeting.coordinator?.name || '')}
    </div>
  </div>
  ${meeting.summary ? `<div class="summary-box"><strong>Closing Summary:</strong> ${escHtml(meeting.summary)}</div>` : ''}
  <h2>1. Agenda</h2>
  ${agendaRows ? `<ul>${agendaRows}</ul>` : '<p class="muted">No agenda items listed.</p>'}
  <h2>2. Video Call Attendance Log</h2>
  <table>
    <thead><tr><th>Participant</th><th>Role / Title</th><th>Joined</th><th>Left</th><th>Duration</th></tr></thead>
    <tbody>${attendanceRows}</tbody>
  </table>
  <h2>3. Meeting Notes &amp; Decisions</h2>
  ${noteRows}
  <h2>4. Assigned Action Points (Tasks)</h2>
  <table>
    <thead><tr><th>ID</th><th>Deliverable</th><th>Owner</th><th>Priority</th><th>Due Date</th><th>Status</th></tr></thead>
    <tbody>${taskRows}</tbody>
  </table>
  <h2>5. Meeting Recordings</h2>
  ${recRows}
  <script>if (location.search.includes('print=1')) { window.addEventListener('load', () => setTimeout(() => window.print(), 250)); }</script>
</body>
</html>`;
}
