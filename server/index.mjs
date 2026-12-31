import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { db, hashPassword, initSchema, UPLOADS_DIR, verifyPassword } from './db.mjs';
import {
  clearSessionCookie,
  parseCookies,
  SESSION_COOKIE,
  setSessionCookie,
  signCustomToken,
  verifyCustomToken,
  verifySessionToken,
} from './auth.mjs';
import {
  buildOtpAuthUri,
  consumeBackupCode,
  generateBackupCodes,
  generateTotpSecret,
  verifyTotpCode,
} from './totp.mjs';
import { isEmailDeliveryEnabled, sendEmail } from './mailer.mjs';
import { createDatabaseBackup, listDatabaseBackups } from './backup.mjs';
import {
  buildIcsCalendar,
  buildMinutesHtml,
  canUserAccessAction,
  canUserAccessMeeting,
  computeNextOccurrenceIso,
  getMeetingParticipantIds,
  getVisibleDepartmentsFor,
  getVisibleUsersFor,
  isAnyDepartmentHead,
  isDepartmentHeadOf,
  isExecutiveRole,
  isSuperAdmin,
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
import { sendMeetingWhatsAppInvites, resolveMeetingRecipients } from './whatsapp.mjs';
import { seedDatabase } from './seed.mjs';
import { compressRecordingFile } from './compress.mjs';
import { beginSsoRedirect, getSsoProviderConfig, handleSsoCallback } from './sso.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

initSchema();
if (process.env.AUTO_SEED !== 'false') {
  const seedRes = seedDatabase({ onlyIfEmpty: true });
  if (!seedRes.skipped) {
    console.log('Auto-seeded fresh database:', seedRes.totals);
  }
}
startSchedulers();

const app = express();
const PORT = process.env.PORT || 4000;
const IS_PROD = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (preserving camera, mic, and screen share for WebRTC calls)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://accounts.google.com",
      "style-src 'self' 'unsafe-inline' https://accounts.google.com https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://*.googleusercontent.com",
      "media-src 'self' blob:",
      "connect-src 'self' ws: wss: https://accounts.google.com https://oauth2.googleapis.com",
      "frame-src 'self' https://accounts.google.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
  if (IS_PROD) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Strict CORS allowlist (same-origin by default + local dev + optional ALLOWED_ORIGINS env var)
const extraAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const allowedOrigins = new Set([
  'http://localhost:4000',
  'http://127.0.0.1:4000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  ...extraAllowedOrigins,
]);
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.has(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
  })
);

// Built-in gzip compression for text/JSON/JS/CSS responses >= 1 KB (zero extra dependencies)
const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|xml|svg\+xml))/i;
app.use((req, res, next) => {
  const accept = String(req.headers['accept-encoding'] || '');
  if (!accept.includes('gzip') || req.method === 'HEAD') return next();
  const origSend = res.send.bind(res);
  res.send = (body) => {
    const contentType = String(res.getHeader('Content-Type') || '');
    const alreadyEncoded = res.getHeader('Content-Encoding');
    if (alreadyEncoded || body === undefined || body === null) return origSend(body);
    const isStringOrBuf = typeof body === 'string' || Buffer.isBuffer(body);
    if (!isStringOrBuf) return origSend(body);
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    if (buf.length < 1024 || !COMPRESSIBLE_RE.test(contentType)) return origSend(body);
    const gz = zlib.gzipSync(buf, { level: 6 });
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.removeHeader('Content-Length');
    return origSend(gz);
  };
  next();
});

// Lightweight in-memory sliding-window rate limiter (auth brute-force + API flood protection)
const rateBuckets = new Map();
function makeRateLimiter({ windowMs, max, keyPrefix, message }) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: message || 'Too many requests. Please slow down and try again.' });
    }
    return next();
  };
}
const authRateLimit = makeRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  keyPrefix: 'auth',
  message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
});
const apiRateLimit = makeRateLimiter({
  windowMs: 60 * 1000,
  max: 300,
  keyPrefix: 'api',
});
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets.entries()) {
    if (now > v.resetAt) rateBuckets.delete(k);
  }
}, 5 * 60 * 1000).unref();

app.use('/api', apiRateLimit);
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

const BLOCKED_UPLOAD_EXTS = new Set([
  '.html', '.htm', '.xhtml', '.svg', '.js', '.mjs', '.cjs', '.php', '.exe', '.bat', '.cmd', '.ps1', '.sh', '.msi', '.vbs', '.scr',
]);
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
    cb(null, `${Date.now()}-${safeName}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 250 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (BLOCKED_UPLOAD_EXTS.has(ext)) {
      return cb(new Error(`File type "${ext}" is blocked for security reasons.`));
    }
    cb(null, true);
  },
});

// Authenticated user middleware using HMAC-signed HttpOnly session cookie
app.use((req, _res, next) => {
  const cookies = parseCookies(req.headers.cookie || '');
  const cookieUserId = verifySessionToken(cookies[SESSION_COOKIE]);
  let user = null;
  if (cookieUserId) {
    user = db.prepare(`
      SELECT u.id, u.name, u.email, u.title, u.org_role, u.department_id, u.manager_id, u.avatar_color, u.avatar_url, u.phone, u.totp_enabled,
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

function requireSuperAdmin(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (!isSuperAdmin(req.user)) {
    return res.status(403).json({ error: 'Only the GM (Superadmin) can manage departments, users, or workspace settings.' });
  }
  next();
}

function requireExecutive(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  if (!isExecutiveRole(req.user)) {
    return res.status(403).json({ error: 'Only Management / Coordinators can perform this action.' });
  }
  next();
}

function requireMeetingAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  const participantIds = getMeetingParticipantIds(m.id);
  if (!canUserAccessMeeting(req.user, m, participantIds)) {
    return res.status(403).json({ error: 'You do not have access to this department’s meeting.' });
  }
  req.meeting = m;
  req.meetingParticipantIds = participantIds;
  next();
}

function requireActionAccess(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const action = getEnrichedActionById(req.params.id);
  if (!action) return res.status(404).json({ error: 'Action point not found' });
  if (!canUserAccessAction(req.user, action)) {
    return res.status(403).json({ error: 'This task is private to the assigned employee and their department head.' });
  }
  req.actionItem = action;
  next();
}

function canAssignToOwner(user, ownerId) {
  if (!user || !ownerId) return false;
  if (isExecutiveRole(user)) return true;
  if (ownerId === user.id) return true;
  const owner = db.prepare('SELECT id, department_id FROM users WHERE id = ?').get(ownerId);
  if (!owner || !owner.department_id) return false;
  return isDepartmentHeadOf(user, owner.department_id);
}

