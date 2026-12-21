import express from 'express';
import http from 'node:http';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { db, hashPassword, initSchema, UPLOADS_DIR } from './db.mjs';
import {
  clearSessionCookie,
  parseCookies,
  SESSION_COOKIE,
  setSessionCookie,
  verifySessionToken,
} from './auth.mjs';
import {
  buildIcsCalendar,
  buildMinutesHtml,
  canUserAccessMeeting,
  computeNextOccurrenceIso,
  getMeetingParticipantIds,
} from './meetings_extra.mjs';
import { analyzeRecordingTranscript } from './ai_summary.mjs';
import { buildActionsCsv, buildKpisCsv, computeQuarterlyTrends } from './analytics.mjs';
import { attachSignaling, broadcastRoomEvent, getRoomParticipantCount, getRoomParticipants } from './signaling.mjs';
import {
  buildAssignmentEmail,
  computeKPIs,
  createNotificationEvent,
  enrichAction,
  generateActionId,
  getSettings,
  getUsersMap,
  loadAllEnrichedActions,
  logAudit,
  todayDateOnly,
  uid,
} from './workflow.mjs';
import { generateWeeklySundayDigest, runDailySweep, startSchedulers } from './scheduler.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

initSchema();
startSchedulers();

const app = express();
const PORT = process.env.PORT || 4000;

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use('/uploads', express.static(UPLOADS_DIR));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safeName}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 250 * 1024 * 1024 } });

// Authenticated user middleware using HMAC-signed HttpOnly session cookie
app.use((req, _res, next) => {
  const cookies = parseCookies(req.headers.cookie || '');
  const cookieUserId = verifySessionToken(cookies[SESSION_COOKIE]);
  let user = null;
  if (cookieUserId) {
    user = db.prepare(`
      SELECT u.id, u.name, u.email, u.title, u.org_role, u.department_id, u.manager_id, u.avatar_color, u.avatar_url,
             d.name AS department_name, d.code AS department_code
      FROM users u
      LEFT JOIN departments d ON d.id = u.department_id
      WHERE u.id = ?
    `).get(cookieUserId);
  }
  req.user = user || null;
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  next();
}

function getTurnIceServers() {
  const s = getSettings();
  const rawUrls = (process.env.TURN_URLS || s.turn_urls || '').trim();
  const username = (process.env.TURN_USERNAME || s.turn_username || '').trim();
  const credential = (process.env.TURN_CREDENTIAL || s.turn_credential || '').trim();

  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  if (rawUrls) {
    const urls = rawUrls
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length > 0) {
      iceServers.push({
        urls,
        ...(username ? { username } : {}),
        ...(credential ? { credential } : {}),
      });
    }
  }
  return iceServers;
}

app.get('/api/rtc/config', requireAuth, (_req, res) => {
  res.json({ iceServers: getTurnIceServers() });
});

function getGoogleClientId() {
  const envId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  if (envId) return envId;
  const s = db.prepare('SELECT google_client_id FROM org_settings WHERE id = 1').get();
  return (s?.google_client_id || '').trim();
}

function getEnrichedActionById(actionId) {
  const all = loadAllEnrichedActions();
  return all.find((a) => a.id === actionId) || null;
}

// ==================== FIRST-RUN SETUP, AUTH & ORG MANAGEMENT ====================
app.post('/api/setup', (req, res) => {
  const existingUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (existingUsers > 0) {
    return res.status(400).json({ error: 'Workspace is already initialized.' });
  }
  const { org_name, workweek = 'SUN_THU', department_name, name, email, password, title, org_role = 'Coordinator' } =
    req.body || {};
  if (!org_name?.trim() || !name?.trim() || !email?.trim()) {
    return res.status(400).json({ error: 'Organization name, your name, and email are required.' });
  }

  db.prepare(`
    INSERT OR REPLACE INTO org_settings (id, org_name, workweek, timezone, holidays_json)
    VALUES (1, ?, ?, 'Asia/Kolkata', '[]')
  `).run(org_name.trim(), workweek === 'MON_FRI' ? 'MON_FRI' : 'SUN_THU');

  const deptId = uid('dept');
  const deptName = department_name?.trim() || 'Management';
  const deptCode = deptName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || 'MAIN';
  db.prepare('INSERT INTO departments (id, name, code, hod_user_id) VALUES (?, ?, ?, NULL)').run(
    deptId,
    deptName,
    deptCode
  );

  const userId = uid('u');
  const validRole = ['Board', 'GM', 'Coordinator', 'HOD', 'Member'].includes(org_role) ? org_role : 'Coordinator';
  const pwdHash = password?.trim() ? hashPassword(password) : '';
  db.prepare(`
    INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '#0E72ED')
  `).run(userId, name.trim(), email.trim().toLowerCase(), pwdHash, title?.trim() || validRole, validRole, deptId);

  db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(userId, deptId);
  setSessionCookie(res, userId);
  res.status(201).json({ user_id: userId });
});

app.post('/api/departments', requireAuth, (req, res) => {
  const { name, code } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Department name is required.' });
  const id = uid('dept');
  const cleanCode = (code?.trim() || name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)).toUpperCase() || uid('D').toUpperCase();
  try {
    db.prepare('INSERT INTO departments (id, name, code, hod_user_id) VALUES (?, ?, ?, NULL)').run(
      id,
      name.trim(),
      cleanCode
    );
    res.status(201).json({ id, name: name.trim(), code: cleanCode });
  } catch (e) {
    res.status(400).json({ error: 'Department code already exists. Choose a unique code.' });
  }
});

app.delete('/api/departments/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/users', requireAuth, (req, res) => {
  const { name, email, password = 'changeme123', title, org_role = 'Member', department_id, manager_id } =
    req.body || {};
  if (!name?.trim() || !email?.trim()) {
    return res.status(400).json({ error: 'Name and email are required.' });
  }
  const palette = ['#0E72ED', '#0d9488', '#7c3aed', '#d97706', '#059669', '#db2777', '#0284c7'];
  const color = palette[Math.floor(Math.random() * palette.length)];
  const id = uid('u');
  const validRole = ['Board', 'GM', 'Coordinator', 'HOD', 'Member'].includes(org_role) ? org_role : 'Member';
  try {
    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      name.trim(),
      email.trim().toLowerCase(),
      hashPassword(password),
      title?.trim() || validRole,
      validRole,
      department_id || null,
      manager_id || null,
      color
    );
    res.status(201).json({ id });
  } catch {
    res.status(400).json({ error: 'A user with this email already exists.' });
  }
});

