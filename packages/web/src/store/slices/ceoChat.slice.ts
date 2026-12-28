import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import { toCeoSessionKey } from '../../services/pi/ceoSessionKey';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一来源。
import { LEGACY_CEO_PREFIX } from '../../services/session/sessionIdentity';
import { createInFlightOnce } from '../../services/async/inFlightOnce';
import { stripAllInjectedBlocks } from '../../services/chat/injectedBlocks';
import { cleanAndTruncate } from '../../components/SessionPanel/derive';
import type { Attachment } from '../../hooks/useAttachmentPicker';
import type {
  ThinkingBlock,
  ToolCallEntry,
  ToolResultEntry,
  ExecStep,
  ChatMessage,
} from '../../services/chat/types';
// v1.0.33 / fix-44 —— 实时事件的翻译层（**纯函数**）
//   hook 与守卫**共用同一份规则** ⇒ 「实时 = 重载」可被断言。
import {
  applyLiveEffect,
  type LiveEventEffect,
} from '../../services/chat/liveEventProjection';
// ⭐ v1.0.36 / plan 146 —— 唤醒消息的**系统提示**标记（写与读同一份格式）。
import { parseWakeNotice, type WakeNoticeInfo } from '../../services/chat/dispatchWake';

/**
 * v1.0.28-pi plan 20 stage 6 — `CeoChatAttachment` is structurally
 * identical to the canonical `Attachment` shape shared by CEO and
 * SessionPanel. We keep the alias name so that already-persisted
 * localStorage payloads decode byte-for-byte; the underlying type
 * lives in `useAttachmentPicker.ts` so the SessionPanel can adopt
 * the same shape without a duplicate definition.
 */
export type CeoChatAttachment = Attachment;

export interface CeoTask {
  id: string;
  description: string;
  assignedTo?: string;
  status: 'pending' | 'assigned' | 'done';
}

/**
 * One observable step the agent takes during a single CEO turn. Surfaced
 * inline beneath the final reply so users can see what the agent did
 * while it was thinking — fixes the "long silence feels broken" UX.
 *
 * Mirrors the `toolCall` shape used by `sessionSlice` (same project, same
 * Pi Gateway) so the visual idiom stays consistent across panels.
 *
 * v1.0.28-pi plan 20 stage 5 — the `AgentStep` type + `addMessageStep`
 * reducer were retired. The unified `chatSession.slice.ts` is now the
 * single owner of step-like state (via `thinkingBlocks` + `toolCalls`).
 * The `CeoChatMessage.steps` field is kept on the message shape purely
 * for back-compat with already-persisted localStorage payloads — new
 * code does not write it, the no-op `addMessageStep` reducer preserves
 * the export so legacy consumers keep compiling.
 */

/**
 * ponytail: structural shape preserved for `CeoChatMessage.steps` to
 * deserialize already-persisted localStorage payloads. New code never
 * writes this — see plan 20 stage 5 / §5-3.
 */
export interface LegacyAgentStep {
  /** Stable id for React keys / removal. */
  id: string;
  /** Human-readable label, e.g. "思考中…", "调用 add-memory", "✓ …". */
  label: string;
  /** `running` while in flight; `done` / `error` on completion. */
  status: 'running' | 'done' | 'error';
  /** ISO timestamp when the step first appeared. */
  startedAt: string;
  /** ISO timestamp when the step transitioned out of `running`. */
  finishedAt?: string;
}

/**
 * Attachment carried by a user message — supports both image (data URL)
 * and arbitrary file metadata. Persisted with the message so a CEO
 * chat reload shows the same preview the user sent.
 *
 * v1.0.28-pi plan 20 stage 6 — alias of the canonical `Attachment`
 * type defined in `useAttachmentPicker.ts`. The shape is identical
 * (id / name / mime / size / data / isImage); keeping the alias name
 * lets already-persisted localStorage payloads decode unchanged.
 */
// (definition moved to the type alias at the top of this file).

export interface CeoChatMessage {
  id: string;
  role: 'user' | 'ceo';
  content: string;
  /**
   * ⭐ v1.0.33 / fix-39 —— `tasks` 字段**已移除**。
   *   它承载的是「`<<tasks>>` 标签派工」的产物 ⇒ 随那条链路一起退役。
   *   CEO 派工现在只有 sidecar 原生 `dispatch_to_employee` 一条，
   *   其结果在**同一回合内**回灌给 CEO（表现为 CEO 的回复正文），不需要挂在消息上。
   */
  /**
   * Real-time execution timeline populated as the agent loop runs:
   * tool calls, intermediate thinking chunks, status changes. Final
   * content lands on `content`; `steps` shows the receipts.
   *
   * ponytail: plan 20 stage 5 — `AgentStep` type was deleted along
   * with `addMessageStep`'s active reducer. The `steps` field is kept
   * purely for back-compat with already-persisted localStorage payloads;
   * new code writes nothing here, the live execution trail flows through
   * `chatSession.slice.ts` (thinkingBlocks + toolCalls).
   */
  steps?: LegacyAgentStep[];
  /**
   * v1.0.28-pi — live execution trail rendered by <ChatBubble />'s
   * ThinkingFold + ToolCard. Populated in-flight from gateway SSE events
   * (pushToolCall / pushToolResult). Not reconstructed on reload — the
   * final `content` is the durable record; these are ephemeral receipts.
   */
  thinkingBlocks?: ThinkingBlock[];
  toolCalls?: ToolCallEntry[];
  toolResults?: ToolResultEntry[];
  createdAt: string;
  /**
   * Optional attachments uploaded alongside this user message. The CEO
   * reply and assistant messages never carry attachments.
   */
  attachments?: CeoChatAttachment[];
  /**
   * v1.0.27-pi plan 19 stage 2 — non-overriding stop marker. Set when
   * the user clicks 停止 mid-turn. <ChatBubble /> renders the footnote
   * beneath the body without touching `content`. Pre-fix behaviour
   * PATCHed `content: '⏹ 已停止'` and clobbered the already-streamed
   * reply — see <StopFootnote /> for the rationale.
   */
  stoppedAt?: string;
  /**
   * v1.0.33 / fix-32 W4 — 停止脚注的**补充说明**（可选）。
   *
   * ⭐ 为什么需要它：点「停止」之后，后台到底停没停**要过一会儿才知道**
   * （`/api/cancel` 要等 sidecar 真的中止那个在跑的 prompt）。
   * 在那之前，界面必须说「正在停止…」而不是直接说「在此处停止」——
   * 否则就是**谎报**（用户原话：「不知道后台是否真的停止了」）。
   *
   * 三种取值：
   * - `'正在停止…'` —— 请求已发出，等 sidecar 回话；
   * - `undefined` —— 后台确认已停（或后台说本来就没有在跑的任务）；
   * - `'⚠️ 停止请求未送达（后台可能仍在运行）'` —— **读不到**后端的回话。
   */
  stopNote?: string;
  /**
   * v1.0.31 — turn lifecycle marker for the CEO chat. Mirrors
   * `SessionMessage.status` on the SessionPanel path:
   *   - `'thinking'` — placeholder bubble created at the start of a
   *     turn, before the LLM has produced content. The renderer
   *     shows the <ThinkingIndicator /> + spinner row.
   *   - `'completed'` — final state; bubble has its real content.
   *   - `'failed'` — turn aborted (e.g. error / network drop);
   *     bubble shows an error styling.
   *
   * Pre-v1.0.31 the CEO chat identified the live placeholder via
   * the `useCeoChat` hook's local `pendingMessageId` ref. That
   * only worked for the local text-input path — IM-triggered
   * turns (via `runCeoChatResponse` in
   * `services/agentRouter/ceoChatRouter.ts`) had no way to
   * publish a placeholder id into React state, so the
   * placeholder bubble never rendered as live and the operator
   * saw an empty chat list for the duration of the LLM call.
   * Promoting this to a persisted message field makes the
   * placeholder visible from any caller, and survives reloads
   * (the local hook's `pendingMessageId` doesn't — that's why
   * the old path also had to fall back to non-live rendering
   * for placeholders created before the latest reload).
   */
  status?: 'thinking' | 'completed' | 'failed';
  /**
   * v1.0.31 — inbound IM source metadata. Set on `role: 'user'`
   * messages that originated from an IM platform (WeChat Work /
   * Feishu / DingTalk / etc.), so the CEO chat can render a
   * "来自：飞书" label above the bubble and the operator can tell
   * a remote IM message apart from one typed locally.
   *
   * Mirrors `SessionMessage.source` on the regular SessionPanel path
   * — the two surfaces render the same "来自：xxx" affordance
   * with the same helper (`getPlatformDisplayName` /
   * `getPlatformIcon`). Persisted through localStorage (CEO chat
   * is localStorage-backed, not sidecar JSONL-backed) so a reload
   * keeps the label.
   */
  source?: {
    platform: string;
    platformName: string;
    icon?: string;
    senderId: string;
    senderName?: string;
  };
  /**
   * ⭐⭐ v1.0.36 / plan 146 —— 「**系统提示**」类消息（**不是**用户说的话）。
   *
   * ## 为什么需要它
   *
   * 唤醒消息（派工结果回流）在 LLM 侧**必须**是「用户消息」
   * （CEO 的回合只认这一种输入通道）⇒ 以前它就长成一条**右对齐、用用户身份
   * 渲染**的气泡 ⇒ 用户看着像「有人给 CEO 下了一道指令」
   * （真机反馈 2026-11-23：「感觉员工重新发了一条指令让 CEO 执行」）。
   *
   * ⇒ 现在：带这个标记的消息**渲染成一条居中的系统细条**，一眼就知道
   * 「这是系统替你续的」，而不是用户/员工在下指令。
   *
   * ⚠️ 重载后从 JSONL 重建消息时，靠 `parseWakeNotice()` 认前缀 ⇒ 刷新一次
   *   也不会又变回用户气泡（否则「刷新前好看、刷新后变丑」）。
   */
  systemNotice?: WakeNoticeInfo;
}

