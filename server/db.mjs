import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const UPLOADS_DIR = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : process.env.DATA_DIR
  ? path.join(DATA_DIR, 'uploads')
  : path.join(__dirname, '..', 'uploads');
const DB_PATH = path.join(DATA_DIR, 'meetgov.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA cache_size = -16000;');
db.exec('PRAGMA temp_store = MEMORY;');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') {
    return { valid: false, needsRehash: false };
  }
  const pwd = String(password || '');
  if (storedHash.startsWith('scrypt$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, hexHash] = parts;
    const expected = Buffer.from(hexHash, 'hex');
    const actual = crypto.scryptSync(pwd, salt, expected.length);
    const valid = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    return { valid, needsRehash: false };
  }
  // Legacy single-pass SHA-256 fallback (auto-upgraded to scrypt on next successful login)
  const legacyHash = crypto.createHash('sha256').update(`meetgov_salt:${pwd}`).digest('hex');
  const a = Buffer.from(legacyHash, 'hex');
  const b = Buffer.from(storedHash, 'hex');
  const valid = a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
  return { valid, needsRehash: valid };
}

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      hod_user_id TEXT
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      title TEXT NOT NULL,
      org_role TEXT NOT NULL CHECK(org_role IN ('Board','GM','Coordinator','HOD','Member')),
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      avatar_color TEXT NOT NULL DEFAULT '#0E72ED',
      avatar_url TEXT,
      phone TEXT DEFAULT '',
      totp_secret TEXT DEFAULT '',
      totp_pending_secret TEXT DEFAULT '',
      totp_enabled INTEGER NOT NULL DEFAULT 0,
      totp_backup_codes_json TEXT DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS org_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      org_name TEXT NOT NULL,
      workweek TEXT NOT NULL DEFAULT 'SUN_THU' CHECK(workweek IN ('SUN_THU','MON_FRI')),
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      holidays_json TEXT NOT NULL DEFAULT '[]',
      google_client_id TEXT DEFAULT '',
      google_allowed_domain TEXT DEFAULT '',
      turn_urls TEXT DEFAULT '',
      turn_username TEXT DEFAULT '',
      turn_credential TEXT DEFAULT '',
      gemini_api_key TEXT DEFAULT '',
      whatsapp_enabled INTEGER NOT NULL DEFAULT 0,
      whatsapp_phone_number_id TEXT DEFAULT '',
      whatsapp_access_token TEXT DEFAULT '',
      whatsapp_default_country_code TEXT DEFAULT '91',
      public_app_url TEXT DEFAULT '',
      microsoft_enabled INTEGER NOT NULL DEFAULT 0,
      microsoft_tenant_id TEXT DEFAULT 'common',
      microsoft_client_id TEXT DEFAULT '',
      microsoft_client_secret TEXT DEFAULT '',
      microsoft_allowed_domain TEXT DEFAULT '',
      oidc_enabled INTEGER NOT NULL DEFAULT 0,
      oidc_label TEXT DEFAULT 'Company SSO',
      oidc_issuer TEXT DEFAULT '',
      oidc_client_id TEXT DEFAULT '',
      oidc_client_secret TEXT DEFAULT '',
      oidc_allowed_domain TEXT DEFAULT '',
      email_enabled INTEGER NOT NULL DEFAULT 0,
      email_from TEXT DEFAULT 'MeetGov <onboarding@resend.dev>',
      resend_api_key TEXT DEFAULT '',
      kpi_on_time_target REAL NOT NULL DEFAULT 85,
      kpi_overdue_target REAL NOT NULL DEFAULT 10,
      kpi_avg_days_overdue_target REAL NOT NULL DEFAULT 7,
      kpi_update_compliance_target REAL NOT NULL DEFAULT 95,
      kpi_verification_days_target REAL NOT NULL DEFAULT 3
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      layer INTEGER NOT NULL CHECK(layer IN (1,2,3,4)),
      title TEXT NOT NULL,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      cadence TEXT NOT NULL,
      recurrence TEXT NOT NULL DEFAULT 'None' CHECK(recurrence IN ('None','Weekly','Twice Monthly','Monthly')),
      hod_only INTEGER NOT NULL DEFAULT 0,
      gm_hod_only INTEGER NOT NULL DEFAULT 0,
      meeting_mode TEXT NOT NULL DEFAULT 'online' CHECK(meeting_mode IN ('online','offline')),
      location TEXT DEFAULT '',
      duration_minutes INTEGER,
      next_meeting_id TEXT,
      scheduled_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Scheduled' CHECK(status IN ('Scheduled','In Progress','Ended')),
      agenda_published_at TEXT,
      agenda_items_json TEXT NOT NULL DEFAULT '[]',
      host_id TEXT NOT NULL REFERENCES users(id),
      coordinator_id TEXT NOT NULL REFERENCES users(id),
      started_at TEXT,
      ended_at TEXT,
      summary TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meeting_notes (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      note_type TEXT NOT NULL DEFAULT 'Note' CHECK(note_type IN ('Note','Decision','Blocker')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meeting_recordings (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      recorded_by_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      file_path TEXT NOT NULL,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      transcript TEXT DEFAULT '',
      ai_summary TEXT DEFAULT '',
      ai_suggestions_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meeting_participants (
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (meeting_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS meeting_attendance (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL,
      left_at TEXT,
      duration_sec INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS action_points (
      id TEXT PRIMARY KEY,
      parent_action_id TEXT REFERENCES action_points(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'Meeting' CHECK(source_type IN ('Meeting','Committee','Audit','Review','Directive')),
      meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
      source_layer INTEGER CHECK(source_layer IN (1,2,3,4) OR source_layer IS NULL),
      source_label TEXT NOT NULL,
      source_date TEXT NOT NULL,
      description TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id),
      coordinator_id TEXT NOT NULL REFERENCES users(id),
      chair_id TEXT REFERENCES users(id),
      priority TEXT NOT NULL DEFAULT 'Medium' CHECK(priority IN ('High','Medium','Low')),
      assigned_at TEXT NOT NULL,
      accepted_at TEXT,
      original_due_date TEXT NOT NULL,
      revised_due_date TEXT,
      status TEXT NOT NULL DEFAULT 'Assigned' CHECK(status IN ('Assigned','In Progress','Blocked','Pending Verification','Closed','Cancelled')),
      percent_complete INTEGER NOT NULL DEFAULT 0 CHECK(percent_complete IN (0,25,50,75,100)),
      blocker_detail TEXT,
      escalated_to_meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
      pending_verification_at TEXT,
      closed_by_id TEXT REFERENCES users(id),
      closed_at TEXT,
      cancel_reason TEXT,
      cancelled_by_id TEXT REFERENCES users(id),
      cancelled_at TEXT,
      reassignment_request_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS action_contributors (
      action_id TEXT NOT NULL REFERENCES action_points(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (action_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS progress_logs (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL REFERENCES action_points(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      percent_complete INTEGER NOT NULL CHECK(percent_complete IN (0,25,50,75,100)),
      what_was_done TEXT NOT NULL,
      next_step TEXT NOT NULL,
      blocker_note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS completion_evidence (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL REFERENCES action_points(id) ON DELETE CASCADE,
      uploaded_by_id TEXT NOT NULL REFERENCES users(id),
      evidence_type TEXT NOT NULL CHECK(evidence_type IN ('file','link','note')),
      title TEXT NOT NULL,
      url_or_path TEXT,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS extension_requests (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL REFERENCES action_points(id) ON DELETE CASCADE,
      requested_by_id TEXT NOT NULL REFERENCES users(id),
      requested_due_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      approver_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Approved','Rejected')),
      decision_note TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_events (
      id TEXT PRIMARY KEY,
      dedup_key TEXT UNIQUE,
      event_type TEXT NOT NULL,
      escalation_level INTEGER,
      action_id TEXT REFERENCES action_points(id) ON DELETE SET NULL,
      meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
      recipients_json TEXT NOT NULL,
      channel TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      keys_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Safe migrations for existing databases
  try { db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT'); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN google_client_id TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN google_allowed_domain TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN turn_urls TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN turn_username TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN turn_credential TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN gemini_api_key TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE meetings ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'None'"); } catch {}
  try { db.exec('ALTER TABLE meetings ADD COLUMN hod_only INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec('ALTER TABLE meetings ADD COLUMN gm_hod_only INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE meetings ADD COLUMN meeting_mode TEXT NOT NULL DEFAULT 'online'"); } catch {}
  try { db.exec("ALTER TABLE meetings ADD COLUMN location TEXT DEFAULT ''"); } catch {}
  try { db.exec('ALTER TABLE meetings ADD COLUMN duration_minutes INTEGER'); } catch {}
  try { db.exec('ALTER TABLE meetings ADD COLUMN next_meeting_id TEXT'); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN transcript TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN ai_summary TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN ai_suggestions_json TEXT DEFAULT '{}'"); } catch {}
  try { db.exec("ALTER TABLE users ADD COLUMN phone TEXT DEFAULT ''"); } catch {}
  try { db.exec('ALTER TABLE org_settings ADD COLUMN whatsapp_enabled INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN whatsapp_phone_number_id TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN whatsapp_access_token TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN whatsapp_default_country_code TEXT DEFAULT '91'"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN public_app_url TEXT DEFAULT ''"); } catch {}
  try { db.exec('ALTER TABLE org_settings ADD COLUMN microsoft_enabled INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN microsoft_tenant_id TEXT DEFAULT 'common'"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN microsoft_client_id TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN microsoft_client_secret TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN microsoft_allowed_domain TEXT DEFAULT ''"); } catch {}
  try { db.exec('ALTER TABLE org_settings ADD COLUMN oidc_enabled INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN oidc_label TEXT DEFAULT 'Company SSO'"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN oidc_issuer TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN oidc_client_id TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN oidc_client_secret TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN oidc_allowed_domain TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE users ADD COLUMN totp_pending_secret TEXT DEFAULT ''"); } catch {}
  try { db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE users ADD COLUMN totp_backup_codes_json TEXT DEFAULT '[]'"); } catch {}
  try { db.exec('ALTER TABLE org_settings ADD COLUMN email_enabled INTEGER NOT NULL DEFAULT 0'); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN email_from TEXT DEFAULT 'MeetGov <onboarding@resend.dev>'"); } catch {}
  try { db.exec("ALTER TABLE org_settings ADD COLUMN resend_api_key TEXT DEFAULT ''"); } catch {}

  // Performance indexes for hot lookup, RBAC isolation, and dashboard queries
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_dept ON users(department_id);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(org_role);
    CREATE INDEX IF NOT EXISTS idx_meetings_dept_sched ON meetings(department_id, scheduled_at DESC);
    CREATE INDEX IF NOT EXISTS idx_meetings_status ON meetings(status);
    CREATE INDEX IF NOT EXISTS idx_meetings_layer ON meetings(layer);
    CREATE INDEX IF NOT EXISTS idx_mtg_participants_user ON meeting_participants(user_id);
    CREATE INDEX IF NOT EXISTS idx_mtg_notes_meeting ON meeting_notes(meeting_id);
    CREATE INDEX IF NOT EXISTS idx_mtg_recordings_meeting ON meeting_recordings(meeting_id);
    CREATE INDEX IF NOT EXISTS idx_mtg_attendance_meeting ON meeting_attendance(meeting_id);
    CREATE INDEX IF NOT EXISTS idx_actions_owner_status ON action_points(owner_id, status);
    CREATE INDEX IF NOT EXISTS idx_actions_meeting ON action_points(meeting_id);
    CREATE INDEX IF NOT EXISTS idx_actions_status ON action_points(status);
    CREATE INDEX IF NOT EXISTS idx_actions_parent ON action_points(parent_action_id);
    CREATE INDEX IF NOT EXISTS idx_progress_logs_action ON progress_logs(action_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_evidence_action ON completion_evidence(action_id);
    CREATE INDEX IF NOT EXISTS idx_extensions_action_status ON extension_requests(action_id, status);
    CREATE INDEX IF NOT EXISTS idx_extensions_approver_status ON extension_requests(approver_id, status);
    CREATE INDEX IF NOT EXISTS idx_notifications_created ON notification_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id, created_at DESC);
  `);
}

export { UPLOADS_DIR };