// Authenticated & department-isolated file serving for recordings & evidence
app.get('/uploads/:filename', requireAuth, (req, res) => {
  const filename = path.basename(req.params.filename);
  const absPath = path.join(UPLOADS_DIR, filename);
  if (!fs.existsSync(absPath)) {
    return res.status(404).json({ error: 'File not found' });
  }
  const relPath = `/uploads/${filename}`;
  const rec = db.prepare('SELECT meeting_id FROM meeting_recordings WHERE file_path = ?').get(relPath);
  if (rec) {
    const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(rec.meeting_id);
    if (!m || !canUserAccessMeeting(req.user, m)) {
      return res.status(403).json({ error: 'You do not have access to this recording.' });
    }
    return res.sendFile(absPath);
  }
  const ev = db.prepare('SELECT action_id FROM completion_evidence WHERE url_or_path = ?').get(relPath);
  if (ev) {
    const action = getEnrichedActionById(ev.action_id);
    if (!action || !canUserAccessAction(req.user, action)) {
      return res.status(403).json({ error: 'You do not have access to this evidence file.' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
    return res.sendFile(absPath);
  }
  if (!isExecutiveRole(req.user)) {
    return res.status(403).json({ error: 'Access denied' });
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(absPath);
});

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
  const { org_name, workweek = 'SUN_THU', department_name, name, email, password, title, org_role = 'GM' } =
    req.body || {};
  if (!org_name?.trim() || !name?.trim() || !email?.trim()) {
    return res.status(400).json({ error: 'Organization name, your name, and email are required.' });
  }
  if (IS_PROD && (!password || String(password).trim().length < 6)) {
    return res.status(400).json({ error: 'Please set a password (at least 6 characters).' });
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

app.post('/api/departments', requireSuperAdmin, (req, res) => {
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

app.patch('/api/departments/:id', requireSuperAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Department not found.' });
  const { name, code, hod_user_id } = req.body || {};
  const nextName = name !== undefined ? name.trim() : existing.name;
  const nextCode =
    code !== undefined
      ? (code.trim() || nextName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6)).toUpperCase()
      : existing.code;
  const nextHod = hod_user_id !== undefined ? hod_user_id || null : existing.hod_user_id;

  if (!nextName) return res.status(400).json({ error: 'Department name is required.' });
  if (nextHod) {
    const hodUser = db.prepare('SELECT id FROM users WHERE id = ?').get(nextHod);
    if (!hodUser) return res.status(400).json({ error: 'Selected department head not found.' });
  }

  try {
    db.prepare('UPDATE departments SET name = ?, code = ?, hod_user_id = ? WHERE id = ?').run(
      nextName,
      nextCode,
      nextHod,
      req.params.id
    );
    res.json({ id: req.params.id, name: nextName, code: nextCode, hod_user_id: nextHod });
  } catch {
    res.status(400).json({ error: 'Department code already exists. Choose a unique code.' });
  }
});

app.delete('/api/departments/:id', requireSuperAdmin, (req, res) => {
  db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/users', requireSuperAdmin, (req, res) => {
  const { name, email, password = 'changeme123', title, org_role = 'Member', department_id, manager_id, phone = '' } =
    req.body || {};
  if (!name?.trim() || !email?.trim()) {
    return res.status(400).json({ error: 'Name and email are required.' });
  }
  const palette = ['#0E72ED', '#0d9488', '#7c3aed', '#d97706', '#059669', '#db2777', '#0284c7'];
  const color = palette[Math.floor(Math.random() * palette.length)];
  const id = uid('u');
  const validRole = ['Board', 'GM', 'Coordinator', 'HOD', 'Member'].includes(org_role) ? org_role : 'Member';
  const deptId = department_id || null;
  try {
    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color, phone)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      name.trim(),
      email.trim().toLowerCase(),
      hashPassword(password),
      title?.trim() || validRole,
      validRole,
      deptId,
      manager_id || null,
      color,
      String(phone || '').trim()
    );
    if (validRole === 'HOD' && deptId) {
      db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(id, deptId);
    }
    res.status(201).json({ id });
  } catch {
    res.status(400).json({ error: 'A user with this email already exists.' });
  }
});

app.patch('/api/users/:id', requireSuperAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'User not found.' });
  const { name, email, title, org_role, department_id, manager_id, password, phone } = req.body || {};
  const nextName = name !== undefined ? name.trim() : existing.name;
  const nextEmail = email !== undefined ? email.trim().toLowerCase() : existing.email;
  if (!nextName || !nextEmail) {
    return res.status(400).json({ error: 'Name and email are required.' });
  }
  const nextRole =
    org_role !== undefined && ['Board', 'GM', 'Coordinator', 'HOD', 'Member'].includes(org_role)
      ? org_role
      : existing.org_role;
  const nextTitle = title !== undefined ? title.trim() || nextRole : existing.title;
  const nextDept = department_id !== undefined ? department_id || null : existing.department_id;
  const nextManager = manager_id !== undefined ? (manager_id === existing.id ? null : manager_id || null) : existing.manager_id;
  const nextPhone = phone !== undefined ? String(phone || '').trim() : existing.phone || '';

  try {
    if (password && password.trim()) {
      db.prepare(`
        UPDATE users
        SET name = ?, email = ?, title = ?, org_role = ?, department_id = ?, manager_id = ?, phone = ?, password_hash = ?
        WHERE id = ?
      `).run(nextName, nextEmail, nextTitle, nextRole, nextDept, nextManager, nextPhone, hashPassword(password.trim()), existing.id);
    } else {
      db.prepare(`
        UPDATE users
        SET name = ?, email = ?, title = ?, org_role = ?, department_id = ?, manager_id = ?, phone = ?
        WHERE id = ?
      `).run(nextName, nextEmail, nextTitle, nextRole, nextDept, nextManager, nextPhone, existing.id);
    }

    // Keep department head links consistent
    if (existing.department_id && (existing.department_id !== nextDept || nextRole !== 'HOD')) {
      db.prepare('UPDATE departments SET hod_user_id = NULL WHERE id = ? AND hod_user_id = ?').run(
        existing.department_id,
        existing.id
      );
    }
    if (nextRole === 'HOD' && nextDept) {
      db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(existing.id, nextDept);
    }
    res.json({ id: existing.id });
  } catch {
    res.status(400).json({ error: 'A user with this email already exists.' });
  }
});

app.delete('/api/users/:id', requireSuperAdmin, (req, res) => {
  const targetId = req.params.id;
  if (targetId === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own GM (Superadmin) account.' });
  }
  const target = db.prepare('SELECT id, name, org_role FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  const total = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (total <= 1) return res.status(400).json({ error: 'Cannot delete the only user in the workspace.' });

  // Safely reassign any required ownership/author references to the GM performing the removal
  const reassignTo = req.user.id;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE departments SET hod_user_id = NULL WHERE hod_user_id = ?').run(targetId);
    db.prepare('UPDATE users SET manager_id = NULL WHERE manager_id = ?').run(targetId);
    db.prepare('UPDATE meetings SET host_id = ? WHERE host_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE meetings SET coordinator_id = ? WHERE coordinator_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE meeting_notes SET author_id = ? WHERE author_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE meeting_recordings SET recorded_by_id = ? WHERE recorded_by_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE action_points SET owner_id = ? WHERE owner_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE action_points SET coordinator_id = ? WHERE coordinator_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE action_points SET chair_id = NULL WHERE chair_id = ?').run(targetId);
    db.prepare('UPDATE action_points SET closed_by_id = NULL WHERE closed_by_id = ?').run(targetId);
    db.prepare('UPDATE action_points SET cancelled_by_id = NULL WHERE cancelled_by_id = ?').run(targetId);
    db.prepare('UPDATE progress_logs SET author_id = ? WHERE author_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE completion_evidence SET uploaded_by_id = ? WHERE uploaded_by_id = ?').run(reassignTo, targetId);
    db.prepare('UPDATE extension_requests SET approver_id = ? WHERE approver_id = ?').run(reassignTo, targetId);
    db.prepare('DELETE FROM extension_requests WHERE requested_by_id = ?').run(targetId);
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: err?.message || 'Failed to remove user.' });
  }
  logAudit('user', targetId, req.user.id, 'deleted_user', { name: target.name, role: target.org_role, reassigned_to: reassignTo });
  res.json({ ok: true });
});

app.get('/api/auth/config', (_req, res) => {
  const s = getSettings();
  const msCfg = getSsoProviderConfig('microsoft');
  const oidcCfg = getSsoProviderConfig('oidc');
  const departments = db
    .prepare("SELECT id, name FROM departments WHERE code != 'MANAGE' ORDER BY name ASC")
    .all();
  res.json({
    google_client_id: getGoogleClientId(),
    google_allowed_domain: s.google_allowed_domain || '',
    microsoft_enabled: Boolean(msCfg?.enabled),
    oidc_enabled: Boolean(oidcCfg?.enabled),
    oidc_label: oidcCfg?.label || 'Company SSO',
    departments,
  });
});