/**
 * One CEO conversation thread. Multiple sessions can co-exist so the
 * user can "start a new chat" without losing the previous one.
 */
export interface CeoChatSession {
  id: string;
  title: string;
  /**
   * ⭐ v1.0.33 / fix-36 —— **用户手动重命名**后的标题。
   *
   * ⚠️ 为什么不能只靠 `title`：这一个字段扛了**两种**语义 ——
   *   ① 建会话时自动播种的占位标题（「新会话 MM/DD HH:MM」）；
   *   ② 用户手动改的名字（`renameSession` reducer 写的）。
   *   而展示名（`deriveCeoTitle`）优先用「首条用户消息」派生
   *   ⇒ 手动改的名字被彻底盖掉 ⇒ 用户点重命名**看不到任何变化**
   *   （就是这次报障的现象）。
   * ⇒ 「用户起的名」单独放这里：只有它才代表「用户显式命名过」。
   *
   * ⭐ 从磁盘恢复时也填它：`row.name` 来自 SDK 的 `session_info` 条目，
   *   而那个条目**只有显式改名才会写** ⇒ 同样等价于「用户起的名」。
   */
  customTitle?: string | null;
  /**
   * 批注（2026-12-13 二次）——「序号在**新建会话**的时候写死到会话里，
   * 不要随机改变，未来可以通过序号定位会话」。
   *
   * 分配时机 = `createSession` 的 **prepare**（每次 dispatch 只跑一次；
   * reducer 会被 StrictMode 跑两遍，放 prepare 才不会双倍分配）。
   * 持久化 = localStorage `clawdao.ceoChat.ordinals.v1`（键 = 会话 id，
   * 与 pinnedIds 同量级的小映射）⇒ **重启后序号仍在**。
   *
   * ⚠️ 旧会话 / 磁盘恢复出来的行**没有**这个字段（undefined）⇒ 列表退回
   *   按当前展示顺序编号 —— 批注明确允许「旧的会话，可以随机，也可以留空」。
   */
  ordinal?: number;
  createdAt: string;
  updatedAt: string;
  /** 👉 关联的项目 ID（v1.0.23+ 项目 Tab 重构）*/
  projectId?: string | null;
  /**
   * v1.0.30+：绑定的项目文件夹绝对路径。Path 是磁盘上的真身 ——
   * localStorage `clawdao.projects.v1` 被清空或重置后，path 仍能用
   * （FE 会按 path 在项目列表里找，找不到时尝试按 UUID 兜底）。旧 row
   * 不会带此字段。
   */
  projectPath?: string | null;
  messages: CeoChatMessage[];
  /**
   * ⭐ v1.0.36 / plan 140 —— **磁盘上的消息条数**（侧车 `/api/sessions` 的行自带）。
   *
   * ## 为什么需要
   *
   * W2（惰性水合）之后，CEO 恢复期**不再拉正文** ⇒ 恢复出来的会话
   * `messages` 是空的 ⇒ 列表上的「N 条消息」会全变成「0 条消息」
   * （⚠️ 2026-11-21 真机 UI 自检抓到的回归 —— plan 140 §4.5）。
   *
   * ⇒ 列表显示改用**元数据** `messageCount`（磁盘事实，不依赖正文）。
   *
   * ⚠️ 语义：**只数 `type === 'message'` 的条目** ⇒ 「只有工具调用、没有消息」
   *   的会话 `messageCount === 0` ⇒ 它**不**能当「磁盘上有没有内容」的判据
   *   （正文水合的幂等判据用 `messages.length === 0`，不是这个）。
   */
  messageCount?: number;
  // ── v1.0.27 v7 — Per-session state overrides（精简：2 toggle + goalId 单选）──
  /**
   * ⚠️⚠️ Δ183：**只写不读**。`setCeoChatParamsOverride` 有 reducer、有导出，
   *   **从未被 dispatch**；`resolveChatParams` 的 L4 参数也没有生产喂入点
   *   （唯一调用方 `client.ts::buildRequest` 只传 3 个参数）。
   *   ⇒ 注释里说的「以本会话为准」toggle **不存在**。
   *   真相与理由见 `sessionSlice.ts` 同名字段的注释（那里写得更全）。
   */
  chatParamsOverride?: Record<string, unknown> | null;
  reasoningOn?: boolean;
  /**
   * v1.0.27-pi follow-up — 思考深度档位 (off/low/medium/high), mapped
   * onto Pi's `setThinkingLevel()`. Undefined → derive from reasoningOn.
   */
  thinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * ⚠️ Δ183：**只写不读**（与 `chatParamsOverride` 同病）。
   *   ⭐ 撞名：`services/llm/dispatch.ts` 的 `modelOverride` 是
   *   `llmComplete` 的入参 `{entryId}`，与这里的 `string | null` 不是同一个东西。
   */
  modelOverride?: string | null;
  /** 单选 active goal id（codex 风格：每 session 一个 active goal） */
  goalId?: string | null;
  allowBrowser?: boolean;
  /** ⭐ plan 197 §24 —— 电脑操控（computer_use_* 桌面工具），默认关。 */
  allowComputerUse?: boolean;
  alwaysApprove?: boolean;
}

export interface CeoChatState {
  /**
   * All known sessions, ordered newest-updated first.
   *
   * Persisted to localStorage (see `PERSIST_KEY` below). A fresh app
   * launch hydrates this array so the user sees the same chat history
   * they had before reloading.
   */
  sessions: CeoChatSession[];
  /** Currently focused session id, or null when no session has been started yet. */
  activeSessionId: string | null;
  /**
   * Mirror of the active session's `messages` array. Kept at the root
   * of the slice for backward compatibility with existing selectors
   * (`selectCeoChatMessages`, `selectPendingTasks`) and consumers that
   * do not know about the multi-session model.
   */
  messages: CeoChatMessage[];
  /**
   * 2026-09-08 — ids of pinned ("置顶") sessions. Sessions themselves are
   * disk-truth (sidecar JSONL) but pinning is a FE-only preference, so
   * the id list round-trips through a tiny localStorage key
   * (`PIN_PERSIST_KEY`). Stale ids of deleted sessions self-heal: the
   * rail orders existing sessions only, and deleteSession prunes.
   */
  pinnedIds: string[];
  /**
   * 批注（2026-12-13 五次）—— 已归档的 CEO 会话 id。
   *
   * ⭐ 为什么是 id 列表而不是 `CeoChatSession.archived` 字段：会话本体是
   *   **磁盘真值**（每次启动按 sidecar 的 session_info 重建），挂在对象上的
   *   标记会随重建消失；只有「用户偏好」才留在 localStorage（与 `pinnedIds`
   *   同一套思路）。删会话时 `deleteSession` 会顺手剪掉悬空 id。
   */
  archivedIds: string[];
  /**
   * v1.0.27-pi plan 19 stage 4 — disk-truth metadata for the active
   * session (compaction / label / branch_summary / model_change /
   * thinking_level_change / execSteps). Not persisted to localStorage — the
   * sidecar JSONL is the source of truth, this is just a view cache.
   *
   * 2026-07-25 — bug 020: added execSteps + legacyExecSteps so reloaded
   * CEO chat can display persistent execution steps via ceoChat.meta
   * (useSessionMetaForBubble reads chatSession.sessions, not ceoChat).
   */
  meta?: CeoChatMeta;
  /**
   * v1.0.33 / plan 077 —— **按会话**的磁盘元数据。
   *
   * ⭐ 为什么要有它（根因 A 的另一半）：
   *   `meta` 原本是**单根槽**（只装 active session 的），于是：
   *     ① 重启后 restore 只把 active session 的 meta 派发进去
   *        ⇒ 切到别的会话时，拿到的是**上一个会话**的 meta；
   *     ② `hydrateCeoFromSidecar` 对「已有消息」的会话直接 early-return
   *        ⇒ 从磁盘恢复出来的会话**永远补不上** meta。
   *   ⇒ 现在每个会话各存各的，渲染层按 `activeSessionId` 取。
   */
  metaBySession?: Record<string, CeoChatMeta>;
}

/**
 * v1.0.33 / plan 077 —— 从 `CeoChatState` 里抽出具名类型
 * （原先是内联字面量，两处要用 ⇒ 抽出来避免漂移）。
 */
export interface CeoChatMeta {
  compactions: Array<{ id: string; summary: string; tokensBefore: number; at: string }>;
  labels: Array<{ id: string; targetId: string; label: string; at: string }>;
  branchSummaries: Array<{ id: string; fromId: string; summary: string; at: string }>;
  modelChanges: Array<{ id: string; provider: string; modelId: string; at: string }>;
  thinkingLevelChanges: Array<{ id: string; level: string; at: string }>;
  execSteps?: ExecStep[];
  legacyExecSteps?: ExecStep[];
}

