import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { db, hashPassword, initSchema } from './db.mjs';

function uid(prefix) {
  return `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
}

function isoDaysAgo(daysAgo, hour = 10) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}

function dateDaysFromNow(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isoDaysFromNow(days, hour = 10) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}

const PALETTE = ['#0E72ED', '#0d9488', '#7c3aed', '#d97706', '#059669', '#db2777', '#0284c7'];

const DEPARTMENTS = [
  { name: 'Management', code: 'MANAGE', slug: 'manage', skipTeam: true },
  { name: 'Engineering', code: 'ENG', slug: 'eng' },
  { name: 'Real Estate', code: 'RE', slug: 're' },
  { name: 'Building Materials', code: 'BM', slug: 'bm' },
  { name: 'Scrap Yard', code: 'SY', slug: 'sy' },
  { name: 'Distribution', code: 'DIST', slug: 'dist' },
  { name: 'Hypermarket', code: 'HM', slug: 'hm' },
  { name: 'Restaurant', code: 'REST', slug: 'rest' },
  { name: 'Transportation', code: 'TRANS', slug: 'trans' },
  { name: 'Finance', code: 'FIN', slug: 'fin' },
  { name: 'HR', code: 'HR', slug: 'hr' },
];

const EXTRA_MEMBERS = [
  { name: 'Arjun Nair', email: 'board@coralbees.com', title: 'Board Director', role: 'Board', deptCode: 'MANAGE' },
  { name: 'Adhil Rahman', email: 'coordinator@coralbees.com', title: 'Meeting Coordinator / PMO', role: 'Coordinator', deptCode: 'MANAGE' },
  { name: 'Rohan Menon', email: 'eng.emp3@coralbees.com', title: 'Site Engineer', role: 'Member', deptCode: 'ENG' },
  { name: 'Priya Sharma', email: 're.emp3@coralbees.com', title: 'Property Executive', role: 'Member', deptCode: 'RE' },
  { name: 'Karthik Das', email: 'bm.emp3@coralbees.com', title: 'Yard Supervisor', role: 'Member', deptCode: 'BM' },
  { name: 'Salman Ali', email: 'sy.emp3@coralbees.com', title: 'Operations Executive', role: 'Member', deptCode: 'SY' },
  { name: 'Deepak Verma', email: 'dist.emp3@coralbees.com', title: 'Dispatch Coordinator', role: 'Member', deptCode: 'DIST' },
  { name: 'Ananya Iyer', email: 'hm.emp3@coralbees.com', title: 'Floor Supervisor', role: 'Member', deptCode: 'HM' },
  { name: 'Faisal Ahmed', email: 'rest.emp3@coralbees.com', title: 'Kitchen Manager', role: 'Member', deptCode: 'REST' },
  { name: 'Suresh Kumar', email: 'trans.emp3@coralbees.com', title: 'Fleet Coordinator', role: 'Member', deptCode: 'TRANS' },
  { name: 'Neha Patel', email: 'fin.emp3@coralbees.com', title: 'Junior Accountant', role: 'Member', deptCode: 'FIN' },
  { name: 'Meera Krishnan', email: 'hr.emp3@coralbees.com', title: 'HR Executive', role: 'Member', deptCode: 'HR' },
];

export function seedDatabase({ onlyIfEmpty = false } = {}) {
  initSchema();

  const existingUsersCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (onlyIfEmpty && existingUsersCount > 0) {
    return { skipped: true, reason: 'database already populated' };
  }

  const defaultPw = process.env.SEED_DEFAULT_PASSWORD || 'changeme123';
  const pwHash = hashPassword(defaultPw);

  // 1. Ensure org_settings row exists
  if (!db.prepare('SELECT id FROM org_settings WHERE id = 1').get()) {
    db.prepare(`
      INSERT INTO org_settings (id, org_name, workweek, timezone, holidays_json)
      VALUES (1, 'Coralbees', 'SUN_THU', 'Asia/Kolkata', '[]')
    `).run();
  }

  // 2. Ensure departments exist
  const getDept = db.prepare('SELECT * FROM departments WHERE code = ?');
  const insDept = db.prepare('INSERT INTO departments (id, name, code, hod_user_id) VALUES (?, ?, ?, NULL)');
  const deptsByCode = new Map();

  for (const d of DEPARTMENTS) {
    let row = getDept.get(d.code);
    if (!row) {
      const id = uid('dept');
      insDept.run(id, d.name, d.code);
      row = { id, name: d.name, code: d.code, hod_user_id: null };
    }
    deptsByCode.set(d.code, row);
  }

  // 3. Ensure GM (Superadmin) exists
  const getUser = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)');
  const insUser = db.prepare(`
    INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let gm = db.prepare("SELECT * FROM users WHERE org_role = 'GM' LIMIT 1").get();
  if (!gm) {
    const gmId = uid('u');
    const mgmtDept = deptsByCode.get('MANAGE');
    insUser.run(
      gmId,
      'Mithun raj',
      'mithun.coralbees@gmail.com',
      pwHash,
      'General Manager (Superadmin)',
      'GM',
      mgmtDept.id,
      null,
      PALETTE[0]
    );
    gm = getUser.get('mithun.coralbees@gmail.com');
    db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(gm.id, mgmtDept.id);
  }

  // 4. Ensure each operating department has 1 HOD + 2 placeholder employees
  const deptHeads = new Map();
  const deptEmployees = new Map();
  DEPARTMENTS.filter((d) => !d.skipTeam).forEach((d, idx) => {
    const dept = deptsByCode.get(d.code);
    const headEmail = `${d.slug}.head@coralbees.com`;
    let head = getUser.get(headEmail);
    if (!head) {
      const hid = uid('u');
      insUser.run(hid, `${d.name} Head`, headEmail, pwHash, `Head of ${d.name}`, 'HOD', dept.id, gm.id, PALETTE[idx % PALETTE.length]);
      head = getUser.get(headEmail);
    }
    if (!dept.hod_user_id) {
      db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(head.id, dept.id);
    }
    deptHeads.set(d.code, head);

    const emps = [];
    for (let i = 1; i <= 2; i++) {
      const eEmail = `${d.slug}.emp${i}@coralbees.com`;
      let emp = getUser.get(eEmail);
      if (!emp) {
        const eid = uid('u');
        insUser.run(
          eid,
          `${d.name} Employee ${i}`,
          eEmail,
          pwHash,
          `${d.name} Executive`,
          'Member',
          dept.id,
          head.id,
          PALETTE[(idx + i * 2) % PALETTE.length]
        );
        emp = getUser.get(eEmail);
      }
      emps.push(emp);
    }
    deptEmployees.set(d.code, emps);
  });

  // 5. Ensure leadership + extra named employees exist
  EXTRA_MEMBERS.forEach((m, i) => {
    let row = getUser.get(m.email);
    if (!row) {
      const dept = deptsByCode.get(m.deptCode);
      const mgr = m.role === 'Board' ? null : m.role === 'Coordinator' ? gm.id : deptHeads.get(m.deptCode)?.id || gm.id;
      insUser.run(uid('u'), m.name, m.email, pwHash, m.title, m.role, dept.id, mgr, PALETTE[(i + 3) % PALETTE.length]);
      row = getUser.get(m.email);
    }
    if (m.role === 'Member') {
      const list = deptEmployees.get(m.deptCode) || [];
      if (!list.some((x) => x.id === row.id)) list.push(row);
      deptEmployees.set(m.deptCode, list);
    }
  });

  const coord = db.prepare("SELECT * FROM users WHERE org_role = 'Coordinator' LIMIT 1").get() || gm;
  const board = db.prepare("SELECT * FROM users WHERE org_role = 'Board' LIMIT 1").get() || gm;

  // 6. Seed rich meetings & notes (skip individually if title already exists so re-runs are idempotent)
  const getMtgByTitle = db.prepare('SELECT id FROM meetings WHERE title = ?');
  const insMtg = db.prepare(`
    INSERT INTO meetings (
      id, layer, title, department_id, cadence, recurrence, hod_only, gm_hod_only,
      scheduled_at, status, agenda_published_at, agenda_items_json,
      host_id, coordinator_id, started_at, ended_at, summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insNote = db.prepare(`
    INSERT INTO meeting_notes (id, meeting_id, author_id, note_type, content, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insPart = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');

  const meetingSpecs = [
    {
      key: 'board-q4',
      layer: 1,
      title: 'Board Quarterly Governance Review',
      deptCode: 'MANAGE',
      cadence: 'Weekly',
      recurrence: 'Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(12, 10),
      status: 'Ended',
      host: board,
      summary: 'Reviewed FY26 expansion across Hypermarket, Restaurant, and Building Materials. Approved fleet maintenance budget.',
      agenda: ['KPI Scoreboard Review', 'Capital Allocation & Expansion', 'High-Priority Escalations'],
      notes: [
        { type: 'Decision', text: 'Approved Q1 fleet GPS upgrade budget for Transportation.', author: board },
        { type: 'Note', text: 'Engineering site handovers improved by 14% this quarter.', author: gm },
      ],
    },
    {
      key: 'all-hods',
      layer: 2,
      title: 'All Department Heads Monthly Sync',
      deptCode: null,
      cadence: 'Monthly',
      recurrence: 'Monthly',
      hod_only: 1,
      gm_hod_only: 0,
      scheduled_at: isoDaysFromNow(2, 11),
      status: 'Scheduled',
      host: gm,
      summary: null,
      agenda: ['Cross-department blockers & handoffs', 'Department KPI targets review', 'New year readiness plan'],
      notes: [
        { type: 'Note', text: 'All 10 department heads to bring updated overdue action recovery plans.', author: gm },
      ],
    },
    {
      key: 'gm-hod-eng',
      layer: 3,
      title: 'GM & Engineering Head 1-on-1 Review',
      deptCode: 'ENG',
      cadence: 'Monthly',
      recurrence: 'Monthly',
      hod_only: 0,
      gm_hod_only: 1,
      scheduled_at: isoDaysAgo(5, 14),
      status: 'Ended',
      host: gm,
      summary: 'Confirmed Phase 2 MEP drawings deadline and approved additional site inspection checklist.',
      agenda: ['Site progress & milestones', 'Pending subcontractor deliverables', 'Resource planning'],
      notes: [
        { type: 'Decision', text: 'Finalize vendor safety compliance checklist before releasing milestone payment.', author: gm },
        { type: 'Blocker', text: 'Awaiting municipal NOC for Block B electrical panel.', author: deptHeads.get('ENG') },
      ],
    },
    {
      key: 'gm-hod-fin',
      layer: 3,
      title: 'GM & Finance Head 1-on-1 Review',
      deptCode: 'FIN',
      cadence: 'Monthly',
      recurrence: 'Monthly',
      hod_only: 0,
      gm_hod_only: 1,
      scheduled_at: isoDaysFromNow(3, 15),
      status: 'Scheduled',
      host: gm,
      summary: null,
      agenda: ['Monthly closing timeline', 'Receivables aging (>60 days)', 'Audit preparation'],
      notes: [],
    },
    {
      key: 'eng-team',
      layer: 4,
      title: 'Engineering Site & Quality Standup',
      deptCode: 'ENG',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(1, 9),
      status: 'In Progress',
      host: deptHeads.get('ENG'),
      summary: null,
      agenda: ['Active site deliverables', 'Material delivery schedule', 'Safety audit actions'],
      notes: [
        { type: 'Note', text: 'Block A structural inspection passed with zero major defects.', author: deptHeads.get('ENG') },
        { type: 'Blocker', text: 'Crane operator replacement pending HR onboarding confirmation.', author: deptHeads.get('ENG') },
      ],
    },
    {
      key: 're-team',
      layer: 4,
      title: 'Real Estate Leasing & Pipeline Sync',
      deptCode: 'RE',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(18, 10),
      status: 'Ended',
      host: deptHeads.get('RE'),
      summary: 'Closed 2 commercial lease renewals and aligned Q1 marketing listings.',
      agenda: ['Pending renewals', 'Tenant fit-out handovers', 'Broker commissions'],
      notes: [
        { type: 'Decision', text: 'Offer 15-day fit-out grace period for signed 3-year retail leases.', author: deptHeads.get('RE') },
      ],
    },
    {
      key: 'bm-team',
      layer: 4,
      title: 'Building Materials Inventory & Dispatch',
      deptCode: 'BM',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(24, 11),
      status: 'Ended',
      host: deptHeads.get('BM'),
      summary: 'Reconciled cement & steel stock variance and updated reorder thresholds.',
      agenda: ['Stock variance review', 'Supplier lead times', 'Customer backorders'],
      notes: [
        { type: 'Note', text: 'Cement buffer stock raised from 5 days to 8 days for peak season.', author: deptHeads.get('BM') },
      ],
    },
    {
      key: 'hm-team',
      layer: 4,
      title: 'Hypermarket Operations & Shrinkage Review',
      deptCode: 'HM',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysFromNow(1, 10),
      status: 'Scheduled',
      host: deptHeads.get('HM'),
      summary: null,
      agenda: ['Weekend promotion staffing', 'Cold-chain temperature audit', 'Supplier fill-rate review'],
      notes: [],
    },
    {
      key: 'hr-team',
      layer: 4,
      title: 'HR Recruitment & Attendance Sync',
      deptCode: 'HR',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(9, 13),
      status: 'Ended',
      host: deptHeads.get('HR'),
      summary: 'Prioritized technician and cashier hiring; scheduled Q1 safety refresher training.',
      agenda: ['Open positions status', 'Payroll cut-off checks', 'Training calendar'],
      notes: [
        { type: 'Decision', text: 'Complete crane operator & 2 fleet driver interviews within 7 days.', author: deptHeads.get('HR') },
      ],
    },
    {
      key: 'trans-team',
      layer: 4,
      title: 'Transportation Fleet & Route Optimization',
      deptCode: 'TRANS',
      cadence: 'Twice Monthly',
      recurrence: 'Twice Monthly',
      hod_only: 0,
      gm_hod_only: 0,
      scheduled_at: isoDaysAgo(14, 16),
      status: 'Ended',
      host: deptHeads.get('TRANS'),
      summary: 'Reviewed fuel efficiency by route and queued 4 vehicles for preventive service.',
      agenda: ['Fuel cost variance', 'Preventive maintenance queue', 'GPS tracker rollout'],
      notes: [
        { type: 'Note', text: 'Night dispatch cut average city delivery turnaround by 22 minutes.', author: deptHeads.get('TRANS') },
      ],
    },
  ];

  const meetingIds = new Map();
  let createdMeetings = 0;

  for (const spec of meetingSpecs) {
    const existing = getMtgByTitle.get(spec.title);
    if (existing) {
      meetingIds.set(spec.key, existing.id);
      continue;
    }
    const id = uid('mtg');
    const deptId = spec.deptCode ? deptsByCode.get(spec.deptCode)?.id || null : null;
    const agendaItems = spec.agenda.map((t) => ({ id: uid('ag'), title: t, durationMin: 15, done: spec.status === 'Ended' }));
    const createdAt = spec.scheduled_at;
    const startedAt = spec.status === 'Scheduled' ? null : spec.scheduled_at;
    const endedAt = spec.status === 'Ended' ? new Date(new Date(spec.scheduled_at).getTime() + 50 * 60 * 1000).toISOString() : null;

    insMtg.run(
      id,
      spec.layer,
      spec.title,
      deptId,
      spec.cadence,
      spec.recurrence,
      spec.hod_only,
      spec.gm_hod_only,
      spec.scheduled_at,
      spec.status,
      createdAt,
      JSON.stringify(agendaItems),
      spec.host.id,
      coord.id,
      startedAt,
      endedAt,
      spec.summary,
      createdAt
    );

    if (spec.hod_only) {
      for (const h of deptHeads.values()) insPart.run(id, h.id);
    } else if (spec.gm_hod_only) {
      insPart.run(id, gm.id);
      if (spec.deptCode && deptHeads.get(spec.deptCode)) insPart.run(id, deptHeads.get(spec.deptCode).id);
    } else if (spec.deptCode && spec.deptCode !== 'MANAGE') {
      const h = deptHeads.get(spec.deptCode);
      if (h) insPart.run(id, h.id);
      for (const emp of deptEmployees.get(spec.deptCode) || []) insPart.run(id, emp.id);
    }

    for (const n of spec.notes) {
      insNote.run(uid('note'), id, n.author.id, n.type, n.text, spec.scheduled_at);
    }

    meetingIds.set(spec.key, id);
    createdMeetings++;
  }

  // 7. Seed rich Action Points across the last 6 months (so KPI Trend + Volume + Leaderboard look alive!)
  const getActionByDesc = db.prepare('SELECT id FROM action_points WHERE description = ?');
  const insAction = db.prepare(`
    INSERT INTO action_points (
      id, parent_action_id, source_type, meeting_id, source_layer, source_label, source_date,
      description, owner_id, coordinator_id, chair_id, priority, assigned_at, accepted_at,
      original_due_date, revised_due_date, status, percent_complete, blocker_detail,
      pending_verification_at, closed_by_id, closed_at, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insLog = db.prepare(`
    INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insEv = db.prepare(`
    INSERT INTO completion_evidence (id, action_id, uploaded_by_id, evidence_type, title, url_or_path, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insExt = db.prepare(`
    INSERT INTO extension_requests (id, action_id, requested_by_id, requested_due_date, reason, approver_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?)
  `);
  const insNotif = db.prepare(`
    INSERT OR IGNORE INTO notification_events (id, dedup_key, event_type, escalation_level, action_id, meeting_id, recipients_json, channel, subject, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const emp = (code, i = 0) => (deptEmployees.get(code) || [])[i] || deptHeads.get(code) || gm;
  const head = (code) => deptHeads.get(code) || gm;

  // Helper to build historical closed date inside a specific month offset (e.g., monthsAgo = 5 -> July 2026)
  function monthDay(monthsAgo, day = 15) {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - monthsAgo);
    d.setUTCDate(Math.min(day, 26));
    d.setUTCHours(11, 0, 0, 0);
    return d;
  }

  const taskSpecs = [
    // Historical Closed wins across past 5 months for smooth KPI trend lines
    { mAgo: 5, dueDay: 18, closeDay: 15, desc: 'Complete warehouse fire-safety inspection across Yard 2', dept: 'BM', owner: emp('BM', 2), priority: 'High', status: 'Closed', pct: 100, mtg: 'bm-team', proof: 'Signed Fire Safety Certificate #FS-2026-07' },
    { mAgo: 5, dueDay: 20, closeDay: 19, desc: 'Publish updated employee onboarding handbook', dept: 'HR', owner: emp('HR', 2), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'hr-team', proof: 'Handbook PDF v2.4 distributed to all HODs' },
    { mAgo: 4, dueDay: 14, closeDay: 12, desc: 'Close August vendor GST reconciliation', dept: 'FIN', owner: emp('FIN', 2), priority: 'High', status: 'Closed', pct: 100, mtg: 'gm-hod-fin', proof: 'GST filing acknowledgement uploaded' },
    { mAgo: 4, dueDay: 22, closeDay: 25, desc: 'Service 6 heavy delivery trucks before peak season', dept: 'TRANS', owner: emp('TRANS', 2), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'trans-team', proof: 'Workshop invoices closed' },
    { mAgo: 3, dueDay: 12, closeDay: 10, desc: 'Finalize commercial lease renewals for Tower A', dept: 'RE', owner: emp('RE', 2), priority: 'High', status: 'Closed', pct: 100, mtg: 're-team', proof: 'Signed lease agreements archived' },
    { mAgo: 3, dueDay: 18, closeDay: 17, desc: 'Standardize cold-chain temperature log sheets', dept: 'HM', owner: emp('HM', 2), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'hm-team', proof: 'Daily audit sheets active in aisles 1–6' },
    { mAgo: 3, dueDay: 24, closeDay: 23, desc: 'Implement daily scrap metal weighbridge photo audit', dept: 'SY', owner: emp('SY', 2), priority: 'Low', status: 'Closed', pct: 100, mtg: null, proof: 'SOP live at main gate' },
    { mAgo: 2, dueDay: 15, closeDay: 13, desc: 'Optimize central hub dispatch time slots', dept: 'DIST', owner: emp('DIST', 2), priority: 'High', status: 'Closed', pct: 100, mtg: null, proof: 'Dispatch turnaround down 18%' },
    { mAgo: 2, dueDay: 21, closeDay: 24, desc: 'Upgrade POS billing backup routers at main branch', dept: 'HM', owner: emp('HM', 0), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'hm-team', proof: 'Dual-ISP failover tested' },
    { mAgo: 2, dueDay: 19, closeDay: 16, desc: 'Complete Block A structural inspection report', dept: 'ENG', owner: emp('ENG', 2), priority: 'High', status: 'Closed', pct: 100, mtg: 'eng-team', proof: 'Consultant sign-off attached' },
    { mAgo: 1, dueDay: 12, closeDay: 11, desc: 'Refresh kitchen hygiene SOP & staff checklist', dept: 'REST', owner: emp('REST', 2), priority: 'High', status: 'Closed', pct: 100, mtg: null, proof: 'Food safety audit passed 96%' },
    { mAgo: 1, dueDay: 18, closeDay: 16, desc: 'Audit November petty cash across all outlets', dept: 'FIN', owner: emp('FIN', 0), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'gm-hod-fin', proof: 'Zero unexplained variance' },
    { mAgo: 1, dueDay: 23, closeDay: 22, desc: 'Complete Q4 steel & cement stock count', dept: 'BM', owner: emp('BM', 0), priority: 'High', status: 'Closed', pct: 100, mtg: 'bm-team', proof: 'Variance under 0.4%' },
    { mAgo: 1, dueDay: 25, closeDay: 25, desc: 'Deploy night-shift route schedule for Zone B', dept: 'TRANS', owner: emp('TRANS', 0), priority: 'Medium', status: 'Closed', pct: 100, mtg: 'trans-team', proof: 'Turnaround improved by 22 min' },

    // Current month active, due soon, overdue, blocked, pending verification, and assigned tasks
    { offsetAssign: -10, offsetDue: 12, desc: 'Submit Phase 2 MEP drawing revisions for Block B', dept: 'ENG', owner: emp('ENG', 0), priority: 'High', status: 'In Progress', pct: 75, mtg: 'eng-team' },
    { offsetAssign: -8, offsetDue: 5, desc: 'Install GPS trackers on remaining 8 fleet trucks', dept: 'TRANS', owner: emp('TRANS', 2), priority: 'High', status: 'In Progress', pct: 50, mtg: 'board-q4' },
    { offsetAssign: -6, offsetDue: 10, desc: 'Publish Q1 commercial property brochure & listings', dept: 'RE', owner: emp('RE', 2), priority: 'Medium', status: 'In Progress', pct: 50, mtg: 're-team' },
    { offsetAssign: -5, offsetDue: 15, desc: 'Negotiate annual packaging supplier rate card', dept: 'DIST', owner: emp('DIST', 2), priority: 'Medium', status: 'Assigned', pct: 0, mtg: null },
    { offsetAssign: -3, offsetDue: 14, desc: 'Hire 2 weekend cashiers for Hypermarket peak hours', dept: 'HM', owner: emp('HM', 2), priority: 'Medium', status: 'Assigned', pct: 0, mtg: 'hm-team' },
    { offsetAssign: -12, offsetDue: 3, desc: 'Prepare year-end statutory audit trial balance', dept: 'FIN', owner: emp('FIN', 2), priority: 'High', status: 'Pending Verification', pct: 100, mtg: 'gm-hod-fin', proof: 'Draft trial balance & schedules uploaded for review' },
    { offsetAssign: -11, offsetDue: 2, desc: 'Complete mandatory fire drill report for Restaurant kitchen', dept: 'REST', owner: emp('REST', 2), priority: 'High', status: 'Pending Verification', pct: 100, mtg: null, proof: 'Drill video summary and attendance sheet verified by outlet manager' },
    { offsetAssign: -14, offsetDue: -3, desc: 'Clear pending municipal NOC for Block B electrical panel', dept: 'ENG', owner: emp('ENG', 1), priority: 'High', status: 'Blocked', pct: 25, mtg: 'gm-hod-eng', blocker: 'Waiting on updated load-calculation stamp from external consultant.' },
    { offsetAssign: -20, offsetDue: -8, desc: 'Reconcile overdue scrap yard buyer receivables (>60 days)', dept: 'SY', owner: emp('SY', 2), priority: 'High', status: 'In Progress', pct: 50, mtg: null },
    { offsetAssign: -18, offsetDue: -5, desc: 'Finalize crane operator onboarding & safety badge', dept: 'HR', owner: emp('HR', 2), priority: 'Medium', status: 'In Progress', pct: 75, mtg: 'hr-team', needsExtension: true },
    { offsetAssign: -9, offsetDue: 6, desc: 'Restock fast-moving cement SKUs ahead of January orders', dept: 'BM', owner: emp('BM', 2), priority: 'Medium', status: 'In Progress', pct: 50, mtg: 'bm-team' },
  ];

  let seqRow = db.prepare("SELECT COUNT(*) AS c FROM action_points").get().c + 1;
  let createdTasks = 0;

  for (const t of taskSpecs) {
    if (getActionByDesc.get(t.desc)) continue;

    const actionId = `AP-SEED-${String(seqRow++).padStart(3, '0')}`;
    const mtgId = t.mtg ? meetingIds.get(t.mtg) || null : null;
    const mtgLayer = mtgId ? db.prepare('SELECT layer FROM meetings WHERE id = ?').get(mtgId)?.layer || 4 : 4;
    const sourceLabel = mtgId ? `Layer ${mtgLayer} Meeting` : `${deptsByCode.get(t.dept)?.name || 'Operations'} Action`;

    let assignedIso;
    let sourceDate;
    let dueDate;
    let acceptedIso;
    let closedAt = null;
    let closedById = null;
    let pendingVerifAt = null;

    if (t.status === 'Closed' && t.mAgo !== undefined) {
      const assignD = monthDay(t.mAgo, Math.max(2, t.dueDay - 10));
      const closeD = monthDay(t.mAgo, t.closeDay);
      const dueD = monthDay(t.mAgo, t.dueDay);
      assignedIso = assignD.toISOString();
      acceptedIso = assignD.toISOString();
      sourceDate = assignD.toISOString().slice(0, 10);
      dueDate = dueD.toISOString().slice(0, 10);
      closedAt = closeD.toISOString();
      closedById = coord.id;
    } else {
      assignedIso = isoDaysAgo(Math.abs(t.offsetAssign || -5), 10);
      acceptedIso = t.status === 'Assigned' ? null : isoDaysAgo(Math.max(0, Math.abs(t.offsetAssign || -5) - 1), 11);
      sourceDate = assignedIso.slice(0, 10);
      dueDate = dateDaysFromNow(t.offsetDue || 7);
      if (t.status === 'Pending Verification') {
        pendingVerifAt = isoDaysAgo(1, 14);
      }
    }

    const updatedAt = closedAt || pendingVerifAt || acceptedIso || assignedIso;

    insAction.run(
      actionId,
      mtgId ? 'Meeting' : 'Directive',
      mtgId,
      mtgLayer,
      sourceLabel,
      sourceDate,
      t.desc,
      t.owner.id,
      coord.id,
      head(t.dept).id,
      t.priority,
      assignedIso,
      acceptedIso,
      dueDate,
      t.status,
      t.pct,
      t.blocker || null,
      pendingVerifAt,
      closedById,
      closedAt,
      assignedIso,
      updatedAt
    );

    if (t.pct > 0) {
      insLog.run(
        uid('log'),
        actionId,
        t.owner.id,
        t.pct,
        t.status === 'Closed' ? 'Completed deliverable and submitted verification proof.' : `Progressed task to ${t.pct}%.`,
        t.status === 'Closed' ? 'Verified and closed.' : 'Finalize remaining items before deadline.',
        t.blocker || null,
        updatedAt
      );
    }

    if (t.proof) {
      insEv.run(uid('ev'), actionId, t.owner.id, 'note', 'Completion Proof', null, t.proof, pendingVerifAt || closedAt || updatedAt);
    }

    if (t.needsExtension) {
      insExt.run(
        uid('ext'),
        actionId,
        t.owner.id,
        dateDaysFromNow(10),
        'Finalizing background check & badge printing with external agency.',
        head(t.dept).id,
        isoDaysAgo(1, 12)
      );
    }

    insNotif.run(
      uid('notif'),
      `seed-assign:${actionId}`,
      'Assignment',
      null,
      actionId,
      mtgId,
      JSON.stringify([t.owner.email]),
      'In-App + Email',
      `[${actionId}] New Task Assigned: ${t.desc}`,
      `Assigned to ${t.owner.name} · Priority: ${t.priority} · Due: ${dueDate}`,
      assignedIso
    );

    createdTasks++;
  }

  // Add a couple of escalation alerts for realism
  insNotif.run(
    uid('notif'),
    'seed-escalation:weekly-summary',
    'Weekly Digest',
    null,
    null,
    null,
    JSON.stringify([gm.email, board.email, coord.email]),
    'In-App + Email',
    'Weekly Governance Summary Digest',
    'Automated summary across all 10 departments: review overdue items and pending proof verifications.',
    isoDaysAgo(2, 8)
  );

  return {
    skipped: false,
    createdMeetings,
    createdTasks,
    totals: {
      departments: db.prepare('SELECT COUNT(*) AS c FROM departments').get().c,
      users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
      meetings: db.prepare('SELECT COUNT(*) AS c FROM meetings').get().c,
      actions: db.prepare('SELECT COUNT(*) AS c FROM action_points').get().c,
      notes: db.prepare('SELECT COUNT(*) AS c FROM meeting_notes').get().c,
      extensions: db.prepare('SELECT COUNT(*) AS c FROM extension_requests').get().c,
    },
  };
}

// Run directly when invoked from CLI: `node server/seed.mjs`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = seedDatabase({ onlyIfEmpty: false });
  console.log('Seed complete:', result);
}
