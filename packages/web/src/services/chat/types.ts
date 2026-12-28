/**
 * services/chat/types.ts — v1.0.27-pi plan 19 stage 1
 *
 * Unified view-model for chat sessions shared by CEO Chat and the
 * multi-agent SessionPanel. The two panels used to ship duplicate
 * message shapes (`CeoChatMessage` vs `SessionMessage`) and a parallel
 * `liveSteps` / `AgentStep[]` accumulator each. Plan 19 collapses
 * both into a single renderable unit so:
 *
 *   1. <ChatBubble /> can render either pane's messages
 *   2. future per-entry metadata (compaction, label, branch_summary,
 *      model_change) can be carried without re-plumbing each slice
 *   3. the stop-button bug (PATCH content → 正文消失) becomes
 *      structurally impossible: `stoppedAt` is a sibling field,
 *      not a content overwrite
 *
 * NOTE: this file is the view model — slice reducers still own their
 * own state shape (`CeoChatMessage`, `SessionMessage`) until plan 19
 * stage 5 cleans them up. Both slice shapes include a `stoppedAt`
 * field already, so `<ChatBubble />` reads it from the source object.
 */

// v1.0.33 / plan 077 —— 工具归类的**唯一实现**在共享层
// （`packages/clawdao/src/shared/exec-summary.ts`，CLI 也引同一份）。
import {
  deriveExecStepKind as deriveKind,
  type ExecStepKind,
} from '@clawdao/clawdao/shared/exec-summary';
// v1.0.33 / fix-41 —— 注入块剥离器（头部 + 尾部）的**唯一实现**。
import {
  stripAllInjectedBlocks,
  stripHeadInjectedBlocks,
} from './injectedBlocks';

/**
 * Chat input 思考深度档位 — maps 1:1 onto Pi's `ThinkingLevel`
 * subset ('off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'). `off` = reasoning off.
 */
export type ChatThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * v1.0.27-pi follow-up — per-turn chat runtime prefs (能力/思考/授权/
 * 浏览器操控), threaded from the chat input to the sidecar request.
 */
export interface ChatRuntimePrefs {
  /** 能力：选中的 skill / MCP server ids（→ sidecar 工具白名单）。 */
  capabilityIds?: string[];
  /** 思考深度档位（→ Pi setThinkingLevel）。 */
  thinkingLevel?: ChatThinkingLevel;
  /** 浏览器操控：false = 服务端剥离 browser 类工具。 */
  allowBrowser?: boolean;
  /** ⭐ plan 197 §24 —— 电脑操控：true = 服务端放行 computer_use_* 桌面工具（缺省关）。 */
  allowComputerUse?: boolean;
  /** 始终授权：true = 跳过审批弹窗。 */
  alwaysApprove?: boolean;
}


export type ChatMessageStatus =
  | 'running'     // turn in flight, streaming
  | 'thinking'    // SessionPanel-specific: placeholder waiting for first chunk
  | 'completed'   // turn ended normally
  | 'failed'      // SDK error / network drop
  | 'cancelled';  // user clicked 停止

export type ChatMessageRole = 'user' | 'assistant' | 'system' | 'tool';

/**
 * One block of "thinking" text emitted by the agent during a turn.
 * Folded by default; expand to inspect. Surfaces the model's
 * reasoning trail without flooding the main reply column.
 */
export interface ThinkingBlock {
  /** Stable id for React keys. */
  id: string;
  /** Full reasoning text accumulated by the SDK during this block. */
  text: string;
  /** ISO timestamp when the block first appeared. */
  startedAt: string;
  /** ISO timestamp when the block closed (set on turn_end). */
  finishedAt?: string;
}

/**
 * A single tool invocation surfaced inline beneath the message body.
 * `args` is the SDK's raw argument object; `argsPreview` is the
 * already-truncated display form. We keep both so the fold card can
 * show the summary but the expanded view can dump JSON.
 */
