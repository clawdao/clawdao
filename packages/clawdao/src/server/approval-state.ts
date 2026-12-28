/**
 * src/approval-state.ts — shared state for the pre-execution approval gate
 *
 * Bridges three parties that can't see each other directly:
 *   1. `promptEmployee` (pi-runtime.ts) — knows which session is prompting
 *      right now and what the renderer asked for this turn.
 *   2. `approvalGateExtension` (extensions/approval-gate.ts) — Pi
 *      extension that intercepts `tool_call` events BEFORE execution and
 *      needs that context plus a way to await the user's decision.
 *   3. `POST /api/approval/:id` (routes/approval.ts) — the renderer's
 *      decision channel back into the pending gate.
 *
 * ## ⭐⭐⭐ v1.0.33 — 为什么从「模块级单槽」改成「按 sessionKey 索引」
 *
 * **取证（2026-10-25，用户实测）**：用户把「始终授权」🔓 打开着，
 * CEO 却仍然被审批门拦下 3 次（每次 60s 超时）⇒ 熔断 ⇒ CEO 回话
 * 「在 ClawDao 桌面端开启「始终授权」🔓」—— 而按钮**明明是亮的**。
 *
 * 真机 JSONL 证据（`~/ClawDao/sessions/ceo/ceo-1792902787233-1.jsonl`）：
 *   - 07:09:30Z / 07:10:33Z / 07:11:36Z ⇒ 三次「审批超时（60s 无响应）」
 *   - 08:50:25Z 用户发新回合 ⇒ 08:50:31.630（+1ms）第一次 bash 就**成功**
 *     ⇒ 新回合的授权是生效的 ⇒ **开关本身没坏**
 *
 * ⇒ 断链点是**时序**，不是接线：
 *   - `promptEmployee` 只在**回合开始**时调一次 `setApprovalContext(...)`
 *   - `approval-gate` 每次 `tool_call` 读的是**那个快照**
 *   - ⇒ 用户在回合**进行中**打开授权，sidecar 毫不知情 ⇒ 本回合继续弹审批
 *   - ⇒ 用户看到的正是「授权是选中状态，但仍然被拦」
 *
 * ⇒ 修法（两条，缺一不可）：
 *   ① **实时覆盖**（`setAlwaysApprove`）：渲染层点开关 ⇒ 立刻 POST 到 sidecar
 *      ⇒ 覆盖值存在 `alwaysApproveOverrides` 里 ⇒ **当前回合立刻生效**。
 *   ② **按会话隔离**（本文件的 Map）：Pi 的 `ToolCallEvent` **不带 session
 *      标识**（见 `@earendil-works/pi-coding-agent` 的 `ToolCallEventBase`：
 *      只有 `toolCallId` / `parentToolCallId`）⇒ gate 只能靠**自己所属的
 *      session** 来判定 ⇒ 因此 gate 改成 **per-session 工厂**（闭包捕获
 *      sessionKey，见 `createApprovalGateExtension`）。
 *
 * ⭐ 原来的「模块级单槽」注释写着一句现在已经不成立的前提：
 *   「ClawDao 是 single-session-centered（A4 guardrails）— at most one
 *   interactive prompt runs at a time」—— v1.0.32 plan 070 引入了
 *   **per-session CEO**，v1.0.33 plan 053 引入了 **CEO 真并行编排**
 *   ⇒ 并发回合已经存在 ⇒ 单槽必然串台。
 *
 * ## 事件流（一次被 gate 的工具调用）
 *   tool_call → createPendingApproval() → busPublish('approval_required')
 *   → renderer dialog → POST /api/approval/:id → resolveApproval()
 *   → gate returns {} (allow) or { block: true, reason }.
 */