// Exported so the data-management clear/reset flows (DataTab /
// ResetStateDialog) can wipe the persisted CEO chat state without
// duplicating the literal.
export const PERSIST_KEY = 'clawdao.ceoChat.sessions.v1';
// Plan 048 W6 — PERSIST_KEY is kept for backwards-compat reads (the
// Settings → Data "Restore archive" button writes the legacy shape
// back here), but the slice no longer reads from it on init. See
// `ceoChat.archive.ts` for the one-shot migration that empties it.

// 2026-09-08 — pinned CEO session ids. Sessions are disk-truth (restored
// from the sidecar on boot); only the pin preference lives here, so this
// payload is a handful of strings (<1 KB), not the old 26 MB monster.
export const PIN_PERSIST_KEY = 'clawdao.ceoChat.pinnedIds.v1';

function readPersistedPins(): string[] {
  try {
    const raw = localStorage.getItem(PIN_PERSIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    // no localStorage (node tests) / corrupt payload — degrade to none
    return [];
  }
}

/** Write the pinned-id list. Component calls this right after dispatch. */
export function persistCeoPinnedIds(ids: string[]): void {
  try {
    localStorage.setItem(PIN_PERSIST_KEY, JSON.stringify(ids));
  } catch {
    // quota / unavailable — pin degrades to session-scoped, non-fatal
  }
}

/**
 * 批注（2026-12-13 五次）—— 已归档 CEO 会话 id 的持久层。
 *
 * 与会话本体（磁盘真值）分离：本地只留几 KB 的 id 数组。读失败 / 无
 * localStorage（node 测试）时退化为「没有归档」，不抛。
 */
export const ARCHIVED_PERSIST_KEY = 'clawdao.ceoChat.archivedIds.v1';

function readPersistedArchivedIds(): string[] {
  try {
    const raw = localStorage.getItem(ARCHIVED_PERSIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    // no localStorage (node tests) / corrupt payload — degrade to none
    return [];
  }
}

/** Write the archived-id list. Component calls this right after dispatch. */
export function persistCeoArchivedIds(ids: string[]): void {
  try {
    localStorage.setItem(ARCHIVED_PERSIST_KEY, JSON.stringify(ids));
  } catch {
    // quota / unavailable — 归档退化为本次运行有效，非致命
  }
}

/**
 * 批注（2026-12-13 二次）—— 会话序号**写死到会话里**的持久层。
 *
 * localStorage 只存「会话 id → 序号」的小映射（会话本体仍是磁盘真值，
 * 与 pinnedIds 同一套思路）。键 = 会话 id（= 磁盘文件名 stem，跨重启稳定）
 * ⇒ 分配一次、终身不变，未来可以通过序号定位会话。
 */
export const ORDINAL_PERSIST_KEY = 'clawdao.ceoChat.ordinals.v1';

function readCeoOrdinals(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ORDINAL_PERSIST_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    // no localStorage (node tests) / corrupt payload — degrade to empty
    return {};
  }
}

/**
 * 分配「当前最大序号 + 1」并**立刻落盘**（键 = 会话 id）。
 * 只在 `createSession` 的 prepare 里调用 —— 每次 dispatch 恰好一次。
 */
export function allocateCeoSessionOrdinal(sessionId: string): number {
  const map = readCeoOrdinals();
  const used = Object.values(map);
  const next = (used.length > 0 ? Math.max(...used) : 0) + 1;
  map[sessionId] = next;
  try {
    localStorage.setItem(ORDINAL_PERSIST_KEY, JSON.stringify(map));
  } catch {
    // quota / unavailable — 序号退化为本次运行有效，非致命
  }
  return next;
}

/**
 * Build the initial state. Plan 048 W6 — CEO no longer hydrates from
 * localStorage; sessions are seeded fresh and messages live only in
 * memory. The unified chatSession slice (own debounced persistence)
 * holds the cross-reload truth.
 */
function buildInitialState(): CeoChatState {
  const seedId = genId();
  const seedNow = new Date().toISOString();
  return {
    sessions: [{
      id: seedId,
      title: `新会话 ${new Date().toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })}`,
      createdAt: seedNow,
      updatedAt: seedNow,
      messages: [],
    }],
    activeSessionId: seedId,
    messages: [],
    pinnedIds: readPersistedPins(),
    archivedIds: readPersistedArchivedIds(),
    meta: {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      execSteps: [],
      legacyExecSteps: [],
    },
  };
}

// Plan 048 W6 — `persistCeoChatState` removed. The store.subscribe
// caller in store/index.ts is also gone. CEO messages no longer
// touch localStorage on every dispatch (that was the 26MB root
// cause). PERSIST_KEY stays exported so `ceoChat.archive.ts` can
// still read/clear it as part of the one-shot migration.

let _nextId = 1;
const genId = () => `ceo-${Date.now()}-${_nextId++}`;
let _stepSeq = 1;
const genStepId = (prefix: string) => `${prefix}-${Date.now()}-${_stepSeq++}`;

/**
 * ponytail: v1.0.32 — locate a CEO message by id across ALL sessions,
 * not just the active one. Used by the update-shaped reducers
 * (`updateCeoMessage` / `setMessageStopped` / `pushToolCall` /
 * `pushToolResult`) so a late dispatch still lands on the right
 * message after the user has switched active session mid-turn.
 *
 * Returns the message in place (mutable reference, immer-friendly);
 * returns `undefined` if no session holds that id.
 *
 * We try `state.messages` FIRST even though it's logically the
 * active-session array — Redux Toolkit wraps every nested object
 * in an Immer draft proxy, and `state.messages` and
 * `state.sessions[i].messages` end up as SEPARATE proxies even
 * after `active.messages = state.messages`. Mutating through
 * one proxy path doesn't update the other. The reducer mutates
 * and the consumer reads via `state.messages` — both have to
 * go through the same proxy or the change is invisible. So the
 * happy path is "look in state.messages", the fallback is
 * "scan sessions".
 */
function findMessageAcrossSessions(
  state: CeoChatState,
  id: string,
): CeoChatMessage | undefined {
  const fastHit = state.messages.find((m) => m.id === id);
  if (fastHit) return fastHit;
  for (const s of state.sessions) {
    const hit = s.messages.find((m) => m.id === id);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * v1.0.32 — re-point the active session's `messages` at the (mutated)
 * root `state.messages` draft. `state.messages` and
 * `sessions[active].messages` alias the SAME base array (assigned by
 * the add* reducers), but Immer tracks changes per draft path:
 * mutating a message found through `state.messages` never marks the
 * `sessions[i].messages` property, so on finalize that session row
 * keeps the PRE-mutation array. The visible chat (root) shows the
 * update while the stored session row still holds the empty
 * placeholder; the next `setActiveSession` round-trip then restores
 * the stale row and the last reply "disappears" (2026-09-08 bug 1:
 * "切页回来最后一条回复没了" — see .ceo-probe repro). Re-assigning
 * through the session path marks the property, so both finalize to
 * the same mutated array. Idempotent on the fallback path (where the
 * mutation already went through `sessions[i].messages` — that path
 * re-aliases the active row back to the same root array, a no-op).
 */
function resyncActiveMessagesAlias(state: CeoChatState) {
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  if (active && active.messages !== state.messages) {
    active.messages = state.messages;
  }
}

const ceoChatSlice = createSlice({
  name: 'ceoChat',
  initialState: buildInitialState(),
  reducers: {
    addUserMessage: {
      reducer(state, action: PayloadAction<CeoChatMessage>) {
        // Deduplicate: skip if the last message has the same content and role within 1s
        const last = state.messages[state.messages.length - 1];
        if (
          last &&
          last.role === action.payload.role &&
          last.content === action.payload.content &&
          Date.now() - new Date(last.createdAt).getTime() < 1000
        ) {
          return;
        }
        state.messages.push(action.payload);
        // Keep the active session in sync.
        const active = state.sessions.find((s) => s.id === state.activeSessionId);
        if (active) {
          active.messages = state.messages;
          active.updatedAt = new Date().toISOString();
        }
      },
      // v1.0.31 — `source` is the optional IM-origin metadata so
      // CeoChat can render "来自：飞书" above the user bubble. The
      // local-typed path (CeoChat's text input) leaves it
      // undefined; the IM-router path passes it through from the
      // sidecar event. Third positional arg to keep the existing
      // (text, attachments) signature stable for every existing
      // call site (useCeoChat, ceoChatRouter, etc.).
      prepare(
        text: string,
        attachments?: CeoChatAttachment[],
        source?: CeoChatMessage['source'],
        // ⭐ v1.0.36 / plan 146 —— 「系统提示」标记（唤醒回流 ⇒ 渲染成细条）。
        //   与 `addUserMessageToSession` 的同名参数**同源**（都来自
        //   `parseWakeNotice()`）⇒ 两个入口的呈现口径永远一致。
        systemNotice?: WakeNoticeInfo,
      ) {
        return {
          payload: {
            id: genId(),
            role: 'user' as const,
            content: text,
            ...(systemNotice ? { systemNotice } : {}),
            attachments: attachments && attachments.length > 0 ? attachments : undefined,
            createdAt: new Date().toISOString(),
            source,
          },
        };
      },
    },
    addCeoMessage: {
      reducer(state, action: PayloadAction<CeoChatMessage>) {
        // Deduplicate: skip if the last message has the same content and role within 1s
        const last = state.messages[state.messages.length - 1];
        if (
          last &&
          last.role === action.payload.role &&
          last.content === action.payload.content &&
          Date.now() - new Date(last.createdAt).getTime() < 1000
        ) {
          return;
        }
        state.messages.push(action.payload);
        const active = state.sessions.find((s) => s.id === state.activeSessionId);
        if (active) {
          active.messages = state.messages;
          active.updatedAt = new Date().toISOString();
        }
      },
      // v1.0.31 — 5th positional `status` arg (default 'completed')
      // so the IM path can create a `'thinking'` placeholder
      // without breaking the 4-arg signature every existing
      // call site (useCeoChat, ceoChatRouter before this
      // change) uses. The reducer copies it verbatim onto the
      // message so the renderer's `isLivePlaceholder` check
      // (see stage/components/ceo-chat.tsx) can recognise a
      // placeholder that didn't originate from useCeoChat's
      // hook-local `pendingMessageId` ref.
      prepare(
        content: string,
        steps?: LegacyAgentStep[],
        messageId?: string,
        status: 'thinking' | 'completed' | 'failed' = 'completed',
      ) {
        return {
          payload: {
            id: messageId ?? genId(),
            role: 'ceo' as const,
            content,
            steps,
            createdAt: new Date().toISOString(),
            status,
          },
        };
      },
    },
    /**
     * ⭐⭐ v1.0.34 / plan 109 —— **按会话定向投递**一条 CEO 消息。
     *
     * ## 为什么不能只用 `addCeoMessage`
     *
     * `addCeoMessage` **没有会话参数** ⇒ 它永远写进「此刻用户正在看的那个会话」。
     * ⇒ 任何**异步**产出的通知（任务开始 / 任务完成 / 派工回报）都会因为
     * 「用户中途切了会话」而落到另一个会话（用户 2026-11-11 截图：
     * 「执行结果应该在本会话回复，但是显示在了另一个会话」）。
     *
     * ⇒ 这里给出一个**必须显式指定会话**的入口：
     * - 目标会话 **不存在** ⇒ **直接 no-op**（⛔ 绝不回落到 active ——
     *   回落正是这个 bug 的病）；
     * - 目标会话 **不是** active ⇒ 只动那个会话的 `messages`，
     *   `state.messages`（active 的消息数组）**原样不动**。
     *
     * ## 为什么不改 `addCeoMessage` 的签名
     *
     * 它有 20+ 调用点（IM / 语音 / 派工 / 插件…）⇒ 加一个可选的第 6 参会把
     * 「不传就落当前会话」这个**危险默认值**留给后来人 ⇒ 另起一个必填入口。
     */
    addCeoMessageToSession: {
      reducer(
        state,
        action: PayloadAction<{ sessionId: string; message: CeoChatMessage }>,
      ) {
        const { sessionId, message } = action.payload;
        const target = state.sessions.find((s) => s.id === sessionId);
        // ⛔ 目标会话不存在 ⇒ 什么都不做（**不**写进 active 会话）。
        if (!target) return;
        // 去重口径与 `addCeoMessage` 一致（最后一条同文同角色且在 1s 内 ⇒ 跳过）。
        const last = target.messages[target.messages.length - 1];
        if (
          last &&
          last.role === message.role &&
          last.content === message.content &&
          Date.now() - new Date(last.createdAt).getTime() < 1000
        ) {
          return;
        }
        target.messages.push(message);
        target.updatedAt = new Date().toISOString();
        // 只有目标就是 active 时，`state.messages` 才需要跟着换。
        if (state.activeSessionId === sessionId) {
          state.messages = target.messages;
        }
      },
      prepare(
        sessionId: string,
        content: string,
        steps?: LegacyAgentStep[],
        messageId?: string,
        status: 'thinking' | 'completed' | 'failed' = 'completed',
      ) {
        return {
          payload: {
            sessionId,
            message: {
              id: messageId ?? genId(),
              role: 'ceo' as const,
              content,
              steps,
              createdAt: new Date().toISOString(),
              status,
            } satisfies CeoChatMessage,
          },
        };
      },
    },
    /**
     * ⭐⭐ v1.0.36 / plan 145 —— **按会话定向投递**一条**用户**消息。
     *
     * ## 为什么需要它（不能直接用 `addUserMessage`）
     *
     * `addUserMessage` **没有会话参数** ⇒ 它永远写进「此刻用户正在看的那个会话」。
     *
     * ⭐ 派工回报的**后台唤醒**（plan 112）要在一个**用户没在看的会话**里
     * 起一轮 CEO 回合（真机 2026-11-23：「一定要手动点击那个 session 会话，
     * 才能看到派工返回唤醒的 CEO 开始执行」）⇒ 唤醒消息必须写进**它自己的会话**，
     * 否则会串到用户正在看的那个会话里（plan 109 已经踩过一次这个坑）。
     *
     * ## 语义（与 `addCeoMessageToSession` 同源）
     *
     * - 目标会话 **不存在** ⇒ **直接 no-op**（⛔ 绝不回落到 active）；
     * - 目标会话 **不是** active ⇒ 只动那个会话的 `messages`，
     *   `state.messages`（active 的消息数组）**原样不动**。
     *
     * @see addCeoMessageToSession —— CEO 消息的定向入口（plan 109）
     */
    addUserMessageToSession: {
      reducer(
        state,
        action: PayloadAction<{ sessionId: string; message: CeoChatMessage }>,
      ) {
        const { sessionId, message } = action.payload;
        const target = state.sessions.find((s) => s.id === sessionId);
        // ⛔ 目标会话不存在 ⇒ 什么都不做（**不**写进 active 会话）。
        if (!target) return;
        // 去重口径与 `addUserMessage` 一致（最后一条同文同角色且在 1s 内 ⇒ 跳过）。
        const last = target.messages[target.messages.length - 1];
        if (
          last &&
          last.role === message.role &&
          last.content === message.content &&
          Date.now() - new Date(last.createdAt).getTime() < 1000
        ) {
          return;
        }
        target.messages.push(message);
        target.updatedAt = new Date().toISOString();
        // 只有目标就是 active 时，`state.messages` 才需要跟着换。
        if (state.activeSessionId === sessionId) {
          state.messages = target.messages;
        }
      },
      prepare(
        sessionId: string,
        text: string,
        attachments?: CeoChatAttachment[],
        // ⭐ v1.0.36 / plan 146 —— 「系统提示」标记。
        //   带它 ⇒ 这条消息渲染成**居中的系统细条**，不再冒充「用户说的话」。
        systemNotice?: WakeNoticeInfo,
      ) {
        return {
          payload: {
            sessionId,
            message: {
              id: genId(),
              role: 'user' as const,
              content: text,
              attachments: attachments && attachments.length > 0 ? attachments : undefined,
              createdAt: new Date().toISOString(),
              ...(systemNotice ? { systemNotice } : {}),
            } satisfies CeoChatMessage,
          },
        };
      },
    },
    /**
     * Patch fields on an existing CEO message — typically the placeholder
     * created at the start of a turn. Lets `useCeoChat` stream steps into
     * a known id and then swap in the final `content` + `tasks` when the
     * agent returns.
     *
     * v1.0.31 — `status` is now part of the patch surface so the
     * IM path (`runCeoChatResponse`) can flip a placeholder from
     * `'thinking'` to `'completed' | 'failed'` in the same
     * dispatch that lands the final content. Adding a separate
     * `setCeoMessageStatus` action would be two round-trips
     * through Redux; folding it into this single patch keeps the
     * `updateCeoMessage → ChatBubble` re-render atomic.
     *
     * ponytail: v1.0.32 — the previous reducer only scanned
     * `state.messages` (i.e. the ACTIVE session's array). When
     * the user switched sessions mid-turn, `state.messages` was
     * replaced by `setActiveSession` and the in-flight
     * `pendingId` was no longer reachable — every subsequent
     * `updateCeoMessage` silently returned, leaving the
     * placeholder empty. Now we fall back to a linear scan of
     * `state.sessions[*].messages` so late updates land in the
     * right session even after a navigation. Same id can only
     * match one message (genId uses Date.now + counter), so the
     * fallback is unambiguous.
     */
    updateCeoMessage: (
      state,
      action: PayloadAction<{
        id: string;
        content?: string;
        steps?: LegacyAgentStep[];
        status?: 'thinking' | 'completed' | 'failed';
      }>
    ) => {
      const msg = findMessageAcrossSessions(state, action.payload.id);
      if (!msg) return;
      const { content, steps, status } = action.payload;
      if (content !== undefined) msg.content = content;
      if (steps !== undefined) msg.steps = steps;
      if (status !== undefined) msg.status = status;
      resyncActiveMessagesAlias(state);
    },
    /**
     * v1.0.33 / fix-44 —— **应用一条实时事件的效果**。
     *
     * ⭐ 为什么以前没有它：思考内容以前**只在重载时可见**
     *   （`hydrateFromSidecar` 从 JSONL 重建 `thinkingBlocks`），
     *   实时路径压根不写这个字段 ⇒ `ChatBubble` 的 `ThinkingFold`
     *   拿到的永远是空数组 ⇒ 「模型在思考」在界面上完全不可见。
     *   侧写**早就在发** `thinking` 帧（`pi-runtime.ts` 的
     *   `thinking_delta` → `{type:'thinking'}`）⇒ 断的是前端。
     *
     * ⚠️ 为什么是**一个** reducer 而不是三个（thinking / text / finish）：
     *   规则住在纯函数 `liveEventProjection` 里 ⇒ hook 与守卫跑同一份 ⇒
     *   「实时 = 重载」这件事才**可被断言**（守卫 G3）。
     */
    applyLiveEvent: (
      state,
      action: PayloadAction<{ id: string; effect: LiveEventEffect }>,
    ) => {
      const msg = findMessageAcrossSessions(state, action.payload.id);
      if (!msg) return;
      const next = applyLiveEffect(
        { content: msg.content, thinkingBlocks: msg.thinkingBlocks },
        action.payload.effect,
      );
      msg.content = next.content;
      msg.thinkingBlocks = next.thinkingBlocks;
      resyncActiveMessagesAlias(state);
    },
    /**
     * Append one step to a CEO message's `steps` array — used for live
     * execution progress (tool calls, thinking chunks). Concatenates by
     * default; if the new step has the same label as the in-flight tail
     * and the tail is `running`, we update in place instead of piling up
     * dozens of identical rows for repeated text chunks.
     */
    addMessageStep: (
      // ponytail: plan 20 stage 1 — `AgentStep` rendering was replaced by
      // <ChatBubble /> + 4 renderable units. The reducer is kept exported
      // so legacy callers (useCeoChat.ts, any in-flight subscriptions)
      // keep compiling, but the action body is a no-op. The slice field
      // itself (`steps: AgentStep[]` on CeoChatMessage) is preserved for
      // back-compat with persisted localStorage payloads; the new render
      // path never reads it.
      _state,
      _action: PayloadAction<{ messageId: string; step: LegacyAgentStep }>
    ) => {
      // no-op: see docblock above.
    },
    /**
     * v1.0.28-pi — append a live tool call to a CEO message's
     * `toolCalls`. <ChatBubble /> renders each as a ToolCard.
     *
     * v1.0.29 (plan 040) — payload now carries the wire-level
     * `toolCallId` from the agent-server SDK. `pushToolResult`
     * uses this as the PRIMARY pairing key (the slice's `id`
     * field is just a Redux key + slice-internal reference, not
     * a stable identifier — concurrent `executeToolCallsParallel`
     * calls of the same tool get distinct wire ids, so the
     * previous name-based heuristic cross-paired results).
     * `toolCallId` is OPTIONAL for back-compat with messages
     * persisted before v1.0.29.
     */
    pushToolCall: (
      state,
      action: PayloadAction<{
        id: string;
        name: string;
        args?: unknown;
        argsPreview?: string;
        toolCallId?: string;
      }>,
    ) => {
      const msg = findMessageAcrossSessions(state, action.payload.id);
      if (!msg) return;
      if (!msg.toolCalls) msg.toolCalls = [];
      msg.toolCalls.push({
        id: genStepId('tc'),
        toolCallId: action.payload.toolCallId,
        name: action.payload.name,
        args: action.payload.args,
        argsPreview: action.payload.argsPreview,
        startedAt: new Date().toISOString(),
        status: 'running',
      });
      resyncActiveMessagesAlias(state);
    },
    /**
     * v1.0.28-pi — record a tool result and flip its matching call to
     * done/error.
     *
     * v1.0.29 (plan 040) — pairing priority:
     *   1. wire-level `toolCallId` (PRIMARY) — pinpoints the exact call
     *      even when the same tool fires multiple times concurrently.
     *   2. name + reverse-running (legacy, pre-v1.0.29 back-compat for
     *      messages persisted with no wire id) — works for the single-
     *      tool-call-per-turn case the previous heuristic was designed
     *      for.
     *   3. reverse-running (last-resort) — covers the edge case where
     *      `tool_call` and `tool_result` arrive with neither name nor
     *      id (e.g. a sidecar bug or pre-release protocol).
     *
     * The matched call's `toolCallId` is then stored on
     * `ToolResultEntry.toolCallId` so `ChatBubble.stepsFromToolCalls`
     * can pair via the wire key (with the same fallback chain
     * for back-compat data).
     */
    pushToolResult: (
      state,
      action: PayloadAction<{
        id: string;
        name: string;
        content: unknown;
        isError?: boolean;
        toolCallId?: string;
      }>,
    ) => {
      const msg = findMessageAcrossSessions(state, action.payload.id);
      if (!msg) return;
      if (!msg.toolResults) msg.toolResults = [];
      const calls = msg.toolCalls ?? [];
      const wireId = action.payload.toolCallId;

      // plan 040 — pairing chain (PRIMARY → FALLBACK).
      // 1. wire-level toolCallId match against a running call.
      // 2. wire-level toolCallId match against ANY call (in case
      //    pushToolCall was missed — e.g. late SDK event after the
      //    place already settled to done).
      // 3. legacy: name + reverse-running (pre-v1.0.29 messages
      //    AND mid-migration messages where the call has no wire id).
      //
      // NB: pre-plan-040 also had a 4th clause
      // `[...calls].reverse().find((c) => c.status === 'running')`
      // that would settle ANY running call when nothing else
      // matched. plan 040 REMOVES that clause — settling a
      // random call when the result's wire id and name both
      // miss is exactly the cross-pair the wire-id key was
      // introduced to prevent. The result is still stored (with
      // the wire id for debugging) but no call is mis-settled.
      const call =
        (wireId && calls.find((c) => c.toolCallId === wireId && c.status === 'running'))
        ?? (wireId && calls.find((c) => c.toolCallId === wireId))
        ?? [...calls].reverse().find((c) => c.status === 'running' && c.name === action.payload.name);

      if (call) {
        call.status = action.payload.isError ? 'error' : 'done';
        call.finishedAt = new Date().toISOString();
      }

      // plan 040 — store the wire-level id (PRIMARY) so
      // `ChatBubble.stepsFromToolCalls` can pair via the same
      // key. Falls back to the slice's synthetic id when the
      // call wasn't found (orphan result) OR when no wire id is
      // available (pre-v1.0.29 back-compat).
      msg.toolResults.push({
        toolCallId: wireId ?? call?.id ?? genStepId('orphan'),
        content: action.payload.content,
        isError: action.payload.isError,
        finishedAt: new Date().toISOString(),
      });
      resyncActiveMessagesAlias(state);
    },
    /**
     * v1.0.27-pi plan 19 stage 2 — mark a placeholder CEO message as
     * stopped without overwriting its already-rendered Markdown body.
     * The old path PATCHed `content: '⏹ 已停止'` which clobbered any
     * streamed reply text. <ChatBubble /> reads `stoppedAt` and renders
     * <StopFootnote /> below the body, leaving the reply intact.
     *
     * ponytail: v1.0.32 — same `findMessageAcrossSessions` fix
     * as `updateCeoMessage` so a late `setMessageStopped`
     * (catch block in `useCeoChat._runSendCycle`) still lands
     * after the user has switched active session mid-turn.
     */
    setMessageStopped: (
      state,
      action: PayloadAction<{ id: string; stoppedAt?: string; note?: string | null }>
    ) => {
      const msg = findMessageAcrossSessions(state, action.payload.id);
      if (!msg) return;
      msg.stoppedAt = action.payload.stoppedAt ?? new Date().toISOString();
      // ⭐ fix-32 W4 —— `note` 的三态语义：
      // - `undefined`（不传）⇒ **不动**（保留已有说明）⇒ 其它路径
      //   （比如回合 catch 里的 setMessageStopped）不会把「正在停止…」抹掉；
      // - `null` ⇒ 清空（后台确认已停 ⇒ 回到默认的「在此处停止」）；
      // - 字符串 ⇒ 覆盖。
      if (action.payload.note !== undefined) {
        msg.stopNote = action.payload.note ?? undefined;
      }
      resyncActiveMessagesAlias(state);
    },
    clearMessages: (state) => {
      state.messages = [];
      const active = state.sessions.find((s) => s.id === state.activeSessionId);
      if (active) {
        active.messages = [];
        active.updatedAt = new Date().toISOString();
      }
    },
    // ── Session management (v2.16 — persistence + multi-session) ─────────
    /**
     * Create a new empty session and mark it active. If the caller does
     * not supply a title we default to "新会话" plus a date suffix.
     *
     * ⭐ 批注（2026-12-13 二次）—— 序号在**创建那一刻**写死：prepare 里
     *   生成 id + 分配序号（localStorage 落盘，键 = 会话 id），reducer 原样
     *   落进 session。放 prepare 而不是 reducer，是因为 StrictMode 会把
     *   reducer 跑两遍 —— 序号分配绝不能跑两次。
     */
    createSession: {
      reducer(
        state,
        action: PayloadAction<{ id?: string; title?: string; ordinal?: number } | undefined>
      ) {
        const now = new Date().toISOString();
        const id = action.payload?.id ?? genId();
        const title =
          action.payload?.title?.trim() ||
          `新会话 ${new Date().toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}`;
        const session: CeoChatSession = {
          id,
          title,
          createdAt: now,
          updatedAt: now,
          messages: [],
          // 批注（2026-12-13 二次）—— 新会话的序号写死（见 prepare）。
          ...(typeof action.payload?.ordinal === 'number'
            ? { ordinal: action.payload.ordinal }
            : {}),
          // v1.0.27 v7 — 默认值（"以员工为准"）
          chatParamsOverride: null,
          reasoningOn: false,
          thinkingLevel: 'off',
          modelOverride: null,
          goalId: null,
          allowBrowser: true,
          allowComputerUse: false,
          alwaysApprove: false,
        };
        state.sessions.unshift(session);
        state.activeSessionId = id;
        state.messages = [];
      },
      prepare(payload?: { id?: string; title?: string }) {
        const id = payload?.id ?? genId();
        return {
          payload: {
            ...payload,
            id,
            ordinal: allocateCeoSessionOrdinal(id),
          },
        };
      },
    },
    /**
     * Switch the active session. `messages` is reset to that session's
     * stored messages so the chat panel re-renders the right history.
     */
    setActiveSession: (state, action: PayloadAction<string>) => {
      const target = state.sessions.find((s) => s.id === action.payload);
      if (!target) return;
      state.activeSessionId = target.id;
      state.messages = target.messages;
    },
    /**
     * Delete a session by id. If the deleted session is the active one,
     * we fall back to the most recent remaining session (or null when
     * none remain).
     */
    deleteSession: (state, action: PayloadAction<string>) => {
      const idx = state.sessions.findIndex((s) => s.id === action.payload);
      if (idx === -1) return;
      state.sessions.splice(idx, 1);
      // 2026-09-08 — drop the pin along with the session so storage
      // never carries a dangling id.
      state.pinnedIds = state.pinnedIds.filter((id) => id !== action.payload);
      // 批注（2026-12-13 五次）—— 归档 id 同理：不留悬空项
      state.archivedIds = (state.archivedIds ?? []).filter((id) => id !== action.payload);
      if (state.activeSessionId === action.payload) {
        const next = state.sessions[0];
        state.activeSessionId = next ? next.id : null;
        state.messages = next ? next.messages : [];
      }
    },
    /**
     * 2026-09-08 — pin ("置顶") / unpin a session by id. Ordering happens
     * at the rail (pinned first, then the list's own newest-first order);
     * the reducer only maintains the id set.
     */
    toggleCeoPin: (state, action: PayloadAction<string>) => {
      const i = state.pinnedIds.indexOf(action.payload);
      if (i >= 0) state.pinnedIds.splice(i, 1);
      else state.pinnedIds.push(action.payload);
    },
    /**
     * 批注（2026-12-13 五次）—— 归档一条会话（「归档任务」⇒「归档会话」，
     * 从应用级菜单挪到会话级菜单）。
     *
     * 语义：会话**仍在磁盘上**（可恢复），只是从会话列的主分组
     * （置顶 / 应用 / 任务）里移出，落到列表末尾的「已归档」区。
     * reducer 只维护 id 集合，分区 / 排序在列表侧（与 `toggleCeoPin` 同一分工）。
     * 幂等：重复归档不产生重复项。
     */
    archiveCeoSession: (state, action: PayloadAction<string>) => {
      // 容错：手搓的 state（测试 fixture / 旧的持久化快照）可能没有这个字段
      const ids = state.archivedIds ?? (state.archivedIds = []);
      if (!ids.includes(action.payload)) ids.push(action.payload);
    },
    /** 反向操作：把会话从「已归档」放回主分组（幂等）。 */
    restoreCeoSession: (state, action: PayloadAction<string>) => {
      state.archivedIds = (state.archivedIds ?? []).filter((id) => id !== action.payload);
    },
    /**
     * Rename a session. We keep the user-supplied title verbatim and
     * also bump `updatedAt` so the renamed session floats to the top
     * of the list (matches the behaviour of most chat apps).
     *
     * ⭐ v1.0.33 / fix-36 —— 同时写 `customTitle`：
     *   展示名链路（`deriveCeoTitle`）只认 `customTitle` 才算「用户起的名」，
     *   否则用户改完名看到的仍是派生名（本次报障的现象）。
     */
    renameSession: (
      state,
      action: PayloadAction<{ id: string; title: string }>
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.id);
      if (!target) return;
      const next = action.payload.title.trim();
      if (next) {
        target.title = next;
        target.customTitle = next;
      }
      target.updatedAt = new Date().toISOString();
    },
    // ── v1.0.27 — Per-session state overrides (4 toggle + 「…」) ──
    setCeoChatParamsOverride: (
      state,
      action: PayloadAction<{ sessionId: string; override: Record<string, unknown> | null }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.chatParamsOverride = action.payload.override;
    },
    setCeoReasoningOn: (
      state,
      action: PayloadAction<{ sessionId: string; on: boolean }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.reasoningOn = action.payload.on;
    },
    // v1.0.27-pi follow-up — thinkingLevel 与 reasoningOn 联动。
    setCeoThinkingLevel: (
      state,
      action: PayloadAction<{ sessionId: string; level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) {
        target.thinkingLevel = action.payload.level;
        target.reasoningOn = action.payload.level !== 'off';
      }
    },
    setCeoModelOverride: (
      state,
      action: PayloadAction<{ sessionId: string; modelId: string | null }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.modelOverride = action.payload.modelId;
    },
    setCeoGoalId: (
      state,
      action: PayloadAction<{ sessionId: string; goalId: string | null }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.goalId = action.payload.goalId;
    },
    setCeoAllowBrowser: (
      state,
      action: PayloadAction<{ sessionId: string; allow: boolean }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.allowBrowser = action.payload.allow;
    },
    setCeoAllowComputerUse: (
      state,
      action: PayloadAction<{ sessionId: string; allow: boolean }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.allowComputerUse = action.payload.allow;
    },
    setCeoAlwaysApprove: (
      state,
      action: PayloadAction<{ sessionId: string; always: boolean }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) target.alwaysApprove = action.payload.always;
    },
    /**
     * 把当前选中的项目绑到 session 上（应用与会话 1 对 1）。
     * 会话开始执行或用户主动选择后由调用方 dispatch；一旦绑定，
     * 输入框下方的应用 chip 立刻进入锁定态（见 ceo-chat centerToolbar）。
     * 持久化由调用方在 dispatch 之后调 sidecar 的
     * `POST /api/sessions/:key/project`，reducer 保持纯。
     * v1.0.30+ 同时存 projectPath：path 是磁盘上的真身，localStorage
     * 项目列表被清空后仍能用；UUID 是 app handle，清缓存就废。
     */
    setCeoSessionProject: (
      state,
      action: PayloadAction<{ sessionId: string; projectId: string | null; projectPath?: string | null }>,
    ) => {
      const target = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (target) {
        target.projectId = action.payload.projectId;
        target.projectPath = action.payload.projectPath ?? target.projectPath ?? null;
      }
    },
    /**
     * v1.0.27-pi plan 19 stage 4 — store the disk-truth metadata
     * (compaction / label / branch_summary / model_change) for the
     * active session so the renderer can surface it as badges without
     * having to walk the JSONL on every render.
     */
    setSessionMeta: (
      state,
      action: PayloadAction<NonNullable<CeoChatState['meta']>>
    ) => {
      state.meta = action.payload;
    },
    /**
     * v1.0.33 / plan 077 —— 按会话写磁盘元数据。
     * 根槽 `meta` 仍然保留（= active session 的镜像，向后兼容）。
     */
    setSessionMetaForSession: (
      state,
      action: PayloadAction<{ sessionId: string; meta: NonNullable<CeoChatState['meta']> }>
    ) => {
      const { sessionId, meta } = action.payload;
      state.metaBySession ??= {};
      state.metaBySession[sessionId] = meta;
    },
    /**
     * v1.0.32 — merge disk-hydrated rows into a session. Hydrated rows
     * carry the SDK's JSONL entry ids; rows created in this process
     * carry FE ids (`ceo-pending-…` / `ceo-<ts>-<n>`), so the two sets
     * never collide and a re-hydration can't duplicate history. Insert
     * is chronological (createdAt), then re-sync the root `messages`
     * mirror when the target is the active session.
     */
    mergeHydratedMessages: (
      state,
      action: PayloadAction<{ sessionId: string; messages: CeoChatMessage[] }>,
    ) => {
      const session = state.sessions.find((s) => s.id === action.payload.sessionId);
      if (!session) return;
      const fresh = action.payload.messages.filter(
        (m) => !session.messages.some((existing) => existing.id === m.id),
      );
      if (fresh.length === 0) return;
      const merged = [...session.messages, ...fresh].sort((a, b) =>
        a.createdAt.localeCompare(b.createdAt),
      );
      session.messages = merged;
      if (state.activeSessionId === session.id) state.messages = merged;
    },
    /**
     * v1.0.32 — rebuild the CEO session list from disk truth
     * (`sessions/ceo/<id>.jsonl`, listed by the sidecar's `/api/sessions`).
     * Plan 048 W6 removed the localStorage cross-reload record; without
     * this the boss page forgot every session after a reload. Rows that
     * already exist in memory are left alone (a running conversation in
     * this process wins). When the boot seed session is still empty we
     * point the chat at the newest restored history.
     */
    restoreDiskSessions: (state, action: PayloadAction<CeoChatSession[]>) => {
      const incoming = action.payload.filter(
        (r) => !state.sessions.some((s) => s.id === r.id),
      );
      if (incoming.length === 0) return;
      state.sessions = [...state.sessions, ...incoming].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
      const active = state.sessions.find((s) => s.id === state.activeSessionId);
      // Boot seed / freshly created sessions are empty and file-less —
      // show the newest restored history instead of a blank chat. A
      // session the user already typed into keeps the focus.
      if (active && active.messages.length === 0 && active.id !== incoming[0].id) {
        state.activeSessionId = incoming[0].id;
        state.messages = incoming[0].messages;
      }
    },
    // v1.0.30+ — appendMessageArtifact 已删除（msg.artifacts 字段一并移除）：
    //   bus-event 上行 messageId 几乎从不带，appendMessageArtifact 实际是 no-op；
    //   产物展示已统一由 SessionArtifactPill 从 toolCalls 派生 + artifact.slice 兜底。
  },
});

export const {
  addUserMessage,
  addCeoMessage,
  // ⭐ v1.0.34 / plan 109 —— 按会话定向投递（异步任务 / 派工回报的落点）
  addCeoMessageToSession,
  // ⭐ v1.0.36 / plan 145 —— 按会话定向投递**用户**消息（后台唤醒的落点）
  addUserMessageToSession,
  updateCeoMessage,
  addMessageStep,
  pushToolCall,
  pushToolResult,
  // v1.0.33 / fix-44 —— 实时事件落地（让实时视图与重载视图同构）
  applyLiveEvent,
  setMessageStopped,
  clearMessages,
  createSession,
  setActiveSession,
  deleteSession,
  renameSession,
  toggleCeoPin,
  // 批注（2026-12-13 五次）—— 会话级归档（可恢复），替代应用级「归档任务」
  archiveCeoSession,
  restoreCeoSession,
  setSessionMeta,
  setSessionMetaForSession,
  setCeoChatParamsOverride,
  setCeoReasoningOn,
  setCeoThinkingLevel,
  setCeoModelOverride,
  setCeoGoalId,
  setCeoAllowBrowser,
  setCeoAllowComputerUse,
  setCeoAlwaysApprove,
  setCeoSessionProject,
  mergeHydratedMessages,
  restoreDiskSessions,
} = ceoChatSlice.actions;

// ── v1.0.26-pi — plan 18 stage 4: hydrate CEO chat from disk truth ─────
//
// The Pi SDK persists every CEO turn to `clawdao:employee:ceo.jsonl` via
// SessionManager, so the sidecar is the canonical source of truth. localStorage
// becomes a write-through cache only — useful for offline snapshots but never
// authoritative on app start.
//
// v1.0.27-pi — plan 19 stage 4: delegated to `hydrateSession()` which
// buckets every entry type (compaction / label / branch_summary /
// model_change / thinking_level_change). The previous implementation
// silently dropped everything that wasn't `type === 'message'`.

/** BE key prefix for per-session CEO files (`sessions/ceo/<id>.jsonl`).
 *  Must stay in lock-step with pi-runtime.ts:employeeIdToSessionKey.
 *  v1.0.30 — FE ids are `ceo-<ts>-<n>` and the disk file is
 *  `sessions/ceo/ceo-<ts>-<n>.jsonl`, so the canonical key is the
 *  DOUBLE prefix `clawdao:ceo:ceo-<ts>-<n>`. Use
 *  `toCeoSessionKey(active.id)`, which is idempotent and keeps the
 *  `ceo-` prefix (services/pi/ceoSessionKey). */
// ⭐ v1.0.32 / plan 070 W3 —— 常量收拢到 sessionIdentity（前端唯一来源）。
const CEO_KEY_PREFIX = LEGACY_CEO_PREFIX;

/**
 * Map hydrated `ChatMessage` rows → the slice's `CeoChatMessage` shape.
 *
 * v1.0.27 v7.9 — 修执行步骤丢失 bug：之前 hydrate 映射只取 text，没带
 * toolCalls/toolResults/thinkingBlocks/attachments → 切回 CEO 会话时
 * ChatBubble 的 stepsFromToolCalls 拿到空数组 → effectiveSteps=0 →
 * ExecBlocksPanel 不渲染（「执行步骤 (N) · 已处理 Xs」折叠面板消失）。
 * 用户原话：「执行历史被你改没了」/「我花费很多时间开发的带有时间线的
 * 执行历史功能，必须保留」。补齐 4 个字段映射。
 *
 * v1.0.32 — rows keep the SDK JSONL entry id (`ChatMessage.id`), NOT a
 * fresh genId, so ChatBubble's per-message execSteps filter
 * (`meta.execSteps[].messageId === msg.id`) matches after a restore:
 * both sides of the filter use the JSONL id.
 */
/**
 * ⭐ v1.0.36 / plan 146 —— **导出**（纯函数，守卫要用）：
 *   重载后的「唤醒消息 ⇒ 系统细条标记」这条判据必须**可被单测**。
 */
export function toCeoChatMessages(rows: ChatMessage[]): CeoChatMessage[] {
  return rows.map((m) => {
    // ⭐ v1.0.36 / plan 146 —— 重载后重建消息时，唤醒消息要**认出自己**
    //   （否则刷新一次 ⇒ 系统细条又变回右对齐的「用户气泡」）。
    const systemNotice = parseWakeNotice(m.text);
    return {
      id: m.id,
      role: m.role === 'user' ? 'user' : 'ceo',
      content: m.text,
      createdAt: m.createdAt,
      stoppedAt: m.stoppedAt,
      status: 'completed',
      ...(systemNotice ? { systemNotice } : {}),
      ...(m.thinkingBlocks?.length ? { thinkingBlocks: m.thinkingBlocks } : {}),
      ...(m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}),
      ...(m.toolResults?.length ? { toolResults: m.toolResults } : {}),
      ...(m.attachments?.length ? { attachments: m.attachments } : {}),
    };
  });
}

