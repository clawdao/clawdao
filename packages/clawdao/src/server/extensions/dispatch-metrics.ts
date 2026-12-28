/**
 * dispatch-metrics —— **A7 判据的自动判定**（用户 2026-10-25 23:04 拍板）。
 *
 * ## 判据（用户拍板后的正式口径）
 *
 * > **A7 = 本回合有派工 + 交付物来自员工**
 *
 * ⭐ 为什么不是原来的「bash+read 占比 <50%」：
 * 真机实测 CEO 在**首次派工前**自己探索了 26 次 —— 那是它**建立上下文**，
 * 不是重复劳动；而「派工之后又自己写一份交付物」才是真问题。
 * ⇒ 新判据只盯**两件事**：① 派工真的发生了；② **交付物不是 CEO 写的**。
 *
 * ## 三个计数器
 *
 * | 计数 | 谁记 | 含义 |
 * |---|---|---|
 * | `dispatches` | 派工工具成功时 | 本回合 CEO 派了几次工 |
 * | `ceoOutputAttempts` | CEO 会话调 write/edit 时（含被拦的） | CEO 尝试自己产出的次数 |
 * | `ceoOutputBlocked` | 「产出收权」拦下时 | 其中被拦下的次数 |
 * | `employeeOutputs` | 员工会话调 write/edit 时 | **员工侧**的产出次数（= 交付物来源） |
 *
 * ⇒ `ceoOutputAttempts - ceoOutputBlocked` = **CEO 实际产出的次数**（应恒为 0）。
 *
 * @module server/extensions/dispatch-metrics
 */

/** 一个回合的度量。 */
export interface TurnMetrics {
  /** 本回合 CEO 派工次数。 */
  dispatches: number;
  /** CEO 尝试自己产出（write/edit）的次数。 */
  ceoOutputAttempts: number;
  /** 其中被「产出收权」拦下的次数。 */
  ceoOutputBlocked: number;
  /** 员工侧产出（write/edit）次数。 */
  employeeOutputs: number;
  /**
   * ⭐ 员工**回话交付**次数（回给 CEO 的内容非空）。
   *
   * ⚠️ 为什么也要算：「交付物」有三种形态 —— ① 文件（write/edit）
   *   ② **员工回话**（一句开场白、一个结论，都在回复里）③ 两者。
   *   只认 ① 会把「员工口头交付」误判成「没有交付物」（真机 2026-10-25 23:48 实测：
   *   派工成功、员工回了一句 20 字开场白、**没写文件** ⇒ 旧判据 FAIL）。
   */
  delegateAnswers: number;
  /** 被派工员工的 id（去重）。 */
  delegates: string[];
  /**
   * ⭐⭐⭐ fix-43 —— **在途派工数**（已派出、回报未到）。
   *
   * ⚠️ 为什么必须有它（异步派工的必然结果）：
   * 异步派工后，CEO 回合**先结束**，员工的产出/回话**后到**。
   * ⇒ 回合 finally 里算 A7 时，员工产出**还不存在** ⇒
   *   「交付物来自员工」判据必然不成立 ⇒ **假 FAIL**。
   *
   * ⇒ 在途派工 > 0 ⇒ A7 判据**暂缓**（不是 FAIL）；
   * ⇒ 回报到达 ⇒ 重新判定（那时员工产出已经入账）。
   */
  pendingDispatches: number;
}

interface MutableMetrics {
  dispatches: number;
  ceoOutputAttempts: number;
  ceoOutputBlocked: number;
  employeeOutputs: number;
  delegateAnswers: number;
  delegates: Set<string>;
  /** ⭐ fix-43 —— 在途派工数。 */
  pendingDispatches: number;
}

const metrics = new Map<string, MutableMetrics>();

/**
 * ⭐ **员工会话 → 发起派工的 CEO 回合** 的归因映射。
 *
 * ⚠️ 为什么需要：被派的员工在**自己的会话**里跑（sessionKey 不同）⇒
 * 它的 write/edit 会记到**员工那个 key** ⇒ CEO 回合永远看不到
 * 「员工产出」⇒ A7 判据会误判 FAIL。
 *
 * ⇒ 派工时登记这条映射；员工产出时**归因回 CEO 回合**。
 */
