/**
 * src/extensions/memory-search.ts — 2026-11-30 记忆/梦境全链路审计修复：
 * `memory_search` 工具（sidecar 侧）。
 *
 * ## 为什么要有这个工具
 *
 * 与 `memory-add.ts`（plan 075 W6）记录的事故**同构**：
 *
 * · 员工 system prompt 的工具清单里写着 `memory_search`（FE skillRegistry），
 *   但 sidecar **丢弃**桌面传来的 customTools（JSON 序列化丢 `execute()`，
 *   `pi-runtime.ts` createSession 注释）⇒ 员工调 `memory_search` 必然
 *   撞「unknown tool」⇒ 「员工执行时能不能直接读记忆」的答案此前是**否**。
 * · 记忆库（memories_v2）只能经**桌面端** Tauri 命令 `memv2_fts_search`
 *   访问 ⇒ sidecar 只能请桌面办（与 memory_add 同一条 bus 往返通道）。
 *
 * ## 返回什么
 *
 * 桌面端桥接（`services/bus/memorySearchBridge.ts`）执行两段：
 *   1. `memv2_fts_search`（FTS5 + LIKE 兜底，与统一检索同一后端）
 *   2. 梦境日记候选（DREAMS.md 最近 10 条按 token 重叠匹配，标记「未扎根」）
 * 结果以 `data`（JSON 字符串）回填 ⇒ 本扩展解析后格式化为文本交给 LLM。
 *
 * ## 为什么走 bus 往返
 *
 * 见 `memory-add.ts` 头注（教训留档）：sidecar 不能直接 POST 5292。
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { requestDesktopCommand } from './desktop-command';
import { MEMORY_SEARCH_REQUEST_KIND } from '../../shared/desktop-command-kinds';
import { resolveAskPublishTopic } from './ask-user-question';

export const MEMORY_SEARCH_TOOL_NAME = 'memory_search';

/** FTS 毫秒级返回；30s 足够（与 memory_add 同口径）。 */
const MEMORY_SEARCH_TIMEOUT_MS = 30_000;

/** 默认返回条数上限（与 FE memory_search 工具的默认一致）。 */
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

function toolResult(text: string, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    details: { error: isError },
    isError,
  };
}

/** 与 memory-add.ts 同一套会话 key 解析（per-session 优先，防发错 topic）。 */
function sessionKeyOf(ctx: unknown, ownSessionKey?: string): string {
  return resolveAskPublishTopic(
    ownSessionKey,
    (ctx as { sessionKey?: string } | undefined)?.sessionKey,
  );
}

/** 桌面端回填的检索结果（data JSON 字符串的反序列化形态）。 */
export interface MemorySearchPayload {
  results?: Array<{
    id?: string;
    type?: string;
    scope?: string;
    content?: string;
    confidence?: number;
    importance?: number;
    createdAt?: string;
  }>;
  /** 梦境日记候选（未扎根，线索性质）。 */
  dreams?: Array<{
    text?: string;
    durability?: string;
    diaryDate?: string | null;
  }>;
}

type DesktopCommandImpl = typeof requestDesktopCommand;
let commandImpl: DesktopCommandImpl = requestDesktopCommand;
export function __setMemorySearchImpl(fn: DesktopCommandImpl): void {
  commandImpl = fn;
}
export function __resetMemorySearchImpl(): void {
  commandImpl = requestDesktopCommand;
}

