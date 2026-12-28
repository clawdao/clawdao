/**
 * syncExternalMemories — Sub-Plan E (U4)
 *
 * Periodic sync of external agent session logs into clawdao's
 * shared products layer (`~/ClawDao/sessions/external/` — the legacy
 * `~/.clawdao/sessions/` tree is one-shot migrated by the sidecar's
 * `migrateLegacySessionsDir()` at startup).
 *
 * ## Sync algorithm
 *  1. For each registered adapter, enumerate its source dir.
 *  2. For each session file, read the adapter's "since cursor"
 *     (per-adapter mtime stored in the destination file header).
 *  3. Stream new entries (after the cursor) and append them as
 *     JSONL to the destination. The cursor is updated on success
 *     so the next run only fetches deltas.
 *  4. Adapters that fail (offline, missing dir, parse error) are
 *     skipped — sync must not block app startup.
 *
 * ## Why JSONL?
 * Pi's `SessionManager` reads JSONL natively; storing the
 * external digest in the same format means the CEO can later
 * `openSession('ext:opencode')` and replay history if needed
 * (the entries aren't `SessionMessageEntry`-shaped, but the
 * container is).
 *
 * ## Where it's called
 * - On app startup, via `startupSync()` (one-shot, awaited).
 * - On a 30-minute interval, via `schedulePeriodicSync()`.
 * - On demand from the UI (Settings → "Sync now").
 */
import { homeDir } from '@tauri-apps/api/path';
import { readDir, readTextFile, writeTextFile } from '@tauri-apps/plugin-fs';

import { getExternalSessionsDir } from '../storage';
import { opencodeSyncAdapter } from './adapters/opencodeSync';
import type { ExternalSyncAdapter, SyncEntry } from './types';

/** All registered adapters. Sub-Plan E ships OpenCode; future sub-plans
 *  (F-2) can add more. */
const ADAPTERS: ReadonlyArray<ExternalSyncAdapter> = [
  opencodeSyncAdapter,
];

const SYNC_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_MAX_PER_RUN = 50; // most-recent N entries per session

export interface SyncRunReport {
  adapter: string;
  ok: boolean;
  entries: number;
  filesScanned: number;
  error?: string;
  durationMs: number;
}

export interface SyncOptions {
  /** Override max entries to sync (default 50). */
  maxPerRun?: number;
  /** Override interval for the periodic scheduler. */
  intervalMs?: number;
}

interface CursorState {
  /** mtime (ms epoch) of the last successfully synced source file. */
  lastSourceMtime: number;
  /** Total entries written to the destination file. */
  totalEntries: number;
}

const DEFAULT_CURSOR: CursorState = { lastSourceMtime: 0, totalEntries: 0 };

function parseCursorFile(text: string): CursorState {
  if (!text.trim()) return { ...DEFAULT_CURSOR };
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { ...DEFAULT_CURSOR };
  // The first non-empty line MAY be a `# cursor: {...}` comment
  // we write ourselves. Look for it; fall back to defaults.
  const first = lines[0];
  if (first.startsWith('# cursor:')) {
    try {
      const parsed = JSON.parse(first.slice('# cursor:'.length).trim());
      return {
        lastSourceMtime: Number(parsed.lastSourceMtime) || 0,
        totalEntries: Number(parsed.totalEntries) || 0,
      };
    } catch {
      return { ...DEFAULT_CURSOR };
    }
  }
  return { ...DEFAULT_CURSOR };
}

function renderCursorLine(state: CursorState): string {
  return `# cursor: ${JSON.stringify(state)}\n`;
}

async function listSourceFiles(_adapter: ExternalSyncAdapter, dir: string): Promise<string[]> {
  try {
    const entries = await readDir(dir);
    return entries
      .filter((e) => e.isFile && e.name?.endsWith('.jsonl'))
      .map((e) => `${dir}/${e.name}`);
  } catch {
    return [];
  }
}

