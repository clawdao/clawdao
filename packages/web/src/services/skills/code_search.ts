/**
 * code_search skill — Sub-Plan C (U2)，**v1.0.38 / plan 166 W0-5 改为委托 sidecar**。
 *
 * Recursively searches files in a directory for a regex pattern and
 * returns the matching lines with file paths and line numbers.
 *
 * ## ⭐ W0-5 改了什么（2026-12-05）—— 这个 skill 以前是**死的**
 *
 * 取证：默认 transport 是**空桩** —— `listFiles: async () => { return [] }`
 * （源码里写着「A real implementation (Sub-Plan F) will use the Tauri fs plugin」，
 * 而那个实现从来没来）。⇒ 任何调用都恒返回「未找到可搜索的文件」，**零报错**。
 *
 * ⇒ 现在默认 transport 委托 sidecar `search_content`（`regex: true`），
 * 这个 skill **第一次真的能用**。⚠️ 这是**对员工可见的行为变化**
 * （`skillRegistry.ts` 里它是每个 Employee session 的核心 skill），
 * 已登记在 plan 166 §4.6。
 *
 * 本文件只保留：**参数 schema / 校验 / 错误码 / 输出形状**；匹配在 sidecar 一份。
 *
 * ## Constraints（交给 sidecar 强制）
 * - 5 s wall-clock timeout（`timeoutMs`）。
 * - 跳过大于 1 MiB 的文件（`maxFileBytes`）。
 * - 命中上限 500（`limit`）。
 * - 跳过 `.git`, `node_modules`, `dist`, `.next`, `target`, `.clawdao`（`exclude`）。
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';

import { searchContent } from '../search/contentSearch';
import { raceAbort } from './grep';

export interface CodeSearchMatch {
  file: string;
  line: number;
  text: string;
}

export interface CodeSearchParams {
  root: string;
  pattern: string;
  exclude: string[];
  maxFiles: number;
  timeoutMs: number;
  limit: number;
  signal?: AbortSignal;
}

export interface CodeSearchOutcome {
  matches: CodeSearchMatch[];
  scannedFiles: number;
  truncated: boolean;
}

/** ⭐ transport 只剩一个 `search`（枚举 + 读 + 逐行匹配全在 sidecar）。 */
export interface CodeSearchTransport {
  search(params: CodeSearchParams): Promise<CodeSearchOutcome>;
}

const DEFAULT_EXCLUDES = ['.git', 'node_modules', 'dist', '.next', 'target', '.clawdao'];
const MAX_MATCHES = 500;

export interface CodeSearchOptions {
  transport?: CodeSearchTransport;
}

const parameters: TSchema = Type.Object({
  pattern: Type.String({ description: '正则表达式（JS 风格）' }),
  path: Type.String({ description: '搜索根目录（绝对路径）' }),
  exclude: Type.Optional(
    Type.Array(Type.String(), { description: '要排除的目录名（默认 .git/node_modules/dist 等）' }),
  ),
  maxFiles: Type.Optional(
    Type.Number({ description: '最多访问的文件数，默认 1000', minimum: 1, maximum: 10000 }),
  ),
  timeoutMs: Type.Optional(
    Type.Number({ description: '搜索总超时（毫秒），默认 5000', minimum: 100, maximum: 60000 }),
  ),
});

export function createCodeSearchTool(options: CodeSearchOptions = {}): ToolDefinition {
  const transport = options.transport ?? createDefaultCodeSearchTransport();
  return {
    name: 'code_search',
    label: 'Code Search',
    description:
      '在指定目录下递归搜索匹配正则表达式的代码行，返回文件路径+行号+行内容。适合快速定位符号、错误信息、API 使用位置。',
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
        maxFiles?: unknown;
        timeoutMs?: unknown;
      };
      if (typeof p.pattern !== 'string' || p.pattern.length === 0) {
        return encodeError('code_search', 'INVALID_PATTERN', 'pattern 必须是非空字符串');
      }
      if (typeof p.path !== 'string' || p.path.length === 0) {
        return encodeError('code_search', 'INVALID_PATH', 'path 必须是非空字符串');
      }
      // ⭐ 这里 `new RegExp` **只做提前校验**（保持既有 `INVALID_REGEX` 错误码，
      //   让模型立刻看到「正则写错了」而不是等 sidecar 跑完）——
      //   真正的匹配在 sidecar，本文件不匹配任何一行。
      try {
        new RegExp(p.pattern);
      } catch (err) {
        return encodeError(
          'code_search',
          'INVALID_REGEX',
          err instanceof Error ? err.message : String(err),
        );
      }

      // ⚠️ 不用 `filter((s): s is string => …)`：本仓 tsconfig 下这个类型谓词
      //   不被采纳（推断成 `unknown[]`）。显式循环既清楚又不依赖谓词推断。
      const rawExclude: unknown[] = Array.isArray(p.exclude)
        ? (p.exclude as unknown[])
        : DEFAULT_EXCLUDES;
      const exclude: string[] = [];
      for (const s of rawExclude) {
        if (typeof s === 'string') exclude.push(s);
      }
      const maxFiles = clampInt(p.maxFiles, 1, 10000, 1000);
      const timeoutMs = clampInt(p.timeoutMs, 100, 60000, 5000);

      if (externalSignal?.aborted) {
        return encodeError('code_search', 'SEARCH_ABORTED', '搜索在开始前就被取消了');
      }

      try {
        const outcome = await transport.search({
          root: p.path,
          pattern: p.pattern,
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
            details: { scanned: 0, truncated: false },
          };
        }

        const text = JSON.stringify({
          matches: outcome.matches,
          stats: {
            scannedFiles: outcome.scannedFiles,
            truncatedByTimeout: outcome.truncated,
            truncatedByMatchLimit: outcome.truncated,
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
        const message = err instanceof Error ? err.message : String(err);
        // sidecar 侧的正则闸门（过长 / 编译失败）映射回既有错误码
        if (message.includes('INVALID_REGEX')) {
          return encodeError('code_search', 'INVALID_REGEX', message);
        }
        if (message.includes('INVALID_PATTERN')) {
          return encodeError('code_search', 'INVALID_PATTERN', message);
        }
        return encodeError('code_search', 'SEARCH_FAILED', message);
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
 * 默认 transport：**委托 sidecar `search_content`（`regex: true`）**。
 *
 * ⚠️ 迁移前它是空桩 ⇒ 这个 skill 从「恒零结果」变成「真的能搜」。
 * `file` 保持**相对 root**（与迁移前 `CodeSearchMatch.file` 的约定一致）。
 */
export function createDefaultCodeSearchTransport(): CodeSearchTransport {
  return {
    async search(params) {
      const p = searchContent({
        root: params.root,
        query: params.pattern,
        regex: true,
        exclude: params.exclude,
        maxFiles: params.maxFiles,
        timeoutMs: params.timeoutMs,
        limit: params.limit,
      });
      const result = await raceAbort(p, params.signal, 'code_search');
      return {
        matches: result.matches.map((m) => ({
          file: m.path,
          line: m.line,
          text: m.text,
        })),
        scannedFiles: result.stats.scannedFiles,
        truncated: result.stats.truncated,
      };
    },
  };
}
