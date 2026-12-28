/**
 * store/slices/chatSession.slice.ts — v1.0.28-pi plan 20 stage 1
 *
 * Unified session/message slice — subsumes `ceoChat.messages`,
 * `session.messages`, and `turn.turns[employeeId].messages` into a
 * single `Record<sessionKey, ChatSession>` shape. The legacy slices
 * stay in place as alias bridges (D1: 渐进迁移 with feature flag)
 * so feature-flag-OFF deployments keep their existing data path.
 *
 * ## Why a feature flag?
 *
 * Three slices today, ~30 consumers across CEO Chat, SessionPanel,
 * and Task Center. Merging them in one PR would touch too many
 * files; the flag lets new code opt into `chatSession.slice` while
 * the legacy slices stay frozen. Once the new path is exercised
 * end-to-end (plan 20 stages 1+2) the old slices retire.
 *
 * ## What's here now (stage 1):
 *
 *   • `Record<sessionKey, ChatSession>` storage keyed by SDK key
 *   • 8 reducers (addUserMessage, setTextDelta, pushThinkingDelta,
 *     pushToolCall, setToolResult, setStatus, setStoppedAt, pushMessage)
 *   • selectors `selectChatSession / selectChatMessages / selectRunningMessages`
 *   • feature-flag `CLAWDAO_CHAT_UNIFIED=1` reads via `isUnified()`
 *
 * ## Not here yet (later stages):
 *
 *   • ceoChat.slice / sessionSlice migration to read from here
 *   • `liveSteps` / `pendingAgentMessages` ref deletion
 *
 * ponytail: pure reducer + selectors. No thunks, no side effects.
 * Sidecar round-trips live in `processUserInput` + `hydrateSession`.
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type {
  ChatSession,
  ChatMessage,
  ThinkingBlock,
  ToolCallEntry,
  ToolResultEntry,
  ChatMessageStatus,
  ChatSessionMeta,
} from '../../services/chat/types';
// v1.0.33 / fix-44 —— 思考累加规则的**唯一实现**（legacy 与统一 slice 共用）
import { appendThinkingDelta } from '../../services/chat/liveThinking';

// ── 持久化 / 体积投影 / 启动压缩住在 `./chatSession.persistence`（fix-35）──────
// 拆出去的理由：本文件撞了 800 行硬门槛，而「缓存怎么裁剪、配额怎么重试」
// 与会话 reducer 是两件事。这里 **re-export**，既有 import 路径全部不变。
import { readPersistedChatSessionState } from './chatSession.persistence';

export {
  readPersistedChatSessionState,
  buildPersistableSessions,
  compactPersistedChatSessionStorage,
  persistChatSession,
  _peekDroppedSessionKeys,
  _resetDroppedSessionKeys,
  CHAT_SESSION_PERSIST_KEY,
  CHAT_SESSION_COMPACT_THRESHOLD,
  PERSIST_MAX_EXEC_STEPS_PER_SESSION,
  PERSIST_MAX_LEGACY_STEPS_PER_SESSION,
  PERSIST_MAX_EXEC_STEPS_TOTAL,
  PERSIST_MAX_STEP_OUTPUT_CHARS,
  PERSIST_MAX_STEP_ARGS_PREVIEW_CHARS,
} from './chatSession.persistence';

// ponytail: per-session ring-buffer caps — long sessions otherwise push
// the entire transcript + tool-step history into IndexedDB and the
// in-memory slice, and the persistence layer's quota-safe retry keeps
// only the most recent whole sessions. 500 messages / 200 steps is
// roughly a 1-hour conversation; raise when the persistence layer adds
// per-message eviction (memory: clawdao-v1029-multi-session-review-fixes).
const MAX_MESSAGES_PER_SESSION = 500;
const MAX_EXEC_STEPS_PER_SESSION = 200;

function trimTail<T>(arr: T[], max: number): void {
  if (arr.length > max) arr.splice(0, arr.length - max);
}

/**
 * Build initial state from localStorage so the user sees the same sessions
 * they had before reloading. Falls back to empty state when nothing is
 * persisted.
 */
function buildInitialState(): ChatSessionStateData {
  const persisted = readPersistedChatSessionState();
  if (persisted) {
    return { sessions: persisted, runningMessages: {}, schemaVersion: 1 };
  }
  return { sessions: {}, runningMessages: {}, schemaVersion: 1 };
}


