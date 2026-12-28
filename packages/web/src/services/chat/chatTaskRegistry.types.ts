/**
 * services/chat/chatTaskRegistry.types.ts — v1.0.34 / plan 105
 *
 * ⭐ **为什么拆出来**：plan 105 给注册表加了「同会话并发多轮」的 API
 * （`beginTurn` / `endTurn` / `hasLiveTurnWithFingerprint`）⇒
 * `chatTaskRegistry.ts` 撞上仓库的 **800 行硬门槛**
 * （`packages/web/scripts/check-file-length.mjs`）。
 *
 * ⇒ 按本仓既有做法（CEO 会话创建拆到 `agent-server-ceo`）：
 *   **类型单独成文件**，主文件只留**行为**。
 *   ⇒ 这里只放**纯类型 + 一个纯函数**，零运行时依赖。
 *
 * ⚠️ **公共 API 不变**：`chatTaskRegistry.ts` 会把这里的类型**原样 re-export**
 *   ⇒ 既有调用点（`import type { TaskEntry } from './chatTaskRegistry'`）**一字不用改**。
 */

export type ModuleKey = string;

/**
 * ⭐⭐⭐ v1.0.34 / plan 120 —— **CEO 轮次的 moduleKey 口径**。
 *
 * 以前 `'ceo'` 这个字面量散落在 6 个调用点（`useCeoChat` 5 处 +
 * `right-panel` 1 处）⇒ 「占位键」这个口径没有单一来源 ⇒ 迟早漂移
 * （fix-38 的教训：同一份真相源被漏掉一处）。
 *
 * ⇒ 现在它是**一个常量**，谁要碰 CEO 占位都必须从这里取。
 */
export const CEO_MODULE_KEY = 'ceo';

/**
 * Lightweight per-placeholder record. We don't store text here —
 * the message text lives in the appropriate slice (`session` /
 * `ceoChat` / `chatSession`); this just tells the UI "is this
 * placeholder live, cancelled, or finished".
 */
export interface TaskPlaceholder {
  msgId: string;
  status: 'thinking' | 'completed' | 'failed' | 'cancelled';
  /**
   * Set to true once the user clicks 停止. Late events for the
   * cancelled placeholder are silently dropped at the dispatch
   * boundary (mirrors the old `cancelledPlaceholdersRef` behaviour).
   * This flag survives across view switches because the registry
   * outlives the component.
   */
  cancelled: boolean;
  /** ISO timestamp when the placeholder was first registered. */
  startedAt: string;
  /**
   * ⭐ v1.0.34 / plan 105 —— 这一轮的内容指纹。
   *
   * 用途：**同一会话里同内容重发**的判据（`hasLiveTurnWithFingerprint`）。
   * 真机 2026-11-10：用户点一次发送 ⇒ 9ms 内派发 7 条**逐字相同**的回合。
   * ⇒ 光靠 UI（箭头变 STOP）挡不住「用户就是想再发一遍」与重入的组合，
   * 判据必须落在**回合**这一层。
   */
  fingerprint?: string;
}

/**
 * ⭐ v1.0.33 / fix-32 W4 —— aborter 的返回值。
 *
 * `session.abort()` 会回 `{ cancelled?: boolean | null }`（后台到底停没停）。
 * `null` = **不知道**（请求失败）⇒ 界面不许把它说成「已停」。
 */
export type AborterOutcome = { cancelled?: boolean | null } | void;

/**
 * ⭐ v1.0.34 / plan 105 —— 把 aborter 的返回值**归一化成三态**
 * （前端只认 `true` / `false` / `null`=不知道）。
 *
 * - `{cancelled:true|false}` ⇒ 透传；
 * - `undefined` / void / 其它形状 ⇒ **不知道** ⇒ `null`。
 */
export function normalizeOutcome(r: AborterOutcome): AborterOutcome {
  const c = (r as { cancelled?: boolean | null } | undefined)?.cancelled;
  if (c === true) return { cancelled: true };
  if (c === false) return { cancelled: false };
  return { cancelled: null };
}

