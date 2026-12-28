/**
 * dispatch-admission.ts —— v1.0.37 / plan 147：**重派准入决策**（取代 → 冲突阶梯 → 并发闸门）。
 *
 * ## 为什么把这一段合成一个函数
 *
 * 真机 2026-11-24 的病根不只是「取代判据漏了一维」，还有**顺序**：
 * 旧实现的并发闸门排在取代**之前** ⇒
 * ① 员工并发已满 ⇒ 直接 `CONCURRENCY_LIMIT_REACHED`（或排队等 2 小时）
 *    ⇒ **取代那一行根本走不到** ⇒ 旧单永远停不掉；
 * ② 即使没满，冲突阶梯可能要**弹窗问用户**（等 60s）⇒ 旧单还在跑。
 *
 * ⇒ 「先取代、再问用户、最后判闸门」这个顺序**必须**被保证，而保证它的
 *   最好办法是**把它藏进一个函数里** —— 而不是靠代码里的位置。
 * ⭐ 位置是脆弱的：plan 147 的变异验证里，把取代挪回闸门之后，
 *   源码形状守卫**照样绿** ⇒ 必须有行为级断言 ⇒ 必须能单独调这一步。
 *
 * ## ⭐⭐⭐ v1.0.39 / plan 177 —— 满员不再「阻塞等 2 小时」也不再「直接拒」
 *
 * 用户 2026-12-09 拍板：**排队等空位，不拒任务**。
 *
 * ⚠️ 为什么把旧的 `waitForSlot`（阻塞等空位）删掉：
 *   那会让 **CEO 回合被工具调用卡住**（最长 2 小时）⇒
 *   ① 用户没法继续在这个会话里加任务；
 *   ② 员工回报回来要唤醒 CEO 时，CEO 正卡在工具调用里。
 *   ⇒ 改成**异步排队**（`dispatch-queue.ts`）：本函数只判「能不能立刻启动」，
 *     满员就返回 `reason: 'QUEUED'`，由调用方入队并**立刻返回**给 CEO。
 *
 * ⭐ 本函数**全部依赖注入** ⇒ 不碰 DB、不碰真实派工 ⇒ 可行为级断言。
 *
 * @module server/extensions/dispatch-admission
 */

import type { SupersededDispatch } from './dispatch-supersede';

export interface DispatchAdmissionInput<T> {
  /** 目标员工的并发上限。 */
  cap: number;
  /**
   * 满员时**允不允许排队**（用户 2026-12-09 拍板：默认排队，不拒任务）。
   *
   * ⚠️ 只有员工被**显式**关掉扩容（`can_request_scaling = 0`）才传 `false`
   *   ⇒ 那时才真的拒绝（保留「这个员工不许堆活」的语义）。
   */
  canQueue: boolean;
  /**
   * ⭐⭐⭐ **承重**：本函数在判闸门**之前**调用它。
   *
   * 调用方把「取代旧单（会**提前释放槽位**）+ 应用冲突阶梯（可能弹窗问用户）」
   * 放在这里 ⇒ 顺序由本函数**保证**，而不是由代码位置**碰巧**保证。
   */
  resolve: () => Promise<T>;
  /** 从 `resolve` 的结果里取出被取代的旧单（如实回报给模型）。 */
  pickSuperseded: (resolved: T) => SupersededDispatch[];
  /** 该员工**此刻**占着槽位的单数（实时读；取代早释放已生效）。 */
  inflightOf: () => number;
}

export interface DispatchAdmissionResult<T> {
  /** 是否**立刻**放行这次派工（有槽位）。 */
  admitted: boolean;
  /** `resolve` 的原样结果（冲突阶梯解出来的 cwd / note 等）。 */
  resolved: T;
  /** 被取代的旧单（如实回报给模型）。 */
  superseded: SupersededDispatch[];
  /** 不立刻放行时的原因码。 */
  reason?: 'CONCURRENCY_LIMIT_REACHED' | 'QUEUED';
  /** 上限（给模型看的上下文）。 */
  maxConcurrentTasks?: number;
}

/**
 * ⭐⭐⭐ **重派准入**：先取代旧单（+ 冲突阶梯），再判并发闸门。
 *
 * ## 顺序为什么是承重的
 *
 * 「取代」让旧单**马上退场** ⇒ 它**提前释放了槽位** ⇒ 闸门随后读到的
 * 在途数**已经不含它** ⇒ 重派不会被「自己刚停掉的那一单」卡住
 * （cap=1 的员工以前会直接被拒）。
 *
 * ⚠️ 若把顺序颠倒（先判闸门再取代），满员时会在取代之前就返回拒绝
 *   ⇒ 旧单永远停不掉 ⇒ 两单并行（真机 2026-11-24 的形状）。
 */
export async function planDispatchAdmission<T>(
  input: DispatchAdmissionInput<T>,
): Promise<DispatchAdmissionResult<T>> {
  // ── ① 先取代（+ 冲突阶梯）——**顺序承重** ───────────────────────────
  const resolved = await input.resolve();
  const superseded = input.pickSuperseded(resolved);

  // ── ② 再判并发闸门 ─────────────────────────────────────────────────
  // ⚠️ 这里读的是**取代之后**的在途数（旧单已提前释放槽位）。
  const inflight = input.inflightOf();
  if (inflight >= input.cap) {
    return {
      admitted: false,
      resolved,
      superseded,
      // ⭐ plan 177 —— 默认**排队**（不拒任务）；只有显式关掉扩容才拒绝。
      reason: input.canQueue ? 'QUEUED' : 'CONCURRENCY_LIMIT_REACHED',
      maxConcurrentTasks: input.cap,
    };
  }

  return { admitted: true, resolved, superseded };
}
