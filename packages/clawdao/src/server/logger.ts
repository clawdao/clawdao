/**
 * src/logger.ts — single shared logger for the agent-server sidecar.
 *
 * - stdout: human-readable (pino-pretty). Tauri inherits stdout, so this
 *   stream flows through to the terminal that launched the desktop app
 *   (`services/embedded.rs:410` → `Stdio::inherit()`).
 * - file:   JSON lines at one of:
 *             • `agent-server.log`            (default — single file,
 *                                               grows forever; operator
 *                                               is expected to manage
 *                                               retention with logrotate
 *                                               or a wrapper script)
 *             • `agent-server-YYYY-MM-DD.log` (when `CLAWDAO_LOG_DAILY=1`
 *                                               — opt-in daily partition,
 *                                               one file per calendar day,
 *                                               auto-rolls at midnight)
 *
 *   The old default was daily partitioning, but every Tauri relaunch
 *   produced a fresh file that opened with the same handful of
 *   `Ready.` lines — the user's screenshot of
 *   `agent-server-2026-07-17.log` on 2026-07-18 showed three
 *   duplicate boot blocks. Single-file is the new default so the user
 *   can grep across restarts; daily is opt-in for ops who need long
 *   runs to not bloat one file.
 *
 *   The renderer fetches whatever file `getLogFilePath()` returns via
 *   `GET /api/logs` (auth) and the user can `tail -f` it from any
 *   device with shell access.
 *
 * Log directory resolution (top wins):
 *   1. `CLAWDAO_LOG_DIR` env — operator override.
 *   2. Dev build — entry script lives under `<repo>/target/debug/...`, so
 *      we write to `<repo>/logs/` (project-local, easy to grep & gitignore).
 *   3. Prod build — falls back to `~/.clawdao/logs/` (system config root).
 *
 * Honour `LOG_LEVEL` env var (default `info`). All Bun processes in this
 * sidecar route through this module — `pi-runtime.ts`, `cron-service.ts`,
 * `memory-cron.ts`, `launcher.ts`, etc. — so there is exactly one sink.
 */
import pino from 'pino';
import pretty from 'pino-pretty';
import { appendFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { getClawdaoConfigHome } from './paths';

// pino's CJS module re-exposes `multistream` as a property of the default
// export. Pull it off so ESM/CJS interop stays consistent.
type Stream = { write: (s: string) => void };
const multistream = (pino as unknown as {
  multistream: (streams: Array<Stream | { level?: string; stream: Stream }>) => Stream;
}).multistream;

// ── log directory resolution ─────────────────────────────────────────

/** `<repo>/logs` for the dev build, `~/.clawdao/logs` for prod.
 *  `CLAWDAO_LOG_DIR` env wins either way. */
function resolveLogDir(): string {
  const override = process.env.CLAWDAO_LOG_DIR;
  if (override && override.trim()) return resolve(override);

  // Dev mode: `tauri dev` runs the launcher directly from source at
  // `apps/desktop/src-tauri/resources/embedded/agent-server/src/launcher.ts`
  // (see services/embedded.rs `find_manifest_path` — walk-up cwd fallback).
  // Walk up from the entry until we cross the repo root.
  const entry = process.argv[1] ?? '';
  const srcMarker = `${sep}apps${sep}desktop${sep}src-tauri${sep}resources${sep}embedded${sep}`;
  const srcIdx = entry.lastIndexOf(srcMarker);
  if (srcIdx > 0) {
    const repo = entry.slice(0, srcIdx);
    return join(repo, 'logs');
  }
  // Older fallback: bundled dev build at `<repo>/target/debug/embedded/...`.
  const bundledIdx = entry.lastIndexOf(`${sep}target${sep}debug${sep}`);
  if (bundledIdx > 0) {
    const repo = entry.slice(0, bundledIdx);
    return join(repo, 'logs');
  }
  // ponytail: sidecar logs are system-config material — same dot-folder
  // convention as the auth token. Pre-2026-07-22 this routed through
  // `getClawdaoHome()` ('workspace' subdir), which silently mixed sidecar
  // logs into the user-data tree.
  return join(getClawdaoConfigHome(), 'logs');
}

const LOG_DIR = resolveLogDir();

function todayStamp(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Returns the active log file path.
 *
 * Default = `<LOG_DIR>/agent-server.log` (single growing file).
 * Set `CLAWDAO_LOG_DAILY=1` to switch to daily partitioning:
 *   `<LOG_DIR>/agent-server-YYYY-MM-DD.log` — recomputed per call so the
 *   date rolls forward at midnight even on long-lived sidecars.
 */
export function getLogFilePath(): string {
  if (process.env.CLAWDAO_LOG_DAILY === '1') {
    return join(LOG_DIR, `agent-server-${todayStamp()}.log`);
  }
  return join(LOG_DIR, 'agent-server.log');
}

/** Always returns the active log directory (useful for the FE/help panel). */
export function getLogDir(): string {
  return LOG_DIR;
}

/** mkdir -p the log directory; ignore if it already exists. */
function ensureLogDir(): void {
  if (!existsSync(LOG_DIR)) {
    mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  }
}

/** Tiny append-stream that lazily picks up the new day's file at midnight. */
const fileWriter = {
  write(chunk: string): void {
    ensureLogDir();
    try {
      appendFileSync(getLogFilePath(), chunk);
    } catch {
      /* disk full / perms — never crash the sidecar because logging broke */
    }
  },
};

// ── sinks ────────────────────────────────────────────────────────────

const level = process.env.LOG_LEVEL ?? 'info';

// pretty → stdout (terminal). JSON → file. multistream fans the same
// record to both, so what you see in the terminal matches the file 1:1.
const logger = pino(
  { level, base: { service: 'agent-server' } },
  multistream([
    pretty({
      colorize: process.stdout.isTTY === true,
      translateTime: 'HH:MM:ss.l',
      ignore: 'pid,hostname,service',
      singleLine: false,
    }) as unknown as Stream,
    fileWriter,
  ]),
);

export default logger;
export { logger };