export interface ToolCallEntry {
  id: string;
  /**
   * v1.0.29 (plan 040) — wire-level tool call id from the
   * agent-server SDK. The PRIMARY pairing key for
   * `tool_call` ↔ `tool_result` across the boundary (concurrent
   * `executeToolCallsParallel` calls of the same tool get
   * distinct wire ids; the slice's `id` field is just a Redux
   * key + slice-internal reference, not a stable identifier).
   *
   * Undefined for messages persisted before v1.0.29 — those
   * fall back to name-based pairing in
   * `pushToolResult` and to `ToolCallEntry.id` lookup in
   * `ChatBubble.stepsFromToolCalls`. Both back-compat paths
   * are exercised by the regression tests in plan 040 T8.
   */
  toolCallId?: string;
  name: string;
  args?: unknown;
  argsPreview?: string;
  /** ISO timestamp when the call started. */
  startedAt: string;
  /** ISO timestamp when the SDK returned a result. */
  finishedAt?: string;
  /** `running` while waiting for the SDK; `done` / `error` once result lands. */
  status: 'running' | 'done' | 'error';
}

/**
 * The SDK's reply to a `ToolCallEntry`. Stored separately so the
 * call row can render the args summary independently of the result,
 * and so a `done` call with a slow result still appears immediately
 * in the timeline.
 */
export interface ToolResultEntry {
  /**
   * v1.0.29 (plan 040) — wire-level tool call id. PRIMARY
   * pairing key for the `ToolCallEntry.toolCallId` above. The
   * `ChatBubble.stepsFromToolCalls` consumer reads this field
   * first and falls back to `ToolCallEntry.id` for messages
   * persisted before v1.0.29 (where this field stored the
   * slice-synthesised id).
   */
  toolCallId: string;
  /** Result payload — string for SDK-native tools, JSON for MCP. */
  content: unknown;
  /** `true` when the SDK reported an error for this call. */
  isError?: boolean;
  /** ISO timestamp. */
  finishedAt: string;
}

/**
 * Plan 19 stage 4 — every JSONL entry the SDK writes to a session
 * gets one of these buckets. `compaction` / `label` /
 * `branch_summary` / `model_change` were silently dropped on
 * `loadSessions` before; now the renderer can surface them as
 * inline badges.
 *
 * plan 21 stage 1 — added `citations` so SessionPanel's RAG chunks
 * (formerly `Session.lastRetrievedChunks`) have a home in the unified
 * meta block. Append-only: each turn's retrieval replaces the array
 * via `pushSessionMetaDelta`.
 *
 * 2026-07-20 (plan follow-up) — added `execSteps` so per-turn tool
 * calls survive reload. Previously `thinkingBlocks/toolCalls/toolResults`
 * on `ChatMessage` were ephemeral (live SSE only) and dropped on
 * `loadSessions`, leaving the post-reload view as plain Markdown with
 * no execution history. `execSteps` mirrors the Codex ExecCell model
 * (codex-rs/tui/src/exec_cell/model.rs): one entry per call, with a
 * call_id-based SSE routing key, status, and optional output.
 */
export interface ChatSessionMeta {
  compactions: Array<{ id: string; summary: string; tokensBefore: number; at: string }>;
  labels: Array<{ id: string; targetId: string; label: string; at: string }>;
  branchSummaries: Array<{ id: string; fromId: string; summary: string; at: string }>;
  modelChanges: Array<{ id: string; provider: string; modelId: string; at: string }>;
  thinkingLevelChanges: Array<{ id: string; level: string; at: string }>;
  /**
   * plan 21 stage 1 — RAG chunks surfaced during the current turn
   * (SessionPanel only; CEO chat has no KB pipeline). Append-only:
   * each turn's retrieval replaces the array via `pushSessionMetaDelta`.
   */
  citations?: Array<{ index: number; source: string; content: string }>;
  /**
   * 2026-07-20 — persistent execution timeline. Live SSE events push
   * entries here; on reload, `hydrateSession` reconstructs the same
   * array from `tool_call` / `tool_result` JSONL entries. Owned by
   * `chatSession` slice reducers; legacy `ceoChat` / `session` slices
   * project it via their existing meta plumbing.
   */
  execSteps?: ExecStep[];
  /**
   * 2026-07-25 — bug 020 follow-up: legacy `meta.execSteps` that was
   * written before `messageId` became required. On `readPersistedChatSessionState`,
   * any step missing `messageId` is moved here (tagged with a session
   * scope) and shown in the panel alongside per-message steps. The
   * two arrays never overlap — current writes only touch `execSteps`.
   */
  legacyExecSteps?: ExecStep[];
}