app.delete('/api/users/:id', requireAuth, (req, res) => {
  const total = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (total <= 1) return res.status(400).json({ error: 'Cannot delete the only user in the workspace.' });
  const assignedCount = db.prepare('SELECT COUNT(*) AS cnt FROM action_points WHERE owner_id = ?').get(req.params.id).cnt;
  if (assignedCount > 0) {
    return res.status(400).json({ error: 'Reassign or delete this user’s action points before removing them.' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/auth/config', (_req, res) => {
  const s = getSettings();
  res.json({
    google_client_id: getGoogleClientId(),
    google_allowed_domain: s.google_allowed_domain || '',
  });
});

app.post('/api/auth/google-config', (req, res) => {
  const { google_client_id = '', google_allowed_domain = '' } = req.body || {};
  const existing = db.prepare('SELECT id FROM org_settings WHERE id = 1').get();
  if (!existing) {
    db.prepare(`
      INSERT INTO org_settings (id, org_name, workweek, timezone, holidays_json, google_client_id, google_allowed_domain)
      VALUES (1, 'MeetGov Workspace', 'SUN_THU', 'Asia/Kolkata', '[]', ?, ?)
    `).run(google_client_id.trim(), google_allowed_domain.trim().toLowerCase());
  } else {
    db.prepare('UPDATE org_settings SET google_client_id = ?, google_allowed_domain = ? WHERE id = 1').run(
      google_client_id.trim(),
      google_allowed_domain.trim().toLowerCase()
    );
  }
  res.json({ google_client_id: getGoogleClientId(), google_allowed_domain: google_allowed_domain.trim().toLowerCase() });
});

// REAL GOOGLE SIGN-IN (Verifies Google Identity Services ID Token via Google tokeninfo)
app.post('/api/auth/google', async (req, res) => {
  const { credential, org_name } = req.body || {};
  const clientId = getGoogleClientId();
  if (!clientId) {
    return res.status(400).json({ error: 'Google Client ID is not configured yet.' });
  }
  if (!credential) {
    return res.status(400).json({ error: 'Missing Google credential token.' });
  }

  try {
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
    );
    const payload = await verifyRes.json();
    if (!verifyRes.ok || payload.error_description || payload.error) {
      return res.status(401).json({ error: 'Invalid or expired Google sign-in token.' });
    }
    if (payload.aud !== clientId) {
      return res.status(401).json({ error: 'Google token audience does not match your configured Client ID.' });
    }
    if (String(payload.email_verified) !== 'true' || !payload.email) {
      return res.status(401).json({ error: 'Google account email must be verified.' });
    }

    const email = String(payload.email).toLowerCase();
    const name = String(payload.name || email.split('@')[0]);
    const picture = payload.picture ? String(payload.picture) : null;
    const settings = getSettings();

    if (settings.google_allowed_domain) {
      const domain = email.split('@')[1] || '';
      if (domain !== settings.google_allowed_domain.toLowerCase()) {
        return res.status(403).json({
          error: `Only @${settings.google_allowed_domain} Google accounts are allowed in this workspace.`,
        });
      }
    }

    let user = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(email);

    if (!user) {
      const totalUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
      // Ensure org_settings + default department exist if first-ever login via Google
      const hasSettings = db.prepare('SELECT id FROM org_settings WHERE id = 1').get();
      if (!hasSettings) {
        db.prepare(`
          INSERT INTO org_settings (id, org_name, workweek, timezone, holidays_json, google_client_id)
          VALUES (1, ?, 'SUN_THU', 'Asia/Kolkata', '[]', ?)
        `).run(org_name?.trim() || `${name.split(' ')[0]}'s Organization`, clientId);
      }
      let defaultDept = db.prepare('SELECT id FROM departments LIMIT 1').get();
      if (!defaultDept) {
        const deptId = uid('dept');
        db.prepare("INSERT INTO departments (id, name, code, hod_user_id) VALUES (?, 'Management', 'MGMT', NULL)").run(deptId);
        defaultDept = { id: deptId };
      }

      const newUserId = uid('u');
      const role = totalUsers === 0 ? 'Coordinator' : 'Member';
      const title = totalUsers === 0 ? 'Workspace Coordinator' : 'Team Member';
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color, avatar_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, '#0E72ED', ?)
      `).run(newUserId, name, email, hashPassword(uid('google')), title, role, defaultDept.id, picture);

      if (totalUsers === 0) {
        db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(newUserId, defaultDept.id);
      }
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(newUserId);
    } else if (picture && user.avatar_url !== picture) {
      db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(picture, user.id);
      user.avatar_url = picture;
    }

    const { password_hash, ...safeUser } = user;
    setSessionCookie(res, safeUser.id);
    res.json({ user: safeUser });
  } catch (err) {
    res.status(502).json({ error: 'Could not reach Google to verify sign-in token. Check internet access.' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email) return res.status(400).json({ error: 'Email is required.' });
  const row = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(email.trim());
  if (!row) {
    return res.status(401).json({ error: 'No account found with that email.' });
  }
  if (row.password_hash && row.password_hash !== hashPassword(password || '')) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  const { password_hash, ...safeUser } = row;
  setSessionCookie(res, safeUser.id);
  res.json({ user: safeUser });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Admin/Coordinator user switch (issues a real signed HttpOnly cookie)
app.post('/api/auth/switch', requireAuth, (req, res) => {
  const { user_id } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id required' });
  const allowed = ['Coordinator', 'GM', 'Board'].includes(req.user.org_role);
  if (!allowed && req.user.id !== user_id) {
    return res.status(403).json({ error: 'Only Coordinator / GM / Board can switch accounts directly. Sign out to log in as another user.' });
  }
  const target = db.prepare('SELECT id, name, email, title, org_role FROM users WHERE id = ?').get(user_id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  setSessionCookie(res, target.id);
  res.json({ user: target });
});

app.get('/api/bootstrap', (req, res) => {
  const usersMap = getUsersMap();
  const users = [...usersMap.values()];
  const settings = getSettings();
  const googleClientId = getGoogleClientId();

  if (users.length === 0) {
    return res.json({
      needsSetup: true,
      needsAuth: false,
      googleClientId,
      settings: { ...settings, google_client_id: googleClientId },
    });
  }
  if (!req.user) {
    return res.json({
      needsSetup: false,
      needsAuth: true,
      googleClientId,
      settings: { ...settings, google_client_id: googleClientId },
    });
  }
  const departments = db.prepare('SELECT * FROM departments ORDER BY name ASC').all();
  const actions = loadAllEnrichedActions();
  const kpis = computeKPIs(actions, settings);

  // Persistent non-dismissible notifications for current user (strictly derived from open owned actions!)
  const myPersistentAlerts = actions
    .filter((a) => a.owner_id === req.user.id && a.is_active)
    .sort((a, b) => a.days_to_due - b.days_to_due);

  // Pending approvals relevant to current user
  const pendingVerifications =
    req.user.org_role === 'Coordinator'
      ? actions.filter((a) => a.status === 'Pending Verification' && a.owner_id !== req.user.id).length
      : 0;
  const pendingExtensions = db
    .prepare("SELECT COUNT(*) AS cnt FROM extension_requests WHERE status = 'Pending' AND approver_id = ?")
    .get(req.user.id).cnt;
  const pendingReassignments =
    req.user.org_role === 'Coordinator'
      ? actions.filter((a) => a.status === 'Assigned' && a.reassignment_request).length
      : 0;

  res.json({
    needsSetup: false,
    needsAuth: false,
    googleClientId,
    currentUser: req.user,
    users,
    departments,
    settings: { ...settings, google_client_id: googleClientId },
    kpis,
    myPersistentAlerts,
    pendingApprovalsCount: pendingVerifications + pendingExtensions + pendingReassignments,
  });
});

// ==================== DASHBOARD & KPIs ====================
app.get('/api/dashboard', requireAuth, (req, res) => {
  const settings = getSettings();
  const { layer, department_id, owner_id, search } = req.query;
  let actions = loadAllEnrichedActions();

  if (layer && layer !== 'all') {
    actions = actions.filter((a) => String(a.source_layer) === String(layer));
  }
  if (department_id && department_id !== 'all') {
    actions = actions.filter((a) => a.owner?.department_id === department_id);
  }
  if (owner_id && owner_id !== 'all') {
    actions = actions.filter((a) => a.owner_id === owner_id);
  }
  if (search) {
    const q = String(search).toLowerCase();
    actions = actions.filter(
      (a) =>
        a.id.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.source_label.toLowerCase().includes(q) ||
        (a.owner?.name || '').toLowerCase().includes(q)
    );
  }

  const kpis = computeKPIs(actions, settings);
  const openItems = actions.filter((a) => a.is_active);

  // View 1: Open items grouped by owner
  const byOwnerMap = new Map();
  for (const a of openItems) {
    const key = a.owner_id;
    if (!byOwnerMap.has(key)) {
      byOwnerMap.set(key, {
        owner: a.owner,
        items: [],
        counts: { Green: 0, Amber: 0, Red: 0, Grey: 0 },
      });
    }
    const bucket = byOwnerMap.get(key);
    bucket.items.push(a);
    if (bucket.counts[a.color_state] !== undefined) bucket.counts[a.color_state] += 1;
  }
  const openByOwner = [...byOwnerMap.values()].sort(
    (a, b) => b.counts.Red - a.counts.Red || b.items.length - a.items.length
  );

  // View 2: Overdue sorted by days overdue descending
  const overdueRanked = openItems
    .filter((a) => a.is_overdue)
    .sort((a, b) => b.days_overdue - a.days_overdue);

  // View 3: Pending bottlenecks
  const pendingAcceptance = openItems
    .filter((a) => a.status === 'Assigned')
    .sort((a, b) => b.unaccepted_working_days - a.unaccepted_working_days);
  const pendingVerification = openItems
    .filter((a) => a.status === 'Pending Verification')
    .sort((a, b) => b.verification_waiting_days - a.verification_waiting_days);

  // View 4: Due in next 14 days
  const dueNext14Days = openItems
    .filter((a) => a.days_to_due >= 0 && a.days_to_due <= 14)
    .sort((a, b) => a.days_to_due - b.days_to_due);

  // View 5: Closed & Archived
  const closedArchive = actions
    .filter((a) => a.status === 'Closed' || a.status === 'Cancelled')
    .sort((a, b) => (b.closed_at || b.cancelled_at || '').localeCompare(a.closed_at || a.cancelled_at || ''));

  res.json({
    kpis,
    views: {
      openByOwner,
      overdueRanked,
      pendingAcceptance,
      pendingVerification,
      dueNext14Days,
      closedArchive,
    },
  });
});

// ==================== 4-LAYER MEETINGS + PRIVACY + ATTENDANCE + ICS + MINUTES ====================
app.get('/api/meetings', requireAuth, (req, res) => {
  const usersMap = getUsersMap();
  const deptsMap = new Map(db.prepare('SELECT * FROM departments').all().map((d) => [d.id, d]));
  const rows = db.prepare('SELECT * FROM meetings ORDER BY scheduled_at DESC').all();
  const actions = loadAllEnrichedActions();
  const notesCountRows = db
    .prepare('SELECT meeting_id, COUNT(*) AS cnt FROM meeting_notes GROUP BY meeting_id')
    .all();
  const notesCountMap = new Map(notesCountRows.map((r) => [r.meeting_id, r.cnt]));
  const recCountRows = db
    .prepare('SELECT meeting_id, COUNT(*) AS cnt FROM meeting_recordings GROUP BY meeting_id')
    .all();
  const recCountMap = new Map(recCountRows.map((r) => [r.meeting_id, r.cnt]));
  const attCountRows = db
    .prepare('SELECT meeting_id, COUNT(DISTINCT user_id) AS cnt FROM meeting_attendance GROUP BY meeting_id')
    .all();
  const attCountMap = new Map(attCountRows.map((r) => [r.meeting_id, r.cnt]));

  const visibleRows = rows.filter((m) => canUserAccessMeeting(req.user, m));

  const enriched = visibleRows.map((m) => {
    const mtgTasks = actions.filter((a) => a.meeting_id === m.id);
    const escalatedCount = actions.filter((a) => a.escalated_to_meeting_id === m.id && a.is_active).length;
    const schedMs = new Date(m.scheduled_at).getTime();
    const pubMs = m.agenda_published_at ? new Date(m.agenda_published_at).getTime() : null;
    const publishedOnTime24h = pubMs !== null && schedMs - pubMs >= 24 * 60 * 60 * 1000;
    const participantIds = getMeetingParticipantIds(m.id);

    return {
      ...m,
      agenda_items: JSON.parse(m.agenda_items_json || '[]'),
      host: usersMap.get(m.host_id) || null,
      coordinator: usersMap.get(m.coordinator_id) || null,
      department: m.department_id ? deptsMap.get(m.department_id) || null : null,
      participant_ids: participantIds,
      notes_count: notesCountMap.get(m.id) || 0,
      recordings_count: recCountMap.get(m.id) || 0,
      attendance_count: attCountMap.get(m.id) || 0,
      tasks_count: mtgTasks.length,
      open_tasks_count: mtgTasks.filter((t) => t.is_active).length,
      closed_tasks_count: mtgTasks.filter((t) => t.status === 'Closed').length,
      escalated_count: escalatedCount,
      published_on_time_24h: publishedOnTime24h,
      live_participants_count: getRoomParticipantCount(m.id),
    };
  });

  res.json({ meetings: enriched });
});

app.get('/api/meetings/:id', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const participantIds = getMeetingParticipantIds(m.id);
  if (!canUserAccessMeeting(req.user, m, participantIds)) {
    return res.status(403).json({ error: 'You do not have access to this private layer meeting.' });
  }

  const usersMap = getUsersMap();
  const dept = m.department_id ? db.prepare('SELECT * FROM departments WHERE id = ?').get(m.department_id) : null;
  const notes = db
    .prepare('SELECT * FROM meeting_notes WHERE meeting_id = ? ORDER BY created_at ASC')
    .all(m.id)
    .map((n) => ({ ...n, author: usersMap.get(n.author_id) || null }));

  const recordings = db
    .prepare('SELECT * FROM meeting_recordings WHERE meeting_id = ? ORDER BY created_at DESC')
    .all(m.id)
    .map((r) => ({
      ...r,
      recorded_by: usersMap.get(r.recorded_by_id) || null,
      ai_suggestions: r.ai_suggestions_json ? JSON.parse(r.ai_suggestions_json) : null,
    }));

  const attendance = db
    .prepare('SELECT * FROM meeting_attendance WHERE meeting_id = ? ORDER BY joined_at ASC')
    .all(m.id)
    .map((a) => ({ ...a, user: usersMap.get(a.user_id) || null }));

  const participants = participantIds.map((uidKey) => usersMap.get(uidKey)).filter(Boolean);

  const allActions = loadAllEnrichedActions();
  const tasks = allActions.filter((a) => a.meeting_id === m.id);
  const escalatedItems = allActions.filter((a) => a.escalated_to_meeting_id === m.id && a.is_active);
  const priorOpenTasks = allActions.filter(
    (a) => a.source_layer === m.layer && a.meeting_id !== m.id && a.is_active
  );
  const recentClosedTasks = allActions
    .filter((a) => a.source_layer === m.layer && a.status === 'Closed')
    .slice(0, 6);

  const schedMs = new Date(m.scheduled_at).getTime();
  const pubMs = m.agenda_published_at ? new Date(m.agenda_published_at).getTime() : null;

  res.json({
    meeting: {
      ...m,
      agenda_items: JSON.parse(m.agenda_items_json || '[]'),
      host: usersMap.get(m.host_id) || null,
      coordinator: usersMap.get(m.coordinator_id) || null,
      department: dept,
      participant_ids: participantIds,
      participants,
      published_on_time_24h: pubMs !== null && schedMs - pubMs >= 24 * 60 * 60 * 1000,
      live_participants_count: getRoomParticipantCount(m.id),
      live_participants: getRoomParticipants(m.id),
    },
    notes,
    recordings,
    attendance,
    tasks,
    escalatedItems,
    priorOpenTasks,
    recentClosedTasks,
  });
});

// 1-CLICK CALENDAR INVITE (.ICS) DOWNLOAD
app.get('/api/meetings/:id/calendar.ics', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  if (!canUserAccessMeeting(req.user, m)) return res.status(403).json({ error: 'Access denied' });
  const origin = `${req.protocol}://${req.get('host')}`;
  const ics = buildIcsCalendar(m, origin);
  const safeFile = m.title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFile}.ics"`);
  res.send(ics);
});

// 1-CLICK PRINTABLE / PDF MEETING MINUTES DOCUMENT
app.get('/api/meetings/:id/minutes', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  if (!canUserAccessMeeting(req.user, m)) return res.status(403).json({ error: 'Access denied' });

  const usersMap = getUsersMap();
  const settings = getSettings();
  const notes = db
    .prepare('SELECT * FROM meeting_notes WHERE meeting_id = ? ORDER BY created_at ASC')
    .all(m.id)
    .map((n) => ({ ...n, author: usersMap.get(n.author_id) || null }));
  const recordings = db
    .prepare('SELECT * FROM meeting_recordings WHERE meeting_id = ? ORDER BY created_at DESC')
    .all(m.id)
    .map((r) => ({
      ...r,
      recorded_by: usersMap.get(r.recorded_by_id) || null,
      ai_suggestions: r.ai_suggestions_json ? JSON.parse(r.ai_suggestions_json) : null,
    }));
  const attendance = db
    .prepare('SELECT * FROM meeting_attendance WHERE meeting_id = ? ORDER BY joined_at ASC')
    .all(m.id)
    .map((a) => ({ ...a, user: usersMap.get(a.user_id) || null }));
  const tasks = loadAllEnrichedActions().filter((a) => a.meeting_id === m.id);

  const html = buildMinutesHtml({
    orgName: settings.org_name,
    meeting: {
      ...m,
      agenda_items: JSON.parse(m.agenda_items_json || '[]'),
      host: usersMap.get(m.host_id) || null,
      coordinator: usersMap.get(m.coordinator_id) || null,
    },
    notes,
    tasks,
    attendance,
    recordings,
  });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.post('/api/meetings', requireAuth, (req, res) => {
  const {
    layer,
    title,
    department_id,
    cadence,
    recurrence = 'None',
    scheduled_at,
    agenda_items,
    host_id,
    coordinator_id,
    participant_ids = [],
    publish_now,
  } = req.body || {};
  if (!layer || !title || !scheduled_at) {
    return res.status(400).json({ error: 'Layer (1-4), title, and scheduled date/time are required.' });
  }
  const id = uid('mtg');
  const now = new Date().toISOString();
  const formattedAgenda = (agenda_items || []).map((item) =>
    typeof item === 'string'
      ? { id: uid('ag'), title: item, durationMin: 15, done: false }
      : { id: item.id || uid('ag'), title: item.title, durationMin: item.durationMin || 15, done: !!item.done }
  );

  const defaultCadence =
    cadence || (Number(layer) === 1 ? 'Weekly' : Number(layer) === 4 ? 'Twice Monthly' : 'Monthly');
  const validRecurrence = ['None', 'Weekly', 'Twice Monthly', 'Monthly'].includes(recurrence) ? recurrence : 'None';

  db.prepare(`
    INSERT INTO meetings (
      id, layer, title, department_id, cadence, recurrence, scheduled_at, status,
      agenda_published_at, agenda_items_json, host_id, coordinator_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Scheduled', ?, ?, ?, ?, ?)
  `).run(
    id,
    Number(layer),
    title.trim(),
    department_id || null,
    defaultCadence,
    validRecurrence,
    scheduled_at,
    publish_now ? now : null,
    JSON.stringify(formattedAgenda),
    host_id || req.user.id,
    coordinator_id || req.user.id,
    now
  );

  if (Array.isArray(participant_ids)) {
    const insPart = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');
    for (const pid of participant_ids) {
      if (pid) insPart.run(id, pid);
    }
  }

  logAudit('meeting', id, req.user.id, 'created_meeting', { layer, title, recurrence: validRecurrence });
  res.status(201).json({ id });
});

app.patch('/api/meetings/:id/participants', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  const { participant_ids = [] } = req.body || {};
  db.prepare('DELETE FROM meeting_participants WHERE meeting_id = ?').run(m.id);
  const ins = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');
  for (const pid of participant_ids) {
    if (pid) ins.run(m.id, pid);
  }
  res.json({ ok: true, participant_ids });
});

app.patch('/api/meetings/:id/agenda', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const { agenda_items, publish } = req.body || {};
  const nextAgenda = agenda_items !== undefined ? JSON.stringify(agenda_items) : m.agenda_items_json;
  const nextPub = publish ? m.agenda_published_at || new Date().toISOString() : m.agenda_published_at;

  db.prepare('UPDATE meetings SET agenda_items_json = ?, agenda_published_at = ? WHERE id = ?').run(
    nextAgenda,
    nextPub,
    m.id
  );
  logAudit('meeting', m.id, req.user.id, publish ? 'published_agenda' : 'updated_agenda', {});
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'agenda' });
  res.json({ ok: true, agenda_published_at: nextPub });
});