const ownerByEmployeeSession = new Map<string, string>();

function bucket(sessionKey: string): MutableMetrics {
  let m = metrics.get(sessionKey);
  if (!m) {
    m = {
      dispatches: 0,
      ceoOutputAttempts: 0,
      ceoOutputBlocked: 0,
      employeeOutputs: 0,
      delegateAnswers: 0,
      delegates: new Set<string>(),
      pendingDispatches: 0,
    };
    metrics.set(sessionKey, m);
  }
  return m;
}

/**
 * ⭐⭐⭐ fix-43 —— 回合开始时重置。
 *
 * ⚠️⚠️⚠️ **有在途派工时不能清空**（异步派工的必然要求）：
 * 异步派工后，CEO 回合结束 ⇒ 这里被调用 ⇒ 如果清空，
 * 那么**稍后到达**的员工产出 / 员工回话会被记到一个**空桶**里
 * ⇒ 回报到达时再算 A7 依然看不到「交付物来自员工」⇒ **永远假 FAIL**。
 *
 * ⇒ 有在途派工 ⇒ **保留这个桶**（让回报能归因回来）；
 * ⇒ 没有在途派工 ⇒ 照旧清零（每个回合重新计数，这是 A7 的本意）。
 */
export function resetTurnMetrics(sessionKey: string): void {
  const cur = metrics.get(sessionKey);
  if (cur && cur.pendingDispatches > 0) return;
  metrics.delete(sessionKey);
}

/** ⭐ fix-43 —— 这个会话当前有没有**在途派工**。 */
export function hasPendingDispatch(sessionKey: string): boolean {
  return (metrics.get(sessionKey)?.pendingDispatches ?? 0) > 0;
}

/**
 * ⭐ fix-43 —— 派工**已发出、回报未到**。
 *
 * ⚠️ 必须在 `recordDispatch` **之后**调用（先记「派了」，再记「在途」）。
 */
export function recordDispatchPending(sessionKey: string): void {
  bucket(sessionKey).pendingDispatches += 1;
}

/**
 * ⭐ fix-43 —— 派工**回报到达**（在途 -1，并按需记一次「员工回话交付」）。
 *
 * ⚠️ `hadReply` 决定要不要记 `delegateAnswers` —— 口径与同步派工**完全一致**
 * （「员工回话非空」= 一次交付），只是发生时机从「派工返回时」挪到了「回报到达时」。
 */
export function recordDispatchSettled(
  sessionKey: string,
  opts: { hadReply: boolean },
): void {
  const m = bucket(sessionKey);
  if (m.pendingDispatches > 0) m.pendingDispatches -= 1;
  if (opts.hadReply) m.delegateAnswers += 1;
}

/** 派工成功。 */
export function recordDispatch(
  sessionKey: string,
  employeeId: string,
  employeeSessionKey?: string,
): void {
  const m = bucket(sessionKey);
  m.dispatches += 1;
  m.delegates.add(employeeId);
  if (employeeSessionKey) ownerByEmployeeSession.set(employeeSessionKey, sessionKey);
}

/** CEO 尝试自己产出（无论是否被拦）。 */
export function recordCeoOutputAttempt(sessionKey: string): void {
  bucket(sessionKey).ceoOutputAttempts += 1;
}

/** 「产出收权」拦下一次。 */
export function recordCeoOutputBlocked(sessionKey: string): void {
  bucket(sessionKey).ceoOutputBlocked += 1;
}

/** 员工回话交付一次（回复非空）。**归因回发起派工的那个 CEO 回合**。 */
export function recordDelegateAnswer(sessionKey: string, employeeSessionKey?: string): void {
  const owner = employeeSessionKey ? ownerByEmployeeSession.get(employeeSessionKey) : undefined;
  bucket(owner ?? sessionKey).delegateAnswers += 1;
}