/**
 * 2026-07-20 — one persisted tool call / result pair. The shape is
 * intentionally narrower than the live `ToolCallEntry` + `ToolResultEntry`
 * pair (which carries streaming-only fields like `argsPreview`); the
 * renderer can derive previews via `summarizeToolArgs` / `summarizeToolResult`.
 *
 * Live update path: `pushExecStep` on first SSE tool_call event,
 * `completeExecStep` on matching tool_result event. Reload path:
 * `hydrateSession` walks the session JSONL and produces the same shape.
 */
export type ExecStepStatus = 'running' | 'completed' | 'failed';

/** Tool category — drives which fold renders the result.
 *  Mapped from the raw tool name by `deriveExecStepKind()`.
 *  v1.0.33 / plan 077 — 新增 `write` / `edit`：这两种动作在旧版里
 *  一律落进 `other`，于是「写入文件」和「调用某个陌生工具」长得一样，
 *  人话层没法区分。 */
export type { ExecStepKind };

/** What kind of payload the tool produced — drives the inner fold
 *  (text / ASCII tree / flow). Server-side tools can pass this
 *  through explicitly; otherwise the renderer defaults to `text`. */
export type ExecStepOutputKind = 'text' | 'tree' | 'flow';

export interface ExecStep {
  /** Stable id for React keys. */
  id: string;
  /** SSE routing key — same value the gateway uses for tool events. */
  callId: string;
  /** Tool category. Decides the header label and inner fold shape. */
  kind: ExecStepKind;
  /** Human-readable command, e.g. `bash -lc "find …"`. */
  command: string;
  /** Pre-folded args preview (already truncated). */
  argsPreview?: string;
  /** Result content. May be Markdown / JSON / plain text. */
  output?: string;
  /** What kind of structure the output has. */
  outputKind?: ExecStepOutputKind;
  /** The chat message id this step belongs to (for per-message filtering).
   *  2026-07-24 — bug 018: now REQUIRED. Every pushExecStep caller
   *  must fill it; ChatBubble filters strictly by `msg.id`. This is
   *  the single source of truth for "which step belongs to which
   *  message" across the entire renderer. */
  messageId: string;
  /** running → completed (exit_code 0) → failed (exit_code != 0). */
  status: ExecStepStatus;
  /** ISO timestamp when the call started. */
  startedAt: string;
  /** ISO timestamp when the call finished (set on completion). */
  finishedAt?: string;
  /** Wall-clock duration in ms (set on completion). */
  durationMs?: number;
}

/** ponytail: simple regex-based kind derivation. The agent runtime
 *  doesn't tag tool calls with a semantic kind, so we map by name.
 *  Add more aliases here as new tools appear; keep this dumb on
 *  purpose — if the gateway ever sends a real `kind`, prefer that. */
export function deriveExecStepKind(toolName: string): ExecStepKind {
  // ⭐ v1.0.33 / plan 077 —— 实现住在**共享层**（CLI 同用同一份），
  //   这里只做转接 ⇒ 两边的工具归类不可能漂移。
  return deriveKind(toolName);
}

