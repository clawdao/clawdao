/**
 * glob skill — Sub-Plan F-2 (U1)
 *
 * Recursively finds files under a directory matching a glob pattern.
 * Supports `**`, `*`, `?`, and bracket ranges. The default transport
 * uses Tauri's `list_directory` command for safe, root-bounded access.
 *
 * Pattern semantics (a small subset of standard glob):
 *  - `*`     matches any sequence of non-`/` characters
 *  - `**`    matches any sequence including `/`
 *  - `?`     matches a single non-`/` character
 *  - `[abc]` matches a single character from the bracket set
 *
 * Notes:
 *  - 5000-file hard cap to keep the response bounded.
 *  - 1 MiB per-file filter (skip larger files implicitly — listing only).
 *  - Sub-Plan C risk-mitigation: 5 s wall-clock timeout via AbortSignal.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

export interface GlobMatch {
  path: string;
  isDir: boolean;
}

export interface GlobTransport {
  listDir(path: string): Promise<GlobMatch[]>;
}

const DEFAULT_EXCLUDES = ['.git', 'node_modules', 'dist', '.next', 'target', '.clawdao'];

export interface GlobOptions {
  transport?: GlobTransport;
}

const parameters: TSchema = Type.Object({
  pattern: Type.String({ description: 'glob 模式（如 "**/*.ts"、"src/**/index.*"）' }),
  path: Type.String({ description: '搜索根目录（绝对路径）' }),
  exclude: Type.Optional(
    Type.Array(Type.String(), { description: '要排除的目录名（默认 .git/node_modules/dist 等）' }),
  ),
  maxResults: Type.Optional(
    Type.Number({ description: '最多返回的结果数，默认 5000', minimum: 1, maximum: 50000 }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: '搜索总超时（毫秒），默认 5000', minimum: 100, maximum: 60000 }),
  ),
});

export function createGlobTool(options: GlobOptions = {}): ToolDefinition {
  const transport = options.transport ?? createDefaultGlobTransport();
  return {
    name: 'glob',
    label: 'Glob',
    description:
      '在指定目录下递归查找匹配 glob 模式的文件（支持 **、*、?、[]）。返回文件相对路径列表。适合在动手修改前先定位文件。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
      externalSignal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as {
        pattern?: unknown;
        path?: unknown;
        exclude?: unknown;
        maxResults?: unknown;
        timeoutMs?: unknown;
      };
      if (typeof p.pattern !== 'string' || p.pattern.length === 0) {
        return encodeError('glob', 'INVALID_PATTERN', 'pattern 必须是非空字符串');
      }
      if (typeof p.path !== 'string' || p.path.length === 0) {
        return encodeError('glob', 'INVALID_PATH', 'path 必须是非空字符串');
      }
      const exclude = Array.isArray(p.exclude)
        ? (p.exclude as unknown[]).filter((s): s is string => typeof s === 'string')
        : DEFAULT_EXCLUDES;
      const maxResults = clampInt(p.maxResults, 1, 50000, 5000);
      const timeoutMs = clampInt(p.timeoutMs, 100, 60000, 5000);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const signal = externalSignal ?? controller.signal;
      externalSignal?.addEventListener('abort', () => controller.abort());

      try {
        const matcher = compileGlob(p.pattern);
        const matches: GlobMatch[] = [];
        const excluded = new Set(exclude);
        const stack: string[] = [p.path];
        let truncated = false;

        while (stack.length > 0) {
          if (signal.aborted || matches.length >= maxResults) {
            truncated = true;
            break;
          }
          const dir = stack.pop() as string;
          let entries: GlobMatch[];
          try {
            entries = await transport.listDir(dir);
          } catch {
            continue; // Skip unreadable dirs.
          }
          for (const entry of entries) {
            if (excluded.has(entry.path.split(/[\\/]/).pop() ?? '')) continue;
            if (entry.isDir) {
              stack.push(entry.path);
              continue;
            }
            // Match the *relative* path against the glob.
            const rel = toRelative(p.path, entry.path);
            if (matcher(rel)) {
              matches.push({ path: entry.path, isDir: false });
              if (matches.length >= maxResults) {
                truncated = true;
                break;
              }
            }
          }
        }

        const text = JSON.stringify({
          matches,
          stats: {
            scanned: true,
            truncated,
            count: matches.length,
          },
        });
        return {
          content: [{ type: 'text' as const, text }],
          details: { count: matches.length, truncated },
        };
      } catch (err) {
        return encodeError('glob', 'GLOB_FAILED', err instanceof Error ? err.message : String(err));
      } finally {
        clearTimeout(timer);
      }
    },
  } as unknown as ToolDefinition;
}

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

function clampInt(value: unknown, lo: number, hi: number, def: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

function toRelative(root: string, full: string): string {
  // ⭐ v1.0.39 跨平台口径（§13）：sidecar 在 Windows 上对「绝对路径入参」会回
  //   反斜杠形态，这里两种都认；输出的相对路径统一 `/` 供 glob 规则匹配。
  const normalize = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const r = normalize(root);
  const f = normalize(full);
  if (f.startsWith(r + '/')) return f.slice(r.length + 1);
  if (f === r) return '';
  return full;
}

/**
 * Compile a glob pattern into a regex. Implementation: escape regex
 * meta-characters, then translate `**`, `*`, `?`, `[...]` segments.
 * The semantics here are intentionally simple (no negation, no extglob);
 * full bash-style globbing is out of scope for F-2.
 */
function compileGlob(pattern: string): (rel: string) => boolean {
  let src = '';
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i] ?? '';
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        src += '.*';
        i += 2;
        // Consume an optional trailing slash so `**/*.ts` works.
        if (pattern[i] === '/') i++;
      } else {
        src += '[^/]*';
        i++;
      }
    } else if (c === '?') {
      src += '[^/]';
      i++;
    } else if (c === '[') {
      // Pass through the bracket expression verbatim.
      const end = pattern.indexOf(']', i);
      if (end === -1) {
        src += escapeRegex(c);
        i++;
      } else {
        src += pattern.slice(i, end + 1);
        i = end + 1;
      }
    } else {
      src += escapeRegex(c);
      i++;
    }
  }
  const re = new RegExp('^' + src + '$');
  return (rel) => re.test(rel);
}

function escapeRegex(c: string): string {
  return /[.+^${}()|\\]/.test(c) ? '\\' + c : c;
}

/**
 * Default transport: route every directory listing through Tauri's
 * `list_directory` command. The Tauri side already enforces a root
 * boundary, so a compromised LLM can't escape.
 */
export function createDefaultGlobTransport(): GlobTransport {
  return {
    async listDir(path) {
      try {
        const { invoke } = await import('@/services/tauri');
        const result = await invoke<Array<{ name: string; path: string; is_dir: boolean }>>(
          'list_directory',
          { path },
        );
        return result.map((e) => ({ path: e.path, isDir: e.is_dir }));
      } catch {
        return [];
      }
    },
  };
}