export const hydrateCeoFromSidecar = createAsyncThunk<
  void,
  void,
  { state: { ceoChat: CeoChatState } }
>('ceoChat/hydrateFromSidecar', async (_, { dispatch, getState }) => {
  const state = getState().ceoChat;
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  if (!active) return;
  // ponytail: in-memory rows (FE ids) never share ids with JSONL rows
  // (SDK ids) — merging the disk copy of a live session would double its
  // history. Hydration only fills sessions that are still EMPTY (restore
  // rows and the boot seed); live sessions already own their truth.
  if (active.messages.length > 0) return;
  try {
    const { hydrateSession } = await import('../../services/chat/hydrateFromSidecar');
    // v1.0.32 fix — the previous call passed the bare FE session id
    // (`ceo-<ts>-<n>`); the sidecar resolves session keys as
    // `clawdao:ceo:<id>` → `sessions/ceo/<id>.jsonl`, so hydration
    // always missed the file and meta.execSteps stayed empty (the
    // reloaded chat never showed its execution history).
    // v1.0.30 — the FE id `ceo-<ts>-<n>` IS the filename stem, so the
    // canonical key is `clawdao:ceo:ceo-<id>`; toCeoSessionKey() is
    // idempotent and keeps the `ceo-` prefix.
    const result = await hydrateSession(toCeoSessionKey(active.id));
    if (!result) return;
    // meta is a single root slot bound to the ACTIVE session — the user
    // may have switched sessions while the HTTP round-trip was in flight.
    if (getState().ceoChat.activeSessionId !== active.id) return;
    const messages = toCeoChatMessages(result.messages);
    // ponytail: meta is held on the slice root (future hook into a side
    // panel) — write via the dedicated reducer so the dispatch path
    // remains immutable.
    dispatch(setSessionMeta(result.meta));
    // v1.0.33 / plan 077 —— 同时按会话存一份：根槽只有「当前 active 会话」
    // 的 meta，切会话时拿到的就会是别的会话的（根因 A 的另一半）。
    dispatch(setSessionMetaForSession({ sessionId: active.id, meta: result.meta }));
    // v1.0.32 — the hydrated rows were returned from the thunk but NEVER
    // dispatched (no extraReducers consumer), so a successful hydration
    // updated only the meta badge row, never the chat history. Merge now.
    if (messages.length > 0) {
      dispatch(mergeHydratedMessages({ sessionId: active.id, messages }));
    }
  } catch (err) {
    console.warn('[ceoChat] hydrateFromSidecar failed, using localStorage:', err);
  }
});