/**
 * Plan 054 §4.1 — message-level reference to an artifact produced by
 * the agent. Stored alongside the message but the actual content lives
 * in `ArtifactEntry` (artifact slice) keyed by `artifactId === path`.
 * The renderer looks up the entry via `selectArtifactByPath(artifactId)`.
 */
export interface ArtifactRef {
  /** Equals `ArtifactEntry.path` — the natural identifier in the artifact slice. */
  artifactId: string;
  kind:
    | 'file'
    | 'html'
    | 'image'
    | 'audio'
    | 'video'
    | 'svg'
    | 'code'
    | 'markdown';
  /** `inline` for small renders (default), `card` for large, `link` to forward to PreviewPanel. */
  previewHint?: 'inline' | 'card' | 'link';
}

/**
 * A renderable chat message — used by <ChatBubble />. Both
 * `CeoChatMessage` and `SessionMessage` are projected into this
 * shape via `toRenderableMessage()` below.
 */
export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  /** Main reply body — Markdown. Always the final accumulated text. */
  text: string;
  status: ChatMessageStatus;
  createdAt: string;
  /**
   * Plan 19 stage 2 — non-overriding stop marker. Set on user-cancel;
   * <ChatBubble /> renders the footnote beneath the body without
   * touching `text`. Bug fix lives here so it can never regress in
   * any one consumer.
   */
  stoppedAt?: string;
  /**
   * v1.0.33 / fix-32 W4 — 停止脚注的补充说明（可选）。
   *
   * ⭐ 「点停止」之后后台到底停没停要过一会儿才知道 ⇒ 界面先显示
   * 「正在停止…」，拿到 sidecar 的回话再改成确定文案 ⇒ **不谎报**。
   * 详见 `ceoChat.slice.ts::setMessageStopped` 的三态语义。
   */
  stopNote?: string;
  /**
   * plan 065 Δ237 决定 ⑥ —— 写下 `stoppedAt` 那一刻**这条消息实际走的
   * LLM entry id**（`sessionSlice.setMessageStopped` 从调用方传入）。
   *
   * ⭐ 为什么必须逐条记、不能读全局开关：
   *   官方网关下点「停止」，厂商照跑完、账本全额落账（Δ227 实测）；
   *   自有 Key 下 abort **真传到 fetch**，厂商真停、真省钱。
   *   而「当前是不是开着官方网关」是**全局**真值
   *   （`model.activeModelIds.llm`，5 处 UI 都读它）——
   *   多员工 / 按会话绑定下，用户可能在官方网关与自有 Key 之间来回切，
   *   拿全局值渲染会**对没花钱的那次也谎报收费**。
   *   ⇒ 只有发送那一刻的 entry id 是真的。
   *
   * ⚠️ 老消息没有这个字段（undefined）⇒ **不显示告知**：
   * 「不知道算不算收费」时显示「要收费」是把不知道说成确定（D1）。
   */
  stoppedViaEntryId?: string;
  /** Inline thinking blocks folded by default. */
  thinkingBlocks: ThinkingBlock[];
  /** Tool calls in chronological order. */
  toolCalls: ToolCallEntry[];
  /** Tool results keyed by `toolCallId`. */
  toolResults: ToolResultEntry[];
  /**
   * plan 20 follow-up — read-only attachments frozen onto a sent
   * user message. Only `role === 'user'` rows carry this. The
   * <ChatBubble /> renders the chips above the body so the LLM's
   * "I don't see the file" complaint has a visible source the user
   * can point at. Mirrors Codex's per-message attachment chip row.
   */
  attachments?: import('../../hooks/useAttachmentPicker').Attachment[];
}

/**
 * A renderable chat session — single view-model for CEO + employee.
 * Differences between CEO and employee sessions live in the factory
 * parameters (`systemPrompt`, `tools`, `projectId`), NOT in the
 * shape of the session itself.
 */
