/**
 * opencodeSync — Sub-Plan E (U4)
 *
 * Reads OpenCode's session JSONL files and produces a normalized stream
 * of `SyncEntry` records.
 *
 * OpenCode stores sessions at
 *   ~/.opencode/agent/sessions/<sessionId>.jsonl
 *
 * The JSONL shape is Pi-compatible (header + append-only entries);
 * we only extract `message` entries with a non-empty `role` +
 * `content`, dropping tool_call / tool_result / compaction /
 * branch_summary entries to keep the digest cheap to read.
 */
import type { ExternalSyncAdapter, SyncEntry } from '../types';

interface PiSessionEntry {
  type?: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  message?: {
    role?: string;
    content?: unknown;
  };
}

function extractContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object' && 'text' in block) {
          const t = (block as { text?: unknown }).text;
          return typeof t === 'string' ? t : '';
        }
        return '';
      })
      .filter((s) => s.length > 0)
      .join('\n');
  }
  if (content && typeof content === 'object' && 'text' in content) {
    const t = (content as { text?: unknown }).text;
    return typeof t === 'string' ? t : '';
  }
  return '';
}

function mapRole(raw: string | undefined): SyncEntry['role'] | null {
  switch (raw) {
    case 'user':
    case 'human':
      return 'user';
    case 'assistant':
    case 'agent':
    case 'model':
      return 'assistant';
    case 'tool':
    case 'tool_result':
      return 'tool';
    case 'system':
      return 'system';
    default:
      return null;
  }
}

export const opencodeSyncAdapter: ExternalSyncAdapter = {
  name: 'opencode',
  sessionGlob: 'agent/sessions/*.jsonl',
  resolveSourceDir(home: string): string {
    return `${home}/.opencode/agent/sessions`;
  },
  async parseFile(filePath: string, sinceMtime: number | undefined): Promise<SyncEntry[]> {
    const out: SyncEntry[] = [];
    let text: string;
    try {
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      text = await readTextFile(filePath);
    } catch {
      return [];
    }
    if (!text) return [];

    const sessionId = filePath.split('/').pop()?.replace(/\.jsonl$/, '') ?? 'unknown';
    const lines = text.split('\n');
    let lineNo = 0;
    for (const line of lines) {
      lineNo += 1;
      const trimmed = line.trim();
      if (!trimmed) continue;
      let entry: PiSessionEntry;
      try {
        entry = JSON.parse(trimmed) as PiSessionEntry;
      } catch {
        continue;
      }
      if (entry.type !== 'message' || !entry.message) continue;
      const role = mapRole(entry.message.role);
      if (!role) continue;
      const content = extractContent(entry.message.content);
      if (content.length === 0) continue;
      const ts = entry.timestamp ?? new Date().toISOString();
      const mtime = Date.parse(ts);
      if (sinceMtime !== undefined && Number.isFinite(mtime) && mtime < sinceMtime) {
        continue;
      }
      out.push({
        sourceFile: filePath,
        sourceAgent: 'opencode',
        sourceSessionId: sessionId,
        sourceMtime: mtime || Date.now(),
        sourceLine: lineNo,
        timestamp: ts,
        role,
        content,
        metadata: { id: entry.id ?? null, parentId: entry.parentId ?? null },
      });
    }
    return out;
  },
};