/**
 * Δ99：`pendingTasks` 必须跟着**在飞集合**变化，而不是只在入队时算一次。
 *
 * 修的缺陷：那份 `pending + running` 的过滤只写在 `addTaskItem` 一个处理器里，
 * 于是 `completeTask` / `failTask` 让任务离开在飞集合时**没人更新计数** ——
 * `pendingTasks` 在「任务完成」到「下一次入队」之间**永久偏高**。
 * （与 Δ97 的 `delegatedTasks` 同类：计数器不跟现实。）
 *
 * ⚠️ 夹具用**真实的** `taskQueue` reducer，不是手写的假实现 ——
 *   本轮已经栽过两次「夹具和被测对象对的不是同一件事」（Δ94 的码域、
 *   Δ95 的 typePrefix）。手写流转逻辑会有「我的假实现和真实现不一样」的风险。
 *
 * ⚠️ 任务对象必须带 `dependsOn: []`：真实 `failTask` 会遍历
 *   `t.dependsOn.includes(...)`，缺这个字段会直接抛 `undefined.includes` ——
 *   那是**崩溃**，不是红。
 */
import { describe, it, expect } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import taskQueueReducer, {
  addTaskItem,
  startTask,
  completeTask,
  failTask,
} from '../../slices/taskQueue.slice';
import teamRuntimeReducer, { selectNodeStatuses } from '../../slices/teamRuntime.slice';
import { teamRuntimeMiddleware } from '../teamRuntime.middleware';

const makeStore = () =>
  configureStore({
    reducer: { teamRuntime: teamRuntimeReducer, taskQueue: taskQueueReducer },
    middleware: (gDM) => gDM().concat(teamRuntimeMiddleware),
  });

const task = (id: string, assigneeId: string) => ({
  id,
  assigneeId,
  content: `任务 ${id}`,
  status: 'pending',
  dependsOn: [] as string[],
  createdAt: '2026-10-01T00:00:00.000Z',
});

const pendingOf = (store: ReturnType<typeof makeStore>, employeeId: string) =>
  selectNodeStatuses(store.getState())[employeeId]?.pendingTasks;

describe('Δ99 pendingTasks 跟着在飞集合走', () => {
  it('入队 1 → 开始 → **完成**后必须归 0（缺陷版本停在 1）', () => {
    const store = makeStore();

    store.dispatch(addTaskItem(task('t1', 'emp-a') as any));
    expect(pendingOf(store, 'emp-a')).toBe(1);

    // startTask 只是 pending → running，**仍在飞**，计数不该变。
    store.dispatch(startTask('t1'));
    expect(pendingOf(store, 'emp-a')).toBe(1);

    // ⚠️ 这一条是缺陷版本的死穴：completeTask 之后没有任何人重算，
    //   `pendingTasks` 会一直停在 1。
    store.dispatch(completeTask({ taskId: 't1', result: '完成' }));
    expect(pendingOf(store, 'emp-a')).toBe(0);
  });

  it('**失败**同样要减（failTask 走的不是 addTaskItem 那条路）', () => {
    const store = makeStore();
    store.dispatch(addTaskItem(task('t1', 'emp-a') as any));
    expect(pendingOf(store, 'emp-a')).toBe(1);

    store.dispatch(failTask({ taskId: 't1', error: '炸了' }));
    expect(pendingOf(store, 'emp-a')).toBe(0);
  });

  it('两件在飞，完成一件只剩一件', () => {
    const store = makeStore();
    store.dispatch(addTaskItem(task('t1', 'emp-a') as any));
    store.dispatch(addTaskItem(task('t2', 'emp-a') as any));
    expect(pendingOf(store, 'emp-a')).toBe(2);

    store.dispatch(startTask('t1'));
    store.dispatch(completeTask({ taskId: 't1', result: '完成' }));
    expect(pendingOf(store, 'emp-a')).toBe(1);
  });

  it('不同员工互不干扰（计数必须按 assigneeId 分开）', () => {
    const store = makeStore();
    store.dispatch(addTaskItem(task('t1', 'emp-a') as any));
    store.dispatch(addTaskItem(task('t2', 'emp-b') as any));

    store.dispatch(completeTask({ taskId: 't1', result: '完成' }));
    expect(pendingOf(store, 'emp-a')).toBe(0);
    expect(pendingOf(store, 'emp-b')).toBe(1);
  });

  it('级联失败一次清掉多件 —— 偏差不止 1，所以更要实时重算', () => {
    const store = makeStore();
    store.dispatch(addTaskItem(task('parent', 'emp-a') as any));
    // 依赖 parent：parent 失败时真实 failTask 会把它一起标 failed。
    store.dispatch(addTaskItem({
      ...task('child', 'emp-a'),
      dependsOn: ['parent'],
    } as any));
    expect(pendingOf(store, 'emp-a')).toBe(2);

    store.dispatch(failTask({ taskId: 'parent', error: '炸了' }));
    expect(pendingOf(store, 'emp-a')).toBe(0);
  });
});
