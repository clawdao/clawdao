/**
 * src/server/extensions/dispatch-ledger-repair.ts —— 派工台账的遗留 running 收口
 * （v1.0.39 / plan 189）。
 *
 * ## 为什么单独一个模块
 *
 * `check-file-length.mjs` 对 `packages/clawdao/src` 有 800 行硬上限；
 * `dispatch-async.ts` 在本 plan 之前就已 868 行（既有违规）⇒ 修复函数
 * 塞进去只会更超 ⇒ 拆出来，`dispatch-async.ts` 回到改动前的体量。
 *
 * ## 为什么需要它（真机取证 2026-12-13）
 *
 * `~/.clawdao/dispatches.jsonl` 668KB / 392 条 `running` 从未关闭：
 * 进程被杀 / 断电 / 崩溃时 settled 行永远没写出来 ⇒ 磁盘停在 running。
 * 读侧（`listActiveDispatches`）早有显示兜底（plan 145），但落盘本身没人收 ——
 * 任何绕过读侧合并的新消费方（统计 / 导出 / 外部脚本）都会踩坑。
 *
 * ## 语义
 *
 * - **只看每个 dispatchId 的最后一行**（读侧同口径：last-row-wins）；
 *   最后一行已是 `done` / `failed` ⇒ 整单不动（历史行里的 running 是正常过程）。
 * - 最后一行仍是 `running` / `queued` ⇒ **就地改写**为 failed
 *   （与读侧 plan 145 同一段文案）。启动时 inflight 必为空 ⇒ 任何 running
 *   都属于上一世进程，关闭永远正确。
 * - 坏行原样保留；无变化时**不写文件**。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getClawdaoConfigHome } from '../paths';

/** 台账的默认位置（与 `dispatch-async.dispatchLogPath()` 同源：`~/.clawdao/dispatches.jsonl`）。 */
export function defaultDispatchLedgerPath(): string {
  return resolve(getClawdaoConfigHome(), 'dispatches.jsonl');
}

/**
 * 收口派工台账（sidecar 启动时执行一次，见 `launcher.ts`）。
 *
 * @param filePath 台账路径（默认 `~/.clawdao/dispatches.jsonl`，由调用方传入以便测试）。
 * @param now 「关闭时刻」（默认当前时间）。
 * @returns `{ closed, total }` —— closed = 本次关闭的单数；total = 台账总行数（解析成功的）。
 */
export function repairStaleDispatchLedger(
  filePath: string = defaultDispatchLedgerPath(),
  now: number = Date.now(),
): { closed: number; total: number } {
  let raw = '';
  try {
    raw = readFileSync(filePath, 'utf-8');
  } catch {
    return { closed: 0, total: 0 };
  }
  if (!raw.trim()) return { closed: 0, total: 0 };

  const lines = raw.split('\n');
  const parsed: Array<Record<string, unknown> | null> = [];
  const lastRow = new Map<string, number>();
  let total = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      parsed.push(null);
      continue;
    }
    try {
      const obj = JSON.parse(trimmed) as { dispatchId?: string; status?: string };
      if (!obj?.dispatchId) {
        parsed.push(null);
        continue;
      }
      total += 1;
      lastRow.set(obj.dispatchId, i);
      parsed.push(obj as Record<string, unknown>);
    } catch {
      // 坏行跳过（与 readPersistedSnapshots 同口径：一行坏数据不拖垮整个文件）。
      parsed.push(null);
    }
  }

  const endedAt = new Date(now).toISOString();
  let closed = 0;
  for (const [, idx] of lastRow) {
    const obj = parsed[idx];
    if (!obj) continue;
    const status = obj.status;
    if (status === 'running' || status === 'queued') {
      obj.status = 'failed';
      obj.endedAt = endedAt;
      obj.error = 'agent-server 重启，执行状态未知';
      lines[idx] = JSON.stringify(obj);
      closed += 1;
    }
  }
  if (closed > 0) {
    try {
      writeFileSync(filePath, lines.join('\n'), 'utf-8');
    } catch (err) {
      console.warn('[dispatch-ledger-repair] repair stale ledger failed:', err);
      return { closed: 0, total };
    }
  }
  return { closed, total };
}
