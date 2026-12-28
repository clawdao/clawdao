/**
 * `src/server/prompt-settlement.ts` —— **回合结算账本**（v1.0.33 / fix-43）。
 *
 * ## ⭐⭐⭐ 为什么需要它（真机取证 2026-10-29）
 *
 * 真机日志（`~/.clawdao/logs/agent-server.log`，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:00:59  [gateway] POST /api/employee/ceo:ceo-1793238429015-5/prompt   ← 回合 1
 * 10:13:31  [gateway] POST /api/employee/ceo:ceo-1793238429015-5/prompt   ← 回合 2（排队进来）
 * 10:16:09  [promptEmployee] assistant turn failed (error) — The operation was aborted.
 * 10:16:09  [gateway] promptEmployee returned                                ← ⭐ 只有 1 次！
 * ```
 *
 * ⇒ **POST 进来 2 次，`promptEmployee returned` 只有 1 次**
 * ⇒ 第二个请求**至今 pending**（2026-10-29 12:00 复查仍在 pending）
 * ⇒ 前端 `await` 永久挂起 ⇒ `finally` 永不执行 ⇒ 本地状态永远停在「在跑」。
 *
 * ## 根因：**没有任何人负责「结算」这个请求**
 *
 * Pi SDK 的 `session.prompt()` 在会话正忙时走 `_queueFollowUp` ⇒
 * 消息进队列、`prompt()` 返回。**但「这个回合什么时候真的跑完 / 什么时候作废」
 * 没有任何回调** ⇒ 谁在等它，谁就可能永远等不到。
 *
 * ⭐ 旧代码把「结算」完全押在 `await session.prompt()` 上 ——
 * 而那一行**没有任何超时、没有中止信号、也没有断连感知**。
 *
 * ## 修法：把「结算」变成**显式的一等公民**
 *
 * 每个在途回合登记一个**结算器**：
 *
 * - 回合正常跑完 ⇒ 结算器自然失效（`dispose`）；
 * - 回合被**中止**（用户点停止）⇒ `settleSession` 触发 ⇒ 请求**立刻**返回；
 * - 客户端**断连**（前端 abort 了 fetch）⇒ 同样触发 ⇒ 请求立刻返回。
 *
 * ⇒ 「请求必须结算」从「碰运气」变成「有账本、有触发点」。
 *
 * @module server/prompt-settlement
 */

/** 结算原因。 */
export type SettlementKind = 'aborted' | 'client-disconnected' | 'timeout';

/** 一次结算。 */
export interface Settlement {
  kind: SettlementKind;
  /** 给调用方看的人话（会进 HTTP body 的 `error` 字段）。 */
  message: string;
  at: number;
}

/** 一个会话上待结算的回调集合。 */
type Settlers = Set<(s: Settlement) => void>;

const settlements = new Map<string, Settlers>();

/**
 * 为某会话登记一个结算器。
 *
 * @returns 注销函数（回合正常结束 ⇒ 调用它，避免泄漏）。
 */
export function registerSettlement(
  sessionKey: string,
  onSettle: (s: Settlement) => void,
): () => void {
  let set = settlements.get(sessionKey);
  if (!set) {
    set = new Set();
    settlements.set(sessionKey, set);
  }
  set.add(onSettle);
  return () => {
    const cur = settlements.get(sessionKey);
    if (!cur) return;
    cur.delete(onSettle);
    if (cur.size === 0) settlements.delete(sessionKey);
  };
}

/**
 * ⭐ 结算某个会话上**所有**在途回合。
 *
 * @returns 被结算的回合数（0 = 没有在途回合）。
 */
export function settleSession(
  sessionKey: string,
  kind: SettlementKind,
  message: string,
): number {
  const set = settlements.get(sessionKey);
  if (!set || set.size === 0) return 0;
  const at = Date.now();
  // ⭐ 先摘掉集合再回调 ⇒ 回调里再注册新结算器不会被这一次误伤。
  settlements.delete(sessionKey);
  let n = 0;
  for (const fn of [...set]) {
    n += 1;
    try {
      fn({ kind, message, at });
    } catch (err) {
      console.warn('[prompt-settlement] settle callback threw:', err);
    }
  }
  return n;
}

/** 某会话当前有多少在途回合（测试 / 诊断用）。 */
export function pendingSettlementCount(sessionKey: string): number {
  return settlements.get(sessionKey)?.size ?? 0;
}

/** 测试 seam：清空全部登记。 */
export function __resetSettlements(): void {
  settlements.clear();
}

/**
 * ⭐ 把「等一个回合跑完」变成「等回合跑完**或**被结算」。
 *
 * ⚠️ **不吞掉原 promise 的 rejection**：`Promise.race` 会给两个 promise 都挂上
 * 处理器 ⇒ 提前结算之后原 promise 后续 reject 也不会变成 unhandled rejection。
 *
 * @returns `'completed'`（回合正常结束）或 `'settled'`（被结算）。
 */
export async function raceWithSettlement<T>(
  sessionKey: string,
  run: Promise<T>,
): Promise<
  { outcome: 'completed'; value: T } | { outcome: 'settled'; settlement: Settlement }
> {
  let settled = false;
  let settlement: Settlement | undefined;
  let resolveSettled: () => void = () => {};
  const settledPromise = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  const unregister = registerSettlement(sessionKey, (s) => {
    if (settled) return;
    settled = true;
    settlement = s;
    resolveSettled();
  });
  try {
    const result = await Promise.race([
      run.then((value) => ({ kind: 'completed' as const, value })),
      settledPromise.then(() => ({ kind: 'settled' as const })),
    ]);
    if (result.kind === 'settled') {
      return { outcome: 'settled', settlement: settlement! };
    }
    return { outcome: 'completed', value: result.value };
  } finally {
    unregister();
  }
}