// ── v1.0.32 — restore CEO sessions from disk on app boot ──────────────
//
// Plan 048 W6 removed ceoChat's localStorage persistence (the 26MB root
// cause); the sidecar JSONL under `sessions/ceo/` is the only durable
// record of CEO history. On boot the slice seeds ONE empty session —
// every earlier conversation was invisible until this restore re-creates
// the session list from `/api/sessions` and hydrates each file.

/** Module-level once-guard: restore runs at most once per app process.
 *  Set on SUCCESS only — a failed list (sidecar still warming up) leaves
 *  it false so the next Boss-page mount retries. */
let _restoreRan = false;

/**
 * ⭐⭐ v1.0.36 / plan 139 —— **原子**的「已经在跑」标记。
 *
 * ## 为什么必须拆成两个标记
 *
 * 旧实现只有 `_restoreRan`，而它是在 **`await listSessions()` 之后**才置位的
 * ⇒ **并发派发全部穿过这道闸**（守卫检查与置位之间隔着一次 await ⇒ 不是原子的）
 * ⇒ 启动期 Boss 页反复挂载 ⇒ 每个 CEO 会话被**全量水合 4~6 遍**。
 *
 * ⭐ 实测（2026-11-21 桌面 dev 形态）：274 个 CEO 会话 × **6 遍**
 * ＝ 1644 次 `GET /api/sessions/:key/entries`；会话正文共 390 MB
 * ⇒ **一次启动 ≈ 2.3 GB**（这才是「10 小时 ~6 GB」的来源，plan 135 §7 的
 * 「SSE 流量」判断已被实测证伪 ⇒ 见 plan 139 §1）。
 *
 * ## 现在
 * · `_restoreOnce` —— 「在飞只允许一个」的闸（**同步**拿执行权，在任何 `await`
 *   之前）⇒ 并发派发只有一个能跑；
 * · `_restoreRan` —— 成功后才置位（保留「失败可重试」语义）。
 * 失败路径 `release()` 掉执行权 ⇒ 下一次 Boss 页挂载仍会重试。
 *
 * ⭐ 闸的实现放在 `services/async/inFlightOnce.ts`（**唯一实现位置**）⇒ 两个
 *   调用点共用一份，且它能被**纯单测**覆盖（不依赖任何 mock）。
 */
