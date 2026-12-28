/**
 * 左栏「员工」Tab 角标口径 —— v1.0.38 真机 bug（用户 2026-12-08 截图）。
 *
 * ── 现象 ─────────────────────────────────────────────────────────────
 * 「员工」列表里明明有 **2 条进行中的派工**（会话行各自显示 2），
 * 但左侧轨道「员工」Tab 上只有 **1**。
 *
 * ── 旧口径（错的）──────────────────────────────────────────────────
 * `App.tsx` 里：
 *   ```
 *   new Set(runningDispatchItems.map(d => d.employeeSessionKey)
 *     .filter(k => typeof k === 'string' && k.length > 0)).size
 *   ```
 * 两条毛病，任一条都会让数字变小：
 *   ① **按 `employeeSessionKey` 去重** ⇒ 同一员工 / 同一任务会话上的 2 单只算 1；
 *   ② **缺 key 的条目被整条丢掉** ⇒ 那一单不但不算 1，而是算 0。
 * 而「列表」那两侧（`SessionSidebar` 的会话行、`right-panel` 的员工行）
 * 都是**按单计数**（running + queued 逐条数）⇒ 同一屏上两个数字对不上。
 *
 * ── 新口径（本测试钉住的）───────────────────────────────────────────
 * 「在途派工**单数**」+「在跑的会话数」，与列表侧同源同口径：
 * 一条在途派工算一单，不按员工去重、不缺 key 就丢。
 */
import { describe, expect, it } from 'vitest';

import {
  computeEmployeeTabBadgeCount,
  countRunningDispatches,
  isRunningDispatch,
  type DispatchItem,
} from '../dispatch.slice';

function item(patch: Partial<DispatchItem> & { dispatchId: string }): DispatchItem {
  return {
    sessionKey: 'clawdao:ceo:ceo-1',
    employeeId: 'emp-1',
    employeeName: 'Zuckerberg',
    taskTitle: '任务',
    startedAt: '2026-12-08T16:13:10.647Z',
    status: 'running',
    ...patch,
  };
}

describe('isRunningDispatch —— 「在途」的唯一判据', () => {
  it('running / queued 算在途，done / failed 不算', () => {
    expect(isRunningDispatch({ status: 'running' } as DispatchItem)).toBe(true);
    expect(isRunningDispatch({ status: 'queued' } as DispatchItem)).toBe(true);
    expect(isRunningDispatch({ status: 'done' } as DispatchItem)).toBe(false);
    expect(isRunningDispatch({ status: 'failed' } as DispatchItem)).toBe(false);
    expect(isRunningDispatch(undefined)).toBe(false);
  });
});

describe('countRunningDispatches —— 按「单」计数，不按员工去重', () => {
  it('⭐⭐ 同一员工的 2 单在途 ⇒ 2（旧口径会去重成 1）', () => {
    const items = [
      item({
        dispatchId: 'd-1',
        employeeId: 'emp-1',
        employeeSessionKey: 'clawdao:employee:emp-1',
      }),
      item({
        dispatchId: 'd-2',
        employeeId: 'emp-1',
        employeeSessionKey: 'clawdao:employee:emp-1',
      }),
    ];
    expect(countRunningDispatches(items)).toBe(2);
  });

  it('⭐ 缺 employeeSessionKey 的在途单也要算（旧口径算 0）', () => {
    const items = [
      item({ dispatchId: 'd-1', employeeSessionKey: 'clawdao:employee:emp-1:s1' }),
      item({ dispatchId: 'd-2' }), // 重启后从落盘快照恢复、没有任务会话 key
    ];
    expect(countRunningDispatches(items)).toBe(2);
  });

  it('done / failed 不计入；queued 计入', () => {
    const items = [
      item({ dispatchId: 'd-1', status: 'running' }),
      item({ dispatchId: 'd-2', status: 'queued' }),
      item({ dispatchId: 'd-3', status: 'done', endedAt: '2026-12-08T16:20:19.031Z' }),
      item({ dispatchId: 'd-4', status: 'failed', error: 'x' }),
    ];
    expect(countRunningDispatches(items)).toBe(2);
  });

  it('空 / 未加载 ⇒ 0（不许抛）', () => {
    expect(countRunningDispatches(undefined)).toBe(0);
    expect(countRunningDispatches([])).toBe(0);
  });
});

describe('computeEmployeeTabBadgeCount —— 左栏「员工」角标', () => {
  it('⭐⭐ 验收：同一员工 2 个在途派工 ⇒ 角标 = 2', () => {
    const badge = computeEmployeeTabBadgeCount({
      runningSessionCount: 0,
      dispatchItems: [
        item({
          dispatchId: 'd-1',
          employeeId: 'emp-1',
          employeeSessionKey: 'clawdao:employee:emp-1',
        }),
        item({
          dispatchId: 'd-2',
          employeeId: 'emp-1',
          employeeSessionKey: 'clawdao:employee:emp-1',
        }),
      ],
    });
    expect(badge).toBe(2);
  });

  it('在跑的会话数 + 在途派工单数（两个数据源都算，互不去重）', () => {
    const badge = computeEmployeeTabBadgeCount({
      runningSessionCount: 1,
      dispatchItems: [
        item({ dispatchId: 'd-1', status: 'running' }),
        item({ dispatchId: 'd-2', status: 'queued' }),
        item({ dispatchId: 'd-3', status: 'done' }),
      ],
    });
    expect(badge).toBe(3);
  });

  it('都没有 ⇒ 0（不渲染角标）', () => {
    expect(computeEmployeeTabBadgeCount({ runningSessionCount: 0 })).toBe(0);
    expect(computeEmployeeTabBadgeCount({ runningSessionCount: 0, dispatchItems: [] })).toBe(0);
  });
});
