import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, '..', 'data');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');

export function listDatabaseBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  return fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => f.endsWith('.db'))
    .map((name) => {
      const stat = fs.statSync(path.join(BACKUPS_DIR, name));
      return { name, size_bytes: stat.size, created_at: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function createDatabaseBackup({ keepLast = 7 } = {}) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `meetgov-backup-${stamp}.db`;
  const targetPath = path.join(BACKUPS_DIR, filename);

  // Use SQLite VACUUM INTO for a consistent hot snapshot without locking writes
  const escaped = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  // Prune older snapshots beyond retention cap
  const all = listDatabaseBackups();
  if (all.length > keepLast) {
    for (const old of all.slice(keepLast)) {
      try {
        fs.unlinkSync(path.join(BACKUPS_DIR, old.name));
      } catch {}
    }
  }

  const stat = fs.statSync(targetPath);
  return { name: filename, size_bytes: stat.size, created_at: stat.mtime.toISOString(), total_kept: Math.min(all.length, keepLast) };
}
