/**
 * askQuestion.slice.ts — Plan 047 W9
 *
 * Stack-based Redux state for `ask_user_question` Modals. At most 3
 * questions can be queued (Plan 047 §2.3.3 / §7 D-5); beyond that the
 * bridge silently drops new ones (defense-in-depth — the sidecar
 * already 60s timeouts so the queue should never actually fill).
 *
 * The Modal UI (W10) reads `selectActiveQuestion(state)` and renders
 * that one; queued ones stay invisible until the active is resolved.
 * On resolve/cancel/timeout the bridge dispatches `popQuestion` and the
 * next one (if any) becomes active via `selectActiveQuestion`.
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
// ⭐ v1.0.37 / plan 147 —— 会话身份的唯一解析入口（员工 id / 会话归一）。
import { employeeSessionRefOf, sessionKeyIdOf } from '../../services/session/sessionIdentity';

export interface AskUserQuestionOption {
  label: string;
  description?: string;
  preview?: string;
  /** v1.0.33 — the option adopted if the countdown runs out. Badged in
   *  the UI so the user can see what their silence would pick. */
  recommended?: boolean;
}

/**
 * ⭐⭐ v1.0.37 / plan 147 —— **全局待答问题**（sidecar `GET /api/ask-user-question/pending`）。
 *
 * ## 为什么需要它
 *
 * 弹窗事件只走**提问所在会话**的 SSE ⇒ 用户不在那个会话就收不到
 * ⇒ 前端**不知道**有个问题等着回答（真机 2026-11-24：员工明说
 * 「弹窗没送到你那边」，只好把选项手写进正文）。
 *
 * ⇒ sidecar 把待答问题变成一份**可拉取的清单** ⇒ 前端据此
 *   ① 把它并进已有的弹窗队列（**弹窗 UI 零新增**）；
 *   ② 在员工 Tab / 应用分组 / 会话标题上**逐级**显示「有问题需要回答」。
 *
 * ⭐ 这是**同一份真值**（coding-standards §10）：清单来自 sidecar，
 *   队列是它的**子集**（受 `maxQueueSize` 限制的那几条会弹窗）——
 *   前端**不再**另起一套 store 复制问题列表。
 */
export interface PendingQuestion {
  callId: string;
  /** 提问所在的**员工任务会话** key（`clawdao:employee:<emp>:<sid>`）。 */
  sessionKey: string;
  /** 发起派工的 CEO 会话 key（= 弹窗的第二投递目标）。 */
  originSessionKey?: string;
  /** 归属员工（前端逐级定位用；缺省时从 `sessionKey` 反解）。 */
  employeeId?: string;
  /** 归属应用 id（**兜底**用 —— 侧栏分组键是**路径**）。 */
  projectId?: string;
  /** 归属应用的**路径**（侧栏分组键 = 这个）。 */
  projectPath?: string;
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
  /** 决策窗口（毫秒）；`0` = 一直等。 */
  timeoutMs: number;
  /** 创建时刻（epoch ms）。 */
  createdAt: number;
  /** 到期时刻（epoch ms）；`timeoutMs = 0` ⇒ `null`（无期限）。 */
  expiresAt: number | null;
}

export interface AskUserQuestion {
  callId: string;
  sessionKey: string;
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
  /** ISO timestamp the question arrived. Used by W10 chip rendering. */
  receivedAt: string;
  /** v1.0.33 — decision window, straight from the sidecar. The Modal
   *  counts down against this instead of a hard-coded constant, so the
   *  two ends can't drift. `0` = no countdown, the turn waits forever. */
  timeoutMs?: number;
  /** v1.0.33 — epoch ms the sidecar published the event. Replayed
   *  frames are dropped once this is older than `timeoutMs` (the
   *  sidecar promise is long gone; answering can only 404). */
  publishedAt?: number;
}

export type AskUserQuestionAnswer =
  | { kind: 'options'; labels: string[] }
  | { kind: 'custom'; text: string }
  | { kind: 'cancelled'; at: string }
  /** v1.0.33 — countdown expired. The sidecar adopts the recommended
   *  option; unlike `cancelled` it does NOT drop the session's other
   *  pending questions (the user is away, not saying "stop asking"). */
  | { kind: 'timeout' };

/** v1.0.33 — how many consumed callIds we remember. 200 ids ≈ a few KB
 *  and covers far more than the sidecar's ~30-minute replay window
 *  (`PRUNE_KEEP_LAST` in ws-bus.ts), so the guard never evicts an id
 *  the bus can still replay. */
const HANDLED_CAP = 200;