app.post('/api/meetings/:id/start', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  const now = new Date().toISOString();
  db.prepare("UPDATE meetings SET status = 'In Progress', started_at = COALESCE(started_at, ?) WHERE id = ?").run(
    now,
    m.id
  );
  logAudit('meeting', m.id, req.user.id, 'started_meeting', {});
  res.json({ ok: true, status: 'In Progress', started_at: now });
});

// HOST / COORDINATOR CREATES MEETING NOTES LIVE
app.post('/api/meetings/:id/notes', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const { note_type = 'Note', content } = req.body || {};
  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'Note content is required.' });
  }
  const canAuthor =
    req.user.id === m.host_id ||
    req.user.id === m.coordinator_id ||
    ['Board', 'GM', 'Coordinator', 'HOD'].includes(req.user.org_role);
  if (!canAuthor) {
    return res.status(403).json({ error: 'Only the Meeting Host, Chairperson, or Coordinator can add official meeting notes.' });
  }

  const id = uid('note');
  const now = new Date().toISOString();
  db.prepare('INSERT INTO meeting_notes (id, meeting_id, author_id, note_type, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    m.id,
    req.user.id,
    ['Note', 'Decision', 'Blocker'].includes(note_type) ? note_type : 'Note',
    content.trim(),
    now
  );

  logAudit('meeting', m.id, req.user.id, 'added_note', { note_type, note_id: id });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'notes' });
  res.status(201).json({ id, meeting_id: m.id, author_id: req.user.id, note_type, content: content.trim(), created_at: now });
});

