/**
 * Δ97：`delegatedTasks` 必须**真的累加**。
 *
 * 修的缺陷：`teamRuntime.middleware.ts` 里
 *   `state.teamRuntime.nodeStatuses[id]?.delegatedTasks ?? 0 + 1`
 * 由于 `+` 的优先级高于 `??`，它实际被解析成 `x ?? (0 + 1)` = `x ?? 1` ——
 * 只要 `x` 存在（**哪怕是 0**，而 0 不是 nullish），计数就永远停在原地。
 *
 * 为什么这个用例写得这么"笨"（连点三次）：
 *   缺陷版本下，**第一次**派工的值是**对的**（`undefined ?? 1` = 1）。
 *   只断言一次的话，缺陷版本**照样通过** ——
 *   而这正是"计数器看起来在工作、其实永远不长"这类 bug 能活下来的原因。
 *
 * ⚠️ 本文件是这个中间件的第一条测试（此前 `store/middleware/__tests__/` 整个不存在）。
 *   所以除了「计数会涨」，还钉住「只有**一次**派工动作产生**一次**自增」——
 *   否则一个"每次派工自增两次"的实现也能在只涨不看涨法的测试里蒙混过去。
 */
import { describe, it, expect } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import teamRuntimeReducer, {
  selectNodeStatuses,
  updateNodeStatus,
  incrementNodeDelegatedTasks,
} from '../../slices/teamRuntime.slice';
import { teamRuntimeMiddleware } from '../teamRuntime.middleware';

const makeStore = () =>
  configureStore({
    reducer: { teamRuntime: teamRuntimeReducer },
    middleware: (gDM) => gDM().concat(teamRuntimeMiddleware),
  });

/** 模拟一次 `taskQueue/delegate/fulfilled`，chain 表示「谁 → … → 谁」 */
const delegateFulfilled = (id: string, chain: string[]) => ({
  type: 'taskQueue/delegate/fulfilled',
  payload: {
    id,
    createdAt: '2026-10-01T00:00:00.000Z',
    rootTaskId: id,
    assigneeId: chain[chain.length - 1],
    delegationChain: chain,
  },
});

describe('Δ97 delegatedTasks 计数', () => {
  it('连派三次必须累加到 3（缺陷版本停在 1）', () => {
    const store = makeStore();
    // 员工先有节点状态 —— 这让 `delegatedTasks` 是 **0** 而不是 undefined，
    // 也就是最容易被 `?? ` 漏掉的那种情况。
    store.dispatch(updateNodeStatus({ employeeId: 'boss', status: 'working' }));

    store.dispatch(delegateFulfilled('t1', ['boss', 'emp-a']));
    expect(selectNodeStatuses(store.getState()).boss!.delegatedTasks).toBe(1);

    store.dispatch(delegateFulfilled('t2', ['boss', 'emp-b']));
    expect(selectNodeStatuses(store.getState()).boss!.delegatedTasks).toBe(2);

    store.dispatch(delegateFulfilled('t3', ['boss', 'emp-c']));
    // ⚠️ 这一条就是缺陷版本的死穴：它给 1。
    expect(selectNodeStatuses(store.getState()).boss!.delegatedTasks).toBe(3);
  });

  it('从 0 起步（没有节点状态时）第一次自增到 1', () => {
    const store = makeStore();
    store.dispatch(delegateFulfilled('t1', ['boss', 'emp-a']));
    expect(selectNodeStatuses(store.getState()).boss!.delegatedTasks).toBe(1);
  });

  it('一个派工动作只自增**一次**（不能顺手把别的节点也加了）', () => {
    const store = makeStore();
    store.dispatch(delegateFulfilled('t1', ['boss', 'mid', 'emp-a']));

    // chain 是 [boss, mid, emp-a]，倒数第二个是 mid = 真正的委派方。
    // boss 是链子的起点，**不该**被记成「又派出去一个」。
    const statuses = selectNodeStatuses(store.getState());
    expect(statuses.mid!.delegatedTasks).toBe(1);
    expect(statuses.boss).toBeUndefined();
  });

  it('reducer 单独用也成立：算术住在状态自己家里，不依赖调用方', () => {
    const store = configureStore({ reducer: { teamRuntime: teamRuntimeReducer } });
    store.dispatch(incrementNodeDelegatedTasks({ employeeId: 'solo' }));
    store.dispatch(incrementNodeDelegatedTasks({ employeeId: 'solo' }));
    store.dispatch(incrementNodeDelegatedTasks({ employeeId: 'solo' }));
    expect(selectNodeStatuses(store.getState()).solo!.delegatedTasks).toBe(3);
  });

  it('只碰 delegatedTasks，不许顺手改同级的其他字段', () => {
    // ⚠️ 写这条是因为发现了一个**覆盖缺口**：
    //   在写它之前，一个「顺手把 pendingTasks 也 +1 了」的实现
    //   在上面 4 条里**全绿** —— 因为没人断言过 pendingTasks。
    //   派工只该影响 `delegatedTasks`；`pendingTasks` 归 `setNodePendingTasks` 管。
    const store = makeStore();
    store.dispatch(updateNodeStatus({ employeeId: 'boss', status: 'working' }));
    const before = selectNodeStatuses(store.getState()).boss!;

    store.dispatch(delegateFulfilled('t1', ['boss', 'emp-a']));
    const after = selectNodeStatuses(store.getState()).boss!;

    expect(after.delegatedTasks).toBe(before.delegatedTasks + 1);
    expect(after.pendingTasks).toBe(before.pendingTasks);
    expect(after.status).toBe(before.status);
  });
});
