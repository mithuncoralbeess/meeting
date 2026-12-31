import cron from 'node-cron';
import { db } from './db.mjs';
import { createDatabaseBackup } from './backup.mjs';
import {
  computeKPIs,
  createNotificationEvent,
  getSettings,
  getUsersMap,
  loadAllEnrichedActions,
  todayDateOnly,
} from './workflow.mjs';

export function runDailySweep() {
  const settings = getSettings();
  const usersMap = getUsersMap();
  const actions = loadAllEnrichedActions();
  const today = todayDateOnly();
  const created = [];

  const execEmails = [...usersMap.values()]
    .filter((u) => u.org_role === 'Board' || u.org_role === 'GM')
    .map((u) => u.email);

  for (const a of actions) {
    if (!a.is_active) continue;
    const ownerEmail = a.owner?.email;
    const coordEmail = a.coordinator?.email;
    const mgrEmail = a.line_manager?.email;
    const chairEmail = a.chair?.email;

    // 1. Unaccepted after 2 working days (Owner + Coordinator)
    if (a.status === 'Assigned' && a.unaccepted_working_days >= 2) {
      const id = createNotificationEvent({
        dedupKey: `unaccepted-2d:${a.id}:${today}`,
        eventType: 'Reminder',
        actionId: a.id,
        recipients: [ownerEmail, coordEmail].filter(Boolean),
        channel: 'Email',
        subject: `Unaccepted action (>2 working days) — ${a.id}`,
        body: `${a.owner?.name} has not yet accepted ${a.id} ("${a.description}") after ${a.unaccepted_working_days} working days. Please accept or request reassignment immediately.`,
      });
      if (id) created.push(id);
    }

    // 2. Unaccepted after 5 working days (Escalate to Line Manager)
    if (a.status === 'Assigned' && a.unaccepted_working_days >= 5 && mgrEmail) {
      const id = createNotificationEvent({
        dedupKey: `unaccepted-5d:${a.id}:${today}`,
        eventType: 'Escalation',
        escalationLevel: 1,
        actionId: a.id,
        recipients: [mgrEmail, ownerEmail, coordEmail].filter(Boolean),
        channel: 'Email',
        subject: `Manager Escalation: Action unaccepted >5 working days — ${a.id}`,
        body: `Action ${a.id} assigned to ${a.owner?.name} remains unaccepted for ${a.unaccepted_working_days} working days. Manager intervention required.`,
      });
      if (id) created.push(id);
    }

    // 3. 7 days before due
    if (a.days_to_due === 7 && ownerEmail) {
      const id = createNotificationEvent({
        dedupKey: `due-7d:${a.id}:${a.effective_due_date}`,
        eventType: 'Reminder',
        actionId: a.id,
        recipients: [ownerEmail],
        channel: 'Email',
        subject: `7 days remaining — ${a.id}`,
        body: `Reminder: ${a.id} ("${a.description}") is due on ${a.effective_due_date}. Post an update or request an extension before the due date if needed.`,
      });
      if (id) created.push(id);
    }

    // 4. 2 days before due (Email + in-app highlight)
    if (a.days_to_due <= 2 && a.days_to_due >= 0 && ownerEmail) {
      const id = createNotificationEvent({
        dedupKey: `due-2d:${a.id}:${a.effective_due_date}`,
        eventType: 'Reminder',
        actionId: a.id,
        recipients: [ownerEmail],
        channel: 'Email + Highlight',
        subject: `Urgent (${a.days_to_due}d left) — ${a.id}`,
        body: `Urgent reminder: ${a.id} ("${a.description}") is due on ${a.effective_due_date}. Upload completion evidence to submit for verification.`,
      });
      if (id) created.push(id);
    }

    // 5. Stale progress update (7d for High, 14d for Medium/Low)
    if (!a.update_compliant && ownerEmail) {
      const id = createNotificationEvent({
        dedupKey: `stale-update:${a.id}:${today}`,
        eventType: 'Reminder',
        actionId: a.id,
        recipients: [ownerEmail],
        channel: 'Email',
        subject: `Progress update overdue (${a.days_since_last_update}d since last log) — ${a.id}`,
        body: `${a.priority}-priority action ${a.id} requires a progress update at least every ${a.required_update_days} days. Please log % complete, progress, and next step.`,
      });
      if (id) created.push(id);
    }

    // 6. Pending Verification > 3 working days (Coordinator SLA)
    if (a.status === 'Pending Verification' && a.verification_waiting_days > 3 && coordEmail) {
      const id = createNotificationEvent({
        dedupKey: `verify-sla:${a.id}:${today}`,
        eventType: 'Verification',
        actionId: a.id,
        recipients: [coordEmail],
        channel: 'Email',
        subject: `Verification SLA alert (>3 working days) — ${a.id}`,
        body: `Evidence for ${a.id} submitted by ${a.owner?.name} has been awaiting Coordinator verification for ${a.verification_waiting_days} working days.`,
      });
      if (id) created.push(id);
    }

    // 7. Overdue Escalation Ladder (L0, L1, L2, L3 + every 7 days recurring)
    if (a.is_overdue) {
      const weekBucket = Math.floor(a.days_overdue / 7);
      const lvl = a.escalation_level;
      let recipients = [ownerEmail, coordEmail].filter(Boolean);
      let expected = 'Owner must update status and recovery date within 2 working days.';

      if (lvl === 1) {
        recipients = [...new Set([mgrEmail, ownerEmail, coordEmail].filter(Boolean))];
        expected = 'Line Manager must agree a recovery plan or approve a deadline extension.';
      } else if (lvl === 2) {
        recipients = [...new Set([chairEmail, mgrEmail, ownerEmail, coordEmail].filter(Boolean))];
        expected = 'Item automatically placed on next meeting agenda for Chair / Sponsor decision.';
        // Auto-link to next Scheduled meeting if not already linked
        if (!a.escalated_to_meeting_id) {
          const nextMtg = db.prepare(`
            SELECT id FROM meetings
            WHERE status = 'Scheduled'
            ORDER BY scheduled_at ASC
            LIMIT 1
          `).get();
          if (nextMtg) {
            db.prepare('UPDATE action_points SET escalated_to_meeting_id = ? WHERE id = ?').run(nextMtg.id, a.id);
          }
        }
      } else if (lvl === 3) {
        recipients = [...new Set([...execEmails, chairEmail, mgrEmail, ownerEmail, coordEmail].filter(Boolean))];
        expected = 'Executive Management decision required: reassign, re-scope, or formally cancel.';
      }

      const id = createNotificationEvent({
        dedupKey: `overdue:L${lvl}:w${weekBucket}:${a.id}`,
        eventType: 'Escalation',
        escalationLevel: lvl,
        actionId: a.id,
        recipients,
        channel: 'Email',
        subject: `[OVERDUE · Level ${lvl}] ${a.id} is ${a.days_overdue} days past due`,
        body: `Action ${a.id} ("${a.description}", Priority: ${a.priority}) owned by ${a.owner?.name} is ${a.days_overdue} days overdue (due ${a.effective_due_date}). ${expected}`,
      });
      if (id) created.push(id);
    }
  }

  // 8. Check T-24h unpublished agendas on upcoming Scheduled meetings
  const upcomingMeetings = db.prepare(`
    SELECT * FROM meetings WHERE status = 'Scheduled' AND agenda_published_at IS NULL
  `).all();
  const nowMs = Date.now();
  for (const m of upcomingMeetings) {
    const hrsUntil = (new Date(m.scheduled_at).getTime() - nowMs) / (1000 * 60 * 60);
    if (hrsUntil <= 24 && hrsUntil > -2) {
      const host = usersMap.get(m.host_id);
      const coord = usersMap.get(m.coordinator_id);
      const id = createNotificationEvent({
        dedupKey: `agenda-24h:${m.id}:${today}`,
        eventType: 'AgendaAlert',
        meetingId: m.id,
        recipients: [host?.email, coord?.email].filter(Boolean),
        channel: 'Email',
        subject: `Agenda not yet circulated (<24h before meeting) — ${m.title}`,
        body: `Per 4-Layer Meeting SOP, the agenda for "${m.title}" (Layer ${m.layer}) must be published at least 24 hours prior to start.`,
      });
      if (id) created.push(id);
    }
  }

  return { ran_at: new Date().toISOString(), notifications_created: created.length, created_ids: created };
}