app.delete('/api/meetings/:id/notes/:noteId', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  db.prepare('DELETE FROM meeting_notes WHERE id = ? AND meeting_id = ?').run(req.params.noteId, m.id);
  logAudit('meeting', m.id, req.user.id, 'deleted_note', { note_id: req.params.noteId });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'notes' });
  res.json({ ok: true });
});

// DELETE MEETING RECORDING (removes DB row + video file from disk)
app.delete('/api/meetings/:id/recordings/:recId', (req, res) => {
  const rec = db
    .prepare('SELECT * FROM meeting_recordings WHERE id = ? AND meeting_id = ?')
    .get(req.params.recId, req.params.id);
  if (!rec) return res.status(404).json({ error: 'Recording not found' });

  db.prepare('DELETE FROM meeting_recordings WHERE id = ?').run(rec.id);
  if (rec.file_path && rec.file_path.startsWith('/uploads/')) {
    const absPath = path.join(UPLOADS_DIR, path.basename(rec.file_path));
    if (fs.existsSync(absPath)) {
      try {
        fs.unlinkSync(absPath);
      } catch {}
    }
  }
  logAudit('meeting', req.params.id, req.user.id, 'deleted_recording', { recording_id: rec.id });
  broadcastRoomEvent(req.params.id, { type: 'meeting-sync', area: 'recordings' });
  res.json({ ok: true });
});

// DELETE MEETING (cleans up recording files, unlinks tasks, deletes meeting + notes + recordings)
app.delete('/api/meetings/:id', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const recs = db.prepare('SELECT file_path FROM meeting_recordings WHERE meeting_id = ?').all(m.id);
  for (const rec of recs) {
    if (rec.file_path && rec.file_path.startsWith('/uploads/')) {
      const absPath = path.join(UPLOADS_DIR, path.basename(rec.file_path));
      if (fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(absPath);
        } catch {}
      }
    }
  }

  db.prepare('UPDATE action_points SET meeting_id = NULL WHERE meeting_id = ?').run(m.id);
  db.prepare('UPDATE action_points SET escalated_to_meeting_id = NULL WHERE escalated_to_meeting_id = ?').run(m.id);
  db.prepare('DELETE FROM meetings WHERE id = ?').run(m.id);
  logAudit('meeting', m.id, req.user.id, 'deleted_meeting', { title: m.title });
  res.json({ ok: true });
});

// HOST / COORDINATOR CREATES TASK DIRECTLY INSIDE MEETING
app.post('/api/meetings/:id/tasks', (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const { description, owner_id, priority = 'Medium', original_due_date, contributor_ids = [] } = req.body || {};
  if (!description?.trim() || !owner_id || !original_due_date) {
    return res.status(400).json({ error: 'Description, single named Owner, and Due Date are required.' });
  }

  const canCreate =
    req.user.id === m.host_id ||
    req.user.id === m.coordinator_id ||
    ['Board', 'GM', 'Coordinator', 'HOD'].includes(req.user.org_role);
  if (!canCreate) {
    return res.status(403).json({ error: 'Only the Meeting Host or Coordinator can assign meeting tasks.' });
  }

  const actionId = generateActionId();
  const now = new Date().toISOString();
  const sourceLabel = `Layer ${m.layer} · ${m.title}`;
  const sourceDate = m.scheduled_at.slice(0, 10);

  db.prepare(`
    INSERT INTO action_points (
      id, parent_action_id, source_type, meeting_id, source_layer, source_label, source_date,
      description, owner_id, coordinator_id, chair_id, priority, assigned_at,
      original_due_date, status, percent_complete, created_at, updated_at
    ) VALUES (?, NULL, 'Meeting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Assigned', 0, ?, ?)
  `).run(
    actionId,
    m.id,
    m.layer,
    sourceLabel,
    sourceDate,
    description.trim(),
    owner_id,
    m.coordinator_id || req.user.id,
    m.host_id,
    priority,
    now,
    original_due_date,
    now,
    now
  );

  for (const cid of contributor_ids) {
    if (cid && cid !== owner_id) {
      db.prepare('INSERT OR IGNORE INTO action_contributors (action_id, user_id) VALUES (?, ?)').run(actionId, cid);
    }
  }

  const usersMap = getUsersMap();
  const owner = usersMap.get(owner_id);
  const email = buildAssignmentEmail(
    { id: actionId, source_label: sourceLabel, source_date: sourceDate, description: description.trim(), priority, original_due_date },
    owner
  );
  createNotificationEvent({
    dedupKey: `assign:${actionId}`,
    eventType: 'Assignment',
    actionId,
    meetingId: m.id,
    recipients: email.recipients,
    channel: 'In-App + Email',
    subject: email.subject,
    body: email.body,
  });

  logAudit('action_point', actionId, req.user.id, 'created_in_meeting', { meeting_id: m.id, owner_id });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'tasks' });
  res.status(201).json({ action: getEnrichedActionById(actionId) });
});

// END MEETING -> Archives summary, keeps Notes + Tasks under meeting, and auto-schedules next recurring meeting!
app.post('/api/meetings/:id/end', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });

  const { summary } = req.body || {};
  const now = new Date().toISOString();
  let nextMeetingId = m.next_meeting_id || null;

  if (!nextMeetingId && m.recurrence && m.recurrence !== 'None') {
    const nextIso = computeNextOccurrenceIso(m.scheduled_at, m.recurrence);
    if (nextIso) {
      nextMeetingId = uid('mtg');
      const oldAgenda = JSON.parse(m.agenda_items_json || '[]');
      const resetAgenda = oldAgenda.map((item) => ({
        id: uid('ag'),
        title: item.title,
        durationMin: item.durationMin || 15,
        done: false,
      }));
      db.prepare(`
        INSERT INTO meetings (
          id, layer, title, department_id, cadence, recurrence, scheduled_at, status,
          agenda_published_at, agenda_items_json, host_id, coordinator_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Scheduled', NULL, ?, ?, ?, ?)
      `).run(
        nextMeetingId,
        m.layer,
        m.title,
        m.department_id,
        m.cadence,
        m.recurrence,
        nextIso,
        JSON.stringify(resetAgenda),
        m.host_id,
        m.coordinator_id,
        now
      );
      // Copy invited participants & carry forward unresolved escalated items
      const oldParts = getMeetingParticipantIds(m.id);
      const insPart = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');
      for (const pid of oldParts) insPart.run(nextMeetingId, pid);
      db.prepare(`
        UPDATE action_points
        SET escalated_to_meeting_id = ?
        WHERE escalated_to_meeting_id = ? AND status NOT IN ('Closed', 'Cancelled')
      `).run(nextMeetingId, m.id);
    }
  }

  db.prepare(`
    UPDATE meetings
    SET status = 'Ended',
        started_at = COALESCE(started_at, ?),
        ended_at = ?,
        summary = COALESCE(?, summary),
        next_meeting_id = COALESCE(?, next_meeting_id)
    WHERE id = ?
  `).run(now, now, summary?.trim() || null, nextMeetingId, m.id);

  logAudit('meeting', m.id, req.user.id, 'ended_meeting', { summary: summary || '', next_meeting_id: nextMeetingId });
  broadcastRoomEvent(m.id, { type: 'meeting-ended', summary: summary?.trim() || null, next_meeting_id: nextMeetingId });
  res.json({ ok: true, status: 'Ended', ended_at: now, next_meeting_id: nextMeetingId });
});