export interface ChatSessionStateData {
  sessions: Record<string, ChatSession>;
  /** Message ids currently being streamed — drives the spinner. */
  runningMessages: Record<string, true>;
  /** Schema version so future migrations can `migrate()` on load. */
  schemaVersion: 1;
}

const initialState: ChatSessionStateData = buildInitialState();

/**
 * ponytail: feature flag read once per module-load. Tests can stub
 * by setting `globalThis.CLAWDAO_CHAT_UNIFIED = '1'` before import.
 */
export function isUnified(): boolean {
  if (typeof globalThis !== 'undefined') {
    const flag = (globalThis as { CLAWDAO_CHAT_UNIFIED?: string }).CLAWDAO_CHAT_UNIFIED;
    if (flag === '1' || flag === 'true') return true;
  }
  try {
    // ponytail: try/catch because `process` doesn't exist in browser
    // bundles. We default to OFF until explicitly enabled.
    return process?.env?.CLAWDAO_CHAT_UNIFIED === '1';
  } catch {
    return false;
  }
}

const slice = createSlice({
  name: 'chatSession',
  initialState,
  reducers: {
    /** Create a new session shell — typically called on `/new`. */
    addSession: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        title?: string;
        role?: 'ceo' | 'employee' | 'scheduled';
        projectId?: string | null;
      }>,
    ) => {
      const { sessionKey, title, role, projectId } = action.payload;
      if (state.sessions[sessionKey]) return;
      const now = new Date().toISOString();
      const emptyMeta: ChatSessionMeta = {
        compactions: [],
        labels: [],
        branchSummaries: [],
        modelChanges: [],
        thinkingLevelChanges: [],
        citations: [],
        // 2026-07-20 — persistent execution timeline; see types.ts.
        execSteps: [],
      };
      state.sessions[sessionKey] = {
        id: sessionKey,
        title: title ?? '新会话',
        role: role ?? 'employee',
        projectId: projectId ?? null,
        messages: [],
        meta: emptyMeta,
        createdAt: now,
        updatedAt: now,
      };
    },
    /** Push a brand-new message (used by `processUserInput.bootstrapAndDispatch`). */
    pushMessage: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        messageId: string;
        role: ChatMessage['role'];
        text: string;
        blocks?: ThinkingBlock[];
        calls?: ToolCallEntry[];
        results?: ToolResultEntry[];
        status?: ChatMessageStatus;
        createdAt: string;
      }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      const msg: ChatMessage = {
        id: action.payload.messageId,
        role: action.payload.role,
        text: action.payload.text,
        status: action.payload.status ?? 'running',
        createdAt: action.payload.createdAt,
        thinkingBlocks: action.payload.blocks ?? [],
        toolCalls: action.payload.calls ?? [],
        toolResults: action.payload.results ?? [],
      };
      session.messages.push(msg);
      trimTail(session.messages, MAX_MESSAGES_PER_SESSION);
      session.updatedAt = new Date().toISOString();
      if (msg.status === 'running') {
        state.runningMessages[msg.id] = true;
      }
    },
    /** User-prompt side: append a finalized user message. */
    addUserMessage: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        messageId: string;
        text: string;
        createdAt?: string;
      }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      session.messages.push({
        id: action.payload.messageId,
        role: 'user',
        text: action.payload.text,
        status: 'completed',
        createdAt: action.payload.createdAt ?? new Date().toISOString(),
        thinkingBlocks: [],
        toolCalls: [],
        toolResults: [],
      });
      trimTail(session.messages, MAX_MESSAGES_PER_SESSION);
      session.updatedAt = new Date().toISOString();
    },
    /** Append a text delta to `msg.text`. Empty deltas are no-ops. */
    setTextDelta: (
      state,
      action: PayloadAction<{ messageId: string; delta: string }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      msg.text += action.payload.delta;
    },
    /** Append a thinking-block chunk. Each call opens a new block
     *  on the first delta and closes it when the caller dispatches
     *  `setStatus({ status: 'completed' })`. */
    pushThinkingDelta: (
      state,
      action: PayloadAction<{ messageId: string; delta: string }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      // ⭐ v1.0.33 / fix-44 —— **收敛到共享纯函数**。
      //
      // 以前这段规则在这里**手写了一份**（尾部未收尾就续写，否则新开一块），
      // 而 legacy（`ceoChat`）那条路径上又要有同一份规则 ⇒ 同一功能两份实现
      // （§10 要禁的形状）。
      // ⇒ 现在两边都调用 `liveThinking.appendThinkingDelta`（**唯一实现**）
      //   —— 与 plan 077 的 exec-summary「一份实现两个消费者」同款做法。
      msg.thinkingBlocks = appendThinkingDelta(msg.thinkingBlocks, action.payload.delta);
    },
    /** Append a tool-call entry (status defaults to `running`). */
    pushToolCall: (
      state,
      action: PayloadAction<{ messageId: string; call: ToolCallEntry }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      msg.toolCalls.push(action.payload.call);
    },
    /** Attach a tool result to its matching call. */
    setToolResult: (
      state,
      action: PayloadAction<{ messageId: string; result: ToolResultEntry }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      const result = action.payload.result;
      // ponytail: de-dupe so re-delivered SSE events don't add a
      // second result row. `toolCallId` is the natural key.
      const existingIdx = msg.toolResults.findIndex((r) => r.toolCallId === result.toolCallId);
      if (existingIdx >= 0) {
        msg.toolResults[existingIdx] = result;
      } else {
        msg.toolResults.push(result);
      }
      // ponytail: also flip the matching call's status to `done`.
      // ToolCard pairs them visually.
      const callIdx = msg.toolCalls.findIndex((c) => c.id === result.toolCallId);
      if (callIdx >= 0) {
        msg.toolCalls[callIdx].status = result.isError ? 'error' : 'done';
        msg.toolCalls[callIdx].finishedAt = result.finishedAt;
      }
    },
    /** Mark a message's status. `running` adds to `runningMessages`;
     *  any other status drops it. */
    setStatus: (
      state,
      action: PayloadAction<{ messageId: string; status: ChatMessageStatus }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      msg.status = action.payload.status;
      if (action.payload.status === 'running') {
        state.runningMessages[msg.id] = true;
      } else {
        delete state.runningMessages[msg.id];
      }
      // ponytail: when a turn ends, close any in-flight thinking
      // blocks so the fold collapses cleanly.
      if (action.payload.status !== 'running') {
        const now = new Date().toISOString();
        for (const block of msg.thinkingBlocks) {
          if (!block.finishedAt) block.finishedAt = now;
        }
      }
    },
    /** Set the non-overriding stop marker (plan 19 stage 2). */
    setStoppedAt: (
      state,
      action: PayloadAction<{ messageId: string; stoppedAt: string }>,
    ) => {
      const msg = findMessage(state, action.payload.messageId);
      if (!msg) return;
      msg.stoppedAt = action.payload.stoppedAt;
      if (msg.status === 'running') msg.status = 'cancelled';
      delete state.runningMessages[msg.id];
    },
    /**
     * 2026-07-20 — push a new live ExecStep into the session's
     * persistent timeline. Mirrors `bucketEntries`' tool_call branch
     * so reload + live state share the same shape. De-dupe by
     * `callId` so a re-delivered SSE event doesn't double-push.
     */
    pushExecStep: (
      state,
      action: PayloadAction<{ sessionKey: string; step: import('../../services/chat/types').ExecStep }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      const list = (session.meta.execSteps ??= []);
      if (list.some((s) => s.callId === action.payload.step.callId)) return;
      list.push(action.payload.step);
      trimTail(list, MAX_EXEC_STEPS_PER_SESSION);
      session.updatedAt = new Date().toISOString();
    },
    /**
     * 2026-07-20 — complete a previously-pushed ExecStep. If the
     * matching `callId` isn't in the array yet (race: result event
     * arrived before push), append a one-shot step at the tail.
     */
    completeExecStep: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        callId: string;
        status: import('../../services/chat/types').ExecStepStatus;
        finishedAt: string;
        output?: string;
        durationMs?: number;
        outputKind?: import('../../services/chat/types').ExecStepOutputKind;
      }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      const list = (session.meta.execSteps ??= []);
      const existing = list.find((s) => s.callId === action.payload.callId);
      if (existing) {
        existing.status = action.payload.status;
        existing.finishedAt = action.payload.finishedAt;
        if (typeof action.payload.durationMs === 'number') existing.durationMs = action.payload.durationMs;
        if (typeof action.payload.output === 'string') { if (existing.output) { if (action.payload.output.startsWith(existing.output)) { const suffix = action.payload.output.slice(existing.output.length); if (suffix) existing.output += suffix; } else { existing.output += '\n---\n' + action.payload.output; } } else { existing.output = action.payload.output; } }
        if (action.payload.outputKind) existing.outputKind = action.payload.outputKind;
      } else {
        list.push({
          id: action.payload.callId || `exec-${Math.random().toString(36).slice(2, 8)}`,
          callId: action.payload.callId,
          // 2026-07-24 — bug 020: orphan step fallback (race where result
          // arrives before push). Tag it with the session key as a
          // best-effort messageId so the strict per-message filter
          // doesn't silently drop it. Session-level fallback is
          // acceptable here because the real pushExecStep race means
          // there's no canonical message to attach to.
          messageId: `orphan:${action.payload.sessionKey}`,
          kind: 'other',
          command: '(orphan tool call)',
          status: action.payload.status,
          output: action.payload.output,
          durationMs: action.payload.durationMs,
          outputKind: action.payload.outputKind,
          startedAt: action.payload.finishedAt,
          finishedAt: action.payload.finishedAt,
        });
        trimTail(list, MAX_EXEC_STEPS_PER_SESSION);
      }
      session.updatedAt = new Date().toISOString();
    },
    /** Update a running step's output without changing its status (real-time streaming). */
    updateExecStepOutput: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        callId: string;
        output?: string;
        durationMs?: number;
      }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      const list = (session.meta.execSteps ??= []);
      const existing = list.find((s) => s.callId === action.payload.callId);
      if (existing) {
        if (typeof action.payload.output === 'string') { if (existing.output) { if (action.payload.output.startsWith(existing.output)) { const suffix = action.payload.output.slice(existing.output.length); if (suffix) existing.output += suffix; } else { existing.output += '\n---\n' + action.payload.output; } } else { existing.output = action.payload.output; } }
        if (typeof action.payload.durationMs === 'number') existing.durationMs = action.payload.durationMs;
      }
      session.updatedAt = new Date().toISOString();
    },
    /**
     * ⭐ v1.0.34 / plan 089 —— **覆盖式**写入某会话的执行步骤全集。
     *
     * ## 为什么需要一个「只写 steps」的窄口
     *
     * 派工运行中要**周期性**刷新任务会话的步骤（`refreshSessionExecSteps`），
     * 而 `setSessionMeta` 是**整块替换 meta** ⇒ 周期刷新会把同一 meta 上的
     * 其它字段（`citations / compactions / labels / …`）一起冲掉 ⇒ 只能另开窄口。
     *
     * ## ⚠️ 空数组 ⇒ **不写**（这是有意的）
     *
     * 派工刚起时磁盘上还没有工具调用 ⇒ hydrate 出来是 `[]`。
     * 若用 `[]` 覆盖，会把**前端实时路径**（用户在同一会话里自己聊天时）
     * 刚推进来的步骤抹掉 ⇒ 空 ⇒ 直接跳过。
     *
     * （注意：这与 `setSessionMeta` 里「meta 没有 steps ⇒ 保留旧 steps」的规则
     *   **不是**同一件事 —— 那条是被动兜底，这一条是主动不写空。）
     */
    setSessionExecSteps: (
      state,
      action: PayloadAction<{
        sessionKey: string;
        steps: import('../../services/chat/types').ExecStep[];
      }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      const steps = action.payload.steps;
      if (!Array.isArray(steps) || steps.length === 0) return;
      session.meta.execSteps = steps;
      session.updatedAt = new Date().toISOString();
    },
    setSessionMeta: (
      state,
      action: PayloadAction<{ sessionKey: string; meta: ChatSessionMeta }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      // 2026-07-25 — bug 020 follow-up: preserve existing execSteps when
      // the new meta has none. The Pi SDK JSONL doesn't persist tool_call
      // entries (they're in-memory SDK events), so hydrateSession returns
      // empty execSteps. Without this guard, loadSessions unconditionally
      // overwrites valid execSteps from localStorage (live pushExecStep)
      // with empty ones, causing steps to vanish on every reload.
      const existingExecSteps = session.meta.execSteps ?? [];
      const existingLegacySteps = session.meta.legacyExecSteps ?? [];
      session.meta = action.payload.meta;
      // 2026-07-25 — bug 020 v2: preserve existing execSteps AND legacyExecSteps
      // when the new meta has none. The previous approach only checked execSteps
      // and moved them to legacyExecSteps, but:
      //   1. readPersistedChatSessionState migration may have already moved steps
      //      without messageId to legacyExecSteps, making existingExecSteps = 0
      //   2. The guard never triggered a second time — steps vanished on reload
      //   3. useSessionMetaForBubble only reads execSteps, not legacyExecSteps
      // v2 fix: also check legacyExecSteps so steps survive repeated reloads.
      // Steps with placeholderIds (pre-reload) won't match SDK-generated
      // message IDs after reload — they must live in legacyExecSteps for
      // ChatBubble's  path (which assigns legacy:<msgId>) to match.
      if (session.meta.execSteps?.length === 0 && (existingExecSteps.length > 0 || existingLegacySteps.length > 0)) {
        console.log('[setSessionMeta:fix] preserving', existingExecSteps.length, 'execSteps +', existingLegacySteps.length, 'legacySteps for', action.payload.sessionKey);
        // Move ALL existing steps to legacyExecSteps (strip messageId from
        // canonical steps) so ChatBubble's legacy filter (using legacyId)
        // can match them regardless of ID scheme.
        session.meta.legacyExecSteps = [
          ...(session.meta.legacyExecSteps ?? []),
          ...existingExecSteps.map((s) => {
            // Set messageId to empty string so the readPersistedChatSessionState
            // split logic treats it as legacy (falsy messageId → legacyExecSteps).
            return { ...s, messageId: '' };
          }),
          ...existingLegacySteps,
        ];
        // ponytail: cap legacy steps too — otherwise every reload merges
        // the full legacy set back in (memory: clawdao-2026-09-07-red-dot).
        trimTail(session.meta.legacyExecSteps, MAX_EXEC_STEPS_PER_SESSION);
      }
    },
    /** Replace the entire message list (used by hydrateSession). */
    setSessionMessages: (
      state,
      action: PayloadAction<{ sessionKey: string; messages: ChatMessage[] }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      session.messages = action.payload.messages;
    },
    /**
     * plan 21 stage 1 — append arbitrary deltas to ChatSessionMeta.
     * SessionPanel's RAG pipeline uses this for `citations: RetrievedChunkMeta[]`
     * (the last KB chunks surfaced during the current turn). The meta
     * shape stays open — any field present in `ChatSessionMeta` can be
     * extended by passing it through here.
     */
    pushSessionMetaDelta: (
      state,
      action: PayloadAction<{ sessionKey: string; delta: Partial<ChatSessionMeta> }>,
    ) => {
      const session = state.sessions[action.payload.sessionKey];
      if (!session) return;
      session.meta = { ...session.meta, ...action.payload.delta };
    },
    /** Drop a session entirely. */
    removeSession: (state, action: PayloadAction<{ sessionKey: string }>) => {
      delete state.sessions[action.payload.sessionKey];
      // ponytail: cascade — clear running messages for that session.
      // O(n) but n is bounded by in-flight turns (typically 1-3).
      for (const id of Object.keys(state.runningMessages)) {
        delete state.runningMessages[id];
      }
    },
  },
});

