/**
 * grep skill — Sub-Plan F-2 (U1)，**v1.0.38 / plan 166 W0-5 改为委托 sidecar**。
 *
 * Plain-text content search across files. Unlike `code_search` (which
 * takes a regex and is tuned for symbol lookups), `grep` takes a literal
 * string and is tuned for "find which file contains this phrase".
 *
 * ## ⭐ W0-5 改了什么（2026-12-05）
 *
 * 以前这个文件**自己**遍历 `list_directory` + `read_text_file` 再逐行 `includes`：
 *
 * 1. **没有越界防护** —— 调 `list_directory` / `read_text_file` 时**不带 `root`**
 *    ⇒ 走的是「无防护的旧形状」；
 * 2. **匹配实现有两份** —— 与 `code_search` 各写一遍。
 *
 * ⇒ 现在**匹配只有 sidecar `search_content` 一份**（`commands/fs.ts#searchContent`，
 * 带 `root` 越界防护、跳 `.trash`、跳二进制、软链越界不跟）。
 * 本文件只保留：**参数 schema / 校验 / 错误码 / 输出形状**。
 *
 * ⚠️ 输出形状保持不变：`matches[].file` 仍是**绝对路径**（调用方一直这么用），
 * sidecar 返回相对 root 的路径 ⇒ 默认 transport 里重新拼上 root。
 *
 * ## Constraints（原样保留，交给 sidecar 强制）
 * - 5 s wall-clock timeout（`timeoutMs`）。
 * - 跳过大于 1 MiB 的文件（`maxFileBytes`）。
 * - 跳过 `.git`, `node_modules`, `dist`, `.next`, `target`, `.clawdao`（`exclude`）。
 * - 命中上限 500（`limit`）。
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

import { searchContent } from '../search/contentSearch';

export interface GrepMatch {
  file: string;
  line: number;
  text: string;
}

export interface GrepSearchParams {
  root: string;
  query: string;
  caseSensitive: boolean;
  exclude: string[];
  maxFiles: number;
  timeoutMs: number;
  limit: number;
  signal?: AbortSignal;
}

export interface GrepSearchOutcome {
  matches: GrepMatch[];
  scannedFiles: number;
  truncated: boolean;
}

/**
 * ⭐ transport 只剩一个 `search`：枚举 + 读文件 + 逐行匹配**全在 sidecar**。
 * 保留注入点是为了测试（不依赖真 sidecar）。
 */
export interface GrepTransport {
  search(params: GrepSearchParams): Promise<GrepSearchOutcome>;
}

const DEFAULT_EXCLUDES = ['.git', 'node_modules', 'dist', '.next', 'target', '.clawdao'];
const MAX_MATCHES = 500;

export interface GrepOptions {
  transport?: GrepTransport;
}

const parameters: TSchema = Type.Object({
  query: Type.String({ description: '要查找的文本片段（字面字符串，非正则）' }),
  path: Type.String({ description: '搜索根目录（绝对路径）' }),
  exclude: Type.Optional(
    Type.Array(Type.String(), { description: '要排除的目录名（默认 .git/node_modules/dist 等）' }),
  ),
  caseSensitive: Type.Optional(Type.Boolean({ description: '是否区分大小写，默认 true' })),
  maxFiles: Type.Optional(
    Type.Number({ description: '最多访问的文件数，默认 1000', minimum: 1, maximum: 10000 }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: '搜索总超时（毫秒），默认 5000', minimum: 100, maximum: 60000 }),
  ),
});