export interface AskQuestionSliceState {
  /** FIFO queue. Active = first; rest = waiting. */
  queue: AskUserQuestion[];
  /** Cap to keep UI / memory bounded even if the sidecar times out
   *  slowly and the bridge keeps pushing. */
  maxQueueSize: 3;
  /**
   * v1.0.33 — callIds that have already left the queue (answered,
   * cancelled, or cleared).
   *
   * The SSE channel is at-least-once: `?since=` replay re-delivers
   * frames after a reconnect or a page load. `pushQuestion` used to
   * de-dup against queue membership only, so the moment a question was
   * popped the memory was gone and the replayed frame put it straight
   * back — the modal closed and then re-opened seconds later
   * ("弹窗反复出现"). The callId is the idempotency key of an
   * ask_user_question exchange; this ring is the durable record of
   * "already consumed". Note it is keyed by callId, NOT by question
   * text: the LLM legitimately asking the same question again gets a
   * fresh tool call id and must still show up.
   */
  handledCallIds: string[];
  /**
   * ⭐ v1.0.37 / plan 147 —— sidecar 的**全局待答清单**（最近一次拉取）。
   *
   * ## 它与 `queue` 的关系（单一机制，§10）
   *
   * · `queue` = **会弹窗**的那几条（受 `maxQueueSize` = 3 限制）；
   * · `pending` = **全部**待答问题（徽标的真值 —— 清单可能多于 3 条）。
   *
   * ⇒ `pending` ⊇ `queue`。两者都只来自 sidecar 的同一份清单
   *   ⇒ 前端**没有**第二套问题列表。
   */
  pending: PendingQuestion[];
}

const initialState: AskQuestionSliceState = {
  queue: [],
  maxQueueSize: 3,
  handledCallIds: [],
  pending: [],
};

/** Append ids to the ring, dropping the oldest beyond HANDLED_CAP.
 *  Immer-friendly: mutates the draft in place. */
function markHandled(state: AskQuestionSliceState, callIds: string[]): void {
  for (const id of callIds) {
    if (!state.handledCallIds.includes(id)) state.handledCallIds.push(id);
  }
  const overflow = state.handledCallIds.length - HANDLED_CAP;
  if (overflow > 0) state.handledCallIds.splice(0, overflow);
}

/**
 * ⭐ **入队的唯一实现**（`pushQuestion` 与 `syncPendingQuestions` 共用）。
 *
 * ## 三道闸门（顺序即语义）
 *
 * ① 队列里已有同 `callId` ⇒ 跳过（**同一条问题不弹两次**）；
 * ② `handledCallIds` 里有 ⇒ 跳过（**已回答 / 已处理**的别再冒出来）；
 * ③ 队列满了 ⇒ **不挤掉已有条目**（用户正在答的那条必须留在队首）
 *   ⇒ 只是不再入队 ⇒ 徽标仍会提示（清单是另一份真值）。
 *
 * @returns 是否真的入队了。
 */
function enqueueQuestion(
  state: AskQuestionSliceState,
  next: AskUserQuestion,
  opts?: { warnOnFull?: boolean },
): boolean {
  // de-dup by callId (defensive — bridge can re-emit on event retries)
  if (state.queue.some((q) => q.callId === next.callId)) return false;
  // v1.0.33 — the durable half of the de-dup: a frame the SSE
  // `?since=` replay re-delivered for a question we already
  // consumed must not resurrect the modal.
  if (state.handledCallIds.includes(next.callId)) return false;
  if (state.queue.length >= state.maxQueueSize) {
    // ponytail: log + drop rather than throw — the LLM is awaiting
    // and will eventually time out on its own.
    if (opts?.warnOnFull !== false) {
      console.warn(
        `[askQuestion] queue full (${state.queue.length}/${state.maxQueueSize}); dropping ${next.callId}`,
      );
    }
    return false;
  }
  state.queue.push(next);
  return true;
}

/**
 * ⭐ v1.0.37 / plan 147 —— sidecar 的待答清单 ⇒ 队列条目（形状对齐 `pushQuestion`）。
 *
 * ⚠️ `receivedAt` 用 sidecar 的 `createdAt`（不是「现在」）⇒ 清单里的问题
 *   和 SSE 推来的同一条问题**时间戳一致** ⇒ 不会因为两条来源而对不上。
 */
export function pendingToAskUserQuestion(q: PendingQuestion): AskUserQuestion {
  return {
    callId: q.callId,
    sessionKey: q.sessionKey,
    question: q.question,
    ...(q.header ? { header: q.header } : {}),
    options: q.options,
    multiSelect: q.multiSelect,
    receivedAt: new Date(q.createdAt).toISOString(),
    timeoutMs: q.timeoutMs,
    publishedAt: q.createdAt,
  };
}