export interface ChatSession {
  id: string;
  title: string;
  role: 'ceo' | 'employee' | 'scheduled';
  projectId?: string | null;
  /** Optional SDK session key (e.g. `clawdao:ceo`, `clawdao:employee:alex`). */
  sessionKey?: string;
  messages: ChatMessage[];
  meta: ChatSessionMeta;
  createdAt: string;
  updatedAt: string;
}

// ── Projection helpers (used by both slices) ───────────────────────────

/**
 * Project a `CeoChatMessage` or `SessionMessage` into the unified
 * `ChatMessage` view-model. The two source types agree on the core
 * fields we need; differences are normalized here so <ChatBubble />
 * stays oblivious to which slice it came from.
 */
/**
 * The sidecar prepends a per-turn project-context block to every user
 * message before persisting it (pi-runtime.ts: `<project cwd="…">` XML +
 * a `## 项目目录规则（v1.0.24-pi+ U9 — 必读）` bullet list), then a blank
 * line, then the real input. Restored sessions would otherwise render
 * that ~1 KB system boilerplate as a user bubble (2026-09-08 bug 3).
 *
 * Strips the injected prefix back to the original user input. Guarded on
 * the two known open markers so a genuine message can never match
 * (ponytail: no marker → same string returned, no allocation).
 *
 * ⭐ v1.0.33 / fix-41 —— **只剥头部**。
 * 尾部还有一整类注入块（按需层技能详解 / 按需指令 / 指定能力），
 * 由 `services/chat/injectedBlocks.ts` 负责 ⇒ 需要两者一起剥的调用方
 * 请改用那里的 `stripAllInjectedBlocks`。
 */
export function stripInjectedProjectContext(text: string): string {
  return stripHeadInjectedBlocks(text);
}

export function toRenderableMessage(input: {
  id: string;
  role: string;
  content: string;
  createdAt?: string;
  timestamp?: string;
  status?: string;
  stoppedAt?: string;
  /** v1.0.33 / fix-32 W4 — 停止脚注补充说明（见 `ChatMessage.stopNote`）。 */
  stopNote?: string;
  thinkingBlocks?: ThinkingBlock[];
  toolCalls?: ToolCallEntry[];
  toolResults?: ToolResultEntry[];
  /** plan 20 follow-up — user-uploaded files frozen onto a sent user message. */
  attachments?: import('../../hooks/useAttachmentPicker').Attachment[];
}): ChatMessage {
  const role: ChatMessageRole =
    input.role === 'user'
      ? 'user'
      : // ⭐ v1.0.33 / plan 077 —— 根因 B 的一半：
        //    Pi SDK 的 tool 结果角色是 `toolResult`（驼峰），旧映射表里
        //    **没有这一项** ⇒ 落进兜底分支 `assistant` ⇒ 工具输出被当成
        //    一条对话消息渲染（重启后满屏原始输出）。
        //    ⇒ 这里补上 `toolResult` → `tool`，让它归位。
        input.role === 'tool' || input.role.toLowerCase() === 'toolresult'
          ? 'tool'
          : input.role === 'system'
            ? 'system'
            : 'assistant'; // 'ceo' | 'agent' | 'assistant' all map here
  const status = normalizeStatus(input.status, input.stoppedAt);
  // v1.0.30-pi — auto-detect JSON content-blocks arrays from the JSONL.
  // `bucketEntries` stores content as JSON-stringified blocks array when
  // it's not a plain string. We parse it here so <ChatBubble /> can render
  // tool cards and thinking folds even when the calling slice (sessionSlice
  // or ceoChatSlice) doesn't carry toolCalls/thinkingBlocks through.
  const hasToolData = (input.toolCalls ?? []).length > 0 || (input.thinkingBlocks ?? []).length > 0;
  const parsed = !hasToolData ? tryParseContentBlocks(input.content) : null;
  // 2026-09-08 bug 3 — hydrated user rows carry the sidecar's injected
  // project context; strip it so bubbles show the original input. Live
  // (non-hydrated) messages never have the marker and pass through as-is.
  //
  // ⭐ v1.0.33 / fix-41 —— **头部 + 尾部都剥**。
  // 尾部那一坨（按需层「本轮相关技能详解」/ 按需指令 / 指定能力）是
  // FE/sidecar 为 LLM 追加的上下文，**不是用户说的话** ⇒ 不该进用户气泡。
  // 真机取证：958 条 user 消息里 47 条带「本轮相关技能详解」块，
  // 症状是「重启后聊天里多出一大坨技能文本」。
  const text =
    role === 'user'
      ? stripAllInjectedBlocks(parsed?.text ?? input.content)
      : parsed?.text ?? input.content;
  return {
    id: input.id,
    role,
    text,
    status,
    createdAt: input.createdAt ?? input.timestamp ?? new Date().toISOString(),
    stoppedAt: input.stoppedAt,
    stopNote: input.stopNote,
    thinkingBlocks: parsed?.thinkingBlocks ?? input.thinkingBlocks ?? [],
    toolCalls: parsed?.toolCalls ?? input.toolCalls ?? [],
    toolResults: input.toolResults ?? [],
    attachments: input.attachments,
  };
}