async function syncAdapter(adapter: ExternalSyncAdapter, maxPerRun: number): Promise<SyncRunReport> {
  const start = Date.now();
  const home = await homeDir();
  const sourceDir = adapter.resolveSourceDir(home);
  const outDir = await getExternalSessionsDir();
  const outFile = `${outDir}/${adapter.name}.jsonl`;

  let existing = '';
  try {
    existing = await readTextFile(outFile);
  } catch {
    existing = '';
  }
  const cursor = parseCursorFile(existing);
  const dataLines = existing
    .split('\n')
    .filter((l) => l.trim().length > 0 && !l.startsWith('# cursor:'));
  const alreadyHave = dataLines.length;

  const sourceFiles = await listSourceFiles(adapter, sourceDir);
  if (sourceFiles.length === 0) {
    return {
      adapter: adapter.name,
      ok: true,
      entries: 0,
      filesScanned: 0,
      durationMs: Date.now() - start,
    };
  }

  const collected: SyncEntry[] = [];
  for (const file of sourceFiles) {
    const entries = await adapter.parseFile(file, cursor.lastSourceMtime);
    for (const e of entries) {
      collected.push(e);
    }
  }
  // Most-recent N entries, sorted ascending by timestamp.
  collected.sort((a, b) => a.sourceMtime - b.sourceMtime);
  const newOnes = collected.slice(-maxPerRun);

  // Append to destination.
  const appended: string[] = [];
  for (const e of newOnes) {
    appended.push(JSON.stringify({ ...e, sourceCursorAtSync: Date.now() }));
  }
  const nextCursor: CursorState = {
    lastSourceMtime: newOnes.reduce(
      (acc, e) => Math.max(acc, e.sourceMtime),
      cursor.lastSourceMtime,
    ),
    totalEntries: alreadyHave + appended.length,
  };

  const out = renderCursorLine(nextCursor) + appended.join('\n') + (appended.length > 0 ? '\n' : '');
  try {
    await writeTextFile(outFile, out);
  } catch (e) {
    return {
      adapter: adapter.name,
      ok: false,
      entries: 0,
      filesScanned: sourceFiles.length,
      error: e instanceof Error ? e.message : String(e),
      durationMs: Date.now() - start,
    };
  }

  return {
    adapter: adapter.name,
    ok: true,
    entries: appended.length,
    filesScanned: sourceFiles.length,
    durationMs: Date.now() - start,
  };
}

/**
 * Run a one-shot sync across all registered adapters.
 * Failures are reported per-adapter; the overall call never throws.
 */
export async function runSyncOnce(options: SyncOptions = {}): Promise<SyncRunReport[]> {
  const maxPerRun = options.maxPerRun ?? DEFAULT_MAX_PER_RUN;
  const reports: SyncRunReport[] = [];
  for (const adapter of ADAPTERS) {
    try {
      const report = await syncAdapter(adapter, maxPerRun);
      reports.push(report);
    } catch (e) {
      reports.push({
        adapter: adapter.name,
        ok: false,
        entries: 0,
        filesScanned: 0,
        error: e instanceof Error ? e.message : String(e),
        durationMs: 0,
      });
    }
  }
  return reports;
}

/** Hook used at app startup. Never throws. */
export async function startupSync(): Promise<SyncRunReport[]> {
  try {
    return await runSyncOnce();
  } catch (e) {
    console.warn('[syncExternalMemories] startup sync failed:', e);
    return [];
  }
}

let _interval: ReturnType<typeof setInterval> | null = null;

/**
 * Begin periodic sync. Idempotent: a second call replaces the
 * existing interval. Returns a teardown function.
 */
export function schedulePeriodicSync(options: SyncOptions = {}): () => void {
  if (_interval) clearInterval(_interval);
  const intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  _interval = setInterval(() => {
    void runSyncOnce(options).catch((e) =>
      console.warn('[syncExternalMemories] periodic sync failed:', e),
    );
  }, intervalMs);
  return () => {
    if (_interval) {
      clearInterval(_interval);
      _interval = null;
    }
  };
}

/** Test seam: registered adapters (for direct testing). */
export function _getAdaptersForTest(): ReadonlyArray<ExternalSyncAdapter> {
  return ADAPTERS;
}
