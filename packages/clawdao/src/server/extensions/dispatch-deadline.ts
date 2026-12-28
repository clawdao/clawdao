/**
 * `extensions/dispatch-deadline.ts` — v1.0.39 / plan 190 ③b：
 * **派工墙钟上限**（判据 + 超时竞速，纯函数 / 可单测）。
 *
 * ## ⭐⭐⭐ 为什么必须有（真机取证）
 *
 * `~/.clawdao/dispatches.jsonl` 里的派工 `90054dcb`：
 *
 * ```
 * startedAt  2026-12-12 20:05:16
 * endedAt    2026-12-13 14:34:42     ← 18.5 小时后
 * status     failed（错误文案：'agent-server 重启，执行状态未知'）
 * ```
 *
 * ⇒ 这一单在台账上挂了 **18.5 小时**。
 *
 * ## 病根（三条，缺一不可）
 *
 * 1. `dispatch-async.ts` 的 `await promptEmployee(...)` **无界等待**
 *    （该文件内 grep `timeout|deadline` 零命中）⇒ 员工回合不返回 ⇒ 派工永不结算。
 * 2. `dispatch-to-employee.ts` 里那个 `DEFAULT_DISPATCH_TIMEOUT_MS = 2h` 是**死常量**
 *    —— 唯一用途是写进「临时编排记录」的元数据 ⇒ **从不中断任何东西**。
 * 3. **没有任何周期结算扫描器**：全仓 `setInterval` 清单里没有派工结算这一项
 *    ⇒ 挂死的单**只能靠进程重启**被 `dispatch-ledger-repair.ts` 收掉。
 *
 * ## 本模块的职责（纯逻辑 ⇒ 可单测）
 *
 * - `readDispatchWallMs()`：墙钟上限（秒 → 毫秒），env `CLAWDAO_DISPATCH_WALL_MS`
 * - `isDispatchExpired()`：**唯一**的过期判据（纯函数）
 * - `raceWithDeadline()`：给一个 promise 加**上限**（超时 ⇒ 返回 `timeout` 结论）
 *
 * ## 取值依据（45 分钟）
 *
 * - 真机上**最长**的一单是 106 分钟，但那是「无效工作」（全量测试套件连跑三次）——
 *   在 plan 190 的 ①② 生效后它应该 < 20 分钟；
 * - 保守留一倍余量 ⇒ 45 分钟；宁可晚收口，也不要砍掉合法的长任务；
 * - env `CLAWDAO_DISPATCH_WALL_MS=0` ⇒ **不设上限**（显式关闭，不静默降级）。
 *
 * @module server/extensions/dispatch-deadline
 */

/** 默认墙钟上限：45 分钟。 */
export const DEFAULT_DISPATCH_WALL_MS = 45 * 60 * 1000;

/** env 覆盖：派工墙钟上限（毫秒）。`0` ⇒ 不设上限。 */
export const DISPATCH_WALL_MS_ENV = 'CLAWDAO_DISPATCH_WALL_MS';

/**
 * 读派工墙钟上限（毫秒）。
 *
 * - 未设置 / 非法值 ⇒ `DEFAULT_DISPATCH_WALL_MS`
 * - `0` ⇒ `null`（**不设上限**）
 */
export function readDispatchWallMs(env: Record<string, string | undefined> = process.env): number | null {
  const raw = env[DISPATCH_WALL_MS_ENV];
  if (raw === undefined || raw === '') return DEFAULT_DISPATCH_WALL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_DISPATCH_WALL_MS;
  if (n === 0) return null;
  return Math.floor(n);
}

/**
 * ⭐ **过期判据**（纯函数；唯一真值）。
 *
 * @param startedAtMs 派工启动时刻（毫秒）
 * @param nowMs 当前时刻（毫秒）
 * @param wallMs 墙钟上限（毫秒）；`null` ⇒ 永不过期
 */
export function isDispatchExpired(
  startedAtMs: number,
  nowMs: number,
  wallMs: number | null,
): boolean {
  if (wallMs === null) return false;
  return nowMs - startedAtMs >= wallMs;
}

/**
 * 超时的人话文案（**唯一真值**）。
 *
 * ⚠️ 必须说清「**发生了什么 + 下一步**」——
 * CEO 拿到这句会决定「重派」还是「问用户」⇒ 文案含糊 ⇒ 决策错。
 */
export function dispatchDeadlineReason(wallMs: number | null): string {
  const minutes = wallMs === null ? 0 : Math.round(wallMs / 60000);
  return (
    `派工超时（${minutes} 分钟）已自动收口：` +
    `员工回合没有在时限内返回，已中止并结算为失败。` +
    `请先判断是「任务本身太重」还是「被某条命令卡住」，再决定是否重派（重派前建议缩小范围）。`
  );
}

/**
 * 排队过期的人话文案（**唯一真值**）。
 *
 * ⚠️ 与 `dispatchDeadlineReason()` **必须分开**（两种失败的下一步不一样）：
 *
 * - 跑着跑着超时 ⇒ 「任务太重 / 某条命令卡住」；
 * - 排队排到过期 ⇒ 「**根本没开始**」⇒ 该看的是并发槽位，不是任务本身。
 */
export function dispatchQueueExpiryReason(wallMs: number | null): string {
  const minutes = wallMs === null ? 0 : Math.round(wallMs / 60000);
  return (
    `排队等待超时（${minutes} 分钟）已放弃：目标员工的并发槽位一直占满，这一单始终没能启动。` +
    `请先确认该员工是否有在途任务占着槽位，再决定是否重派。`
  );
}

/** 竞速结论。 */
export type DeadlineOutcome<T> =
  | { kind: 'done'; value: T }
  | { kind: 'timeout' };

/**
 * ⭐ 给一个 promise 加**墙钟上限**（纯逻辑）。
 *
 * ## 语义
 *
 * - `wallMs === null` ⇒ 原样返回（**不设上限**）；
 * - 工作先完成 ⇒ `{ kind: 'done', value }`；
 * - 到达上限 ⇒ `{ kind: 'timeout' }`（工作**仍在后台跑**，由调用方负责中止）。
 *
 * ## ⚠️ 定时器必须清理
 *
 * 工作先完成时若不清掉定时器 ⇒ 进程会被这个 pending 定时器**吊住**（Bun/Node 的
 * `setTimeout` 默认 ref'ed）⇒ sidecar 关不掉。
 * ⇒ 用 `unref?.()` + `clearTimeout` 双保险。
 *
 * @param work 要等的工作
 * @param wallMs 墙钟上限（毫秒）；`null` ⇒ 不设上限
 */
export function raceWithDeadline<T>(
  work: Promise<T>,
  wallMs: number | null,
): Promise<DeadlineOutcome<T>> {
  if (wallMs === null) {
    return work.then((value) => ({ kind: 'done' as const, value }));
  }
  return new Promise<DeadlineOutcome<T>>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ kind: 'timeout' });
    }, wallMs);
    // ⭐ 不让这个定时器吊住进程（Node/Bun 都有 unref）。
    (timer as unknown as { unref?: () => void }).unref?.();
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ kind: 'done', value });
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // ⚠️ 失败**原样抛出**（不吞）⇒ 上层的 try/catch 照旧处理。
        resolve(Promise.reject(err) as never);
      },
    );
  });
}