// SAVE MANUAL VIDEO CALL RECORDING UNDER MEETING (with optional live speech transcript)
app.post('/api/meetings/:id/recordings', requireAuth, upload.single('recording'), (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  if (!req.file) return res.status(400).json({ error: 'Recording file is required.' });

  const id = uid('rec');
  const now = new Date().toISOString();
  const durationSec = Math.max(0, Number(req.body.duration_sec || 0));
  const transcript = String(req.body.transcript || '').trim();
  const title = req.body.title?.trim() || `${m.title} — Recording (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
  const filePath = `/uploads/${req.file.filename}`;

  db.prepare(`
    INSERT INTO meeting_recordings (id, meeting_id, recorded_by_id, title, file_path, duration_sec, size_bytes, transcript, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, m.id, req.user.id, title, filePath, durationSec, req.file.size || 0, transcript, now);

  logAudit('meeting', m.id, req.user.id, 'saved_recording', { recording_id: id, duration_sec: durationSec });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'recordings' });
  res.status(201).json({ id, title, file_path: filePath, duration_sec: durationSec, size_bytes: req.file.size || 0, transcript, created_at: now });
});

// AI RECORDING TRANSCRIPTION & SUMMARY -> AUTO-GENERATE NOTES & SUGGESTED TASKS
app.post('/api/meetings/:id/recordings/:recId/analyze', requireAuth, async (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  if (!canUserAccessMeeting(req.user, m)) return res.status(403).json({ error: 'Access denied' });

  const rec = db
    .prepare('SELECT * FROM meeting_recordings WHERE id = ? AND meeting_id = ?')
    .get(req.params.recId, m.id);
  if (!rec) return res.status(404).json({ error: 'Recording not found' });

  const transcript =
    req.body?.transcript !== undefined ? String(req.body.transcript).trim() : String(rec.transcript || '').trim();
  const existingNotes = db.prepare('SELECT * FROM meeting_notes WHERE meeting_id = ?').all(m.id);
  const users = [...getUsersMap().values()];

  const analysis = await analyzeRecordingTranscript({
    meetingTitle: m.title,
    transcript,
    existingNotes,
    users,
  });

  const suggestionsPayload = {
    engine: analysis.engine,
    suggested_notes: analysis.suggested_notes,
    suggested_tasks: analysis.suggested_tasks,
    generated_at: new Date().toISOString(),
  };

  db.prepare(`
    UPDATE meeting_recordings
    SET transcript = ?, ai_summary = ?, ai_suggestions_json = ?
    WHERE id = ?
  `).run(transcript, analysis.summary, JSON.stringify(suggestionsPayload), rec.id);

  logAudit('meeting', m.id, req.user.id, 'ai_analyzed_recording', { recording_id: rec.id, engine: analysis.engine });
  res.json({
    transcript,
    ai_summary: analysis.summary,
    ai_suggestions: suggestionsPayload,
  });
});

// QUARTERLY KPI TRENDS & CSV/EXCEL EXPORTS FOR BOARD REVIEWS
app.get('/api/analytics/trends', requireAuth, (_req, res) => {
  const settings = getSettings();
  const actions = loadAllEnrichedActions();
  const trends = computeQuarterlyTrends(actions, settings, 6);
  res.json(trends);
});

app.get('/api/export/actions.csv', requireAuth, (_req, res) => {
  const actions = loadAllEnrichedActions();
  const csv = buildActionsCsv(actions);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="MeetGov_Actions_${todayDateOnly()}.csv"`);
  res.send(csv);
});

app.get('/api/export/kpis.csv', requireAuth, (_req, res) => {
  const settings = getSettings();
  const actions = loadAllEnrichedActions();
  const kpis = computeKPIs(actions, settings);
  const trends = computeQuarterlyTrends(actions, settings, 6);
  const csv = buildKpisCsv(trends, kpis);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="MeetGov_Board_KPI_Trends_${todayDateOnly()}.csv"`);
  res.send(csv);
});

// ==================== ACTION POINTS CRUD & STRICT STATE MACHINE ====================
app.get('/api/actions', requireAuth, (req, res) => {
  const { status, layer, owner_id, priority, color, search } = req.query;
  let actions = loadAllEnrichedActions();

  if (status && status !== 'all') {
    if (status === 'open') actions = actions.filter((a) => a.is_active);
    else if (status === 'overdue') actions = actions.filter((a) => a.is_overdue);
    else actions = actions.filter((a) => a.status === status);
  }
  if (layer && layer !== 'all') actions = actions.filter((a) => String(a.source_layer) === String(layer));
  if (owner_id && owner_id !== 'all') actions = actions.filter((a) => a.owner_id === owner_id);
  if (priority && priority !== 'all') actions = actions.filter((a) => a.priority === priority);
  if (color && color !== 'all') actions = actions.filter((a) => a.color_state === color);
  if (search) {
    const q = String(search).toLowerCase();
    actions = actions.filter(
      (a) =>
        a.id.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        a.source_label.toLowerCase().includes(q) ||
        (a.owner?.name || '').toLowerCase().includes(q)
    );
  }

  res.json({ actions });
});

app.get('/api/actions/:id', (req, res) => {
  const action = getEnrichedActionById(req.params.id);
  if (!action) return res.status(404).json({ error: 'Action point not found' });
  const usersMap = getUsersMap();
  const audit = db
    .prepare("SELECT * FROM audit_logs WHERE entity_type = 'action_point' AND entity_id = ? ORDER BY created_at DESC")
    .all(action.id)
    .map((r) => ({ ...r, actor: usersMap.get(r.actor_id) || null, details: JSON.parse(r.details_json || '{}') }));
  res.json({ action, audit });
});

// Create standalone action (Committee / Audit / Review / Directive / Meeting)
app.post('/api/actions', requireAuth, (req, res) => {
  const {
    source_type = 'Directive',
    meeting_id = null,
    source_layer = null,
    source_label,
    source_date,
    description,
    owner_id,
    chair_id,
    priority = 'Medium',
    original_due_date,
    contributor_ids = [],
  } = req.body || {};

  if (!description?.trim() || !owner_id || !original_due_date) {
    return res.status(400).json({ error: 'Description, single named Owner, and Due Date are required.' });
  }

  const actionId = generateActionId();
  const now = new Date().toISOString();
  const finalSourceLabel = source_label?.trim() || `${source_type} Action`;
  const finalSourceDate = source_date || todayDateOnly();
  const defaultCoord = db.prepare("SELECT id FROM users WHERE org_role = 'Coordinator' LIMIT 1").get()?.id || req.user.id;
  const coordinatorId = req.user.org_role === 'Coordinator' ? req.user.id : defaultCoord;

  db.prepare(`
    INSERT INTO action_points (
      id, parent_action_id, source_type, meeting_id, source_layer, source_label, source_date,
      description, owner_id, coordinator_id, chair_id, priority, assigned_at,
      original_due_date, status, percent_complete, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Assigned', 0, ?, ?)
  `).run(
    actionId,
    source_type,
    meeting_id || null,
    source_layer ? Number(source_layer) : null,
    finalSourceLabel,
    finalSourceDate,
    description.trim(),
    owner_id,
    coordinatorId,
    chair_id || req.user.id,
    priority,
    now,
    original_due_date,
    now,
    now
  );

  for (const cid of contributor_ids) {
    if (cid && cid !== owner_id) {
      db.prepare('INSERT OR IGNORE INTO action_contributors (action_id, user_id) VALUES (?, ?)').run(actionId, cid);
    }
  }

  const usersMap = getUsersMap();
  const email = buildAssignmentEmail(
    { id: actionId, source_label: finalSourceLabel, source_date: finalSourceDate, description: description.trim(), priority, original_due_date },
    usersMap.get(owner_id)
  );
  createNotificationEvent({
    dedupKey: `assign:${actionId}`,
    eventType: 'Assignment',
    actionId,
    meetingId: meeting_id || null,
    recipients: email.recipients,
    channel: 'In-App + Email',
    subject: email.subject,
    body: email.body,
  });

  logAudit('action_point', actionId, req.user.id, 'created_action', { source_type, owner_id });
  res.status(201).json({ action: getEnrichedActionById(actionId) });
});

