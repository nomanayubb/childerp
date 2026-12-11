// Safe copy of the database while the app is running (SQLite "VACUUM INTO" takes a consistent snapshot).
//   node scripts/backup.mjs                  -> one backup now
//   node scripts/backup.mjs --every-hours 24 -> keep running and back up every 24 hours (used on the server)
// Backups go to data/backups (or BACKUP_DIR); the newest KEEP_BACKUPS (default 14) are kept.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.env.ERP_DATA_DIR?.trim() ? path.resolve(process.env.ERP_DATA_DIR) : path.join(process.cwd(), "data");
const dbFile = path.join(dataDir, path.basename(process.env.ERP_DB_FILE || "erp.db"));
const dir = process.env.BACKUP_DIR || path.join(dataDir, "backups");
const keep = Math.max(1, Number(process.env.KEEP_BACKUPS) || 14);

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

function backupOnce() {
  if (!fs.existsSync(dbFile)) { console.log(`[backup] no database at ${dbFile} yet, skipping`); return; }
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `erp-${stamp()}.db`);
  const db = new DatabaseSync(dbFile);
  try {
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  const files = fs.readdirSync(dir).filter((f) => /^erp-.*\.db$/.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, old));
  console.log(`[backup] ${new Date().toISOString()} saved ${target} (keeping newest ${keep})`);
}

const i = process.argv.indexOf("--every-hours");
if (i > 0) {
  const hours = Math.max(1, Number(process.argv[i + 1]) || 24);
  const run = () => { try { backupOnce(); } catch (e) { console.error("[backup] failed:", e.message); } };
  run();
  setInterval(run, hours * 3_600_000);
} else {
  backupOnce();
}