function normalizeStatus(s: string | undefined, stoppedAt: string | undefined): ChatMessageStatus {
  if (stoppedAt) return 'cancelled';
  if (s === 'running' || s === 'thinking') return 'running';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'completed' || s === 'done') return 'completed';
  return 'completed';
}

/**
 * Try to parse `content` as a JSON content-blocks array (Pi SDK format).
 * Messages in JSONL store text/thinking/toolCall as an array of blocks,
 * and `bucketEntries` JSON-stringifies the whole array. This function
 * detects that format and extracts the three fields separately so
 * <ChatBubble /> can render tool cards and thinking folds.
 *
 * Returns null when the string isn't a valid content-blocks array.
 */
function tryParseContentBlocks(content: string): { text: string; toolCalls: ToolCallEntry[]; thinkingBlocks: ThinkingBlock[] } | null {
  if (!content) return null;
  let blocks: unknown;
  try {
    blocks = JSON.parse(content);
  } catch {
    return null;
  }
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  // Verify it's actually a content-blocks array (not a regular array like ["a","b"])
  const hasKnownBlockType = blocks.some(
    (b: any) => b && typeof b === 'object' && (b.type === 'text' || b.type === 'thinking' || b.type === 'toolCall')
  );
  if (!hasKnownBlockType) return null;

  const textParts: string[] = [];
  const toolCalls: ToolCallEntry[] = [];
  const thinkingBlocks: ThinkingBlock[] = [];
  const now = new Date().toISOString();

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i] as Record<string, unknown> | undefined;
    if (!b || typeof b !== 'object') continue;
    switch (b.type) {
      case 'text':
        textParts.push(String(b.text ?? ''));
        break;
      case 'thinking':
        thinkingBlocks.push({
          id: `tb-hydrated-${i}`,
          text: String(b.thinking ?? b.text ?? ''),
          startedAt: now,
        });
        break;
      case 'toolCall':
        toolCalls.push({
          id: String(b.id ?? `tc-hydrated-${i}`),
          name: String(b.name ?? '工具'),
          args: b.arguments,
          argsPreview: b.arguments ? summarizeToolArgs(b.arguments) : undefined,
          startedAt: now,
          status: 'done',
        });
        break;
    }
  }

  return {
    text: textParts.join('\n'),
    toolCalls,
    thinkingBlocks,
  };
}

/**
 * plan 21 stage 1 — fold a legacy `SessionMessage[]` (or
 * `CeoChatMessage[]`) into a unified `ChatMessage[]` so the new
 * `<ChatBubble />` pipeline can render both panes.
 *
 * Behaviour:
 *   • `role: 'tool'` rows project into a synthetic ToolCallEntry
 *     attached to the **preceding agent message** (if any). The
 *     SessionPanel stored tool calls as standalone bubbles; here we
 *     re-thread them into the inline timeline so they render via
 *     ChatBubble's ToolCard (consistent with CEO chat).
 *   • Standalone `role: 'tool'` rows whose preceding message isn't
 *     an agent bubble fall back to a system-role message — preserves
 *     the chip view without losing data.
 *   • All other roles project directly via `toRenderableMessage`.
 *
 * ponytail: pure function, no Redux. Safe to call inside `useMemo`
 * or in a slice's hydration thunk.
 */
