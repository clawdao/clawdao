/**
 * dispatch-queue.ts —— v1.0.39 / plan 177：**员工级派工排队**（满员不拒任务）。
 *
 * ## 为什么需要它（用户 2026-12-09 拍板）
 *
 * plan 177 把「取代」收窄到**同一件活**之后，「持续加任务」不再互相顶掉，
 * 于是并发上限（member 默认 2）就成了下一道墙。
 *
 * 而旧行为是：满员 ⇒ `canRequestScaling !== true` ⇒ **直接拒绝**
 * （真机：Zuckerberg 的 `max_concurrent_tasks` / `can_request_scaling` 都没配 ⇒
 *  一律走拒绝分支）。
 *
 * ⚠️ 为什么**不能**沿用旧的「阻塞等空位」（`planDispatchAdmission` 的 `waitForSlot`）：
 * 那会让 **CEO 回合被工具调用卡住**（最长 2 小时）⇒
 * ① 用户没法继续在这个会话里加任务；
 * ② 员工回报回来要唤醒 CEO 时，CEO 正卡在工具调用里。
 *
 * ⇒ 改成**异步排队**：派工工具**立刻返回**（带 `dispatchId` + `queued: true`），
 *   等该员工有槽位时再真正启动。
 *
 * ## 契约
 *
 * - 队列按**员工**分，FIFO。
 * - ⭐ `launch()` **必须同步占槽**（`acquireSlot`）——否则 `drain` 的下一次
 *   `inflightOf()` 读不到它 ⇒ 会超发。
 * - `drain()` 在「有单结算（释放槽位）」之后调用；幂等、可重复调。
 *
 * @module server/extensions/dispatch-queue
 */

/** 排队中的一单。 */
export interface QueuedDispatch {
  dispatchId: string;
  employeeId: string;
  /**
   * 真正启动这一单。
   *
   * ⚠️ **必须同步占槽**（见文件头契约）；内部可以再起异步活。
   */
  launch: () => void;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **等太久时的回调**（这一单被放弃时调用）。
   *
   * ⚠️ 为什么需要：排队**没有上限也没有过期** ⇒ 一串慢派工会无限期堆着，
   *   任务列表里永远挂着「排队中」，用户以为它在跑。
   *   ⇒ 超过 `maxWaitMs` 还没启动 ⇒ 放弃它（并如实告诉 CEO）。
   */
  onExpire?: () => void;
  /** 入队时刻（毫秒）；不写则由队列在入队时补上。 */
  enqueuedAt?: number;
}

/** `drain` 需要的上下文（注入 ⇒ 可行为级断言）。 */
export interface DrainContext {
  /** 该员工的并发上限。 */
  cap: number;
  /** 该员工**此刻**占着槽位的单数（实时读）。 */
  inflightOf: () => number;
}

export interface DispatchQueue {
  /** 入队；返回它在该员工队列里的位置（1 起；0 = 立刻可启动）。 */
  enqueue(entry: QueuedDispatch): number;
  /** 取消一个**还在排队**的单（已经启动的取消不了 ⇒ false）。 */
  cancel(dispatchId: string): boolean;
  /** 该员工有空位就把排队的启动掉；返回**启动了几单**。 */
  drain(employeeId: string, ctx: DrainContext): number;
  /** 该员工排队中的单数。 */
  sizeOf(employeeId: string): number;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **当前排队上限**（毫秒；`null` ⇒ 不过期）。
   *
   * ⚠️ 为什么暴露出来：光看源码里「有没有 `maxWaitMs` 字样」证明不了
   *   「上限真的接上了」（变异 `maxWaitMs: undefined` 一样能过字面量断言）
   *   ⇒ 暴露**行为**（现读 env 的那个上限）才能被行为级断言。
   */
  maxWaitMs: () => number | null;
  /** 全部排队中的单（诊断 / 测试用）。 */
  list(): QueuedDispatch[];
  /** 清空（测试 seam）。 */
  clear(): void;
}

export function createDispatchQueue(options?: {
  /**
   * ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **排队等待上限**（毫秒）。
   *
   * - `null`（默认）⇒ **不过期**（plan 190 之前的旧行为）；
   * - `0` ⇒ 立即过期（等于「不排队」）；
   * - 其它值 ⇒ 等超过这么久还没启动就放弃这一单。
   *
   * ⭐ 也可以传**函数** ⇒ 每次判定时**现读**（env 改了立刻生效，
   *   且测试可以注入假上限）。
   */
  maxWaitMs?: number | null | (() => number | null);
  /** 取当前时刻（注入 ⇒ 可测）。 */
  now?: () => number;
}): DispatchQueue {
  const maxWaitMsOption = options?.maxWaitMs ?? null;
  const now = options?.now ?? (() => Date.now());
  const byEmployee = new Map<string, QueuedDispatch[]>();

  /** 现读排队上限（`null` ⇒ 不过期）。 */
  const resolveMaxWaitMs = (): number | null =>
    typeof maxWaitMsOption === 'function' ? maxWaitMsOption() : maxWaitMsOption;

  const queueOf = (employeeId: string): QueuedDispatch[] => {
    let q = byEmployee.get(employeeId);
    if (!q) {
      q = [];
      byEmployee.set(employeeId, q);
    }
    return q;
  };

  return {
    enqueue(entry) {
      const q = queueOf(entry.employeeId);
      q.push(entry.enqueuedAt === undefined ? { ...entry, enqueuedAt: now() } : entry);
      return q.length;
    },

    cancel(dispatchId) {
      for (const [employeeId, q] of byEmployee) {
        const idx = q.findIndex((e) => e.dispatchId === dispatchId);
        if (idx >= 0) {
          q.splice(idx, 1);
          if (q.length === 0) byEmployee.delete(employeeId);
          return true;
        }
      }
      return false;
    },

    drain(employeeId, ctx) {
      const q = byEmployee.get(employeeId);
      if (!q || q.length === 0) return 0;
      let started = 0;
      while (q.length > 0 && ctx.inflightOf() < ctx.cap) {
        const next = q.shift() as QueuedDispatch;
        // ⭐⭐⭐ plan 190 ③d —— **过期的不启动**（直接放弃 + 如实回调）。
        //
        //   ⚠️ 为什么这里判：`launch` 一旦调用就等于「这一单开始跑了」⇒
        //   一个已经等了 3 小时的单再跑 3 小时 ⇒ 用户看到的总时长是 6 小时。
        //   ⇒ 过期就放弃，并让调用方如实结算它（任务列表不再挂「排队中」）。
        if (next.enqueuedAt !== undefined) {
          const maxWaitMs = resolveMaxWaitMs();
          const waited = now() - next.enqueuedAt;
          if (maxWaitMs !== null && waited >= maxWaitMs) {
            try {
              next.onExpire?.();
            } catch (err) {
              console.warn(`[dispatch-queue] 放弃排队单 ${next.dispatchId} 失败:`, err);
            }
            continue;
          }
        }
        try {
          // ⭐ launch 必须同步占槽 ⇒ 下一轮 inflightOf() 已经能看到它。
          next.launch();
          started += 1;
        } catch (err) {
          console.warn(`[dispatch-queue] 启动排队单 ${next.dispatchId} 失败:`, err);
        }
      }
      if (q.length === 0) byEmployee.delete(employeeId);
      return started;
    },

    sizeOf(employeeId) {
      return byEmployee.get(employeeId)?.length ?? 0;
    },

    maxWaitMs() {
      return resolveMaxWaitMs();
    },

    list() {
      return [...byEmployee.values()].flat();
    },

    clear() {
      byEmployee.clear();
    },
  };
}