/** 员工侧产出一次（write/edit）。**归因回发起派工的那个 CEO 回合**。 */
export function recordEmployeeOutput(sessionKey: string): void {
  const owner = ownerByEmployeeSession.get(sessionKey);
  bucket(owner ?? sessionKey).employeeOutputs += 1;
}

/** 读一个回合的度量。 */
export function getTurnMetrics(sessionKey: string): TurnMetrics {
  const m = metrics.get(sessionKey);
  return {
    dispatches: m?.dispatches ?? 0,
    ceoOutputAttempts: m?.ceoOutputAttempts ?? 0,
    ceoOutputBlocked: m?.ceoOutputBlocked ?? 0,
    employeeOutputs: m?.employeeOutputs ?? 0,
    delegateAnswers: m?.delegateAnswers ?? 0,
    delegates: m ? [...m.delegates] : [],
    pendingDispatches: m?.pendingDispatches ?? 0,
  };
}

/**
 * ⭐⭐⭐ fix-43 —— **A7 判据是否暂缓**（纯函数 ⇒ 可单测 ⇒ 可做 ABAB 变异）。
 *
 * ⚠️ 为什么需要：异步派工后，CEO 回合**先结束**、员工产出**后到**
 * ⇒ 回合 finally 里算 A7 时「交付物来自员工」必然还不成立
 * ⇒ 直接判 FAIL 是**假 FAIL** ⇒ 会让 A7 这把尺子彻底失去意义。
 *
 * ⇒ 判据：**在途派工 > 0 ⇒ 暂缓**（等回报到达再判）。
 *
 * @returns `null` = 可以正常判定；非 null = 暂缓的原因。
 */
export function verdictA7DeferReason(m: TurnMetrics): string | null {
  if (m.pendingDispatches > 0) {
    return (
      `本回合还有 ${m.pendingDispatches} 个派工的回报未到 ` +
      `⇒ 「交付物来自员工」此刻还看不到 ⇒ A7 暂缓（回报到达后重判）`
    );
  }
  return null;
}

/** A7 的判定结果。 */
export interface A7Verdict {
  pass: boolean;
  reason: string;
}

/**
 * ⭐ **A7 判定的唯一实现**（纯函数 ⇒ 可单测、可做 ABAB 变异）。
 *
 * 判据（用户 2026-10-25 23:04 拍板）：
 * ① 本回合**有派工**；
 * ② **CEO 实际产出 = 0**（尝试了但都被拦也算 0）；
 * ③ **交付物来自员工**（员工侧有产出）。
 */
export function verdictA7(m: TurnMetrics): A7Verdict {
  const ceoActualOutputs = Math.max(0, m.ceoOutputAttempts - m.ceoOutputBlocked);
  if (m.dispatches === 0) {
    return { pass: false, reason: '本回合没有发生派工（dispatch_to_employee 调用数 = 0）' };
  }
  if (ceoActualOutputs > 0) {
    return {
      pass: false,
      reason: `CEO 自己产出了 ${ceoActualOutputs} 次（尝试 ${m.ceoOutputAttempts}，被拦 ${m.ceoOutputBlocked}）⇒ 交付物有两个来源`,
    };
  }
  const delegated = m.employeeOutputs + m.delegateAnswers;
  if (delegated === 0) {
    return {
      pass: false,
      reason:
        '员工侧既没有文件产出（write/edit = 0）也没有回话交付（reply = 0）' +
        '⇒ 本回合看不到「交付物来自员工」',
    };
  }
  return {
    pass: true,
    reason:
      `派工 ${m.dispatches} 次（${m.delegates.join(', ')}）· CEO 实际产出 0 次 · ` +
      `员工交付 ${m.employeeOutputs} 次写入 + ${m.delegateAnswers} 次回话 ⇒ 交付物唯一来自员工`,
  };
}

/** 测试 seam：清空全部度量。 */
export function __resetAllTurnMetrics(): void {
  metrics.clear();
  ownerByEmployeeSession.clear();
}