// Enterprise SSO (Microsoft 365 / Entra ID + Generic OIDC Authorization Code + PKCE)
app.get('/api/auth/sso/:provider/start', authRateLimit, (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!['microsoft', 'oidc'].includes(provider)) {
    return res.status(404).json({ error: 'Unknown SSO provider.' });
  }
  return beginSsoRedirect(req, res, provider);
});

app.get('/api/auth/sso/:provider/callback', authRateLimit, (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!['microsoft', 'oidc'].includes(provider)) {
    return res.status(404).json({ error: 'Unknown SSO provider.' });
  }
  return handleSsoCallback(req, res, provider, setSessionCookie);
});

app.post('/api/auth/google-config', (req, res) => {
  const userCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
  if (userCount > 0) {
    if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
    if (!isSuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Only the GM (Superadmin) can update Google OAuth settings.' });
    }
  }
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
app.post('/api/auth/google', authRateLimit, async (req, res) => {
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
      const role = totalUsers === 0 ? 'GM' : 'Member';
      const title = totalUsers === 0 ? 'General Manager (Superadmin)' : 'Team Member';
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

app.post('/api/auth/login', authRateLimit, (req, res) => {
  const { email, password } = req.body || {};
  if (!email) return res.status(400).json({ error: 'Email is required.' });
  const row = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(email.trim());
  if (!row) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  if (!row.password_hash) {
    if (IS_PROD) {
      return res.status(401).json({ error: 'This account has no password set. Sign in with Google or set a password first.' });
    }
  } else {
    const check = verifyPassword(password || '', row.password_hash);
    if (!check.valid) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }
    if (check.needsRehash) {
      try {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password || ''), row.id);
      } catch {}
    }
  }
  const { password_hash, totp_secret, totp_pending_secret, totp_backup_codes_json, ...safeUser } = row;
  if (Number(row.totp_enabled) === 1 && row.totp_secret) {
    const challengeToken = signCustomToken({ purpose: '2fa', uid: row.id }, 5 * 60 * 1000);
    return res.json({ requires2FA: true, challengeToken, email: row.email });
  }
  setSessionCookie(res, safeUser.id);
  res.json({ user: safeUser });
});

// Verify 2FA TOTP code or backup recovery code during sign-in
app.post('/api/auth/2fa/verify', authRateLimit, (req, res) => {
  const { challengeToken, code } = req.body || {};
  const parsed = verifyCustomToken(challengeToken);
  if (!parsed || parsed.purpose !== '2fa' || !parsed.uid) {
    return res.status(401).json({ error: '2FA challenge expired. Please sign in again.' });
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(parsed.uid);
  if (!row || !row.totp_secret) {
    return res.status(401).json({ error: '2FA is not active for this account.' });
  }
  const totpOk = verifyTotpCode(row.totp_secret, code);
  let backupUsed = false;
  if (!totpOk) {
    const backup = consumeBackupCode(code, row.totp_backup_codes_json);
    if (!backup.valid) {
      return res.status(401).json({ error: 'Invalid 6-digit authenticator or backup code.' });
    }
    backupUsed = true;
    db.prepare('UPDATE users SET totp_backup_codes_json = ? WHERE id = ?').run(backup.remainingJson, row.id);
  }
  logAudit('user', row.id, row.id, 'login_2fa_verified', { backup_used: backupUsed });
  const { password_hash, totp_secret, totp_pending_secret, totp_backup_codes_json, ...safeUser } = row;
  setSessionCookie(res, safeUser.id);
  res.json({ user: safeUser, backup_used: backupUsed });
});

// Authenticated 2FA setup / enable / disable
app.post('/api/auth/2fa/setup', requireAuth, (req, res) => {
  const settings = getSettings();
  const secret = generateTotpSecret();
  const backup = generateBackupCodes(8);
  db.prepare('UPDATE users SET totp_pending_secret = ?, totp_backup_codes_json = ? WHERE id = ?').run(
    secret,
    JSON.stringify(backup.hashed),
    req.user.id
  );
  const otpauthUri = buildOtpAuthUri({
    secret,
    email: req.user.email,
    issuer: settings.org_name || 'MeetGov',
  });
  res.json({ secret, otpauthUri, backupCodes: backup.plain });
});

app.post('/api/auth/2fa/enable', requireAuth, (req, res) => {
  const { code } = req.body || {};
  const row = db.prepare('SELECT totp_pending_secret FROM users WHERE id = ?').get(req.user.id);
  if (!row?.totp_pending_secret) {
    return res.status(400).json({ error: 'Start 2FA setup first before verifying a code.' });
  }
  if (!verifyTotpCode(row.totp_pending_secret, code)) {
    return res.status(400).json({ error: 'Invalid 6-digit code. Check your authenticator app time and try again.' });
  }
  db.prepare('UPDATE users SET totp_secret = ?, totp_pending_secret = ?, totp_enabled = 1 WHERE id = ?').run(
    row.totp_pending_secret,
    '',
    req.user.id
  );
  logAudit('user', req.user.id, req.user.id, 'enabled_2fa', {});
  res.json({ ok: true, totp_enabled: true });
});

app.post('/api/auth/2fa/disable', requireAuth, (req, res) => {
  const { password, code } = req.body || {};
  const row = db.prepare('SELECT password_hash, totp_secret FROM users WHERE id = ?').get(req.user.id);
  const pwOk = row?.password_hash ? verifyPassword(password || '', row.password_hash).valid : false;
  const totpOk = row?.totp_secret ? verifyTotpCode(row.totp_secret, code) : false;
  if (!pwOk && !totpOk) {
    return res.status(401).json({ error: 'Provide your current password or a valid 6-digit authenticator code to disable 2FA.' });
  }
  db.prepare("UPDATE users SET totp_secret = '', totp_pending_secret = '', totp_enabled = 0, totp_backup_codes_json = '[]' WHERE id = ?").run(req.user.id);
  logAudit('user', req.user.id, req.user.id, 'disabled_2fa', {});
  res.json({ ok: true, totp_enabled: false });
});

// Self-service Change Password (for signed-in users)
app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { current_password = '', new_password = '' } = req.body || {};
  if (String(new_password).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (row?.password_hash) {
    const check = verifyPassword(current_password, row.password_hash);
    if (!check.valid) {
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(new_password)), req.user.id);
  logAudit('user', req.user.id, req.user.id, 'changed_password', {});
  res.json({ ok: true });
});

// Forgot / Reset Password (single-use hashed token, 30-min expiry)
app.post('/api/auth/forgot-password', authRateLimit, async (req, res) => {
  const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!cleanEmail) return res.status(400).json({ error: 'Please enter your email address.' });
  const user = db.prepare('SELECT id, name, email FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
  const genericMsg = 'If an account with that email exists, a password reset link has been sent.';
  if (!user) return res.json({ ok: true, message: genericMsg });

  const rawToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const now = new Date().toISOString();

  db.prepare('INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
    uid('rst'),
    user.id,
    tokenHash,
    expiresAt,
    now
  );

  const settings = getSettings();
  const origin = (settings.public_app_url || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const resetUrl = `${origin}/?reset_token=${encodeURIComponent(rawToken)}`;

  if (isEmailDeliveryEnabled()) {
    await sendEmail({
      to: user.email,
      subject: `Reset your ${settings.org_name || 'MeetGov'} password`,
      text: `Hi ${user.name},\n\nClick the link below to reset your password (valid for 30 minutes):\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`,
    });
    return res.json({ ok: true, message: genericMsg, email_sent: true });
  }

  logAudit('user', user.id, user.id, 'requested_password_reset', { email_configured: false });
  return res.json({
    ok: true,
    message: genericMsg,
    email_sent: false,
    ...(IS_PROD ? {} : { dev_reset_url: resetUrl }),
  });
});

app.post('/api/auth/reset-password', authRateLimit, (req, res) => {
  const { token, new_password } = req.body || {};
  if (!token || String(new_password || '').length < 6) {
    return res.status(400).json({ error: 'Valid reset token and a password of at least 6 characters are required.' });
  }
  const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');
  const row = db
    .prepare('SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL')
    .get(tokenHash);
  if (!row || new Date(row.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'This reset link is invalid or has expired.' });
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(new_password)), row.user_id);
  db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, row.id);
  logAudit('user', row.user_id, row.user_id, 'reset_password', {});
  res.json({ ok: true, message: 'Password updated! You can now sign in with your new password.' });
});