const _restoreOnce = createInFlightOnce();

export const restoreCeoChatFromDisk = createAsyncThunk<
  void,
  void,
  { state: { ceoChat: CeoChatState } }
>('ceoChat/restoreFromDisk', async (_, { dispatch, getState }) => {
  if (_restoreRan) return;
  // ⭐ 同步拿执行权 —— 必须在第一个 `await` 之前（否则并发派发会一起穿过）。
  if (!_restoreOnce.tryAcquire()) return;
  try {
    // ⭐ v1.0.36 / plan 140 —— 只需列表（正文由激活时的 `hydrateCeoFromSidecar` 拉）
    const { listSessions } = await import('../../services/http/gatewayService');
    const { sessions } = await listSessions();
    _restoreRan = true;
    const ceoRows = sessions
      .filter((s) => s.key.startsWith(CEO_KEY_PREFIX))
      .sort((a, b) => b.modified.localeCompare(a.modified));
    if (ceoRows.length === 0) return;

    const restored: CeoChatSession[] = [];
    for (const row of ceoRows) {
      const id = row.key.slice(CEO_KEY_PREFIX.length);
      if (!id) continue;
      // ⭐⭐ v1.0.36 / plan 140 —— **不拉正文**。
      //
      // 旧实现靠「水合完看 `messages.length`」来判断「这个会话有没有内容」
      // ⇒ 为了一个布尔值把 **275 个 CEO 会话的全文**都拉了一遍
      // ⇒ 实测一次启动 275 次请求 / 数百 MiB（plan 139 §4.4 的「CEO ×2」里的一份）。
      //
      // ⭐ 现在用**元数据**判断：`/api/sessions` 的行自带 `messageCount`
      //   （= 磁盘上 `type === 'message'` 的条目数）⇒ **不用碰正文**。
      //
      // ⚠️ 正文等**激活时**由既有的 `hydrateCeoFromSidecar` 拉
      //   （`ceo-chat.tsx` 监听 `activeSessionId`）⇒ 不新增第二条水合路径（§10）。
      if ((row.messageCount ?? 0) <= 0) continue;
      // 应用 ↔ 会话 1 对 1 的绑定由 sidecar 在列表行里带回
      // （`sessions/ceo/session-projects.json`，与 .jsonl 同目录的独立
      // 绑定表 —— 为什么不写进 .jsonl 见 pi-runtime.setSessionProject）。
      // v1.0.30+ 同时带回 projectPath：path 是磁盘上的真身，localStorage
      // 项目列表被清空后仍能用；UUID 是 app handle，清缓存就废。
      const boundProjectId = row.projectId ?? null;
      const boundProjectPath = row.projectPath ?? null;
      // UI 改版反馈②（旧会话标题全部显示「新会话」）—— 根因：plan 140
      // 为省流量只拉列表不拉正文（messages: []），而展示名 deriveCeoTitle
      // 只能从 messages 派生 ⇒ 全部回退到占位「新会话」。服务端 /api/sessions
      // 的行**已带 firstMessage**（首条 user 消息），这里像员工侧 sessionSlice
      // 一样拿它派生标题 —— 仍是列表元数据，不新增二次水合请求。
      // 清洗掉注入块（project context / 技能详解 / 附件 prompt 文本）再截断，
      // 与 deriveCeoTitle 的 userMessageTitle 口径一致。
      const derivedTitle = cleanAndTruncate(stripAllInjectedBlocks(row.firstMessage || ''));
      restored.push({
        id,
        title: row.name ?? derivedTitle,
        // ⭐ v1.0.33 / fix-36 —— `row.name` 来自 SDK 的 `session_info` 条目，
        //   而那个条目**只有用户显式改名才会写** ⇒ 等价于「用户起的名」，
        //   必须回填进 `customTitle`，否则重启后展示名又退回派生名。
        ...(row.name ? { customTitle: row.name } : {}),
        createdAt: row.created,
        updatedAt: row.modified,
        ...(boundProjectId ? { projectId: boundProjectId } : {}),
        ...(boundProjectPath ? { projectPath: boundProjectPath } : {}),
        // ⭐ v1.0.36 / plan 140 —— 正文**按需水合** ⇒ 恢复出来的行是空的；
        //   激活时由 `hydrateCeoFromSidecar` 补（messages + meta 一起回来）。
        messages: [],
        // ⭐ v1.0.36 / plan 140 —— 列表的「N 条消息」改读**元数据**（磁盘事实）
        //   ⇒ 正文没拉也能显示真实条数（否则全列表显示「0 条消息」）。
        messageCount: row.messageCount,
      });
    }
    if (restored.length === 0) return;

    dispatch(restoreDiskSessions(restored));
    // ⭐ v1.0.36 / plan 140 —— 这里**不再**写 meta：
    //   meta 来自正文 ⇒ 列表期没有正文 ⇒ 没有 meta 可写；
    //   active 会话的 meta 由 `hydrateCeoFromSidecar` 在激活时补齐。
  } catch (err) {
    // ⭐ v1.0.36 / plan 139 —— 失败 ⇒ 释放执行权 ⇒ 下次挂载仍会重试。
    _restoreOnce.release();
    console.warn('[ceoChat] restoreFromDisk failed (retried on next Boss mount):', err);
  }
});

