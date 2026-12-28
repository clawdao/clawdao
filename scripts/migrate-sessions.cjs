#!/usr/bin/env node
// @ts-check
/**
 * scripts/migrate-sessions.ts — Sub-Plan E (U3)
 *
 * One-shot migration: read `SessionRecord` + `MessageRecord` rows
 * from the clawdao SQLite database (`~/.clawdao/clawdao.db`) and
 * write each session as a Pi-compatible JSONL file under
 * `~/.clawdao/sessions/`. Run once after Sub-Plan D ships; after
 * the migration, the SQLite `sessions` and `messages` tables (and
 * the `db_*_session` / `db_get_messages` Tauri commands) can be
 * removed.
 *
 * Usage:
 *   node --experimental-sqlite scripts/migrate-sessions.ts
 *   node --experimental-sqlite scripts/migrate-sessions.ts --dry-run
 *   node --experimental-sqlite scripts/migrate-sessions.ts --db <path> --out <dir>
 *
 * Exit codes:
 *   0 — migration completed (even with skipped sessions)
 *   1 — fatal error (DB not readable, output dir not writable, etc.)
 *
 * Output:
 *   - One JSONL file per session under the output dir.
 *   - First line of each file: a Pi `SessionHeader` entry
 *     (`{"type":"session","id":...,"timestamp":...,"cwd":...}`).
 *   - Subsequent lines: messages, mapped to Pi's `SessionMessageEntry`
 *     shape where reasonable. The original SQLite `role` is preserved
 *     as `message.role` so the existing CEO Chat UI keeps working.
 *   - A migration report is written to stdout (and a JSON copy to
 *     `migration-report.json` next to the output).
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// ── CLI arg parsing ──────────────────────────────────────────────────

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && i + 1 < args.length) return args[i + 1];
  return fallback;
}

const DRY_RUN = args.includes('--dry-run');
const DB_PATH = flag('db', path.join(os.homedir(), '.clawdao', 'clawdao.db'));
const OUT_DIR = flag('out', path.join(os.homedir(), '.clawdao', 'sessions'));
const BACKUP_PATH = flag(
  'backup',
  path.join(
    os.homedir(),
    '.clawdao',
    `clawdao.db.bak.${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
  ),
);

// ── Logging helpers ──────────────────────────────────────────────────

function log(msg) {
  process.stdout.write(`[migrate-sessions] ${msg}\n`);
}
function warn(msg) {
  process.stderr.write(`[migrate-sessions] WARN: ${msg}\n`);
}
function err(msg) {
  process.stderr.write(`[migrate-sessions] ERROR: ${msg}\n`);
}

// ── Validation ───────────────────────────────────────────────────────

if (!fs.existsSync(DB_PATH)) {
  err(`SQLite database not found at ${DB_PATH}. Nothing to migrate.`);
  process.exit(0);
}
if (DRY_RUN) log('--dry-run: no files will be written');

// Make sure the output directory exists (and skip on dry-run if missing).
if (!DRY_RUN) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
}

// Backup the SQLite DB before touching anything. This is the rollback
// path for the "数据丢失" risk in the sub-plan risk table.
if (!DRY_RUN && !fs.existsSync(BACKUP_PATH)) {
  try {
    fs.copyFileSync(DB_PATH, BACKUP_PATH);
    log(`Backed up SQLite to ${BACKUP_PATH}`);
  } catch (e) {
    err(`Failed to back up SQLite: ${e.message}`);
    process.exit(1);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────

/** Escape a string for safe JSONL serialization. */
function jsonl(obj) {
  return JSON.stringify(obj) + '\n';
}

/** Build a Pi `SessionHeader` entry from a SQLite row. */
function buildHeader(row) {
  return {
    type: 'session',
    version: 3,
    id: row.id,
    timestamp: row.created_at ?? new Date().toISOString(),
    cwd: `clawdao-migrated:${row.id}`,
  };
}

/** Build a Pi-style message entry. We preserve the original
 *  `role` so the existing CEO Chat UI keeps working — Sub-Plan E
 *  is "delete SQLite", not "re-shape the data model". */
function buildMessage(msg) {
  return {
    type: 'message',
    id: msg.id,
    parentId: null, // linear history; Pi will assign ids on next append
    timestamp: msg.created_at ?? new Date().toISOString(),
    message: {
      role: msg.role, // 'user' | 'agent' | 'system' — unchanged
      content: msg.content ?? '',
      // Stash original metadata under `details` so future Pi features
      // (model_change, tool_call) can find the agent_id/agent_name
      // without re-parsing the content.
      details: {
        agentId: msg.agent_id ?? null,
        agentName: msg.agent_name ?? null,
        source: 'migrated-from-sqlite',
      },
    },
  };
}