/** 待答问题是否**还活着**（没到期）。`expiresAt = null` ⇒ 无期限 ⇒ 活着。 */
export function isLivePending(q: PendingQuestion, now = Date.now()): boolean {
  if (q.expiresAt === null || q.expiresAt === undefined) return true;
  return q.expiresAt > now;
}

const askQuestionSlice = createSlice({
  name: 'askQuestion',
  initialState,
  reducers: {
    /** Bridge → slice. Push a new question.
     *
     *  ⭐ v1.0.34 / plan 084 #14 —— 队列满时**不再静默丢弃**：
     *  bridge（`askUserQuestionBridge.ts`）会先判容量，满则**立即**
     *  按 `{kind:'timeout'}` 作答（与倒计时到零**同一条语义**）
     *  ⇒ 模型立刻按推荐项继续，不必白等 60s，用户也会看到一条提示。
     *  ⇒ 这个 reducer 里的丢弃分支只是**最后一道兜底**（bridge 之外
     *  直接 dispatch 的路径）。 */
    pushQuestion(state, action: PayloadAction<AskUserQuestion>) {
      enqueueQuestion(state, action.payload);
    },
    /**
     * ⭐⭐ v1.0.37 / plan 147 —— 把 sidecar 的**全局待答清单**并进来。
     *
     * ## 它做两件事
     *
     * ① `state.pending` = 清单快照（**徽标的真值**）—— 清单可能多于 3 条，
     *    徽标要全部显示出来；
     * ② 把清单里的每一条**按 `pushQuestion` 的同款规则**推进队列
     *    ⇒ 复用同一份去重逻辑（`enqueueQuestion`），不复制第二份。
     *
     * ## 三条纪律
     *
     * · **已回答 / 已处理的 `callId` 不重复入队**（`handledCallIds` 闸门）；
     * · **不挤掉用户正在答的问题**（队列满 ⇒ 只是不再入队，队首不动）；
     * · **到期的条目不入队**（`expiresAt` 已过 ⇒ 提交必然 404）。
     */
    syncPendingQuestions(state, action: PayloadAction<{ questions: PendingQuestion[] }>) {
      const now = Date.now();
      const live = action.payload.questions.filter(
        (q) => isLivePending(q, now) && !state.handledCallIds.includes(q.callId),
      );
      state.pending = live;
      for (const q of live) {
        enqueueQuestion(state, pendingToAskUserQuestion(q), { warnOnFull: false });
      }
    },
    /** UI → slice on resolve/cancel/timeout (called by the bridge
     *  AFTER submit completes, so the queue advances only when the
     *  sidecar has actually consumed the answer). */
    popQuestion(state, action: PayloadAction<{ callId: string }>) {
      // Mark even when the id isn't queued (double-fire, or a replay
      // frame racing the pop) — either way it is consumed.
      markHandled(state, [action.payload.callId]);
      state.queue = state.queue.filter((q) => q.callId !== action.payload.callId);
      // ⭐ v1.0.37 / plan 147 —— 答完的那一条**立刻**从待答清单里划掉
      //   ⇒ 徽标不会在「已经答了」之后还亮着（等下一次轮询才消是坏的体感）。
      state.pending = state.pending.filter((q) => q.callId !== action.payload.callId);
    },
    /** Escape hatch — full reset: drop the pending queue AND the
     *  consumed-id memory (used by tests, and if a session is closed
     *  mid-question). Sidecar will time out naturally. */
    clearQueue(state) {
      state.queue = [];
      state.handledCallIds = [];
      state.pending = [];
    },
    /** v1.0.32 (hotfix) — when the user cancels a question, also drop
     *  every other pending question for the same `sessionKey`. Prevents
     *  the cascade where the LLM has queued 3 ask_user_question calls
     *  and each click only closes one — the next one pops up
     *  immediately. The LLM-side Promise for the cancelled one resolves
     *  with `kind: 'cancelled'`, the sidecar times out the rest on
     *  their own 60s clocks, and the queue stays empty for the rest
     *  of the turn. */
    clearQueueForSession(
      state,
      action: PayloadAction<{ sessionKey: string }>,
    ) {
      const { sessionKey } = action.payload;
      markHandled(
        state,
        state.queue.filter((q) => q.sessionKey === sessionKey).map((q) => q.callId),
      );
      state.queue = state.queue.filter((q) => q.sessionKey !== sessionKey);
      // ⭐ v1.0.37 / plan 147 —— 取消 = 「别再问这个会话了」⇒ 徽标同步清掉。
      state.pending = state.pending.filter((q) => q.sessionKey !== sessionKey);
    },
    /** v1.0.33 — re-seed the consumed-id ring after a page load. The
     *  bridge owns the sessionStorage side; this action is the pure
     *  half so the reducer stays testable. Needed because a page load
     *  resets the SSE resume cursor to -1 → the sidecar replays the
     *  whole ~30-minute window → every already-answered question
     *  arrives again. */
    hydrateHandledCallIds(state, action: PayloadAction<{ callIds: string[] }>) {
      markHandled(state, action.payload.callIds);
    },
  },
});

