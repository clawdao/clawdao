import type { Middleware } from '@reduxjs/toolkit';
import { addTaskItem } from '../slices/taskQueue.slice';
import {
  updateNodeStatus,
  setNodePendingTasks,
  incrementNodeDelegatedTasks,
  pushActivity,
  upsertDelegationChain,
  setOrgStatus,
  setOrgHealth,
} from '../slices/teamRuntime.slice';

/**
 * teamRuntimeMiddleware — watches taskQueue actions and mirrors
 * node status + delegation chain + activity stream into teamRuntime slice.
 */
export const teamRuntimeMiddleware: Middleware = (storeApi) => {
  /**
   * 「这个员工现在有几件在飞的活」= `pending` + `running`。
   *
   * ⚠️ plan 065 Δ99：抽成函数是因为**四个处理器都要它**。
   *   原来这份过滤只写在 `addTaskItem` 那一处，于是 `completeTask` /
   *   `failTask` 让任务离开在飞集合时，**计数没人更新** ——
   *   `pendingTasks` 在「任务完成」到「下一次入队」之间**永久偏高**。
   *   （与 Δ97 的 `delegatedTasks` 是同一类：计数器不跟现实。）
   *   口径只有一处 = 单一机制（coding-standards §10）；
   *   散在四个处理器里各写一遍，漏一处就会重现同一个 bug。
   */
  const countInFlight = (assigneeId: string): number => {
    const items = (storeApi.getState() as any)?.taskQueue?.items;
    if (!Array.isArray(items)) return 0;
    return items.filter(
      (t: any) => t.assigneeId === assigneeId && (t.status === 'pending' || t.status === 'running'),
    ).length;
  };

  /** 四个处理器共用的「同步在飞计数」动作。 */
  const syncPendingTasks = (assigneeId: string) => {
    storeApi.dispatch(
      setNodePendingTasks({ employeeId: assigneeId, pendingTasks: countInFlight(assigneeId) }),
    );
  };

  return (next) => (action) => {
    const result = next(action);
    const state = storeApi.getState();

    // Only react to actions we understand
    if (!action || typeof action !== 'object' || !('type' in action)) {
      return result;
    }
    const { type, payload } = action as { type: string; payload?: unknown };

    // === startTask: assignee → 'working' ===
    if (type === 'taskQueue/startTask') {
      const taskId: string = (action as any).payload;
      const task = (storeApi.getState() as any).taskQueue.items.find((t: any) => t.id === taskId);
      if (task) {
        storeApi.dispatch(
          updateNodeStatus({ employeeId: task.assigneeId, status: 'working', currentTaskId: task.id }),
        );
        syncPendingTasks(task.assigneeId);   // Δ99
        storeApi.dispatch(
          pushActivity({
            id: `task-start-${task.id}`,
            title: `任务开始：${task.content.slice(0, 60)}`,
            detail: `执行人：${task.assigneeId}`,
            level: 'info',
          }),
        );
      }
      return result;
    }

    // === completeTask: assignee → 'idle' ===
    if (type === 'taskQueue/completeTask') {
      const payloadObj = (action as any).payload as { taskId?: string };
      const taskId: string = payloadObj?.taskId ?? '';
      const task = (storeApi.getState() as any).taskQueue.items.find((t: any) => t.id === taskId);
      if (task) {
        storeApi.dispatch(
          updateNodeStatus({ employeeId: task.assigneeId, status: 'idle' }),
        );
        syncPendingTasks(task.assigneeId);   // Δ99：任务离开在飞集合，计数必须跟
        storeApi.dispatch(
          pushActivity({
            id: `task-done-${task.id}`,
            title: `任务完成：${task.content.slice(0, 60)}`,
            level: 'success',
          }),
        );
        if (task.delegationChain && task.delegationChain.length > 1) {
          storeApi.dispatch(
            upsertDelegationChain({
              rootTaskId: task.rootTaskId ?? task.id,
              chain: task.delegationChain,
              status: 'completed',
              startedAt: task.createdAt,
              updatedAt: new Date().toISOString(),
            }),
          );
        }
      }
      return result;
    }

    // === failTask: assignee → 'error' ===
    if (type === 'taskQueue/failTask') {
      const payloadObj = (action as any).payload as { taskId?: string; error?: string };
      const taskId: string = payloadObj?.taskId ?? '';
      const task = (storeApi.getState() as any).taskQueue.items.find((t: any) => t.id === taskId);
      if (task) {
        storeApi.dispatch(
          updateNodeStatus({ employeeId: task.assigneeId, status: 'error' }),
        );
        syncPendingTasks(task.assigneeId);   // Δ99
        storeApi.dispatch(
          pushActivity({
            id: `task-fail-${task.id}`,
            title: `任务失败：${task.content.slice(0, 60)}`,
            detail: payloadObj?.error,
            level: 'error',
          }),
        );
        if (task.delegationChain && task.delegationChain.length > 1) {
          storeApi.dispatch(
            upsertDelegationChain({
              rootTaskId: task.rootTaskId ?? task.id,
              chain: task.delegationChain,
              status: 'failed',
              startedAt: task.createdAt,
              updatedAt: new Date().toISOString(),
            }),
          );
        }
        (storeApi.dispatch as any)(setOrgHealth('degraded'));
      }
      return result;
    }

    // === addTaskItem (synchronous enqueue from CEO) ===
    if (type === addTaskItem.type) {
      const item = payload as { assigneeId: string; id: string };
      if (item?.assigneeId) {
        // Δ99：改用共用的 `countInFlight`，不再各写一份过滤。
        syncPendingTasks(item.assigneeId);
        storeApi.dispatch(
          pushActivity({
            id: `task-enq-${item.id}`,
            title: `任务入队`,
            level: 'info',
          }),
        );
      }
      return result;
    }

    // === delegateTask.fulfilled: record delegation chain ===
    if ((type as string).startsWith('taskQueue/delegate/fulfilled')) {
      const task = payload as { assigneeId: string; delegationChain?: string[]; rootTaskId?: string; id: string; createdAt: string };
      if (task?.delegationChain && task.delegationChain.length > 1) {
        storeApi.dispatch(
          upsertDelegationChain({
            rootTaskId: task.rootTaskId ?? task.id,
            chain: task.delegationChain,
            status: 'active',
            startedAt: task.createdAt,
            updatedAt: new Date().toISOString(),
          }),
        );
        // ⚠️ Δ97：这里原来自己算 `prev?.delegatedTasks ?? 0 + 1` 再传给
        //   `setNodeDelegatedTasks` —— 算式是错的（`+` 优先级高于 `??`，
        //   等于 `x ?? 1`），计数永远不增。现在**只报告"又发生了一次"**，
        //   算术由持有该状态的 reducer 独占（见 teamRuntime.slice.ts 注释）。
        //   顺带消掉了这里一次跨 dispatch 的读-改-写：`state` 是闭包快照。
        storeApi.dispatch(
          incrementNodeDelegatedTasks({
            employeeId: task.delegationChain[task.delegationChain.length - 2], // delegator
          }),
        );
        storeApi.dispatch(
          setOrgStatus('running'),
        );
        storeApi.dispatch(
          pushActivity({
            id: `delegate-${task.id}`,
            title: `任务委派`,
            detail: `${task.delegationChain.join(' → ')}`,
            level: 'info',
          }),
        );
      }
      return result;
    }

    return result;
  };
};

export default teamRuntimeMiddleware;
