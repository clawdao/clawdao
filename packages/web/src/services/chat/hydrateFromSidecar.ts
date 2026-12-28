/**
 * services/chat/hydrateFromSidecar.ts — v1.0.27-pi plan 19 stage 4
 *
 * Hydrates a chat session from the Pi SDK's JSONL on disk. The
 * previous loaders (`ceoChat.slice.ts:hydrateCeoFromSidecar`,
 * `sessionSlice.ts:loadSessions`) only walked `e.type === 'message'`
 * and silently dropped every other entry — `compaction / label /
 * branch_summary / model_change / thinking_level_change / custom /
 * custom_message` all vanished on app start.
 *
 * This module buckets every entry by type and returns both the
 * standard `ChatMessage[]` projection and a `ChatSessionMeta` block
 * the renderer can show as side-bar badges ("已压缩 50000→8000
 * tokens", "model switched to sonnet-4", etc).
 *
 * ponytail: we deliberately don't share a parser with `sessionSlice`
 * — the file stays tiny so the two slices can keep their narrower
 * localStorage hydration paths and only opt in here when the sidecar
 * is available.
 */
import { getSessionEntries } from '../http/gatewayService';
import type { ChatMessage, ChatSessionMeta, ExecStep } from './types';
import { deriveExecStepKind, toRenderableMessage } from './types';

interface RawEntry {
  type?: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  message?: {
    role?: string;
    content?: unknown;
    timestamp?: number;
    // v1.0.33 / plan 077 — Pi SDK 工具结果消息带的配对字段。
    // ⭐ `toolCallId` 是**唯一正确**的 toolCall ↔ toolResult 配对键
    //   （旧实现用 parentId ⇒ 并行调用时结果错位、另一个永远 running）。
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
    durationMs?: number;
  };
  summary?: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  fromId?: string;
  provider?: string;
  modelId?: string;
  thinkingLevel?: string;
  targetId?: string;
  label?: string;
  customType?: string;
  data?: unknown;
  content?: string | unknown;
  // ⭐ v1.0.34 / plan 109 —— custom_message 的展示正文（Pi SDK 写入）。
  display?: string;
  details?: unknown;
  // tool_call / tool_result payloads (Pi SDK session JSONL)
  name?: string;
  arguments?: unknown;
  isError?: boolean;
  durationMs?: number;
  outputKind?: 'text' | 'tree' | 'flow';
}

export interface HydrateResult {
  messages: ChatMessage[];
  meta: ChatSessionMeta;
  /** Map of entry id → entry (so consumers can resolve parentIds for tree views). */
  byId: Map<string, RawEntry>;
}

const emptyMeta: ChatSessionMeta = {
  compactions: [],
  labels: [],
  branchSummaries: [],
  modelChanges: [],
  thinkingLevelChanges: [],
  execSteps: [],
};

/**
 * ⭐ v1.0.34 / plan 109 —— **哪些 custom 消息要渲染成对话正文**。
 *
 * ⚠️ 刻意**只认两类**：`custom_message` 是扩展自定义的条目，扩展可以往里塞
 * 任何东西（真机磁盘上就有 `session_project`）⇒ 全部渲染会把无关条目
 * 变成对话气泡 ⇒ 只渲染「用户看得见的回报/通知」。
 */
const RENDERABLE_CUSTOM_TYPES = new Set(['dispatch-report', 'task-report']);

/** ponytail: extract the joined text payload from a Pi SDK content
 *  blocks array. Returns undefined when the content is not a block
 *  array or contains no text blocks — the caller treats that as
 *  "no output to record" rather than an empty string. */
