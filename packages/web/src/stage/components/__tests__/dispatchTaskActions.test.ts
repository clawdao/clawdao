/**
 * `stage/components/__tests__/dispatchTaskActions.test.ts`
 *
 * —— v1.0.39 · 真机 2026-12-11 21:13「点『查看执行 →』点了没反应」的行为守卫。
 *
 * ── 用户现场 ────────────────────────────────────────────────────────────────
 *   老板页右栏「任务」Tab：派工条目在（Codey / Rusty「进行中」），
 *   点「查看执行 →」**点了没反应**（用户批注 1）。
 *
 * ── 本文件钉住的是**行为**，不是函数名 ───────────────────────────────────────
 *   · 顺序契约：**先切视图 + 选中**，再 await 补数据
 *     （反过来就是「点了半天没反应」——真机症状）；
 *   · 缺 `employeeSessionKey` ⇒ **必须给可见提示**，不许静默 return；
 *   · 补数据失败 ⇒ 视图**已经切过去了**，且**必须有提示**（不许无声无息）。
 *
 *   ⇒ 谁把「先切视图」改回「先 await 数据」，本文件立刻红。
 */

import { describe, it, expect, vi } from 'vitest';
import {
  openDispatchTaskSession,
  viewTaskSession,
  type DispatchTaskActionDeps,
} from '../dispatchTaskActions';
import type { DispatchItem } from '../../../store/slices/dispatch.slice';

const TASK_KEY = 'clawdao:employee:emp-codey:aa3f701b-c8ab-451b-80a9-3df59ed47793';

/** 一条派工快照（字段形状同 `/api/dispatches/active`）。 */
function makeItem(partial: Partial<DispatchItem> = {}): DispatchItem {
  return {
    dispatchId: 'd-1',
    sessionKey: 'clawdao:ceo:ceo-1',
    employeeId: 'emp-codey',
    employeeName: 'Codey',
    employeeSessionKey: TASK_KEY,
    projectId: 'proj-clawdao',
    projectPath: '/Users/x/Projects/clawdao',
    taskTitle: '扫描项目在 Windows 下的兼容性',
    startedAt: '2026-12-11T13:13:52.000Z',
    status: 'running',
    ...partial,
  } as DispatchItem;
}

/** 记录调用顺序的依赖桩。 */
function makeDeps(over: Partial<DispatchTaskActionDeps> = {}) {
  const calls: string[] = [];
  const deps: DispatchTaskActionDeps = {
    switchSession: (id) => {
      calls.push(`switch:${id}`);
    },
    ensureLoaded: async (arg) => {
      calls.push(`ensure:${arg.sessionKey}`);
    },
    navigateToSessions: () => {
      calls.push('navigate');
    },
    notify: (message, kind) => {
      calls.push(`notify:${kind}:${message}`);
    },
    ...over,
  };
  return { deps, calls };
}

describe('⭐ 派工「查看执行 →」必须有反应（真机 2026-12-11 批注 1）', () => {
  it('先切视图 + 选中，再补数据（顺序是契约）', async () => {
    const { deps, calls } = makeDeps();

    await openDispatchTaskSession(makeItem(), deps);

    expect(calls).toEqual([
      `switch:${TASK_KEY}`,
      'navigate',
      `ensure:${TASK_KEY}`,
    ]);
    // ⭐ 关键：切视图发生在 await 之前 ⇒ 「点了立刻有反应」。
    expect(calls.indexOf('navigate')).toBeLessThan(calls.indexOf(`ensure:${TASK_KEY}`));
  });

  it('补数据时把派工快照的应用信息带下去（fix-53 的分组依据）', async () => {
    const ensureLoaded = vi.fn(async () => undefined);
    const { deps } = makeDeps({ ensureLoaded });

    await openDispatchTaskSession(
      makeItem({ projectId: 'proj-clawdao', projectPath: '/Users/x/Projects/clawdao' }),
      deps,
    );

    expect(ensureLoaded).toHaveBeenCalledWith({
      sessionKey: TASK_KEY,
      projectId: 'proj-clawdao',
      projectPath: '/Users/x/Projects/clawdao',
    });
  });

  it('⭐⭐ 缺 employeeSessionKey ⇒ 可见提示，且**不**静默返回', async () => {
    const { deps, calls } = makeDeps();

    await openDispatchTaskSession(makeItem({ employeeSessionKey: undefined }), deps);

    // 有提示（error 级）
    expect(calls.some((c) => c.startsWith('notify:error:'))).toBe(true);
    // 没有会话可切 ⇒ 不该乱切
    expect(calls.some((c) => c.startsWith('switch:'))).toBe(false);
    expect(calls.some((c) => c.startsWith('ensure:'))).toBe(false);
  });

  it('⭐⭐ 补数据失败 ⇒ 视图已经切过去了，且必须给提示（不许无声无息）', async () => {
    const { deps, calls } = makeDeps({
      ensureLoaded: async () => {
        throw new Error('sidecar 还没读到这条会话');
      },
    });

    await openDispatchTaskSession(makeItem(), deps);

    expect(calls).toContain('navigate');
    expect(calls.some((c) => c.startsWith('notify:error:'))).toBe(true);
  });

  it('viewTaskSession：切会话 + 切视图（工作流任务那条路径同样不许「点了没反应」）', () => {
    const { deps, calls } = makeDeps();

    viewTaskSession('clawdao:session:abc', deps);

    expect(calls).toEqual(['switch:clawdao:session:abc', 'navigate']);
  });
});