// Step 3: Owner accepts item (Assigned -> In Progress)
app.post('/api/actions/:id/accept', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the assigned Action Owner can accept this item.' });
  }
  if (row.status !== 'Assigned') {
    return res.status(400).json({ error: `Cannot accept item in status "${row.status}".` });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE action_points
    SET status = 'In Progress', accepted_at = ?, reassignment_request_json = NULL, updated_at = ?
    WHERE id = ?
  `).run(now, now, row.id);

  logAudit('action_point', row.id, req.user.id, 'accepted', {});
  res.json({ action: getEnrichedActionById(row.id) });
});

// Step 3 alt: Owner requests reassignment or different deadline before accepting
app.post('/api/actions/:id/request-reassignment', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the assigned Action Owner can request reassignment.' });
  }
  const { suggested_owner_id, suggested_due_date, reason } = req.body || {};
  if (!reason?.trim()) return res.status(400).json({ error: 'Please provide a clear reason.' });

  const now = new Date().toISOString();
  const payload = {
    requested_by_id: req.user.id,
    suggested_owner_id: suggested_owner_id || null,
    suggested_due_date: suggested_due_date || null,
    reason: reason.trim(),
    requested_at: now,
  };
  db.prepare('UPDATE action_points SET reassignment_request_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(payload),
    now,
    row.id
  );

  const usersMap = getUsersMap();
  const coord = usersMap.get(row.coordinator_id);
  createNotificationEvent({
    eventType: 'Reminder',
    actionId: row.id,
    recipients: coord ? [coord.email] : [],
    channel: 'Email',
    subject: `Reassignment / deadline adjustment requested — ${row.id}`,
    body: `${req.user.name} requested a reassignment or deadline review for ${row.id}. Reason: ${reason.trim()}`,
  });

  logAudit('action_point', row.id, req.user.id, 'requested_reassignment', payload);
  res.json({ action: getEnrichedActionById(row.id) });
});

// Coordinator/Chair/Exec reassigns owner -> transfers persistent notification automatically!
app.post('/api/actions/:id/reassign', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  const allowed =
    req.user.org_role === 'Coordinator' ||
    req.user.id === row.chair_id ||
    req.user.org_role === 'Board' ||
    req.user.org_role === 'GM';
  if (!allowed) {
    return res.status(403).json({ error: 'Only the Coordinator, Chair, or Executive Management can reassign an owner.' });
  }
  const { new_owner_id, reason } = req.body || {};
  if (!new_owner_id) return res.status(400).json({ error: 'New owner is required.' });

  const now = new Date().toISOString();
  const oldOwnerId = row.owner_id;
  db.prepare(`
    UPDATE action_points
    SET owner_id = ?, status = 'Assigned', accepted_at = NULL, assigned_at = ?, reassignment_request_json = NULL, updated_at = ?
    WHERE id = ?
  `).run(new_owner_id, now, now, row.id);

  const usersMap = getUsersMap();
  const newOwner = usersMap.get(new_owner_id);
  const email = buildAssignmentEmail(row, newOwner);
  createNotificationEvent({
    eventType: 'Assignment',
    actionId: row.id,
    recipients: email.recipients,
    channel: 'In-App + Email',
    subject: `[Reassigned] ${email.subject}`,
    body: `${email.body}\n\nReassignment note: ${reason || 'Reassigned by Coordinator/Leadership.'}`,
  });

  logAudit('action_point', row.id, req.user.id, 'reassigned_owner', { from: oldOwnerId, to: new_owner_id, reason });
  res.json({ action: getEnrichedActionById(row.id) });
});

// Step 4: Append-only immutable progress log
app.post('/api/actions/:id/progress', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.status === 'Closed' || row.status === 'Cancelled') {
    return res.status(400).json({ error: 'Cannot post updates to a Closed or Cancelled action.' });
  }

  const isContrib = !!db
    .prepare('SELECT 1 FROM action_contributors WHERE action_id = ? AND user_id = ?')
    .get(row.id, req.user.id);
  if (row.owner_id !== req.user.id && !isContrib && req.user.org_role !== 'Coordinator') {
    return res.status(403).json({ error: 'Only the Action Owner or Supporting Contributor can post progress updates.' });
  }

  const { percent_complete, what_was_done, next_step, blocker_note } = req.body || {};
  if (!what_was_done?.trim() || !next_step?.trim()) {
    return res.status(400).json({ error: 'Both "What was done" and "Next step" are required.' });
  }

  const pct = row.owner_id === req.user.id && [0, 25, 50, 75, 100].includes(Number(percent_complete))
    ? Number(percent_complete)
    : row.percent_complete;

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uid('log'), row.id, req.user.id, pct, what_was_done.trim(), next_step.trim(), blocker_note?.trim() || null, now);

  if (row.owner_id === req.user.id) {
    const nextStatus = row.status === 'Assigned' ? 'In Progress' : row.status;
    db.prepare(`
      UPDATE action_points
      SET percent_complete = ?, status = ?, accepted_at = COALESCE(accepted_at, ?), updated_at = ?
      WHERE id = ?
    `).run(pct, nextStatus, now, now, row.id);
  }

  logAudit('action_point', row.id, req.user.id, 'posted_progress', { percent_complete: pct });
  res.status(201).json({ action: getEnrichedActionById(row.id) });
});

// Step 5: Flag Blocker (In Progress -> Blocked) & optionally escalate to a higher-layer meeting
app.post('/api/actions/:id/block', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the Action Owner can flag a blocker.' });
  }
  const { blocker_detail, escalate_to_meeting_id } = req.body || {};
  if (!blocker_detail?.trim()) return res.status(400).json({ error: 'Please explain what is blocking progress and what is needed.' });

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE action_points
    SET status = 'Blocked', blocker_detail = ?, escalated_to_meeting_id = COALESCE(?, escalated_to_meeting_id), updated_at = ?
    WHERE id = ?
  `).run(blocker_detail.trim(), escalate_to_meeting_id || null, now, row.id);

  db.prepare(`
    INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uid('log'), row.id, req.user.id, row.percent_complete, 'Flagged action as Blocked.', 'Await Chair / leadership unblocking.', blocker_detail.trim(), now);

  const usersMap = getUsersMap();
  const coord = usersMap.get(row.coordinator_id);
  const chair = row.chair_id ? usersMap.get(row.chair_id) : null;
  createNotificationEvent({
    eventType: 'Escalation',
    actionId: row.id,
    recipients: [coord?.email, chair?.email].filter(Boolean),
    channel: 'Email',
    subject: `Blocker raised on ${row.id} — Chair review needed`,
    body: `${req.user.name} marked ${row.id} ("${row.description}") as Blocked.\nWhat is needed: ${blocker_detail.trim()}`,
  });

  logAudit('action_point', row.id, req.user.id, 'flagged_blocked', { blocker_detail, escalate_to_meeting_id });
  res.json({ action: getEnrichedActionById(row.id) });
});

app.post('/api/actions/:id/unblock', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  const allowed =
    req.user.id === row.owner_id ||
    req.user.id === row.chair_id ||
    req.user.org_role === 'GM' ||
    req.user.org_role === 'Board' ||
    req.user.org_role === 'Coordinator';
  if (!allowed) return res.status(403).json({ error: 'Not authorized to resolve this blocker.' });

  const { resolution_note } = req.body || {};
  const now = new Date().toISOString();
  db.prepare("UPDATE action_points SET status = 'In Progress', blocker_detail = NULL, updated_at = ? WHERE id = ?").run(
    now,
    row.id
  );
  if (resolution_note?.trim()) {
    db.prepare(`
      INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(uid('log'), row.id, req.user.id, row.percent_complete, `Blocker resolved: ${resolution_note.trim()}`, 'Resume execution toward due date.', now);
  }
  logAudit('action_point', row.id, req.user.id, 'resolved_blocker', { resolution_note });
  res.json({ action: getEnrichedActionById(row.id) });
});

