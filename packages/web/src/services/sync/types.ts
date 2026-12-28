/**
 * services/sync — Sub-Plan E (U4)
 *
 * Periodic sync of external agent session logs into clawdao's
 * shared products layer (`~/ClawDao/sessions/external/`).
 *
 * Today the clawdao Pi runtime is the primary agent, but users
 * still have years of history in OpenClaw / OpenCode / etc. We
 * periodically re-ingest a digest of those sessions so:
 *  - the CEO can reference past work (`kb_search`, `dispatch_to_employee`)
 *  - context survives when users switch from one agent to the other
 *
 * Each `ExternalSyncAdapter` knows how to read *one* external
 * agent's session files and produce a normalized stream of
 * `SyncEntry` records. The framework (`syncExternalMemories.ts`)
 * composes the streams and writes them as append-only JSONL
 * under `~/ClawDao/sessions/external/<name>.jsonl` (the legacy
 * `~/.clawdao/sessions/` tree is one-shot migrated by the sidecar's
 * `migrateLegacySessionsDir()` at startup).
 *
 * Incremental sync: each `SyncEntry` carries the source file's
 * mtime + the line offset it was read from. The next run skips
 * entries it has already written.
 */
export interface SyncEntry {
  /** Source file path (for debugging). */
  sourceFile: string;
  /** Source agent name (e.g. `opencode`). */
  sourceAgent: string;
  /** Source session id (preserved for traceability). */
  sourceSessionId: string;
  /** Source mtime (ms since epoch). Used to skip stale re-reads. */
  sourceMtime: number;
  /** Line offset inside the source JSONL (1-based, header excluded). */
  sourceLine: number;
  /** Free-form timestamp from the source. */
  timestamp: string;
  /** Role: 'user' | 'assistant' | 'tool' | 'system'. */
  role: 'user' | 'assistant' | 'tool' | 'system';
  /** Plain-text content. */
  content: string;
  /** Optional metadata preserved from the source. */
  metadata?: Record<string, unknown>;
}

export interface ExternalSyncAdapter {
  /** Stable id (used as the destination filename). */
  readonly name: string;
  /** Glob/path pattern of source session files. */
  readonly sessionGlob: string;
  /**
   * Resolve the absolute source directory at runtime.
   * Renderer-safe: takes the home dir (from Tauri homeDir()).
   */
  resolveSourceDir(home: string): string;
  /**
   * Parse a single source file and return the messages found
   * after `sinceMtime` (or all, if `sinceMtime` is undefined).
   */
  parseFile(
    filePath: string,
    sinceMtime: number | undefined,
  ): Promise<SyncEntry[]>;
}