function extractTextFromBlocks(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const b of content) {
    if (b && typeof b === 'object' && (b as { type?: string }).type === 'text') {
      const text = (b as { text?: unknown }).text;
      if (typeof text === 'string') parts.push(text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/**
 * Project the sidecar's entries into a renderable session. Both
 * `CeoChatSlice.hydrateFromSidecar` and `SessionSlice.loadSessions`
 * can call this and pass the result straight into their state —
 * preserving the per-slice message shape (`CeoChatMessage` vs
 * `SessionMessage`) while gaining full metadata coverage.
 */
export async function hydrateSession(sessionKey: string): Promise<HydrateResult | null> {
  try {
    const { entries } = await getSessionEntries(sessionKey);
    return bucketEntries(entries as RawEntry[]);
  } catch (err) {
    console.warn(`[hydrateSession] failed for ${sessionKey}:`, err);
    return null;
  }
}

/**
 * Pure bucketing function — exposed for unit tests so the
 * JSONL-projection logic doesn't require a live sidecar.
 */
export function bucketEntries(entries: RawEntry[]): HydrateResult {
  const messages: ChatMessage[] = [];
  const meta: ChatSessionMeta = {
    compactions: [],
    labels: [],
    branchSummaries: [],
    modelChanges: [],
    thinkingLevelChanges: [],
    execSteps: [],
  };
  const byId = new Map<string, RawEntry>();

  // ponytail: 2026-07-20 — tool_call entries arrive before their
  // matching tool_result; we hold a temporary index by callId so the
  // result entry can flip status / fill output / set duration on
  // the right step. Cleaned up after the loop.
  const openCalls = new Map<string, ExecStep>();

  // ponytail: 2026-07-20 — older Pi SDK sessions store tool calls
  // as `toolCall` blocks inside `message.content` (an array of blocks)
  // rather than top-level `tool_call` JSONL entries. The next
  // `toolResult` message carries `parentId` pointing back to the
  // assistant message id, which matches the toolCall block's `id`.
  // We materialise one ExecStep per toolCall and pair it with the
  // following toolResult by id.
  const openCallsByMsgId = new Map<string, ExecStep>();
  // 2026-07-25 — bug 020: track the assistant message id for tool_call entries
  // so reloaded sessions can still match execSteps to their parent messages.
  let lastAssistantMsgId = '';

  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    if (e.id) byId.set(e.id, e);
    switch (e.type) {
      case 'message': {
        const m = e.message ?? { role: 'user', content: '' };
        const content = m.content;
        const role = m.role ?? 'user';
        const isBlocks = Array.isArray(content);

        // 2026-07-25 — bug 020: track last assistant message id so
        // tool_call entries can be matched to their parent message.
        if (role === 'assistant') {
          lastAssistantMsgId = e.id ?? '';
        }

        // ponytail: also walk the assistant's content blocks to
        // materialise ExecSteps. The user message stays as text.
        if (role === 'assistant' && isBlocks) {
          for (const block of content as Array<Record<string, unknown>>) {
            if (block?.type !== 'toolCall') continue;
            const callId =
              (block.id as string) ??
              `call-${Math.random().toString(36).slice(2, 8)}`;
            const step: ExecStep = {
              id: callId,
              callId,
              kind: deriveExecStepKind(String(block.name ?? '')),
              command: String(block.name ?? '工具'),
              argsPreview:
                typeof block.arguments === 'string'
                  ? (block.arguments as string)
                  : block.arguments
                    ? JSON.stringify(block.arguments)
                    : undefined,
              messageId: e.id ?? '',
              status: 'running',
              startedAt: e.timestamp ?? new Date().toISOString(),
            };
            openCalls.set(callId, step);
            openCallsByMsgId.set(e.id ?? '', step);
            meta.execSteps!.push(step);
          }
        }

        // ── v1.0.33 / plan 077 · 根因 B + C ────────────────────────────
        //
        // 旧实现有两个错：
        //   ① 工具结果**也被推进 messages** ⇒ 角色映射表里没有 `toolResult`
        //      ⇒ 兜底成 `assistant` ⇒ 重启后 167 条原始工具输出变成 167 个
        //      对话气泡（图2）。
        //   ② 结果用 `parentId`（assistant 消息 id）配对，而
        //      `openCallsByMsgId` 每条消息只保留**最后一个** toolCall
        //      ⇒ 并行调用（真实数据里 15 条 assistant 各带 2 个）结果落到
        //      错的步骤，另一个**永远停在 running**。
        //
        // 真配对键 `message.toolCallId` 一直躺在 JSONL 里，只是没人读。
        if (role === 'toolResult' || role === 'tool') {
          const callId = typeof m.toolCallId === 'string' ? m.toolCallId : '';
          const parentMsgId = e.parentId ?? '';
          // ⭐ 优先按 toolCallId 配对；老形状（没有 toolCallId）才退回 parentId。
          const open = (callId ? openCalls.get(callId) : undefined) ?? openCallsByMsgId.get(parentMsgId);
          const text =
            typeof content === 'string'
              ? content
              : extractTextFromBlocks(content) ?? '';
          const isError =
            m.isError === true ||
            // 老 SDK 形状：isError 挂在 content block 上（真实 SDK 挂在
            // message 上）⇒ 两种都认，别让失败被读成成功。
            (Array.isArray(content) &&
              (content as Array<{ isError?: boolean }>).some((b) => b?.isError === true));
          if (open) {
            open.status = isError ? 'failed' : 'completed';
            open.finishedAt = e.timestamp ?? new Date().toISOString();
            if (typeof m.durationMs === 'number' && m.durationMs > 0) open.durationMs = m.durationMs;
            if (text !== '') open.output = text;
            openCalls.delete(open.callId);
            if (openCallsByMsgId.get(parentMsgId) === open) openCallsByMsgId.delete(parentMsgId);
          } else {
            // 孤儿结果：对应的 toolCall 已被压缩掉 ⇒ 仍要把它显示出来，
            // 挂到最近的 assistant 消息（best-effort，绝不丢数据）。
            meta.execSteps!.push({
              id: callId || `orphan-${Math.random().toString(36).slice(2, 8)}`,
              callId,
              kind: deriveExecStepKind(m.toolName ?? ''),
              command: m.toolName ?? '(未知工具)',
              messageId: lastAssistantMsgId,
              status: isError ? 'failed' : 'completed',
              output: text,
              startedAt: e.timestamp ?? new Date().toISOString(),
              finishedAt: e.timestamp ?? new Date().toISOString(),
            });
          }
          // ⭐ 工具结果**不再进 messages** —— 它属于「执行步骤」，
          //    不属于「对话正文」。
          break;
        }

        messages.push(
          toRenderableMessage({
            id: e.id ?? `hydrated-${Math.random().toString(36).slice(2, 8)}`,
            role,
            content: typeof content === 'string' ? content : JSON.stringify(content ?? ''),
            timestamp: e.timestamp,
            status: 'completed',
          }),
        );
        break;
      }
      case 'tool_call': {
        const callId = e.id ?? `call-${Math.random().toString(36).slice(2, 8)}`;
        const step: ExecStep = {
          id: callId,
          callId,
          kind: deriveExecStepKind(e.name ?? ''),
          command: e.name ?? '工具',
          argsPreview:
            typeof e.arguments === 'string'
              ? e.arguments
              : e.arguments
                ? JSON.stringify(e.arguments)
                : undefined,
          messageId: lastAssistantMsgId,
          status: 'running',
          startedAt: e.timestamp ?? new Date().toISOString(),
        };
        openCalls.set(callId, step);
        meta.execSteps!.push(step);
        break;
      }
      case 'tool_result': {
        // ponytail: tool_result's id matches the originating tool_call's id
        // (Pi SDK convention). If we don't have an open call we still
        // materialise a one-shot step so the result is visible.
        const callId = e.id ?? '';
        const open = openCalls.get(callId);
        const step: ExecStep = open ?? {
          id: callId || `orphan-${Math.random().toString(36).slice(2, 8)}`,
          callId,
          kind: 'other',
          command: '(orphan tool call)',
          messageId: '',
          status: 'running',
          startedAt: e.timestamp ?? new Date().toISOString(),
        };
        step.status = e.isError ? 'failed' : 'completed';
        step.finishedAt = e.timestamp ?? new Date().toISOString();
        if (typeof e.durationMs === 'number') step.durationMs = e.durationMs;
        step.output =
          typeof e.content === 'string'
            ? e.content
            : e.content
              ? JSON.stringify(e.content)
              : '';
        if (e.outputKind) step.outputKind = e.outputKind;
        if (!open) meta.execSteps!.push(step);
        openCalls.delete(callId);
        break;
      }
      case 'compaction': {
        meta.compactions.push({
          id: e.id ?? '',
          summary: e.summary ?? '',
          tokensBefore: e.tokensBefore ?? 0,
          at: e.timestamp ?? new Date().toISOString(),
        });
        break;
      }
      case 'label': {
        meta.labels.push({
          id: e.id ?? '',
          targetId: e.targetId ?? '',
          label: e.label ?? '',
          at: e.timestamp ?? new Date().toISOString(),
        });
        break;
      }
      case 'branch_summary': {
        meta.branchSummaries.push({
          id: e.id ?? '',
          fromId: e.fromId ?? '',
          summary: e.summary ?? '',
          at: e.timestamp ?? new Date().toISOString(),
        });
        break;
      }
      case 'model_change': {
        meta.modelChanges.push({
          id: e.id ?? '',
          provider: e.provider ?? '',
          modelId: e.modelId ?? '',
          at: e.timestamp ?? new Date().toISOString(),
        });
        break;
      }
      case 'thinking_level_change': {
        meta.thinkingLevelChanges.push({
          id: e.id ?? '',
          level: e.thinkingLevel ?? '',
          at: e.timestamp ?? new Date().toISOString(),
        });
        break;
      }
      // ⭐⭐ v1.0.34 / plan 109 —— **custom 消息**（派工回报 / 任务通知）。
      //
      // ⚠️ 旧实现把 `custom` / `custom_message` **一律跳过**
      // ⇒ 侧写明明把派工回报落成了 `custom_message`（`customType:'dispatch-report'`，
      //    真机磁盘上有 **86 条**），前端却在重载时**一条都渲染不出来**
      // ⇒ 用户看到「派工了，但结果刷新就没了」。
      //
      // ⇒ 现在：**只认我们自己的两类** customType（其它 custom 仍跳过 ——
      //    `session_project` 之类的扩展条目不属于对话正文）。
      case 'custom_message': {
        const customType = typeof e.customType === 'string' ? e.customType : '';
        if (!RENDERABLE_CUSTOM_TYPES.has(customType)) break;
        const text =
          typeof e.display === 'string'
            ? e.display
            : extractTextFromBlocks(e.content) ?? '';
        if (!text) break;
        messages.push(
          toRenderableMessage({
            id: e.id ?? `hydrated-${Math.random().toString(36).slice(2, 8)}`,
            // 派工回报 / 任务通知都是「系统告诉用户的话」⇒ 渲染成 CEO 侧的消息。
            role: 'assistant',
            content: text,
            timestamp: e.timestamp,
            status: 'completed',
          }),
        );
        break;
      }
      // ponytail: `custom` and `custom_message` are extension-defined
      // entries; we ignore them by default. They're still indexed in
      // `byId` so a future extension can read them out.
      case 'custom':
      case 'session':
      case undefined:
        break;
      default:
        // ponytail: unknown entry types stay in `byId` so consumers can
        // still surface them as raw badges instead of silently dropping.
        break;
    }
  }

  // ponytail: any tool_call whose result never landed stays in
  // `running` state — matches live SSE behaviour where the indicator
  // is still pulsing. The renderer treats `status: 'running'` as
  // "no result yet" and renders a neutral grey dot.

  return { messages, meta, byId };
}

export { emptyMeta };