// Step 6: Request & Approve Extension (Line Manager only; original_due_date remains immutable!)
app.post('/api/actions/:id/extensions', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the Action Owner can request a deadline extension.' });
  }
  const { requested_due_date, reason } = req.body || {};
  if (!requested_due_date || !reason?.trim()) {
    return res.status(400).json({ error: 'Proposed new due date and reason are required.' });
  }

  const usersMap = getUsersMap();
  const owner = usersMap.get(row.owner_id);
  const approverId = owner?.manager_id || row.chair_id || req.user.id;
  const approver = usersMap.get(approverId);
  const id = uid('ext');
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO extension_requests (id, action_id, requested_by_id, requested_due_date, reason, approver_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?)
  `).run(id, row.id, req.user.id, requested_due_date, reason.trim(), approverId, now);

  createNotificationEvent({
    eventType: 'Extension',
    actionId: row.id,
    recipients: approver ? [approver.email] : [],
    channel: 'Email',
    subject: `Extension approval requested — ${row.id}`,
    body: `${req.user.name} requested a revised due date of ${requested_due_date} (original: ${row.original_due_date}) for ${row.id}.\nReason: ${reason.trim()}`,
  });

  logAudit('action_point', row.id, req.user.id, 'requested_extension', { requested_due_date, reason });
  res.status(201).json({ action: getEnrichedActionById(row.id) });
});

app.post('/api/extensions/:extId/decide', (req, res) => {
  const ext = db.prepare('SELECT * FROM extension_requests WHERE id = ?').get(req.params.extId);
  if (!ext) return res.status(404).json({ error: 'Extension request not found' });
  if (ext.status !== 'Pending') return res.status(400).json({ error: 'Extension request already decided.' });

  const allowed =
    req.user.id === ext.approver_id || req.user.org_role === 'Board' || req.user.org_role === 'GM';
  if (!allowed) {
    return res.status(403).json({ error: "Only the Owner's Line Manager (or Executive Management) can approve or reject extensions." });
  }

  const { decision, decision_note } = req.body || {};
  if (!['Approved', 'Rejected'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be Approved or Rejected.' });
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE extension_requests SET status = ?, decision_note = ?, decided_at = ? WHERE id = ?').run(
    decision,
    decision_note?.trim() || null,
    now,
    ext.id
  );

  if (decision === 'Approved') {
    // Strictly updates revised_due_date while leaving original_due_date untouched!
    db.prepare('UPDATE action_points SET revised_due_date = ?, updated_at = ? WHERE id = ?').run(
      ext.requested_due_date,
      now,
      ext.action_id
    );
  }

  const usersMap = getUsersMap();
  const requester = usersMap.get(ext.requested_by_id);
  createNotificationEvent({
    eventType: 'Extension',
    actionId: ext.action_id,
    recipients: requester ? [requester.email] : [],
    channel: 'Email',
    subject: `Extension ${decision} — ${ext.action_id}`,
    body: `${req.user.name} ${decision.toLowerCase()} your deadline extension request to ${ext.requested_due_date}. ${decision_note ? `Note: ${decision_note}` : ''}`,
  });

  logAudit('action_point', ext.action_id, req.user.id, `extension_${decision.toLowerCase()}`, {
    requested_due_date: ext.requested_due_date,
    decision_note,
  });
  res.json({ action: getEnrichedActionById(ext.action_id) });
});

// Step 7: Upload Completion Evidence (File, Link, or Note) & Submit for Closure
app.post('/api/actions/:id/evidence', upload.single('file'), (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });

  const isContrib = !!db
    .prepare('SELECT 1 FROM action_contributors WHERE action_id = ? AND user_id = ?')
    .get(row.id, req.user.id);
  if (row.owner_id !== req.user.id && !isContrib && req.user.org_role !== 'Coordinator') {
    return res.status(403).json({ error: 'Only the Action Owner or Supporting Contributor can attach evidence.' });
  }

  const now = new Date().toISOString();
  const id = uid('ev');
  if (req.file) {
    const title = req.body.title?.trim() || req.file.originalname;
    const fileUrl = `/uploads/${req.file.filename}`;
    db.prepare(`
      INSERT INTO completion_evidence (id, action_id, uploaded_by_id, evidence_type, title, url_or_path, note, created_at)
      VALUES (?, ?, ?, 'file', ?, ?, ?, ?)
    `).run(id, row.id, req.user.id, title, fileUrl, req.body.note?.trim() || null, now);
  } else {
    const { evidence_type = 'note', title, url_or_path, note } = req.body || {};
    if (!title?.trim()) return res.status(400).json({ error: 'Evidence title is required.' });
    db.prepare(`
      INSERT INTO completion_evidence (id, action_id, uploaded_by_id, evidence_type, title, url_or_path, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, row.id, req.user.id, evidence_type, title.trim(), url_or_path?.trim() || null, note?.trim() || null, now);
  }

  logAudit('action_point', row.id, req.user.id, 'uploaded_evidence', { evidence_id: id });
  res.status(201).json({ action: getEnrichedActionById(row.id) });
});

// DELETE COMPLETION EVIDENCE ITEM
app.delete('/api/actions/:id/evidence/:evId', (req, res) => {
  const ev = db
    .prepare('SELECT * FROM completion_evidence WHERE id = ? AND action_id = ?')
    .get(req.params.evId, req.params.id);
  if (!ev) return res.status(404).json({ error: 'Evidence item not found' });

  db.prepare('DELETE FROM completion_evidence WHERE id = ?').run(ev.id);
  if (ev.url_or_path && ev.url_or_path.startsWith('/uploads/')) {
    const absPath = path.join(UPLOADS_DIR, path.basename(ev.url_or_path));
    if (fs.existsSync(absPath)) {
      try {
        fs.unlinkSync(absPath);
      } catch {}
    }
  }
  logAudit('action_point', req.params.id, req.user.id, 'deleted_evidence', { evidence_id: ev.id });
  res.json({ action: getEnrichedActionById(req.params.id) });
});

// DELETE ACTION POINT / TASK
app.delete('/api/actions/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action point not found' });

  const evs = db.prepare('SELECT url_or_path FROM completion_evidence WHERE action_id = ?').all(row.id);
  for (const ev of evs) {
    if (ev.url_or_path && ev.url_or_path.startsWith('/uploads/')) {
      const absPath = path.join(UPLOADS_DIR, path.basename(ev.url_or_path));
      if (fs.existsSync(absPath)) {
        try {
          fs.unlinkSync(absPath);
        } catch {}
      }
    }
  }

  db.prepare('UPDATE action_points SET parent_action_id = NULL WHERE parent_action_id = ?').run(row.id);
  db.prepare('DELETE FROM action_points WHERE id = ?').run(row.id);
  logAudit('action_point', row.id, req.user.id, 'deleted_action', { description: row.description });
  if (row.meeting_id) {
    broadcastRoomEvent(row.meeting_id, { type: 'meeting-sync', area: 'tasks' });
  }
  res.json({ ok: true });
});

app.post('/api/actions/:id/submit-closure', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the Action Owner can submit an action for closure.' });
  }
  const evCount = db.prepare('SELECT COUNT(*) AS cnt FROM completion_evidence WHERE action_id = ?').get(row.id).cnt;
  if (evCount === 0) {
    return res.status(400).json({ error: 'At least one piece of completion evidence (file, link, or proof note) must be attached before submitting for closure.' });
  }

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE action_points
    SET percent_complete = 100, status = 'Pending Verification', pending_verification_at = ?, updated_at = ?
    WHERE id = ?
  `).run(now, now, row.id);

  db.prepare(`
    INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
    VALUES (?, ?, ?, 100, 'Submitted completion evidence for Coordinator verification.', 'Await verification within 3 working days.', NULL, ?)
  `).run(uid('log'), row.id, req.user.id, now);

  const usersMap = getUsersMap();
  const coord = usersMap.get(row.coordinator_id);
  createNotificationEvent({
    eventType: 'Verification',
    actionId: row.id,
    recipients: coord ? [coord.email] : [],
    channel: 'Email',
    subject: `Completion request awaiting verification — ${row.id}`,
    body: `${req.user.name} marked ${row.id} 100% complete and uploaded completion evidence. Please verify within 3 working days. Owner alert remains open until Closed.`,
  });

  logAudit('action_point', row.id, req.user.id, 'submitted_for_closure', {});
  res.json({ action: getEnrichedActionById(row.id) });
});

// Step 8: Coordinator Verifies & Closes (OR Rejects back to In Progress)
app.post('/api/actions/:id/verify', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.status !== 'Pending Verification') {
    return res.status(400).json({ error: 'Only items in Pending Verification can be verified.' });
  }
  if (req.user.org_role !== 'Coordinator' && req.user.id !== row.coordinator_id) {
    return res.status(403).json({ error: 'Only the Action Point Coordinator can verify evidence and close items.' });
  }
  if (row.owner_id === req.user.id) {
    return res.status(403).json({ error: 'Separation of duties: You cannot verify and close your own action item.' });
  }

  const { decision, comment } = req.body || {};
  const now = new Date().toISOString();
  const usersMap = getUsersMap();
  const owner = usersMap.get(row.owner_id);

  if (decision === 'Accept') {
    db.prepare(`
      UPDATE action_points
      SET status = 'Closed', closed_by_id = ?, closed_at = ?, updated_at = ?
      WHERE id = ?
    `).run(req.user.id, now, now, row.id);

    createNotificationEvent({
      eventType: 'Verification',
      actionId: row.id,
      recipients: owner ? [owner.email] : [],
      channel: 'In-App + Email',
      subject: `Verified & Closed — ${row.id}`,
      body: `Your completion evidence for ${row.id} was verified by ${req.user.name}. Status is now Closed and your persistent notification has been cleared.`,
    });

    logAudit('action_point', row.id, req.user.id, 'verified_and_closed', { comment });
  } else if (decision === 'Reject') {
    if (!comment?.trim()) {
      return res.status(400).json({ error: 'A rejection reason comment is mandatory when returning an item to In Progress.' });
    }
    db.prepare(`
      UPDATE action_points
      SET status = 'In Progress', pending_verification_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, row.id);

    db.prepare(`
      INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(uid('log'), row.id, req.user.id, row.percent_complete, `Verification rejected by Coordinator: ${comment.trim()}`, 'Address Coordinator feedback and resubmit evidence.', now);

    createNotificationEvent({
      eventType: 'Verification',
      actionId: row.id,
      recipients: owner ? [owner.email] : [],
      channel: 'In-App + Email',
      subject: `Evidence rejected (action remains open) — ${row.id}`,
      body: `${req.user.name} returned ${row.id} to In Progress.\nReason: ${comment.trim()}\nYour persistent alert remains open until verified.`,
    });

    logAudit('action_point', row.id, req.user.id, 'rejected_evidence', { comment: comment.trim() });
  } else {
    return res.status(400).json({ error: 'Decision must be Accept or Reject.' });
  }

  res.json({ action: getEnrichedActionById(row.id) });
});

// Chair approves Cancellation (clears persistent alert!)
app.post('/api/actions/:id/cancel', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });

  const allowed =
    req.user.id === row.chair_id || req.user.org_role === 'Board' || req.user.org_role === 'GM';
  if (!allowed) {
    return res.status(403).json({ error: 'Only the Meeting Chair / Executive Sponsor can approve Cancelled status.' });
  }
  const { cancel_reason } = req.body || {};
  if (!cancel_reason?.trim()) return res.status(400).json({ error: 'A formal cancellation reason is required.' });

  const now = new Date().toISOString();
  db.prepare(`
    UPDATE action_points
    SET status = 'Cancelled', cancel_reason = ?, cancelled_by_id = ?, cancelled_at = ?, updated_at = ?
    WHERE id = ?
  `).run(cancel_reason.trim(), req.user.id, now, now, row.id);

  logAudit('action_point', row.id, req.user.id, 'cancelled', { cancel_reason: cancel_reason.trim() });
  res.json({ action: getEnrichedActionById(row.id) });
});

// Reopen Closed item (re-triggers persistent notification!)
app.post('/api/actions/:id/reopen', (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.status !== 'Closed') return res.status(400).json({ error: 'Only Closed items can be reopened.' });

  const allowed =
    req.user.org_role === 'Coordinator' || req.user.id === row.chair_id || req.user.org_role === 'GM' || req.user.org_role === 'Board';
  if (!allowed) return res.status(403).json({ error: 'Only Coordinator or Chair can reopen a closed action.' });

  const { reason } = req.body || {};
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE action_points
    SET status = 'In Progress', closed_by_id = NULL, closed_at = NULL, pending_verification_at = NULL, updated_at = ?
    WHERE id = ?
  `).run(now, row.id);

  db.prepare(`
    INSERT INTO progress_logs (id, action_id, author_id, percent_complete, what_was_done, next_step, blocker_note, created_at)
    VALUES (?, ?, ?, 75, ?, 'Resolve reopened requirement and resubmit evidence.', NULL, ?)
  `).run(uid('log'), row.id, req.user.id, `Item reopened by ${req.user.name}: ${reason || 'Follow-up required.'}`, now);

  const usersMap = getUsersMap();
  const owner = usersMap.get(row.owner_id);
  createNotificationEvent({
    eventType: 'Assignment',
    actionId: row.id,
    recipients: owner ? [owner.email] : [],
    channel: 'In-App + Email',
    subject: `Action Reopened — ${row.id}`,
    body: `${row.id} was reopened by ${req.user.name}. A fresh persistent notification is now active in your open actions list. Reason: ${reason || 'Follow-up required.'}`,
  });

  logAudit('action_point', row.id, req.user.id, 'reopened', { reason });
  res.json({ action: getEnrichedActionById(row.id) });
});