export interface ApprovalContext {
  /** Session bus topic, e.g. `clawdao:employee:<id>` (CEO = `...:ceo`). */
  sessionKey: string;
  /** Renderer 「授权」toggle for this turn — true skips the gate. */
  alwaysApprove: boolean;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

interface PendingApproval {
  resolve: (decision: ApprovalDecision) => void;
  sessionKey: string;
  toolName: string;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * ⭐ v1.0.33 — **活跃回合**的 context（按 sessionKey 索引）。
 *
 * 以前是单个模块级变量 ⇒ 并发回合会互相覆盖（见文件头「取证」）。
 */
const contexts = new Map<string, ApprovalContext>();

/**
 * ⭐ v1.0.33 — 渲染层「始终授权」开关的**实时覆盖值**。
 *
 * 语义：这是**用户的最新意图**，优先级高于回合开始时的快照。
 * - 用户在回合进行中打开开关 ⇒ 写这里 ⇒ **当前回合立刻放行**。
 * - 用户在回合进行中关掉开关 ⇒ 写这里 ⇒ **当前回合立刻恢复审批**。
 * - 跨回合保留（回合结束只清 `contexts`，不清这里）⇒ 用户不必每轮重开。
 *
 * 上限：防止长时间运行后无限增长（超出时丢最早插入的）。
 */
const alwaysApproveOverrides = new Map<string, boolean>();
const MAX_ALWAYS_APPROVE_OVERRIDES = 500;

/**
 * ⭐ 兼容旧调用点（`getApprovalContext()` 无参）用的「最近活跃会话」。
 *
 * ⚠️ 只有在**单会话**语义下才有意义；新代码一律传 sessionKey。
 */
let lastActiveSessionKey: string | null = null;

export function setApprovalContext(ctx: ApprovalContext): void {
  contexts.set(ctx.sessionKey, ctx);
  lastActiveSessionKey = ctx.sessionKey;
}

/**
 * 取某个会话的审批 context。
 *
 * @param sessionKey 目标会话。**省略时**回落到「最近活跃会话」
 *   （兼容旧调用点；新代码必须显式传）。
 */
export function getApprovalContext(sessionKey?: string): ApprovalContext | null {
  const key = sessionKey ?? lastActiveSessionKey;
  if (!key) return null;
  const ctx = contexts.get(key);
  if (!ctx) return null;
  // ⭐ 实时覆盖优先于回合快照（这正是「回合中途开授权」能生效的关键）。
  const override = alwaysApproveOverrides.get(key);
  return override === undefined ? ctx : { ...ctx, alwaysApprove: override };
}

/**
 * ⭐ v1.0.33 — 渲染层实时改「始终授权」。
 *
 * 这是**修复「授权开着却仍被拦」的那一刀**：开关一点，sidecar 立刻知道。
 */
export function setAlwaysApprove(sessionKey: string, always: boolean): void {
  if (!sessionKey) return;
  if (!alwaysApproveOverrides.has(sessionKey) && alwaysApproveOverrides.size >= MAX_ALWAYS_APPROVE_OVERRIDES) {
    // 丢最早插入的一条（Map 保持插入序）。
    const oldest = alwaysApproveOverrides.keys().next();
    if (!oldest.done) alwaysApproveOverrides.delete(oldest.value);
  }
  alwaysApproveOverrides.set(sessionKey, always);
  // 活跃回合里的快照同步更新 ⇒ 任何读 `contexts` 的旧路径也一致。
  const ctx = contexts.get(sessionKey);
  if (ctx) contexts.set(sessionKey, { ...ctx, alwaysApprove: always });
}

/** 读某个会话的实时覆盖值（没有则 undefined）。 */
export function getAlwaysApproveOverride(sessionKey: string): boolean | undefined {
  return alwaysApproveOverrides.get(sessionKey);
}

/**
 * ⭐ v1.0.33 — 回合开始时决定本回合的授权态。
 *
 * 优先级：**实时覆盖值 > 本次请求带的值 > false（默认 gate ON）**。
 *
 * ⇒ 用户上一轮开过授权、这一轮前端没带上（比如页面刷新丢了 redux），
 *   授权**不会莫名失效**。
 */
export function resolveAlwaysApprove(sessionKey: string, requested: boolean | undefined): boolean {
  const override = alwaysApproveOverrides.get(sessionKey);
  if (override !== undefined) return override;
  return requested === true;
}

/** Clear only this session's context (stale-finally safe). */
export function clearApprovalContext(sessionKey: string): void {
  if (!contexts.has(sessionKey)) return;
  contexts.delete(sessionKey);
  // ⭐ **不动** `alwaysApproveOverrides` —— 那是用户的跨回合意图。
  if (lastActiveSessionKey === sessionKey) {
    lastActiveSessionKey = null;
    // 退回到「还活着的某个会话」，保持无参调用的旧语义不悬空。
    for (const key of contexts.keys()) lastActiveSessionKey = key;
  }
}

/**
 * Register a pending approval and return a Promise that resolves with the
 * renderer's decision, or `{ approved: false }` after `timeoutMs`
 * (fail-closed: an unanswered gate blocks the tool call).
 */
export function createPendingApproval(
  approvalId: string,
  sessionKey: string,
  toolName: string,
  timeoutMs: number,
): Promise<ApprovalDecision> {
  return new Promise<ApprovalDecision>((resolvePromise) => {
    const timer = setTimeout(() => {
      pending.delete(approvalId);
      console.warn(
        `[approval-gate] approval ${approvalId} for ${toolName} on ${sessionKey} ` +
          `timed out after ${timeoutMs}ms — blocking tool call`,
      );
      resolvePromise({ approved: false, reason: `审批超时（${Math.round(timeoutMs / 1000)}s 无响应），已阻止执行` });
    }, timeoutMs);
    pending.set(approvalId, {
      resolve: resolvePromise,
      sessionKey,
      toolName,
      createdAt: Date.now(),
      timer,
    });
  });
}

/**
 * Resolve a pending approval from the renderer's POST. Returns false when
 * the id is unknown/expired (caller maps that to HTTP 404).
 */
export function resolveApproval(approvalId: string, decision: ApprovalDecision): boolean {
  const entry = pending.get(approvalId);
  if (!entry) return false;
  pending.delete(approvalId);
  clearTimeout(entry.timer);
  console.log(
    `[approval-gate] approval ${approvalId} for ${entry.toolName} on ${entry.sessionKey}: ` +
      `${decision.approved ? 'APPROVED' : 'DENIED'}${decision.reason ? ` (${decision.reason})` : ''}`,
  );
  entry.resolve(decision);
  return true;
}

const pending = new Map<string, PendingApproval>();

/** Test seam — drop all state. */
export function __resetApprovalState(): void {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
  contexts.clear();
  alwaysApproveOverrides.clear();
  lastActiveSessionKey = null;
}