export const {
  pushQuestion,
  popQuestion,
  clearQueue,
  clearQueueForSession,
  hydrateHandledCallIds,
  syncPendingQuestions,
} = askQuestionSlice.actions;
export const ASK_QUESTION_SLICE_NAME = askQuestionSlice.name;
export default askQuestionSlice.reducer;

/* ── Selectors ─────────────────────────────────────────────────────── */

export interface RootStateLike {
  askQuestion: AskQuestionSliceState;
}

export function selectAskQuestionQueue(state: RootStateLike): AskUserQuestion[] {
  return state.askQuestion.queue;
}

export function selectActiveQuestion(state: RootStateLike): AskUserQuestion | null {
  return state.askQuestion.queue[0] ?? null;
}

export function selectQuestionByCallId(
  state: RootStateLike,
  callId: string,
): AskUserQuestion | null {
  return state.askQuestion.queue.find((q) => q.callId === callId) ?? null;
}

/* ── 待答清单（plan 147）───────────────────────────────────────────────── */

/** 待答清单（徽标真值）。 */
export function selectPendingQuestions(state: RootStateLike): PendingQuestion[] {
  return state.askQuestion.pending;
}

/**
 * 一条待答问题归属的**员工 id**。
 *
 * ⚠️ 优先用清单里的 `employeeId`；缺省时从 `sessionKey`
 *   （`clawdao:employee:<emp>:<sid>`）反解 ⇒ 清单字段缺失也能定位到员工。
 */
export function pendingEmployeeIdOf(q: PendingQuestion): string | null {
  if (q.employeeId) return q.employeeId;
  return employeeSessionRefOf(q.sessionKey)?.employeeId ?? null;
}

/**
 * 一条待答问题归属的**应用路径**（侧栏分组键）。
 *
 * ⚠️ 侧栏分组用的是**路径**，不是 `projectId` ⇒ 路径优先；
 *   `projectId` 只作兜底（需要调用方提供 `projectId → path` 的映射）。
 */
export function pendingProjectPathOf(
  q: PendingQuestion,
  projectIdToPath?: ReadonlyMap<string, string>,
): string | null {
  if (q.projectPath) return q.projectPath;
  if (q.projectId && projectIdToPath) return projectIdToPath.get(q.projectId) ?? null;
  return null;
}

/** 三级徽标用的索引（员工 / 应用分组 / 会话）。 */
export interface PendingIndex {
  /** 员工 id → 待答条数。 */
  byEmployeeId: Map<string, number>;
  /** 应用**路径** → 待答条数（侧栏分组键）。 */
  byProjectPath: Map<string, number>;
  /** 会话**归一 id** → 待答条数。 */
  bySessionId: Map<string, number>;
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/**
 * ⭐ v1.0.37 / plan 147 —— 给待答清单建**三级索引**（徽标用）。
 *
 * ## 会话那一维为什么用「归一 id」
 *
 * `pending.sessionKey` 是 `clawdao:employee:<emp>:<sid>`（任务会话），
 * 而侧栏会话行的 `session.id` 可能是同一会话的**另一种形态**
 * （`clawdao:session:<sid>`）⇒ 逐字比较会漏 ⇒ 一律走
 * `sessionIdentity.sessionKeyIdOf` 归一（**前端唯一口径**）。
 *
 * ⚠️ **不要**改用 `legacyEmployeeTopic(employeeId)`（`clawdao:employee:<emp>`）：
 *   它是**员工级** topic，一个员工的**所有**任务会话都撞同一个 key
 *   ⇒ 既认不出是哪一单，也会误伤同员工的其它会话。
 */
export function indexPendingQuestions(
  pending: PendingQuestion[],
  opts?: { projectIdToPath?: ReadonlyMap<string, string> },
): PendingIndex {
  const byEmployeeId = new Map<string, number>();
  const byProjectPath = new Map<string, number>();
  const bySessionId = new Map<string, number>();
  for (const q of pending) {
    const employeeId = pendingEmployeeIdOf(q);
    if (employeeId) bump(byEmployeeId, employeeId);
    const path = pendingProjectPathOf(q, opts?.projectIdToPath);
    if (path) bump(byProjectPath, path);
    const sessionId = sessionKeyIdOf(q.sessionKey);
    if (sessionId) bump(bySessionId, sessionId);
  }
  return { byEmployeeId, byProjectPath, bySessionId };
}