/** 把桌面回填的 data JSON 安全解析成结构化载荷。 */
export function parseSearchData(raw: string | undefined): MemorySearchPayload {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as MemorySearchPayload;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 把结构化载荷格式化成给 LLM 的文本（纯函数 ⇒ 可单测）。 */
export function formatSearchReply(payload: MemorySearchPayload, query: string): string {
  const results = Array.isArray(payload.results) ? payload.results : [];
  const dreams = Array.isArray(payload.dreams) ? payload.dreams : [];
  if (results.length === 0 && dreams.length === 0) {
    return `记忆库中没有与「${query}」相关的条目。`;
  }
  const lines: string[] = [];
  if (results.length > 0) {
    lines.push(`找到 ${results.length} 条记忆：`);
    for (const r of results) {
      const conf = typeof r.confidence === 'number' ? ` (置信度 ${r.confidence.toFixed(2)})` : '';
      lines.push(`- [${r.type ?? 'fact'}] ${r.content ?? ''}${conf}`);
    }
  }
  if (dreams.length > 0) {
    lines.push(
      `另有 ${dreams.length} 条梦境候选（来自梦境巩固日记，尚未扎根为正式记忆——作为线索使用，引用细节前请核实）：`,
    );
    for (const d of dreams) {
      const date = d.diaryDate ? ` [${d.diaryDate}]` : '';
      lines.push(`- [${d.durability ?? 'unclear'}] ${d.text ?? ''}${date}`);
    }
  }
  return lines.join('\n');
}

/**
 * 构造 `memory_search` 的 execute（独立函数便于单测，同 memory-add 形态）。
 */
export function makeMemorySearchExecute(
  sessionKeyOfCtx: (ctx: unknown) => string = sessionKeyOf,
) {
  return async (toolCallId: string, params: unknown, ctx?: unknown): Promise<unknown> => {
    void toolCallId;
    const p = (params ?? {}) as Record<string, unknown>;
    const query = typeof p.query === 'string' ? p.query.trim() : '';
    if (!query) {
      return toolResult('memory_search 需要参数 query（搜索关键词）。', true);
    }
    const limitRaw = typeof p.limit === 'number' && Number.isFinite(p.limit)
      ? Math.max(1, Math.min(MAX_LIMIT, Math.floor(p.limit)))
      : DEFAULT_LIMIT;

    const payload: Record<string, unknown> = {
      query,
      limit: limitRaw,
      type: typeof p.type === 'string' ? p.type : undefined,
      scope: typeof p.scope === 'string' ? p.scope : undefined,
    };

    try {
      const res = await commandImpl(
        sessionKeyOfCtx(ctx),
        MEMORY_SEARCH_REQUEST_KIND,
        payload,
        MEMORY_SEARCH_TIMEOUT_MS,
      );
      if (!res.ok) {
        return toolResult(`记忆检索失败：${res.error ?? '桌面端未确认'}`, true);
      }
      return toolResult(formatSearchReply(parseSearchData(res.data), query));
    } catch (err) {
      return toolResult(
        `记忆检索失败：${err instanceof Error ? err.message : String(err)}`,
        true,
      );
    }
  };
}

/**
 * ⭐ per-session 工厂（plan 093 纪律）：闭包捕获自己的 sessionKey。
 */
export default function memorySearchExtension(pi: ExtensionAPI, ownSessionKey?: string) {
  pi.registerTool({
    name: MEMORY_SEARCH_TOOL_NAME,
    label: 'Memory Search',
    description:
      '在语义记忆库中按关键词全文搜索（SQLite FTS，毫秒级）。' +
      '返回匹配的记忆条目与梦境日记候选（未扎根线索）。' +
      '当需要回忆过去的事实、偏好、配置、配方时调用。',
    promptSnippet: 'memory_search · 检索长期记忆',
    parameters: Type.Object({
      query: Type.String({ description: '搜索关键词（必填）' }),
      limit: Type.Optional(
        Type.Number({ description: '最大结果数（默认 10，最多 50）' }),
      ),
      type: Type.Optional(
        Type.String({ description: '只返回指定类型的记忆（可选）' }),
      ),
      scope: Type.Optional(
        Type.String({ description: '只返回指定 scope 的记忆（global/agent/session，可选）' }),
      ),
    }),
    execute: makeMemorySearchExecute(
      ownSessionKey ? (ctx: unknown) => sessionKeyOf(ctx, ownSessionKey) : undefined,
    ) as never,
  });
}
