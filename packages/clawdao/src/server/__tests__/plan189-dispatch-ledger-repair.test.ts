/**
 * src/server/__tests__/plan189-dispatch-ledger-repair.test.ts
 *
 * v1.0.39 / plan 189 —— **派工台账的遗留 running 收口**。
 *
 * ## 真机取证（2026-12-13，`~/.clawdao/dispatches.jsonl`）
 *
 * 台账 668KB / 392 条 `running` 记录从未关闭（同一员工单名下 245 条）。
 * 根因：每条 started / settled 各追加一行，但「进程被杀 / 断电 / 崩溃」时
 * settled 行永远没写出来 ⇒ 磁盘上永远停在 running。
 *
 * 读侧（`listActiveDispatches`）早有显示兜底（plan 145：重启后 running
 * 标失败），但**落盘本身**没人收 —— 文件只会越积越脏，任何绕过读侧合并
 * 的新消费方（统计 / 导出 / 外部脚本）都会踩坑。
 *
 * ⇒ `repairStaleDispatchLedger()`：sidecar **启动时**（此刻 inflight 必为空，
 *   任何 running 都属于上一世）把每个 dispatchId 的**最后一行**若仍是
 *   running / queued，就地改写为 failed（与读侧同一段文案）。
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-D1 | 最后一行是 running / queued ⇒ 就地关闭（status=failed + endedAt + error） |
 * | G-D2 | 最后一行已是 done / failed ⇒ 不动 |
 * | G-D3 | 中间历史行的 running 不动（只看每单最后一行） |
 * | G-D4 | 坏行（非 JSON）原样保留 |
 * | G-D5 | 无变化时不写文件 |
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { repairStaleDispatchLedger } from '../extensions/dispatch-ledger-repair';

function tmpLedger(rows: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'plan189-ledger-'));
  const file = join(dir, 'dispatches.jsonl');
  writeFileSync(
    file,
    rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n',
    'utf-8',
  );
  return file;
}

function row(id: string, status: string, extra: Record<string, unknown> = {}) {
  return {
    dispatchId: id,
    sessionKey: `clawdao:ceo:${id}`,
    employeeId: 'e1',
    employeeName: 'Zuckerberg',
    taskTitle: '测试任务',
    status,
    startedAt: '2026-12-12T10:00:00.000Z',
    ...extra,
  };
}

describe('G-D1 — 最后一行是 running / queued ⇒ 就地关闭', () => {
  test('⭐ running 被改写为 failed（endedAt / error 都补上）', () => {
    const file = tmpLedger([row('a', 'running'), row('b', 'running')]);
    const now = new Date('2026-12-13T04:00:00.000Z').getTime();
    const result = repairStaleDispatchLedger(file, now);
    expect(result.closed).toBe(2);
    expect(result.total).toBe(2);
    const lines = readFileSync(file, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    for (const line of lines) {
      expect(line.status).toBe('failed');
      expect(line.endedAt).toBe('2026-12-13T04:00:00.000Z');
      expect(line.error).toContain('重启');
    }
  });

  test('⭐ queued 同样关闭（plan 177：重启后队列已经没了）', () => {
    const file = tmpLedger([row('q', 'queued')]);
    const result = repairStaleDispatchLedger(file, Date.now());
    expect(result.closed).toBe(1);
    const line = JSON.parse(readFileSync(file, 'utf-8').trim());
    expect(line.status).toBe('failed');
  });
});

describe('G-D2 / G-D3 — 已终态的不动；历史行不动', () => {
  test('⭐ 最后一行是 done / failed ⇒ 原样', () => {
    const file = tmpLedger([
      row('done1', 'done', { endedAt: '2026-12-12T11:00:00.000Z' }),
      row('fail1', 'failed', { endedAt: '2026-12-12T11:00:00.000Z', error: 'x' }),
    ]);
    const result = repairStaleDispatchLedger(file, Date.now());
    expect(result.closed).toBe(0);
    expect(readFileSync(file, 'utf-8')).toContain('"status":"done"');
  });

  test('⭐ 同一单先 running 后 done ⇒ 只看最后一行，历史 running 行原样保留', () => {
    const file = tmpLedger([row('e', 'running'), row('e', 'done', { endedAt: '2026-12-12T11:00:00.000Z' })]);
    const result = repairStaleDispatchLedger(file, Date.now());
    expect(result.closed).toBe(0);
    const lines = readFileSync(file, 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0].status).toBe('running');
    expect(lines[1].status).toBe('done');
  });
});

describe('G-D4 / G-D5 — 坏行保留；无变化不写', () => {
  test('⭐ 坏行原样保留，不影响其余行的修复', () => {
    const file = tmpLedger([row('a', 'running'), '{"dispatchId": broken', row('b', 'done', {})]);
    const result = repairStaleDispatchLedger(file, Date.now());
    expect(result.closed).toBe(1);
    const raw = readFileSync(file, 'utf-8');
    expect(raw).toContain('{"dispatchId": broken');
    expect(raw).toContain('"status":"failed"');
  });

  test('⭐ 全部已是终态 ⇒ 文件一个字节都不动', () => {
    const file = tmpLedger([row('a', 'done', { endedAt: '2026-12-12T11:00:00.000Z' })]);
    const before = readFileSync(file, 'utf-8');
    const result = repairStaleDispatchLedger(file, Date.now());
    expect(result.closed).toBe(0);
    expect(readFileSync(file, 'utf-8')).toBe(before);
  });
});