// Selectors
export const selectCeoChatMessages = (state: RootState) =>
  state.ceoChat.messages;

/**
 * v1.0.33 / plan 077 —— 取**指定会话**的磁盘元数据。
 *
 * ⭐ 抽成纯函数（而不是把逻辑写在组件里）有两个理由：
 *   ① **可测**：守卫能对「切会话拿到别的会话的步骤」这条做**行为级**断言
 *      —— 静态扫源码只能证明「文件里出现过某个字符串」，那种守卫换个写法
 *      就绕过去了（实测：把组件里的选择表达式改掉，字符串守卫仍然绿）。
 *   ② **不漂移**：组件与守卫共用同一份口径。
 *
 * 规则：`metaBySession[sessionId]` 优先（按会话隔离），
 * 根槽 `meta` 只作兜底（老 session / 还没恢复出来的会话）。
 */
export const selectCeoSessionMeta = (
  state: { ceoChat: CeoChatState },
  sessionId: string | null | undefined,
): CeoChatMeta | undefined => {
  if (!sessionId) return undefined;
  return state.ceoChat.metaBySession?.[sessionId] ?? state.ceoChat.meta;
};

export const selectCeoChatSessions = (state: RootState) =>
  state.ceoChat.sessions;

/** 2026-09-08 — pinned CEO session ids (置顶), in pin order. */
export const selectCeoChatPinnedIds = (state: RootState) =>
  state.ceoChat.pinnedIds;

/** 批注（2026-12-13 五次）—— archived CEO session ids（已归档，可恢复）。 */
export const selectCeoChatArchivedIds = (state: RootState) =>
  state.ceoChat.archivedIds ?? [];

export const selectActiveCeoSessionId = (state: RootState) =>
  state.ceoChat.activeSessionId;

export const selectActiveCeoSession = (state: RootState) => {
  const id = state.ceoChat.activeSessionId;
  if (!id) return null;
  return state.ceoChat.sessions.find((s: CeoChatSession) => s.id === id) ?? null;
};


// ── Project-aware Selectors (v1.0.23+ 项目 Tab 重构) ─────

/**
 * 获取指定项目下的 CEO 对话列表
 */
export const selectCeoChatSessionsByProjectId =
  (projectId: string) =>
  (state: RootState): CeoChatSession[] =>
    state.ceoChat.sessions.filter((s: CeoChatSession) => s.projectId === projectId);

/**
 * 获取未归类（无 projectId）的 CEO 对话
 */
export const selectUnassignedCeoChatSessions = (state: RootState): CeoChatSession[] =>
  state.ceoChat.sessions.filter((s: CeoChatSession) => !s.projectId);

export default ceoChatSlice.reducer;