// Split shared action into single-owner sub-actions!
app.post('/api/actions/:id/split', (req, res) => {
  const parent = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!parent) return res.status(404).json({ error: 'Parent action not found' });

  const { sub_actions = [] } = req.body || {};
  if (!Array.isArray(sub_actions) || sub_actions.length < 1) {
    return res.status(400).json({ error: 'Provide at least one sub-action with a description, single owner, and due date.' });
  }

  const now = new Date().toISOString();
  const usersMap = getUsersMap();
  const createdIds = [];

  for (const sub of sub_actions) {
    if (!sub.description?.trim() || !sub.owner_id) continue;
    const subId = generateActionId();
    const due = sub.original_due_date || parent.original_due_date;
    const prio = sub.priority || parent.priority;
    db.prepare(`
      INSERT INTO action_points (
        id, parent_action_id, source_type, meeting_id, source_layer, source_label, source_date,
        description, owner_id, coordinator_id, chair_id, priority, assigned_at,
        original_due_date, status, percent_complete, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Assigned', 0, ?, ?)
    `).run(
      subId,
      parent.id,
      parent.source_type,
      parent.meeting_id,
      parent.source_layer,
      parent.source_label,
      parent.source_date,
      sub.description.trim(),
      sub.owner_id,
      parent.coordinator_id,
      parent.chair_id,
      prio,
      now,
      due,
      now,
      now
    );

    const email = buildAssignmentEmail(
      { id: subId, source_label: parent.source_label, source_date: parent.source_date, description: sub.description.trim(), priority: prio, original_due_date: due },
      usersMap.get(sub.owner_id)
    );
    createNotificationEvent({
      dedupKey: `assign:${subId}`,
      eventType: 'Assignment',
      actionId: subId,
      meetingId: parent.meeting_id,
      recipients: email.recipients,
      channel: 'In-App + Email',
      subject: email.subject,
      body: email.body,
    });
    createdIds.push(subId);
  }

  logAudit('action_point', parent.id, req.user.id, 'split_sub_actions', { createdIds });
  res.status(201).json({ parent: getEnrichedActionById(parent.id), createdIds });
});

// ==================== APPROVALS, NOTIFICATIONS & AUTOMATION ====================
app.get('/api/approvals', requireAuth, (req, res) => {
  const actions = loadAllEnrichedActions();
  const usersMap = getUsersMap();

  const verifications = actions.filter((a) => a.status === 'Pending Verification');
  const reassignments = actions.filter((a) => a.status === 'Assigned' && a.reassignment_request);
  const blockedItems = actions.filter((a) => a.status === 'Blocked');
  const escalatedL2L3 = actions.filter((a) => a.is_overdue && a.escalation_level >= 2);
  const extensions = db
    .prepare("SELECT * FROM extension_requests WHERE status = 'Pending' ORDER BY created_at DESC")
    .all()
    .map((ex) => ({
      ...ex,
      requested_by: usersMap.get(ex.requested_by_id) || null,
      approver: usersMap.get(ex.approver_id) || null,
      action: actions.find((a) => a.id === ex.action_id) || null,
    }));

  res.json({ verifications, extensions, reassignments, blockedItems, escalatedL2L3 });
});

app.get('/api/notifications', requireAuth, (req, res) => {
  const events = db
    .prepare('SELECT * FROM notification_events ORDER BY created_at DESC LIMIT 100')
    .all()
    .map((e) => ({ ...e, recipients: JSON.parse(e.recipients_json || '[]') }));
  res.json({ events });
});

app.post('/api/automation/run-daily-sweep', (_req, res) => {
  const result = runDailySweep();
  res.json(result);
});

app.post('/api/automation/weekly-digest', (_req, res) => {
  const result = generateWeeklySundayDigest();
  res.json(result);
});

// ==================== SETTINGS ====================
app.patch('/api/settings', requireAuth, (req, res) => {
  const s = getSettings();
  const {
    org_name,
    workweek,
    timezone,
    holidays,
    google_client_id,
    google_allowed_domain,
    turn_urls,
    turn_username,
    turn_credential,
    gemini_api_key,
    kpi_on_time_target,
    kpi_overdue_target,
    kpi_avg_days_overdue_target,
    kpi_update_compliance_target,
    kpi_verification_days_target,
  } = req.body || {};

  db.prepare(`
    UPDATE org_settings
    SET org_name = ?,
        workweek = ?,
        timezone = ?,
        holidays_json = ?,
        google_client_id = ?,
        google_allowed_domain = ?,
        turn_urls = ?,
        turn_username = ?,
        turn_credential = ?,
        gemini_api_key = ?,
        kpi_on_time_target = ?,
        kpi_overdue_target = ?,
        kpi_avg_days_overdue_target = ?,
        kpi_update_compliance_target = ?,
        kpi_verification_days_target = ?
    WHERE id = 1
  `).run(
    org_name || s.org_name,
    workweek === 'MON_FRI' ? 'MON_FRI' : 'SUN_THU',
    timezone || s.timezone,
    JSON.stringify(Array.isArray(holidays) ? holidays : s.holidays),
    google_client_id !== undefined ? String(google_client_id).trim() : s.google_client_id || '',
    google_allowed_domain !== undefined ? String(google_allowed_domain).trim().toLowerCase() : s.google_allowed_domain || '',
    turn_urls !== undefined ? String(turn_urls).trim() : s.turn_urls || '',
    turn_username !== undefined ? String(turn_username).trim() : s.turn_username || '',
    turn_credential !== undefined ? String(turn_credential).trim() : s.turn_credential || '',
    gemini_api_key !== undefined ? String(gemini_api_key).trim() : s.gemini_api_key || '',
    Number(kpi_on_time_target ?? s.kpi_on_time_target),
    Number(kpi_overdue_target ?? s.kpi_overdue_target),
    Number(kpi_avg_days_overdue_target ?? s.kpi_avg_days_overdue_target),
    Number(kpi_update_compliance_target ?? s.kpi_update_compliance_target),
    Number(kpi_verification_days_target ?? s.kpi_verification_days_target)
  );

  res.json({ settings: getSettings() });
});

// Serve built frontend in production if dist/ exists
const DIST_DIR = path.join(__dirname, '..', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const httpServer = http.createServer(app);
attachSignaling(httpServer);

httpServer.listen(PORT, () => {
  console.log(`MeetGov API & WebRTC Signaling running on http://localhost:${PORT}`);
});