/**
 * ⭐ v1.0.33 / fix-32 W4 —— 停止脚注的三种文案（**不谎报**的三个状态）。
 *
 * - `STOP_NOTE_STOPPING` —— 请求已发出，等 sidecar 回话；
 * - `STOP_NOTE_NOT_RUNNING` —— 后台说**本来就没有**在跑的 prompt；
 * - `STOP_NOTE_UNCONFIRMED` —— **读不到**后端回话 ⇒ 不许说成「已停」。
 */
export const STOP_NOTE_STOPPING = '正在停止…';
export const STOP_NOTE_NOT_RUNNING = '后台没有运行中的任务（回合已结束）';
export const STOP_NOTE_UNCONFIRMED = '⚠️ 停止请求未送达（后台可能仍在运行）';

export interface TaskEntry {
  sessionId: string;
  /** The "stop" handle. Calls `employeeSession.abort()` (or sets the
   *  streamChat fallback's `fallbackAborted = true`) — whichever
   *  path started the task.
   *
   *  ⭐ fix-32 W4：可以是 async，且**返回值会被 `abort()` 透传出去**
   *  （界面要如实告诉用户「后台停没停」）。
   *
   *  ⭐⭐ v1.0.34 / plan 105：**同会话可以并发多轮** ⇒ 这个句柄现在是
   *  `aborters` 集合的**组合体**（点一次「停止」要停掉该会话**所有**在跑的轮）。 */
  aborter: () => AborterOutcome | Promise<AborterOutcome>;
  /**
   * ⭐ v1.0.34 / plan 105 —— 每轮一个中止句柄（键 = 该轮的 moduleKey）。
   *
   * 为什么从「一个」变成「一个集合」：
   * 旧 `register()` 的语义是「**覆盖**」—— 新一轮进来时直接调用上一轮的
   * aborter（= 把上一轮**杀掉**）并替换整个 placeholders map。
   * ⇒ 真机 2026-11-10：连发 3 条 ⇒ 第 2 条把第 1 条**中途杀掉**，
   *   且第 1 条的占位被顶掉 ⇒ 那个气泡**永远停在「正在思考」**。
   */
  aborters: Map<ModuleKey, () => AborterOutcome | Promise<AborterOutcome>>;
  placeholders: Map<ModuleKey, TaskPlaceholder>;
  isProcessing: boolean;
  /** Wall-clock start; surfaced for the "⏱ 12s" indicator. */
  startedAt: number;
  /** UI listeners — React hooks call this to re-render when the
   *  task's `isProcessing` / `placeholders` change. */
  subscribers: Set<() => void>;
  /**
   * ponytail: when the entry is `finish()`-ed (or naturally
   * drops out of the running set), we still want global
   * subscribers to know. Set by `finish` / overwritten by
   * `register`. Lets `subscribeAll` listeners distinguish
   * "session id left the running set" from "no event at all".
   */
  alive: boolean;
  /** plan 065 Δ237 决定 ⑥ —— 见 `RegisterTaskInput.viaEntryId`。 */
  viaEntryId?: string;
}

export interface RegisterTaskInput {
  sessionId: string;
  aborter: () => void;
  /** Optional first placeholder. Most callers register the
   *  assistant's `employeeSession` or CEO placeholder here. */
  placeholder?: {
    moduleKey: ModuleKey;
    msgId: string;
  };
  /**
   * plan 065 Δ237 决定 ⑥ —— 本次任务**实际使用的 LLM entry id**。
   *
   * ⭐ 登记在**发送时**（这里是唯一知道 entry 的时点），
   * 由 `stopChat` 在用户点「停止」时读走，写进消息的
   * `stoppedViaEntryId`。原因见 `ChatMessage.stoppedViaEntryId`：
   * 全局开关是 `model.activeModelIds.llm`，那是**全局**真值，
   * 多员工 / 按会话绑定下会与本次实际路由不符 ⇒ 会对没花钱的那次谎报收费。
   */
  viaEntryId?: string;
}

/**
 * The registry. Process-wide singleton — survives every React
 * mount/unmount. Tests construct their own `new ChatTaskRegistry()`
 * to avoid cross-test pollution; the production code imports
 * `chatTaskRegistry` below.
 */