export function createGrepTool(options: GrepOptions = {}): ToolDefinition {
  const transport = options.transport ?? createDefaultGrepTransport();
  return {
    name: 'grep',
    label: 'Grep',
    description:
      '在指定目录下递归查找包含某段文本的文件，返回文件路径+行号+行内容。和 code_search 不同，grep 接受的是字面字符串而非正则。适合"这段错误信息出现在哪里"。',
    parameters,
    execute: async (
      _toolCallId: string,
      params: unknown,
      externalSignal?: AbortSignal,
    ) => {
      const p = (params ?? {}) as {
        query?: unknown;
        path?: unknown;
        exclude?: unknown;
        caseSensitive?: unknown;
        maxFiles?: unknown;
        timeoutMs?: unknown;
      };
      if (typeof p.query !== 'string' || p.query.length === 0) {
        return encodeError('grep', 'INVALID_QUERY', 'query 必须是非空字符串');
      }
      if (typeof p.path !== 'string' || p.path.length === 0) {
        return encodeError('grep', 'INVALID_PATH', 'path 必须是非空字符串');
      }
      // ⚠️ 不用 `filter((s): s is string => …)`：本仓 tsconfig 下这个类型谓词
      //   不被采纳（推断成 `unknown[]`，原实现是在使用处 `as string[]` 硬转的）。
      //   显式循环既清楚又不依赖谓词推断。
      const rawExclude: unknown[] = Array.isArray(p.exclude)
        ? (p.exclude as unknown[])
        : DEFAULT_EXCLUDES;
      const exclude: string[] = [];
      for (const s of rawExclude) {
        if (typeof s === 'string') exclude.push(s);
      }
      const caseSensitive = p.caseSensitive !== false;
      const timeoutMs = clampInt(p.timeoutMs, 100, 60000, 5000);
      const maxFiles = clampInt(p.maxFiles, 1, 10000, 1000);

      if (externalSignal?.aborted) {
        return encodeError('grep', 'GREP_ABORTED', '搜索在开始前就被取消了');
      }

      try {
        const outcome = await transport.search({
          // ⭐ `path` 就是这次检索的**边界**：sidecar 以它为 root 做越界防护
          root: p.path,
          query: p.query,
          caseSensitive,
          exclude,
          maxFiles,
          timeoutMs,
          limit: MAX_MATCHES,
          signal: externalSignal,
        });

        if (outcome.scannedFiles === 0) {
          return {
            content: [
              { type: 'text' as const, text: JSON.stringify({ matches: [], note: '未找到可搜索的文件' }) },
            ],
            details: { scanned: 0, count: 0 },
          };
        }

        const text = JSON.stringify({
          matches: outcome.matches,
          stats: {
            scannedFiles: outcome.scannedFiles,
            truncated: outcome.truncated,
            caseSensitive,
          },
        });
        return {
          content: [{ type: 'text' as const, text }],
          details: {
            count: outcome.matches.length,
            scannedFiles: outcome.scannedFiles,
            truncated: outcome.truncated,
          },
        };
      } catch (err) {
        return encodeError('grep', 'GREP_FAILED', err instanceof Error ? err.message : String(err));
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

/**
 * 默认 transport：**委托 sidecar `search_content`**。
 *
 * ⭐ sidecar 返回的 `path` 是相对 root 的；这里拼回**绝对路径** ——
 * 与迁移前 `list_directory` 拼出来的形状一致（调用方无感）。
 */
export function createDefaultGrepTransport(): GrepTransport {
  return {
    async search(params) {
      const p = searchContent({
        root: params.root,
        query: params.query,
        caseSensitive: params.caseSensitive,
        exclude: params.exclude,
        maxFiles: params.maxFiles,
        timeoutMs: params.timeoutMs,
        limit: params.limit,
      });
      const result = await raceAbort(p, params.signal, 'grep');
      const prefix = params.root.endsWith('/') ? params.root : `${params.root}/`;
      return {
        matches: result.matches.map((m) => ({
          file: `${prefix}${m.path}`,
          line: m.line,
          text: m.text,
        })),
        scannedFiles: result.stats.scannedFiles,
        truncated: result.stats.truncated,
      };
    },
  };
}

/**
 * 让外部 `AbortSignal` 能真的取消等待（sidecar 侧另有 `timeoutMs` 兜底）。
 *
 * ⚠️ `finally` 里给原 promise 补一个 `catch`：abort 之后它若迟到 reject，
 * 会变成 unhandled rejection。
 */
export async function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  tool: string,
): Promise<T> {
  if (!signal) return promise;
  let onAbort: (() => void) | null = null;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error(`${tool} aborted`));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    promise.catch(() => {});
  }
}
