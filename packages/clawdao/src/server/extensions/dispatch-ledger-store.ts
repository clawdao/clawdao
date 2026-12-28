/**
 * `extensions/dispatch-ledger-store.ts` — v1.0.39 / plan 190 ③a：
 * **派工台账的落盘读写**（`~/.clawdao/dispatches.jsonl`）。
 *
 * ## 为什么拆出来
 *
 * `dispatch-async.ts` 在 plan 190 之前已经 **875 行**（> 800 硬门禁），
 * 而 plan 190 要往里加「派工墙钟上限」的接线 ⇒ 必须先拆。
 *
 * 「落盘读写」与「派工生命周期」是**两件不同的事**（coding-standards §1.1）：
 * 前者只管 JSONL 文件（轮转 / TTL / 去重读回），后者只管在途单与回报。
 *
 * ## 真机背景（这份文件为什么重要）
 *
 * 2026-10-31 18:53：应用重启后「任务」Tab 一条派工都没有，而 CEO 会话里明明还挂着
 * 18:36 的「员工回报 · Jason · 失败」。根因：快照只在**进程内存**里 ⇒ sidecar 一重启就清空。
 *
 * ⇒ 每条 started / settled 各追加一行；读时合并「内存 + 落盘（24h）」，
 * 按 dispatchId 去重（内存覆盖落盘，状态更新）。
 *
 * ⚠️ 测试环境（`NODE_ENV=test`）**不落盘** —— 否则跑一遍测试就会把
 *   fake 派工写进用户真实的 `~/.clawdao/` 里。
 *
 * @module server/extensions/dispatch-ledger-store
 */

import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getClawdaoConfigHome } from '../paths';
import type { DispatchSnapshot } from './dispatch-snapshot';

/** 落盘开关（测试环境不落盘，避免污染用户真实数据目录）。 */
export const PERSIST_ENABLED = process.env.NODE_ENV !== 'test';

/** 落盘记录的 TTL（24 小时）。 */
export const PERSIST_TTL_MS = 24 * 60 * 60 * 1000;

/** 读回时最多取多少条。 */
export const PERSIST_MAX_ROWS = 50;

/** 超过这个字节数就轮转。 */
export const PERSIST_MAX_BYTES = 1_000_000;

/** 台账文件路径（`~/.clawdao/dispatches.jsonl`）。 */
export function dispatchLogPath(): string {
  return resolve(getClawdaoConfigHome(), 'dispatches.jsonl');
}

/**
 * 追加一条快照到台账（失败只警告，**绝不**让派工失败）。
 */
export function persistSnapshot(snapshot: DispatchSnapshot): void {
  if (!PERSIST_ENABLED) return;
  const file = dispatchLogPath();
  try {
    // 简单轮转：超过 1MB ⇒ 只留最后 200 行（派工记录不是审计日志，不需要无限保留）
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      /* 文件还不存在 */
    }
    if (size > PERSIST_MAX_BYTES) {
      const kept = readFileSync(file, 'utf-8')
        .split('\n')
        .filter((line) => line.trim())
        .slice(-200)
        .join('\n');
      writeFileSync(file, kept ? kept + '\n' : '', 'utf-8');
    }
    appendFileSync(file, JSON.stringify(snapshot) + '\n', 'utf-8');
  } catch (err) {
    console.warn('[dispatch-ledger-store] persist snapshot failed:', err);
  }
}

/**
 * 读落盘记录：同一 dispatchId 取**最后一条**（settled 覆盖 started）。
 */
export function readPersistedSnapshots(now = Date.now()): DispatchSnapshot[] {
  if (!PERSIST_ENABLED) return [];
  let raw = '';
  try {
    raw = readFileSync(dispatchLogPath(), 'utf-8');
  } catch {
    return [];
  }
  if (!raw) return [];
  const byId = new Map<string, DispatchSnapshot>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as DispatchSnapshot;
      if (!parsed?.dispatchId) continue;
      byId.set(parsed.dispatchId, parsed);
    } catch {
      /* 坏行跳过（不因为一行坏数据让整个列表消失） */
    }
  }
  const cutoff = now - PERSIST_TTL_MS;
  return [...byId.values()]
    .filter((it) => {
      const at = it.endedAt ?? it.startedAt;
      return at ? new Date(at).getTime() >= cutoff : false;
    })
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .slice(0, PERSIST_MAX_ROWS);
}