// PWA Web Push Subscriptions
app.post('/api/push/subscribe', requireAuth, (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (!endpoint || !keys) return res.status(400).json({ error: 'Invalid push subscription payload.' });
  db.prepare(`
    INSERT INTO push_subscriptions (id, user_id, endpoint, keys_json, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys_json = excluded.keys_json
  `).run(uid('push'), req.user.id, String(endpoint), JSON.stringify(keys), new Date().toISOString());
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  const { endpoint } = req.body || {};
  if (endpoint) {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String(endpoint), req.user.id);
  }
  res.json({ ok: true });
});

app.post('/api/auth/signup', authRateLimit, (req, res) => {
  const { name, email, password, title, phone = '', department_id = '' } = req.body || {};
  if (!name?.trim() || !email?.trim() || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required.' });
  }
  const cleanEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
  if (existing) {
    return res.status(400).json({ error: 'An account with this email already exists. Please sign in instead.' });
  }

  // Strictly assign lowest-privilege Member role on self-signup (never accept role from client)
  let resolvedDeptId = null;
  let managerId = null;
  if (department_id) {
    const dept = db.prepare("SELECT id, hod_user_id FROM departments WHERE id = ? AND code != 'MANAGE'").get(department_id);
    if (dept) {
      resolvedDeptId = dept.id;
      managerId = dept.hod_user_id || null;
    }
  }

  const palette = ['#0E72ED', '#0d9488', '#7c3aed', '#d97706', '#059669', '#db2777', '#0284c7'];
  const color = palette[Math.floor(Math.random() * palette.length)];
  const userId = uid('u');

  db.prepare(`
    INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color, phone)
    VALUES (?, ?, ?, ?, ?, 'Member', ?, ?, ?, ?)
  `).run(
    userId,
    name.trim(),
    cleanEmail,
    hashPassword(String(password)),
    title?.trim() || 'Team Member',
    resolvedDeptId,
    managerId,
    color,
    String(phone || '').trim()
  );

  logAudit('user', userId, userId, 'self_signup', { department_id: resolvedDeptId });
  setSessionCookie(res, userId);
  const safeUser = db
    .prepare('SELECT id, name, email, title, org_role, department_id, manager_id, avatar_color, avatar_url, phone FROM users WHERE id = ?')
    .get(userId);
  res.status(201).json({ user: safeUser });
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

  const msCfg = getSsoProviderConfig('microsoft');
  const oidcCfg = getSsoProviderConfig('oidc');
  const ssoStatus = {
    microsoft_enabled: Boolean(msCfg?.enabled),
    oidc_enabled: Boolean(oidcCfg?.enabled),
    oidc_label: oidcCfg?.label || 'Company SSO',
  };
  const redactedSettings = {
    ...settings,
    google_client_id: googleClientId,
    gemini_api_key: '',
    turn_credential: '',
    turn_username: '',
    whatsapp_access_token: '',
    microsoft_client_secret: '',
    oidc_client_secret: '',
    resend_api_key: '',
  };

  if (users.length === 0) {
    return res.json({
      needsSetup: true,
      needsAuth: false,
      googleClientId,
      sso: ssoStatus,
      settings: redactedSettings,
    });
  }
  if (!req.user) {
    return res.json({
      needsSetup: false,
      needsAuth: true,
      googleClientId,
      sso: ssoStatus,
      settings: redactedSettings,
    });
  }
  const allDepartments = db.prepare('SELECT * FROM departments ORDER BY name ASC').all();
  const departments = getVisibleDepartmentsFor(req.user, allDepartments);
  const visibleUsers = getVisibleUsersFor(req.user, users);
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
  const kpis = computeKPIs(actions, settings);

  // Persistent non-dismissible notifications for current user (strictly derived from open owned actions!)
  const myPersistentAlerts = actions
    .filter((a) => a.owner_id === req.user.id && a.is_active)
    .sort((a, b) => a.days_to_due - b.days_to_due);

  // Pending approvals relevant to current user
  const canVerify = req.user.org_role === 'Coordinator' || req.user.org_role === 'GM';
  const pendingVerifications = canVerify
    ? actions.filter((a) => a.status === 'Pending Verification' && a.owner_id !== req.user.id).length
    : 0;
  const pendingExtensions = db
    .prepare("SELECT action_id FROM extension_requests WHERE status = 'Pending' AND approver_id = ?")
    .all(req.user.id)
    .filter((ex) => actions.some((a) => a.id === ex.action_id)).length;
  const pendingReassignments = canVerify
    ? actions.filter((a) => a.status === 'Assigned' && a.reassignment_request).length
    : 0;

  const publicSettings = isSuperAdmin(req.user)
    ? { ...settings, google_client_id: googleClientId }
    : redactedSettings;

  res.json({
    needsSetup: false,
    needsAuth: false,
    googleClientId,
    sso: ssoStatus,
    currentUser: req.user,
    users: visibleUsers,
    departments,
    settings: publicSettings,
    kpis,
    myPersistentAlerts,
    pendingApprovalsCount: pendingVerifications + pendingExtensions + pendingReassignments,
  });
});

// ==================== DASHBOARD & KPIs ====================
app.get('/api/dashboard', requireAuth, (req, res) => {
  const settings = getSettings();
  const { layer, department_id, owner_id, search } = req.query;
  let actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));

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
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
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

  const allActions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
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