export function generateWeeklySundayDigest() {
  const settings = getSettings();
  const usersMap = getUsersMap();
  const actions = loadAllEnrichedActions();
  const kpis = computeKPIs(actions, settings);
  const allRecipients = [...usersMap.values()].map((u) => u.email);
  const today = todayDateOnly();

  const body = [
    `Weekly Governance Summary (${today})`,
    `Open Actions: ${kpis.counts.open} | Overdue: ${kpis.counts.overdue} | Blocked: ${kpis.counts.blocked} | Awaiting Verification: ${kpis.counts.pending_verification} | Due Next 14d: ${kpis.counts.due_next_14d}`,
    `KPIs — On-Time Closure: ${kpis.on_time_closure_rate.value}% (target ≥${kpis.on_time_closure_rate.target}%), Overdue Rate: ${kpis.overdue_rate.value}% (target <${kpis.overdue_rate.target}%), Avg Days Overdue: ${kpis.avg_days_overdue.value}d, Update Compliance: ${kpis.update_compliance.value}%, Verification Turnaround: ${kpis.verification_turnaround.value} work days.`,
  ].join('\n');

  const id = createNotificationEvent({
    dedupKey: null, // allow on-demand generation in UI
    eventType: 'WeeklyDigest',
    recipients: allRecipients,
    channel: 'Email',
    subject: `Sunday Weekly Action Points Digest — ${kpis.counts.open} Open, ${kpis.counts.overdue} Overdue`,
    body,
  });

  return { id, subject: `Sunday Weekly Action Points Digest`, body, kpis };
}

export function startSchedulers() {
  // Daily at 07:00
  cron.schedule('0 7 * * *', () => {
    try {
      runDailySweep();
    } catch (err) {
      console.error('Daily sweep error:', err);
    }
  });

  // Weekly Summary every Sunday at 07:30
  cron.schedule('30 7 * * 0', () => {
    try {
      generateWeeklySundayDigest();
    } catch (err) {
      console.error('Weekly digest error:', err);
    }
  });

  // Daily SQLite hot backup at 03:00 (retains last 7 snapshots)
  cron.schedule('0 3 * * *', () => {
    try {
      createDatabaseBackup({ keepLast: 7 });
    } catch (err) {
      console.error('Database backup error:', err);
    }
  });
}
