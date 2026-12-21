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

export function hashPassword(password) {
  return crypto.createHash('sha256').update(`meetgov_salt:${password}`).digest('hex');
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
      avatar_url TEXT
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
  try { db.exec('ALTER TABLE meetings ADD COLUMN next_meeting_id TEXT'); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN transcript TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN ai_summary TEXT DEFAULT ''"); } catch {}
  try { db.exec("ALTER TABLE meeting_recordings ADD COLUMN ai_suggestions_json TEXT DEFAULT '{}'"); } catch {}
}

export { UPLOADS_DIR };
