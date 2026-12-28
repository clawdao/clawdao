/**
 * services/appDock/dragPayload.ts — Plan fix-01 (v1.0.29) · ADR-039 · W3
 *
 * The internal file-drag protocol that ships between the file
 * tree (FileList) and the chat input (ChatShell /
 * useAttachmentPicker). Replaces the previous `text/plain` +
 * JSON encoding (plan §6.4), which had two real bugs:
 *
 *   1. It only carried files (directories were not draggable).
 *   2. The JSON payload was plain text, so a sloppy drop handler
 *      could insert the raw JSON into the prompt.
 *
 * The new protocol uses a dedicated MIME type
 * `application/x-clawdao-file` so a well-behaved drop handler
 * recognises it before falling back to text. A short, human-
 * readable `text/plain` label is set in parallel as a
 * debugging aid only — consumers MUST prefer the custom MIME
 * (plan §6.2).
 *
 * 2026-09-10 — W3: initial implementation. The drop site is
 * ChatShell (CEO + session panel inputs); the drag site is
 * `FileList` (current-app + space scope). Other file-tree
 * components (DirectoryTree, FileList inside a directory pane)
 * are not draggable in W3 — only the central list view.
 */
import type { FsEntry } from '../../store/slices/file.slice';

/** Dedicated MIME so the drop handler can detect internal drags
 *  before falling back to `text/plain`. */
export const CLAWDAO_FILE_MIME = 'application/x-clawdao-file';

/** Schema version. Bump on any breaking change to the payload. */
export const CLAWDAO_FILE_VERSION = 1 as const;

export interface ClawDaoDragPayload {
  version: typeof CLAWDAO_FILE_VERSION;
  /** Which scope the drag originated from. The drop site uses
   *  this to seed `currentAppPath` / `spaceRootPath` for the
   *  ownership resolver without re-reading the store. */
  source: 'current-app' | 'space';
  /** Absolute root path of the scope (e.g. workspace root for
   *  `space`, the bound app path for `current-app`). */
  rootPath: string;
  /** Absolute path of the dragged file / directory. */
  path: string;
  /** Display name. May differ from `basename(path)` on case-
   *  insensitive filesystems; the chat input shows this. */
  name: string;
  /** Whether the entry is a directory. */
  isDir: boolean;
}

export type ClawDaoDragPayloadList = ClawDaoDragPayload[];

/**
 * Build a single-file / single-directory drag payload.
 * `scope` is the FileScope the drag originated from.
 */
export function makeDragPayload(
  scope: 'current-app' | 'space',
  rootPath: string,
  entry: FsEntry
): ClawDaoDragPayload {
  return {
    version: CLAWDAO_FILE_VERSION,
    source: scope,
    rootPath,
    path: entry.path,
    name: entry.name,
    isDir: entry.is_dir,
  };
}

/**
 * Encode one or more payloads to a `DataTransfer`-friendly JSON
 * string. We always emit an ARRAY — even for a single entry —
 * so the wire format is uniform and consumers can iterate.
 */
export function encodeDragPayload(payloads: ClawDaoDragPayload[]): string {
  return JSON.stringify(payloads);
}

/**
 * Decode the JSON payload from a `DataTransfer.getData(MIME)`
 * call. Returns `null` on:
 *   - JSON parse failure
 *   - schema version mismatch
 *   - shape mismatch (not an array, missing required fields)
 *
 * Validation is intentionally strict: dropping a stale or
 * malformed drag should be a no-op, never crash the input.
 */
export function decodeDragPayload(raw: string | null | undefined): ClawDaoDragPayload[] | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: ClawDaoDragPayload[] = [];
  for (const item of parsed) {
    if (!isValidPayload(item)) return null;
    out.push(item as ClawDaoDragPayload);
  }
  return out;
}

function isValidPayload(p: unknown): boolean {
  if (typeof p !== 'object' || p === null) return false;
  const obj = p as Record<string, unknown>;
  if (obj.version !== CLAWDAO_FILE_VERSION) return false;
  if (obj.source !== 'current-app' && obj.source !== 'space') return false;
  if (typeof obj.rootPath !== 'string') return false;
  if (typeof obj.path !== 'string') return false;
  if (typeof obj.name !== 'string') return false;
  if (typeof obj.isDir !== 'boolean') return false;
  return true;
}
