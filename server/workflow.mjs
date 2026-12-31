import crypto from 'node:crypto';
import { db } from './db.mjs';
import { queueEmailDelivery } from './mailer.mjs';

export function uid(prefix = 'id') {
  return `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
}

export function todayDateOnly() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getSettings() {
  const row = db.prepare('SELECT * FROM org_settings WHERE id = 1').get();
  if (!row) {
    return {
      id: 1,
      org_name: 'MeetGov Workspace',
      workweek: 'SUN_THU',
      timezone: 'Asia/Kolkata',
      holidays: [],
      kpi_on_time_target: 85,
      kpi_overdue_target: 10,
      kpi_avg_days_overdue_target: 7,
      kpi_update_compliance_target: 95,
      kpi_verification_days_target: 3,
    };
  }
  return {
    ...row,
    holidays: JSON.parse(row.holidays_json || '[]'),
  };
}

export function isWorkingDay(dateObj, settings) {
  const day = dateObj.getDay(); // 0=Sun .. 6=Sat
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  const iso = `${y}-${m}-${d}`;
  if (settings.holidays.includes(iso)) return false;
  if (settings.workweek === 'SUN_THU') {
    return day >= 0 && day <= 4; // Sun-Thu
  }
  return day >= 1 && day <= 5; // Mon-Fri
}

export function workingDaysBetween(startIso, endIso, settings) {
  if (!startIso || !endIso) return 0;
  const start = new Date(startIso);
  const end = new Date(endIso);
  start.setHours(0, 0, 0, 0);
  end.setHours(0, 0, 0, 0);
  if (end <= start) return 0;
  let count = 0;
  const cur = new Date(start);
  while (cur < end) {
    cur.setDate(cur.getDate() + 1);
    if (isWorkingDay(cur, settings)) count += 1;
  }
  return count;
}

export function calendarDaysDiff(fromDateStr, toDateStr) {
  const a = new Date(`${fromDateStr.slice(0, 10)}T00:00:00`);
  const b = new Date(`${toDateStr.slice(0, 10)}T00:00:00`);
  return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function generateActionId() {
  const year = new Date().getFullYear();
  const prefix = `AP-${year}-`;
  const row = db.prepare(`
    SELECT id FROM action_points
    WHERE id LIKE ?
    ORDER BY id DESC
    LIMIT 1
  `).get(`${prefix}%`);
  let nextNum = 1;
  if (row && row.id) {
    const parsed = parseInt(row.id.replace(prefix, ''), 10);
    if (!Number.isNaN(parsed)) nextNum = parsed + 1;
  }
  return `${prefix}${String(nextNum).padStart(4, '0')}`;
}

export function getUsersMap() {
  const rows = db.prepare(`
    SELECT u.id, u.name, u.email, u.title, u.org_role, u.department_id, u.manager_id, u.avatar_color, u.avatar_url, u.phone, u.totp_enabled,
           d.name AS department_name, d.code AS department_code
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
  `).all();
  const map = new Map();
  for (const r of rows) map.set(r.id, r);
  return map;
}

export function enrichAction(row, usersMap, settings, extras = {}) {
  const today = todayDateOnly();
  const isActive = row.status !== 'Closed' && row.status !== 'Cancelled';
  const effectiveDueDate = row.revised_due_date || row.original_due_date;
  const daysToDue = calendarDaysDiff(today, effectiveDueDate); // negative means overdue
  const daysOverdue = isActive && daysToDue < 0 ? Math.abs(daysToDue) : 0;
  const isOverdue = isActive && daysOverdue > 0;

  let colorState = 'Closed';
  if (row.status === 'Cancelled') {
    colorState = 'Cancelled';
  } else if (row.status === 'Closed') {
    colorState = 'Closed';
  } else if (row.status === 'Pending Verification') {
    colorState = 'Grey';
  } else if (isOverdue) {
    colorState = 'Red';
  } else if (row.status === 'Blocked' || daysToDue <= 7) {
    colorState = 'Amber';
  } else {
    colorState = 'Green';
  }

  let escalationLevel = null;
  if (isOverdue) {
    if (daysOverdue >= 30 || (row.priority === 'High' && daysOverdue >= 14)) {
      escalationLevel = 3;
    } else if (daysOverdue >= 14) {
      escalationLevel = 2;
    } else if (daysOverdue >= 7) {
      escalationLevel = 1;
    } else {
      escalationLevel = 0;
    }
  }

  const nowIso = new Date().toISOString();
  const unacceptedWorkingDays =
    row.status === 'Assigned' ? workingDaysBetween(row.assigned_at, nowIso, settings) : 0;
  const verificationWaitingDays =
    row.status === 'Pending Verification' && row.pending_verification_at
      ? workingDaysBetween(row.pending_verification_at, nowIso, settings)
      : 0;

  const logs = extras.logsByAction?.get(row.id) || [];
  const lastLogDate = logs.length > 0 ? logs[0].created_at : row.assigned_at;
  const daysSinceLastUpdate = Math.max(0, calendarDaysDiff(lastLogDate.slice(0, 10), today));
  const requiredUpdateDays = row.priority === 'High' ? 7 : 14;
  const updateCompliant = !isActive || daysSinceLastUpdate <= requiredUpdateDays;

  const owner = usersMap.get(row.owner_id) || null;
  const manager = owner?.manager_id ? usersMap.get(owner.manager_id) || null : null;
  const coordinator = usersMap.get(row.coordinator_id) || null;
  const chair = row.chair_id ? usersMap.get(row.chair_id) || null : null;
  const closedBy = row.closed_by_id ? usersMap.get(row.closed_by_id) || null : null;

  return {
    ...row,
    reassignment_request: row.reassignment_request_json ? JSON.parse(row.reassignment_request_json) : null,
    effective_due_date: effectiveDueDate,
    days_to_due: daysToDue,
    days_overdue: daysOverdue,
    is_overdue: isOverdue,
    is_active: isActive,
    color_state: colorState,
    escalation_level: escalationLevel,
    unaccepted_working_days: unacceptedWorkingDays,
    verification_waiting_days: verificationWaitingDays,
    days_since_last_update: daysSinceLastUpdate,
    required_update_days: requiredUpdateDays,
    update_compliant: updateCompliant,
    owner,
    line_manager: manager,
    coordinator,
    chair,
    closed_by: closedBy,
    contributors: extras.contributorsByAction?.get(row.id) || [],
    progress_logs: logs,
    evidence: extras.evidenceByAction?.get(row.id) || [],
    extension_requests: extras.extensionsByAction?.get(row.id) || [],
    sub_actions: extras.subActionsByParent?.get(row.id) || [],
  };
}

export function loadAllEnrichedActions() {
  const settings = getSettings();
  const usersMap = getUsersMap();
  const rows = db.prepare('SELECT * FROM action_points ORDER BY created_at DESC').all();

  const logsRows = db.prepare('SELECT * FROM progress_logs ORDER BY created_at DESC').all();
  const logsByAction = new Map();
  for (const l of logsRows) {
    const list = logsByAction.get(l.action_id) || [];
    list.push({ ...l, author: usersMap.get(l.author_id) || null });
    logsByAction.set(l.action_id, list);
  }

  const evRows = db.prepare('SELECT * FROM completion_evidence ORDER BY created_at DESC').all();
  const evidenceByAction = new Map();
  for (const e of evRows) {
    const list = evidenceByAction.get(e.action_id) || [];
    list.push({ ...e, uploaded_by: usersMap.get(e.uploaded_by_id) || null });
    evidenceByAction.set(e.action_id, list);
  }

  const extRows = db.prepare('SELECT * FROM extension_requests ORDER BY created_at DESC').all();
  const extensionsByAction = new Map();
  for (const ex of extRows) {
    const list = extensionsByAction.get(ex.action_id) || [];
    list.push({
      ...ex,
      requested_by: usersMap.get(ex.requested_by_id) || null,
      approver: usersMap.get(ex.approver_id) || null,
    });
    extensionsByAction.set(ex.action_id, list);
  }

  const contribRows = db.prepare('SELECT * FROM action_contributors').all();
  const contributorsByAction = new Map();
  for (const c of contribRows) {
    const list = contributorsByAction.get(c.action_id) || [];
    const u = usersMap.get(c.user_id);
    if (u) list.push(u);
    contributorsByAction.set(c.action_id, list);
  }

  const subActionsByParent = new Map();
  for (const r of rows) {
    if (r.parent_action_id) {
      const list = subActionsByParent.get(r.parent_action_id) || [];
      list.push({
        id: r.id,
        description: r.description,
        status: r.status,
        percent_complete: r.percent_complete,
        owner: usersMap.get(r.owner_id) || null,
        original_due_date: r.original_due_date,
        revised_due_date: r.revised_due_date,
      });
      subActionsByParent.set(r.parent_action_id, list);
    }
  }

  const extras = { logsByAction, evidenceByAction, extensionsByAction, contributorsByAction, subActionsByParent };
  return rows.map((r) => enrichAction(r, usersMap, settings, extras));
}

export function computeKPIs(actions, settings) {
  const today = todayDateOnly();
  const openItems = actions.filter((a) => a.is_active);
  const overdueItems = openItems.filter((a) => a.is_overdue);
  const closedItems = actions.filter((a) => a.status === 'Closed');

  // 1. On-time closure rate: Items closed by ORIGINAL due date / items due up to today (or closed)
  const dueOrClosed = actions.filter(
    (a) => a.status !== 'Cancelled' && (a.status === 'Closed' || a.original_due_date <= today)
  );
  const closedOnOriginalTime = dueOrClosed.filter(
    (a) => a.status === 'Closed' && a.closed_at && a.closed_at.slice(0, 10) <= a.original_due_date
  );
  const onTimeClosureRate = dueOrClosed.length
    ? Math.round((closedOnOriginalTime.length / dueOrClosed.length) * 1000) / 10
    : 100;

  // 2. Overdue rate: Overdue items / Open items
  const overdueRate = openItems.length
    ? Math.round((overdueItems.length / openItems.length) * 1000) / 10
    : 0;

  // 3. Average days overdue across overdue items
  const avgDaysOverdue = overdueItems.length
    ? Math.round((overdueItems.reduce((sum, a) => sum + a.days_overdue, 0) / overdueItems.length) * 10) / 10
    : 0;

  // 4. Update compliance: Open items updated within required interval / Open items
  const compliantOpen = openItems.filter((a) => a.update_compliant);
  const updateCompliance = openItems.length
    ? Math.round((compliantOpen.length / openItems.length) * 1000) / 10
    : 100;

  // 5. Verification turnaround: Mean working days from Pending Verification -> Closed
  const verifiedDurations = closedItems
    .filter((a) => a.pending_verification_at && a.closed_at)
    .map((a) => workingDaysBetween(a.pending_verification_at, a.closed_at, settings));
  const verificationTurnaround = verifiedDurations.length
    ? Math.round((verifiedDurations.reduce((s, v) => s + v, 0) / verifiedDurations.length) * 10) / 10
    : 0;

  return {
    on_time_closure_rate: {
      value: onTimeClosureRate,
      target: settings.kpi_on_time_target,
      unit: '%',
      healthy: onTimeClosureRate >= settings.kpi_on_time_target,
      numerator: closedOnOriginalTime.length,
      denominator: dueOrClosed.length,
    },
    overdue_rate: {
      value: overdueRate,
      target: settings.kpi_overdue_target,
      unit: '%',
      healthy: overdueRate < settings.kpi_overdue_target,
      numerator: overdueItems.length,
      denominator: openItems.length,
    },
    avg_days_overdue: {
      value: avgDaysOverdue,
      target: settings.kpi_avg_days_overdue_target,
      unit: 'days',
      healthy: avgDaysOverdue < settings.kpi_avg_days_overdue_target,
    },
    update_compliance: {
      value: updateCompliance,
      target: settings.kpi_update_compliance_target,
      unit: '%',
      healthy: updateCompliance >= settings.kpi_update_compliance_target,
      numerator: compliantOpen.length,
      denominator: openItems.length,
    },
    verification_turnaround: {
      value: verificationTurnaround,
      target: settings.kpi_verification_days_target,
      unit: 'work days',
      healthy: verificationTurnaround <= settings.kpi_verification_days_target,
      sample_size: verifiedDurations.length,
    },
    counts: {
      total: actions.length,
      open: openItems.length,
      overdue: overdueItems.length,
      blocked: openItems.filter((a) => a.status === 'Blocked').length,
      pending_acceptance: openItems.filter((a) => a.status === 'Assigned').length,
      pending_verification: openItems.filter((a) => a.status === 'Pending Verification').length,
      due_next_14d: openItems.filter((a) => a.days_to_due >= 0 && a.days_to_due <= 14).length,
      closed: closedItems.length,
      cancelled: actions.filter((a) => a.status === 'Cancelled').length,
    },
  };
}

export function createNotificationEvent({
  dedupKey = null,
  eventType,
  escalationLevel = null,
  actionId = null,
  meetingId = null,
  recipients = [],
  channel = 'Email',
  subject,
  body,
}) {
  if (dedupKey) {
    const existing = db.prepare('SELECT id FROM notification_events WHERE dedup_key = ?').get(dedupKey);
    if (existing) return null;
  }
  const id = uid('notif');
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO notification_events (
      id, dedup_key, event_type, escalation_level, action_id, meeting_id,
      recipients_json, channel, subject, body, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    dedupKey,
    eventType,
    escalationLevel,
    actionId,
    meetingId,
    JSON.stringify(recipients),
    channel,
    subject,
    body,
    now
  );
  if (String(channel || '').toLowerCase().includes('email') && Array.isArray(recipients) && recipients.length > 0) {
    queueEmailDelivery({ to: recipients, subject, text: body });
  }
  return id;
}

export function buildAssignmentEmail(action, owner) {
  const shortDesc = action.description.length > 55 ? `${action.description.slice(0, 52)}...` : action.description;
  return {
    subject: `Action assigned to you — ${action.id}: ${shortDesc}`,
    body: `You have been assigned an action point from ${action.source_label} held on ${action.source_date}. Action: ${action.description}. Priority: ${action.priority}. Due: ${action.original_due_date}. This item will stay in your action list until it is verified as complete. Please accept it within 2 working days and post updates in the tracker: /actions/${action.id}`,
    recipients: owner ? [owner.email] : [],
  };
}

export function logAudit(entityType, entityId, actorId, action, details = {}) {
  db.prepare(`
    INSERT INTO audit_logs (id, entity_type, entity_id, actor_id, action, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(uid('aud'), entityType, entityId, actorId, action, JSON.stringify(details), new Date().toISOString());
}