/** Decide a safe filename for a session. We don't use the raw id
 *  because Pi's SessionManager encodes the path; instead, mirror
 *  the same `sessions/<id>.jsonl` shape that storage.ts uses. */
function sessionFilePath(id) {
  // Sanitize: ids in the existing data are UUIDs, but be defensive.
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(OUT_DIR, `${safe}.jsonl`);
}

// ── Main migration ───────────────────────────────────────────────────

const report = {
  startedAt: new Date().toISOString(),
  dryRun: DRY_RUN,
  dbPath: DB_PATH,
  outDir: OUT_DIR,
  backupPath: DRY_RUN ? null : BACKUP_PATH,
  totals: { sessions: 0, messages: 0 },
  sessions: [],
};

let db;
try {
  db = new DatabaseSync(DB_PATH, { readOnly: true });
} catch (e) {
  err(`Failed to open SQLite database: ${e.message}`);
  process.exit(1);
}

let sessionRows;
try {
  // Sub-Plan E (U3) verification: "all SQLite sessions" — we read
  // them in updated_at DESC order so the most-recently-touched
  // session is processed first; the order doesn't change the
  // content, but it's easier to debug when something goes wrong.
  sessionRows = db
    .prepare(
      'SELECT id, title, agent_ids, character_id, avatar_type, avatar_model_url, knowledge_base_ids, created_at, updated_at FROM sessions ORDER BY updated_at DESC',
    )
    .all();
} catch (e) {
  err(`Failed to read sessions table: ${e.message}`);
  process.exit(1);
}

log(`Found ${sessionRows.length} session(s) in SQLite`);

for (const row of sessionRows) {
  const sessionResult = {
    id: row.id,
    status: 'ok',
    file: null,
    messagesWritten: 0,
    error: null,
  };

  let messageRows;
  try {
    messageRows = db
      .prepare(
        'SELECT id, session_id, role, agent_id, agent_name, content, created_at FROM messages WHERE session_id = ?1 ORDER BY created_at ASC',
      )
      .all(row.id);
  } catch (e) {
    sessionResult.status = 'failed';
    sessionResult.error = `Failed to read messages: ${e.message}`;
    warn(`[${row.id}] ${sessionResult.error}`);
    report.sessions.push(sessionResult);
    continue;
  }

  const file = sessionFilePath(row.id);
  sessionResult.file = file;

  if (DRY_RUN) {
    sessionResult.messagesWritten = messageRows.length;
    report.sessions.push(sessionResult);
    report.totals.sessions += 1;
    report.totals.messages += messageRows.length;
    continue;
  }

  // Build the JSONL content. We use a temp file + rename to keep
  // the destination atomic — a partial write would otherwise be
  // visible to Pi on next open.
  const tmp = `${file}.tmp`;
  try {
    const lines = [jsonl(buildHeader(row))];
    for (const m of messageRows) {
      if (m.content == null) {
        // Sub-Plan E spec: "content 为 null → 跳过并记录"
        warn(`[${row.id}] skipping message ${m.id} (null content)`);
        continue;
      }
      lines.push(jsonl(buildMessage(m)));
      sessionResult.messagesWritten += 1;
    }
    fs.writeFileSync(tmp, lines.join(''), 'utf8');
    fs.renameSync(tmp, file);
    report.totals.sessions += 1;
    report.totals.messages += sessionResult.messagesWritten;
    report.sessions.push(sessionResult);
  } catch (e) {
    sessionResult.status = 'failed';
    sessionResult.error = e.message;
    warn(`[${row.id}] migration failed: ${e.message}`);
    report.sessions.push(sessionResult);
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

db.close();

report.finishedAt = new Date().toISOString();
const failedCount = report.sessions.filter((s) => s.status === 'failed').length;
log(
  `Migration complete: ${report.totals.sessions} session(s), ${report.totals.messages} message(s), ${failedCount} failure(s)`,
);
if (failedCount > 0) {
  warn('Some sessions failed. See report for details.');
}

if (!DRY_RUN) {
  const reportPath = path.join(OUT_DIR, 'migration-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  log(`Report written to ${reportPath}`);
} else {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}