// 1-CLICK CALENDAR INVITE (.ICS) DOWNLOAD (includes 1-hr & 15-min VALARM reminders)
app.get('/api/meetings/:id/calendar.ics', requireAuth, (req, res) => {
  const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Meeting not found' });
  if (!canUserAccessMeeting(req.user, m)) return res.status(403).json({ error: 'Access denied' });
  const settings = getSettings();
  const origin = (settings.public_app_url || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const usersMap = getUsersMap();
  const host = usersMap.get(m.host_id) || null;
  const attendees = resolveMeetingRecipients(m);
  const ics = buildIcsCalendar(m, origin, { host, attendees, method: 'PUBLISH' });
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
  const tasks = loadAllEnrichedActions().filter(
    (a) => a.meeting_id === m.id && canUserAccessAction(req.user, a)
  );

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

app.post('/api/meetings', requireAuth, async (req, res) => {
  const {
    layer,
    title,
    department_id,
    cadence,
    recurrence = 'None',
    hod_only = false,
    gm_hod_only = false,
    meeting_mode = 'online',
    location = '',
    duration_minutes = null,
    scheduled_at,
    agenda_items,
    host_id,
    coordinator_id,
    participant_ids = [],
    publish_now,
  } = req.body || {};
  const isHodOnly = Boolean(hod_only);
  const isGmHodOnly = !isHodOnly && Boolean(gm_hod_only);
  const finalLayer = isHodOnly ? 2 : isGmHodOnly ? 3 : Number(layer);
  if (!finalLayer || !title || !scheduled_at) {
    return res.status(400).json({ error: 'Layer (1-4), title, and scheduled date/time are required.' });
  }
  if ((isHodOnly || isGmHodOnly) && !isExecutiveRole(req.user) && !isAnyDepartmentHead(req.user)) {
    return res.status(403).json({
      error: isHodOnly
        ? 'Only Management or a Department Head can schedule an All-Heads meeting.'
        : 'Only Management/GM or a Department Head can schedule a GM & HOD meeting.',
    });
  }
  const resolvedDeptId = isHodOnly
    ? null
    : isExecutiveRole(req.user)
    ? department_id || null
    : req.user.department_id || null;
  if (!isHodOnly && !isExecutiveRole(req.user)) {
    if (department_id && department_id !== req.user.department_id) {
      return res.status(403).json({ error: 'You can only schedule meetings for your own department.' });
    }
    if (!resolvedDeptId) {
      return res.status(403).json({ error: 'You must belong to a department to schedule meetings.' });
    }
  }
  const id = uid('mtg');
  const now = new Date().toISOString();
  const formattedAgenda = (agenda_items || []).map((item) =>
    typeof item === 'string'
      ? { id: uid('ag'), title: item, durationMin: 15, done: false }
      : { id: item.id || uid('ag'), title: item.title, durationMin: item.durationMin || 15, done: !!item.done }
  );

  const defaultCadence =
    cadence || (finalLayer === 1 ? 'Weekly' : finalLayer === 4 ? 'Twice Monthly' : 'Monthly');
  const validRecurrence = ['None', 'Weekly', 'Twice Monthly', 'Monthly'].includes(recurrence) ? recurrence : 'None';
  const validMode = meeting_mode === 'offline' ? 'offline' : 'online';
  const cleanLocation = String(location || '').trim().slice(0, 200);
  const parsedDuration =
    duration_minutes !== null && duration_minutes !== '' && Number.isFinite(Number(duration_minutes))
      ? Math.max(1, Math.round(Number(duration_minutes)))
      : null;

  db.prepare(`
    INSERT INTO meetings (
      id, layer, title, department_id, cadence, recurrence, hod_only, gm_hod_only,
      meeting_mode, location, duration_minutes, scheduled_at, status,
      agenda_published_at, agenda_items_json, host_id, coordinator_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled', ?, ?, ?, ?, ?)
  `).run(
    id,
    finalLayer,
    title.trim(),
    resolvedDeptId,
    defaultCadence,
    validRecurrence,
    isHodOnly ? 1 : 0,
    isGmHodOnly ? 1 : 0,
    validMode,
    cleanLocation,
    parsedDuration,
    scheduled_at,
    publish_now ? now : null,
    JSON.stringify(formattedAgenda),
    host_id || req.user.id,
    coordinator_id || req.user.id,
    now
  );

  const insPart = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');
  if (isHodOnly) {
    // Automatically invite all Department Heads (HODs) and leadership — never regular employees
    const hodUsers = db
      .prepare(`
        SELECT DISTINCT u.id FROM users u
        LEFT JOIN departments d ON d.hod_user_id = u.id
        WHERE u.org_role = 'HOD' OR d.id IS NOT NULL
      `)
      .all();
    for (const h of hodUsers) insPart.run(id, h.id);
    if (Array.isArray(participant_ids)) {
      for (const pid of participant_ids) {
        if (!pid) continue;
        const pu = db.prepare('SELECT id, org_role FROM users WHERE id = ?').get(pid);
        if (pu && (isExecutiveRole(pu) || isAnyDepartmentHead(pu))) {
          insPart.run(id, pid);
        }
      }
    }
  } else if (isGmHodOnly) {
    // Automatically invite all GM users and the selected department's Head (never regular employees)
    const gmUsers = db.prepare("SELECT id FROM users WHERE org_role = 'GM'").all();
    for (const gm of gmUsers) insPart.run(id, gm.id);
    if (resolvedDeptId) {
      const dept = db.prepare('SELECT hod_user_id FROM departments WHERE id = ?').get(resolvedDeptId);
      if (dept?.hod_user_id) insPart.run(id, dept.hod_user_id);
      const deptHods = db
        .prepare("SELECT id FROM users WHERE department_id = ? AND org_role = 'HOD'")
        .all(resolvedDeptId);
      for (const h of deptHods) insPart.run(id, h.id);
    }
    if (Array.isArray(participant_ids)) {
      for (const pid of participant_ids) {
        if (!pid) continue;
        const pu = db.prepare('SELECT id, org_role, department_id FROM users WHERE id = ?').get(pid);
        if (pu && (isExecutiveRole(pu) || (isAnyDepartmentHead(pu) && (!resolvedDeptId || pu.department_id === resolvedDeptId)))) {
          insPart.run(id, pid);
        }
      }
    }
  } else if (Array.isArray(participant_ids)) {
    for (const pid of participant_ids) {
      if (!pid) continue;
      if (!isExecutiveRole(req.user) && resolvedDeptId) {
        const pu = db.prepare('SELECT department_id FROM users WHERE id = ?').get(pid);
        if (!pu || pu.department_id !== resolvedDeptId) continue;
      }
      insPart.run(id, pid);
    }
  }

  logAudit('meeting', id, req.user.id, 'created_meeting', { layer: finalLayer, title, recurrence: validRecurrence, hod_only: isHodOnly, gm_hod_only: isGmHodOnly });

  // Automatically dispatch WhatsApp invites (Cloud API if configured, else 1-click wa.me links)
  const createdMeeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(id);
  const origin = `${req.protocol}://${req.get('host')}`;
  let whatsapp = null;
  try {
    whatsapp = await sendMeetingWhatsAppInvites({
      meeting: createdMeeting,
      origin,
      logEvent: true,
    });
  } catch (err) {
    whatsapp = { configured: false, sent: 0, failed: 0, total: 0, invites: [], error: err?.message };
  }

  // Automatically attach .ics calendar invite (with 1-hr & 15-min VALARM reminders) to Resend email invites
  const settingsForCal = getSettings();
  const baseAppUrl = (settingsForCal.public_app_url || origin).replace(/\/+$/, '');
  const usersMapForCal = getUsersMap();
  const hostUser = usersMapForCal.get(createdMeeting.host_id) || null;
  const calAttendees = resolveMeetingRecipients(createdMeeting);
  const recipientEmails = calAttendees.map((u) => u.email).filter(Boolean);
  let calendar_email = { sent: false, reason: 'Email delivery not enabled' };
  if (recipientEmails.length > 0) {
    const icsContent = buildIcsCalendar(createdMeeting, baseAppUrl, {
      host: hostUser,
      attendees: calAttendees,
      method: 'REQUEST',
    });
    const joinUrl = `${baseAppUrl}/?meeting=${encodeURIComponent(createdMeeting.id)}`;
    const safeIcsName = `${createdMeeting.title.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'meeting'}.ics`;
    const emailSubject = `Calendar Invite: ${createdMeeting.title}${validMode === 'offline' ? ' (In-Person)' : ''}`;
    const emailBody =
      validMode === 'offline'
        ? `You are invited to an In-Person (Offline) meeting "${createdMeeting.title}" scheduled for ${new Date(createdMeeting.scheduled_at).toLocaleString()}.${cleanLocation ? `\nLocation: ${cleanLocation}` : ''}\nHost: ${hostUser?.name || 'Meeting Host'}\nNotes & Tasks: ${joinUrl}\n\nOpen the attached .ics calendar invite to add it to Google Calendar, Outlook, or Apple Calendar with automatic 1-hour and 15-minute reminders.`
        : `You are invited to "${createdMeeting.title}" scheduled for ${new Date(createdMeeting.scheduled_at).toLocaleString()}.\nHost: ${hostUser?.name || 'Meeting Host'}\nJoin link: ${joinUrl}\n\nOpen the attached .ics calendar invite to add it to Google Calendar, Outlook, or Apple Calendar with automatic 1-hour and 15-minute reminders.`;

    if (isEmailDeliveryEnabled()) {
      calendar_email = await sendEmail({
        to: recipientEmails,
        subject: emailSubject,
        text: emailBody,
        attachments: [
          {
            filename: safeIcsName,
            content: icsContent,
            contentType: 'text/calendar; method=REQUEST; charset=utf-8',
          },
        ],
      });
    }
    createNotificationEvent({
      dedupKey: `cal-invite:${createdMeeting.id}`,
      eventType: 'Calendar Invite',
      meetingId: createdMeeting.id,
      recipients: recipientEmails,
      channel: calendar_email.sent ? 'Email + .ICS Calendar' : 'Calendar (.ICS Ready)',
      subject: emailSubject,
      body: emailBody,
    });
  }

  res.status(201).json({ id, whatsapp, calendar_email });
});

app.post('/api/meetings/:id/whatsapp-invite', requireMeetingAccess, async (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  const sendNow = Boolean(req.body?.send_now);
  const whatsapp = await sendMeetingWhatsAppInvites({
    meeting: req.meeting,
    origin,
    logEvent: sendNow,
  });
  res.json(whatsapp);
});

app.patch('/api/meetings/:id/participants', requireMeetingAccess, (req, res) => {
  const m = req.meeting;
  const { participant_ids = [] } = req.body || {};
  db.prepare('DELETE FROM meeting_participants WHERE meeting_id = ?').run(m.id);
  const ins = db.prepare('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)');
  for (const pid of participant_ids) {
    if (!pid) continue;
    if (Number(m.hod_only) === 1 || Number(m.gm_hod_only) === 1) {
      const pu = db.prepare('SELECT id, org_role, department_id FROM users WHERE id = ?').get(pid);
      if (!pu || (!isExecutiveRole(pu) && !isAnyDepartmentHead(pu))) continue;
      if (Number(m.gm_hod_only) === 1 && m.department_id && !isExecutiveRole(pu) && pu.department_id !== m.department_id) {
        continue;
      }
    } else if (!isExecutiveRole(req.user) && m.department_id) {
      const pu = db.prepare('SELECT department_id FROM users WHERE id = ?').get(pid);
      if (!pu || pu.department_id !== m.department_id) continue;
    }
    ins.run(m.id, pid);
  }
  res.json({ ok: true, participant_ids });
});

app.patch('/api/meetings/:id/agenda', requireMeetingAccess, (req, res) => {
  const m = req.meeting;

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

app.post('/api/meetings/:id/start', requireMeetingAccess, (req, res) => {
  const m = req.meeting;
  const now = new Date().toISOString();
  db.prepare("UPDATE meetings SET status = 'In Progress', started_at = COALESCE(started_at, ?) WHERE id = ?").run(
    now,
    m.id
  );
  logAudit('meeting', m.id, req.user.id, 'started_meeting', {});
  res.json({ ok: true, status: 'In Progress', started_at: now });
});

// UPDATE MEETING DETAILS / SAVED TIME & DURATION (great for offline / in-person meetings)
app.patch('/api/meetings/:id', requireMeetingAccess, (req, res) => {
  const m = req.meeting;
  const canEdit =
    req.user.id === m.host_id ||
    req.user.id === m.coordinator_id ||
    ['Board', 'GM', 'Coordinator', 'HOD'].includes(req.user.org_role);
  if (!canEdit) {
    return res.status(403).json({ error: 'Only the Host, Coordinator, or Management can edit meeting details.' });
  }

  const {
    meeting_mode,
    location,
    scheduled_at,
    started_at,
    ended_at,
    duration_minutes,
    summary,
  } = req.body || {};

  const nextMode = meeting_mode === 'offline' ? 'offline' : meeting_mode === 'online' ? 'online' : m.meeting_mode || 'online';
  const nextLocation = location !== undefined ? String(location || '').trim().slice(0, 200) : (m.location || '');
  const nextSched = scheduled_at ? new Date(scheduled_at).toISOString() : m.scheduled_at;
  const nextStart = started_at === null || started_at === '' ? null : started_at ? new Date(started_at).toISOString() : m.started_at;
  const nextEnd = ended_at === null || ended_at === '' ? null : ended_at ? new Date(ended_at).toISOString() : m.ended_at;

  if (nextSched === 'Invalid Date' || (nextStart && Number.isNaN(new Date(nextStart).getTime())) || (nextEnd && Number.isNaN(new Date(nextEnd).getTime()))) {
    return res.status(400).json({ error: 'Invalid date/time value.' });
  }

  let nextDuration =
    duration_minutes === null || duration_minutes === ''
      ? m.duration_minutes
      : duration_minutes !== undefined && Number.isFinite(Number(duration_minutes))
      ? Math.max(0, Math.round(Number(duration_minutes)))
      : m.duration_minutes;

  if (
    duration_minutes === undefined &&
    nextStart &&
    nextEnd
  ) {
    const diffMin = Math.round((new Date(nextEnd).getTime() - new Date(nextStart).getTime()) / 60000);
    if (diffMin >= 0) nextDuration = diffMin;
  }

  const nextSummary = summary !== undefined ? (String(summary || '').trim() || null) : m.summary;

  db.prepare(`
    UPDATE meetings
    SET meeting_mode = ?, location = ?, scheduled_at = ?, started_at = ?, ended_at = ?, duration_minutes = ?, summary = ?
    WHERE id = ?
  `).run(nextMode, nextLocation, nextSched, nextStart, nextEnd, nextDuration ?? null, nextSummary, m.id);

  logAudit('meeting', m.id, req.user.id, 'updated_meeting_time', {
    meeting_mode: nextMode,
    location: nextLocation,
    started_at: nextStart,
    ended_at: nextEnd,
    duration_minutes: nextDuration,
  });
  const updated = db.prepare('SELECT * FROM meetings WHERE id = ?').get(m.id);
  res.json({ ok: true, meeting: updated });
});

// TOGGLE IN-PERSON ATTENDANCE (for offline / physical meetings)
app.post('/api/meetings/:id/attendance', requireMeetingAccess, (req, res) => {
  const m = req.meeting;
  const canMark =
    req.user.id === m.host_id ||
    req.user.id === m.coordinator_id ||
    ['Board', 'GM', 'Coordinator', 'HOD'].includes(req.user.org_role);
  if (!canMark) {
    return res.status(403).json({ error: 'Only the Host, Coordinator, or Management can mark attendance.' });
  }
  const { user_id, present = true } = req.body || {};
  if (!user_id) return res.status(400).json({ error: 'user_id is required.' });
  const targetUser = db.prepare('SELECT id, department_id FROM users WHERE id = ?').get(user_id);
  if (!targetUser) return res.status(404).json({ error: 'User not found.' });
  if (!isExecutiveRole(req.user) && m.department_id && targetUser.department_id !== m.department_id) {
    return res.status(403).json({ error: 'Cannot mark attendance for users outside this department.' });
  }

  const existing = db
    .prepare('SELECT id FROM meeting_attendance WHERE meeting_id = ? AND user_id = ? LIMIT 1')
    .get(m.id, user_id);

  if (!present) {
    if (existing) db.prepare('DELETE FROM meeting_attendance WHERE id = ?').run(existing.id);
    return res.json({ ok: true, present: false });
  }

  if (!existing) {
    const now = new Date().toISOString();
    const durSec = m.duration_minutes ? Math.max(0, Number(m.duration_minutes) * 60) : 0;
    db.prepare(
      'INSERT INTO meeting_attendance (id, meeting_id, user_id, joined_at, left_at, duration_sec) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(uid('att'), m.id, user_id, m.started_at || now, m.ended_at || null, durSec);
  }
  res.json({ ok: true, present: true });
});

// HOST / COORDINATOR CREATES MEETING NOTES LIVE
app.post('/api/meetings/:id/notes', requireMeetingAccess, (req, res) => {
  const m = req.meeting;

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

app.delete('/api/meetings/:id/notes/:noteId', requireMeetingAccess, (req, res) => {
  const m = req.meeting;
  db.prepare('DELETE FROM meeting_notes WHERE id = ? AND meeting_id = ?').run(req.params.noteId, m.id);
  logAudit('meeting', m.id, req.user.id, 'deleted_note', { note_id: req.params.noteId });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'notes' });
  res.json({ ok: true });
});

// DELETE MEETING RECORDING (removes DB row + video file from disk)
app.delete('/api/meetings/:id/recordings/:recId', requireMeetingAccess, (req, res) => {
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
app.delete('/api/meetings/:id', requireMeetingAccess, (req, res) => {
  const m = req.meeting;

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
app.post('/api/meetings/:id/tasks', requireMeetingAccess, (req, res) => {
  const m = req.meeting;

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
  if (!canAssignToOwner(req.user, owner_id)) {
    return res.status(403).json({ error: 'You can only assign tasks to employees within your own department.' });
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
app.post('/api/meetings/:id/end', requireMeetingAccess, (req, res) => {
  const m = req.meeting;

  const { summary, started_at, ended_at, duration_minutes, location } = req.body || {};
  const now = new Date().toISOString();
  const finalStart = started_at ? new Date(started_at).toISOString() : (m.started_at || now);
  const finalEnd = ended_at ? new Date(ended_at).toISOString() : now;
  const computedDur =
    duration_minutes !== undefined && duration_minutes !== null && duration_minutes !== '' && Number.isFinite(Number(duration_minutes))
      ? Math.max(0, Math.round(Number(duration_minutes)))
      : Math.max(0, Math.round((new Date(finalEnd).getTime() - new Date(finalStart).getTime()) / 60000));
  const finalLocation = location !== undefined ? String(location || '').trim().slice(0, 200) : (m.location || '');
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
          id, layer, title, department_id, cadence, recurrence, hod_only, gm_hod_only,
          meeting_mode, location, duration_minutes, scheduled_at, status,
          agenda_published_at, agenda_items_json, host_id, coordinator_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Scheduled', NULL, ?, ?, ?, ?)
      `).run(
        nextMeetingId,
        m.layer,
        m.title,
        m.department_id,
        m.cadence,
        m.recurrence,
        Number(m.hod_only) === 1 ? 1 : 0,
        Number(m.gm_hod_only) === 1 ? 1 : 0,
        m.meeting_mode === 'offline' ? 'offline' : 'online',
        m.location || '',
        m.duration_minutes ?? null,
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
        started_at = ?,
        ended_at = ?,
        duration_minutes = ?,
        location = ?,
        summary = COALESCE(?, summary),
        next_meeting_id = COALESCE(?, next_meeting_id)
    WHERE id = ?
  `).run(finalStart, finalEnd, computedDur, finalLocation, summary?.trim() || null, nextMeetingId, m.id);

  logAudit('meeting', m.id, req.user.id, 'ended_meeting', {
    summary: summary || '',
    next_meeting_id: nextMeetingId,
    duration_minutes: computedDur,
  });
  broadcastRoomEvent(m.id, { type: 'meeting-ended', summary: summary?.trim() || null, next_meeting_id: nextMeetingId });
  res.json({ ok: true, status: 'Ended', started_at: finalStart, ended_at: finalEnd, duration_minutes: computedDur, next_meeting_id: nextMeetingId });
});

// SAVE MANUAL VIDEO CALL RECORDING UNDER MEETING (highly compressed + optional ffmpeg re-encode)
app.post('/api/meetings/:id/recordings', requireMeetingAccess, upload.single('recording'), async (req, res) => {
  const m = req.meeting;
  if (!req.file) return res.status(400).json({ error: 'Recording file is required.' });

  const id = uid('rec');
  const now = new Date().toISOString();
  const durationSec = Math.max(0, Number(req.body.duration_sec || 0));
  const transcript = String(req.body.transcript || '').trim();
  const title = req.body.title?.trim() || `${m.title} — Recording (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;

  // Optionally ultra-compress on server if ffmpeg is available (keeps browser-compressed WebM otherwise)
  const result = await compressRecordingFile(req.file.path);
  const filePath = `/uploads/${result.filename}`;
  const finalSize = result.sizeBytes || req.file.size || 0;

  db.prepare(`
    INSERT INTO meeting_recordings (id, meeting_id, recorded_by_id, title, file_path, duration_sec, size_bytes, transcript, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, m.id, req.user.id, title, filePath, durationSec, finalSize, transcript, now);

  logAudit('meeting', m.id, req.user.id, 'saved_recording', {
    recording_id: id,
    duration_sec: durationSec,
    size_bytes: finalSize,
    server_compressed: result.serverCompressed,
  });
  broadcastRoomEvent(m.id, { type: 'meeting-sync', area: 'recordings' });
  res.status(201).json({
    id,
    title,
    file_path: filePath,
    duration_sec: durationSec,
    size_bytes: finalSize,
    server_compressed: result.serverCompressed,
    transcript,
    created_at: now,
  });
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
app.get('/api/analytics/trends', requireAuth, (req, res) => {
  const settings = getSettings();
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
  const trends = computeQuarterlyTrends(actions, settings, 6);
  res.json(trends);
});

app.get('/api/export/actions.csv', requireAuth, (req, res) => {
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
  const csv = buildActionsCsv(actions);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="MeetGov_Actions_${todayDateOnly()}.csv"`);
  res.send(csv);
});

app.get('/api/export/kpis.csv', requireAuth, (req, res) => {
  const settings = getSettings();
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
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
  let actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));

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

app.get('/api/actions/:id', requireActionAccess, (req, res) => {
  const action = req.actionItem;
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
  if (!canAssignToOwner(req.user, owner_id)) {
    return res.status(403).json({ error: 'You can only assign tasks to employees within your own department.' });
  }
  if (meeting_id) {
    const m = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meeting_id);
    if (!m || !canUserAccessMeeting(req.user, m)) {
      return res.status(403).json({ error: 'You do not have access to the selected meeting.' });
    }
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
app.post('/api/actions/:id/accept', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/request-reassignment', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/reassign', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/progress', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/block', requireActionAccess, (req, res) => {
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

app.post('/api/actions/:id/unblock', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/extensions', requireActionAccess, (req, res) => {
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

app.post('/api/extensions/:extId/decide', requireAuth, (req, res) => {
  const ext = db.prepare('SELECT * FROM extension_requests WHERE id = ?').get(req.params.extId);
  if (!ext) return res.status(404).json({ error: 'Extension request not found' });
  const extAction = getEnrichedActionById(ext.action_id);
  if (!extAction || !canUserAccessAction(req.user, extAction)) {
    return res.status(403).json({ error: 'This task is private to the assigned employee and their department head.' });
  }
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
app.post('/api/actions/:id/evidence', requireActionAccess, upload.single('file'), (req, res) => {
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
app.delete('/api/actions/:id/evidence/:evId', requireActionAccess, (req, res) => {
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
app.delete('/api/actions/:id', requireActionAccess, (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action point not found' });
  if (!isExecutiveRole(req.user) && !isDepartmentHeadOf(req.user, req.actionItem.owner?.department_id)) {
    return res.status(403).json({ error: 'Only a Department Head or Coordinator can delete a task.' });
  }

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

app.post('/api/actions/:id/submit-closure', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/verify', requireActionAccess, (req, res) => {
  const row = db.prepare('SELECT * FROM action_points WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Action not found' });
  if (row.status !== 'Pending Verification') {
    return res.status(400).json({ error: 'Only items in Pending Verification can be verified.' });
  }
  if (req.user.org_role !== 'Coordinator' && req.user.org_role !== 'GM' && req.user.id !== row.coordinator_id) {
    return res.status(403).json({ error: 'Only the Action Point Coordinator or GM (Superadmin) can verify evidence and close items.' });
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
app.post('/api/actions/:id/cancel', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/reopen', requireActionAccess, (req, res) => {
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
app.post('/api/actions/:id/split', requireActionAccess, (req, res) => {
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
  const actions = loadAllEnrichedActions().filter((a) => canUserAccessAction(req.user, a));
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
    }))
    .filter((ex) => Boolean(ex.action));

  res.json({ verifications, extensions, reassignments, blockedItems, escalatedL2L3 });
});

app.get('/api/notifications', requireAuth, (req, res) => {
  const visibleActionIds = new Set(
    loadAllEnrichedActions()
      .filter((a) => canUserAccessAction(req.user, a))
      .map((a) => a.id)
  );
  const events = db
    .prepare('SELECT * FROM notification_events ORDER BY created_at DESC LIMIT 100')
    .all()
    .map((e) => ({ ...e, recipients: JSON.parse(e.recipients_json || '[]') }))
    .filter((e) => {
      if (isExecutiveRole(req.user)) return true;
      if (e.action_id && visibleActionIds.has(e.action_id)) return true;
      if (e.recipients.includes(req.user.email)) return true;
      return false;
    });
  res.json({ events });
});

app.post('/api/automation/run-daily-sweep', requireSuperAdmin, (_req, res) => {
  const result = runDailySweep();
  res.json(result);
});

app.post('/api/automation/weekly-digest', requireSuperAdmin, (_req, res) => {
  const result = generateWeeklySundayDigest();
  res.json(result);
});

// ==================== SETTINGS ====================
app.patch('/api/settings', requireSuperAdmin, (req, res) => {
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
    whatsapp_enabled,
    whatsapp_phone_number_id,
    whatsapp_access_token,
    whatsapp_default_country_code,
    public_app_url,
    microsoft_enabled,
    microsoft_tenant_id,
    microsoft_client_id,
    microsoft_client_secret,
    microsoft_allowed_domain,
    oidc_enabled,
    oidc_label,
    oidc_issuer,
    oidc_client_id,
    oidc_client_secret,
    oidc_allowed_domain,
    email_enabled,
    email_from,
    resend_api_key,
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
        whatsapp_enabled = ?,
        whatsapp_phone_number_id = ?,
        whatsapp_access_token = ?,
        whatsapp_default_country_code = ?,
        public_app_url = ?,
        microsoft_enabled = ?,
        microsoft_tenant_id = ?,
        microsoft_client_id = ?,
        microsoft_client_secret = ?,
        microsoft_allowed_domain = ?,
        oidc_enabled = ?,
        oidc_label = ?,
        oidc_issuer = ?,
        oidc_client_id = ?,
        oidc_client_secret = ?,
        oidc_allowed_domain = ?,
        email_enabled = ?,
        email_from = ?,
        resend_api_key = ?,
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
    whatsapp_enabled !== undefined ? (whatsapp_enabled ? 1 : 0) : Number(s.whatsapp_enabled || 0),
    whatsapp_phone_number_id !== undefined ? String(whatsapp_phone_number_id).trim() : s.whatsapp_phone_number_id || '',
    whatsapp_access_token !== undefined ? String(whatsapp_access_token).trim() : s.whatsapp_access_token || '',
    whatsapp_default_country_code !== undefined
      ? String(whatsapp_default_country_code).replace(/\D/g, '') || '91'
      : s.whatsapp_default_country_code || '91',
    public_app_url !== undefined ? String(public_app_url).trim().replace(/\/+$/, '') : s.public_app_url || '',
    microsoft_enabled !== undefined ? (microsoft_enabled ? 1 : 0) : Number(s.microsoft_enabled || 0),
    microsoft_tenant_id !== undefined ? String(microsoft_tenant_id).trim() || 'common' : s.microsoft_tenant_id || 'common',
    microsoft_client_id !== undefined ? String(microsoft_client_id).trim() : s.microsoft_client_id || '',
    microsoft_client_secret !== undefined ? String(microsoft_client_secret).trim() : s.microsoft_client_secret || '',
    microsoft_allowed_domain !== undefined ? String(microsoft_allowed_domain).trim().toLowerCase() : s.microsoft_allowed_domain || '',
    oidc_enabled !== undefined ? (oidc_enabled ? 1 : 0) : Number(s.oidc_enabled || 0),
    oidc_label !== undefined ? String(oidc_label).trim() || 'Company SSO' : s.oidc_label || 'Company SSO',
    oidc_issuer !== undefined ? String(oidc_issuer).trim().replace(/\/+$/, '') : s.oidc_issuer || '',
    oidc_client_id !== undefined ? String(oidc_client_id).trim() : s.oidc_client_id || '',
    oidc_client_secret !== undefined ? String(oidc_client_secret).trim() : s.oidc_client_secret || '',
    oidc_allowed_domain !== undefined ? String(oidc_allowed_domain).trim().toLowerCase() : s.oidc_allowed_domain || '',
    email_enabled !== undefined ? (email_enabled ? 1 : 0) : Number(s.email_enabled || 0),
    email_from !== undefined ? String(email_from).trim() || 'MeetGov <onboarding@resend.dev>' : s.email_from || 'MeetGov <onboarding@resend.dev>',
    resend_api_key !== undefined ? String(resend_api_key).trim() : s.resend_api_key || '',
    Number(kpi_on_time_target ?? s.kpi_on_time_target),
    Number(kpi_overdue_target ?? s.kpi_overdue_target),
    Number(kpi_avg_days_overdue_target ?? s.kpi_avg_days_overdue_target),
    Number(kpi_update_compliance_target ?? s.kpi_update_compliance_target),
    Number(kpi_verification_days_target ?? s.kpi_verification_days_target)
  );

  res.json({ settings: getSettings() });
});

// GM Test Email & Database Backup Controls
app.post('/api/settings/test-email', requireSuperAdmin, async (req, res) => {
  const to = req.body?.to || req.user.email;
  const result = await sendEmail({
    to,
    subject: 'MeetGov Email Delivery Test',
    text: 'This confirms real email delivery (Resend) is working properly in your MeetGov workspace.',
  });
  if (!result.sent) {
    return res.status(400).json({ error: result.reason || 'Failed to send test email.' });
  }
  res.json({ ok: true, id: result.id, to });
});

app.get('/api/admin/backups', requireSuperAdmin, (_req, res) => {
  res.json({ backups: listDatabaseBackups() });
});

app.post('/api/admin/backup', requireSuperAdmin, (req, res) => {
  try {
    const backup = createDatabaseBackup({ keepLast: 7 });
    logAudit('system', backup.name, req.user.id, 'created_db_backup', backup);
    res.status(201).json({ backup, backups: listDatabaseBackups() });
  } catch (err) {
    res.status(500).json({ error: err?.message || 'Backup failed.' });
  }
});

// Serve built frontend in production if dist/ exists (long-cache hashed assets, revalidate index.html)
const DIST_DIR = path.join(__dirname, '..', 'dist');
if (fs.existsSync(DIST_DIR)) {
  app.use(
    '/assets',
    express.static(path.join(DIST_DIR, 'assets'), {
      maxAge: '365d',
      immutable: true,
    })
  );
  app.use(
    express.static(DIST_DIR, {
      maxAge: '1h',
      index: false,
    })
  );
  app.get('/{*splat}', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// Clean JSON error response for rejected file uploads or malformed JSON
app.use((err, _req, res, next) => {
  if (!err) return next();
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  if (err.name === 'MulterError' || String(err.message || '').includes('blocked for security')) {
    return res.status(400).json({ error: err.message });
  }
  return next(err);
});

const httpServer = http.createServer(app);
attachSignaling(httpServer);

httpServer.listen(PORT, () => {
  console.log(`MeetGov API & WebRTC Signaling running on http://localhost:${PORT}`);
});