export function migrateLegacyMessages(
  rows: Array<{
    id: string;
    role: string;
    content: string;
    timestamp: string;
    status?: string;
    stoppedAt?: string;
    thinkingBlocks?: ThinkingBlock[];
    toolCalls?: ToolCallEntry[];
    toolResults?: ToolResultEntry[];
    /** Legacy SessionMessage.toolCall — single call, role==='tool' only. */
    toolCall?: { name: string; parameters?: string; result?: string; success?: boolean; durationMs?: number };
    /** plan 20 follow-up — pre-existing user-uploaded files on legacy messages. */
    attachments?: import('../../hooks/useAttachmentPicker').Attachment[];
  }>,
): ChatMessage[] {
  const out: ChatMessage[] = [];
  let lastAgentIdx = -1;
  for (const row of rows) {
    if (row.role === 'tool' && row.toolCall) {
      const tc = row.toolCall;
      const argsPreview = tc.parameters
        ? tc.parameters.length > 80
          ? tc.parameters.slice(0, 80) + '…'
          : tc.parameters
        : undefined;
      const toolCallEntry: ToolCallEntry = {
        id: `migrated-${row.id}`,
        name: tc.name,
        args: tc.parameters ? safeJson(tc.parameters) : undefined,
        argsPreview,
        startedAt: row.timestamp,
        finishedAt: row.timestamp,
        status:
          tc.success === true ? 'done' : tc.success === false ? 'error' : 'done',
      };
      const toolResultEntry: ToolResultEntry | null =
        tc.result !== undefined
          ? {
              toolCallId: toolCallEntry.id,
              content: tc.result,
              isError: tc.success === false,
              finishedAt: row.timestamp,
            }
          : null;
      // ponytail: thread the tool call onto the most recent agent
      // message. If there isn't one, emit a stub system row so the
      // chip still renders — better than dropping data silently.
      if (lastAgentIdx >= 0) {
        const agent = out[lastAgentIdx];
        agent.toolCalls.push(toolCallEntry);
        if (toolResultEntry) agent.toolResults.push(toolResultEntry);
        continue;
      }
      out.push(
        toRenderableMessage({
          id: row.id,
          role: 'system',
          content: `🔧 ${tc.name}`,
          timestamp: row.timestamp,
          status: row.status,
          stoppedAt: row.stoppedAt,
          toolCalls: [toolCallEntry],
          toolResults: toolResultEntry ? [toolResultEntry] : [],
        }),
      );
      continue;
    }
    const msg = toRenderableMessage(row);
    out.push(msg);
    if (msg.role === 'assistant') lastAgentIdx = out.length - 1;
  }
  return out;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Convenience: stringify tool args for the fold card preview. */
export function summarizeToolArgs(args: unknown, max = 80): string {
  if (args === undefined || args === null) return '';
  let raw = '';
  try {
    raw = typeof args === 'string' ? args : JSON.stringify(args);
  } catch {
    raw = String(args);
  }
  if (raw.length <= max) return raw;
  return raw.slice(0, max - 1) + '…';
}

/** Convenience: stringify tool result for the expanded view. */
export function summarizeToolResult(content: unknown, max = 240): string {
  if (content === undefined || content === null) return '';
  let raw = '';
  try {
    raw = typeof content === 'string' ? content : JSON.stringify(content);
  } catch {
    raw = String(content);
  }
  if (raw.length <= max) return raw;
  return raw.slice(0, max - 1) + '…';
}