function findMessage(state: ChatSessionStateData, messageId: string): ChatMessage | null {
  for (const session of Object.values(state.sessions)) {
    const msg = session.messages.find((m) => m.id === messageId);
    if (msg) return msg;
  }
  return null;
}

export const {
  addSession,
  pushMessage,
  addUserMessage,
  setTextDelta,
  pushThinkingDelta,
  pushToolCall,
  setToolResult,
  setStatus,
  setStoppedAt,
  setSessionMeta,
  setSessionMessages,
  pushSessionMetaDelta,
  removeSession,
  // 2026-07-20 — persistent execution timeline reducers.
  pushExecStep,
  completeExecStep,
  updateExecStepOutput,
  // v1.0.34 / plan 089 —— 只写步骤全集的窄口（周期刷新用）。
  setSessionExecSteps,
} = slice.actions;

export default slice.reducer;

// ── Selectors ─────────────────────────────────────────────────────────

export const selectChatSession =
  (sessionKey: string) =>
  (state: RootState): ChatSession | null =>
    state.chatSession?.sessions[sessionKey] ?? null;

export const selectChatMessages =
  (sessionKey: string) =>
  (state: RootState): ChatMessage[] =>
    state.chatSession?.sessions[sessionKey]?.messages ?? [];

export const selectRunningMessages = (state: RootState): Set<string> =>
  new Set(Object.keys(state.chatSession?.runningMessages ?? {}));

export const selectChatSessionMeta =
  (sessionKey: string) =>
  (state: RootState): ChatSessionMeta | null =>
    state.chatSession?.sessions[sessionKey]?.meta ?? null;
