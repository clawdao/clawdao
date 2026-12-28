/**
 * cronBridge — listens to scheduled task due events from two paths and
 * enqueues them as TaskItems for the task queue.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出 listenForScheduledTaskResults +
 * listenForCronDueFromPiGateway + resyncCronRegistrations）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Two event sources are deduplicated:
 *  1. Rust scheduler → `task:scheduled:due` Tauri event
 *  2. Pi Gateway cron service → `cron:task:due` SSE channel
 *
 * Both are mapped to the same TaskItem shape and dispatched via
 * `taskQueueSlice.addTaskItem`.
 */
import { invoke } from '../tauri';
import { listen } from '@/services/tauri';
import { store } from '../../store';
import { addTaskItem } from '../../store/slices/taskQueue.slice';
import { listenForCronDueEvents, registerCronJob, unregisterCronJob, listRegisteredCronJobs } from '../cronRegistrationService';
import type { ChatRuntimePrefs } from '../chat/types';
import {
  buildTaskItem,
  markRecentTask,
  resolveTargetEmployeeId,
} from './cronBridge.helpers';
import { type RouterContext } from './types';

const SLOTS = {
  SCHEDULED_TASK: 'scheduled-task',
  CRON_SSE: 'cron-sse',
} as const;

interface ScheduledTaskDuePayload {
  id: string;
  name: string;
  content: string;
  triggerType: string;
  assigneeId: string | null;
  priority: string;
}

interface ScheduledTaskUpdatePayload {
  taskId: string;
  execId: string;
  status: string;
  name?: string;
  message?: string;
  error?: string;
}

interface CronDueEvent {
  taskId: string;
  name: string;
  content: string;
  assigneeId?: string | null;
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   * sidecar 的 cron 服务随到期事件一起下发 ⇒ 派工时原样带给 sidecar。
   */
  runtimePrefs?: ChatRuntimePrefs;
}

/**
 * Listen for `task:scheduled:due` events from the Rust scheduler and
 * `task:scheduled:update` for completion notifications.
 */
export async function startScheduledTaskListener(context: RouterContext): Promise<void> {
  try {
    const unlisten = await listen<ScheduledTaskDuePayload>('task:scheduled:due', (ev) => {
      const { id, name, content, assigneeId } = ev.payload;
      if (markRecentTask(context, id)) {
        console.log('[AgentRouter:cronBridge] Skipping duplicate task:scheduled:due for:', id);
        return;
      }
      try {
        const targetEmployeeId = resolveTargetEmployeeId(assigneeId);
        // ⭐ 2026-12-11 —— **不再捕获「此刻用户正在看的 CEO 会话」**：
        //   用户批注「全部用客户端的当前 CEO 会话，导致正在执行的会话被定时任务污染」。
        //   定时任务的通知改为落进**它自己的执行会话**（`taskQueue.slice.ts` 的 `notify`），
        //   所以这里刻意**不传** `originSessionId`。
        const taskItem = buildTaskItem(
          id,
          content,
          name,
          targetEmployeeId,
          'scheduler',
          'scheduled',
          null,
        );
        store.dispatch(addTaskItem(taskItem));
        console.log('[AgentRouter:cronBridge] Enqueued scheduled task for real execution:', name, '→', targetEmployeeId);
      } catch (err) {
        console.error('[AgentRouter:cronBridge] Failed to enqueue scheduled task:', err);
      }
    });
    context.unlisten.set(SLOTS.SCHEDULED_TASK, unlisten);

    // task:scheduled:update — only used for logging (processNextTask already reports results)
    await listen<ScheduledTaskUpdatePayload>('task:scheduled:update', (ev) => {
      const { status } = ev.payload;
      if (status === 'completed' || status === 'failed') {
        console.log('[AgentRouter:cronBridge] Scheduled task update:', ev.payload.name, '→', status);
      }
    });
  } catch (e) {
    console.warn('[AgentRouter:cronBridge] Failed to listen for scheduled task results:', e);
  }
}

/**
 * Listen for `cron:task:due` events from the Pi Gateway SSE channel.
 */
export function startCronSseListener(context: RouterContext): void {
  (async () => {
    try {
      const unsub = listenForCronDueEvents(async (event: CronDueEvent) => {
        if (markRecentTask(context, event.taskId)) {
          console.log('[AgentRouter:cronBridge] Skipping duplicate cron:task:due for:', event.taskId);
          return;
        }
        try {
          const targetEmployeeId = resolveTargetEmployeeId(event.assigneeId);
          // ⭐ 2026-12-11 —— 同上：不捕获当前 CEO 会话（通知只进任务自己的会话）。
          const taskItem = buildTaskItem(
            event.taskId,
            event.content,
            event.name,
            targetEmployeeId,
            'cron-scheduler',
            'cron',
            null,
            // ⭐ v1.0.35 / plan 133 —— 执行参数随事件带过来
            //   （否则无人值守任务必然审批超时，见 buildTaskItem 的注释）。
            event.runtimePrefs,
          );
          store.dispatch(addTaskItem(taskItem));
          console.log('[AgentRouter:cronBridge] Cron due (SSE):', event.name, '→', targetEmployeeId);
        } catch (err) {
          console.error('[AgentRouter:cronBridge] Failed to handle cron:task:due:', err);
        }
      });
      context.unlisten.set(SLOTS.CRON_SSE, unsub);
    } catch (e) {
      console.warn('[AgentRouter:cronBridge] Failed to listen for Pi Gateway cron due events:', e);
    }
  })();
}

/**
 * Re-register all active scheduled tasks with the Pi Gateway on startup.
 * Pi Gateway's cron service is in-memory only — registrations are lost on
 * restart, so this method walks the Rust DB and re-registers each one.
 */
export async function resyncCronRegistrations(): Promise<void> {
  try {
    const tasks = await invoke<Array<{
      id: string;
      name: string;
      content: string;
      triggerType: string;
      triggerConfig: Record<string, unknown>;
      assigneeId: string | null;
      enabled: boolean;
      status: string;
      /** ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。 */
      runtimePrefs?: ChatRuntimePrefs;
    }>>('scheduled_task_list_all');

    // ── Negative sync: clean up stale Pi Gateway entries ──
    // Tasks deleted without calling unregisterCronJob leave stale entries
    // in the Pi Gateway's in-memory cron service. Collect all Pi Gateway
    // job IDs and unregister any that no longer exist in the DB.
    const validIds = new Set((tasks || []).map((t) => t.id));
    const gatewayJobs = await listRegisteredCronJobs();
    const staleJobs = gatewayJobs.filter((j) => !validIds.has(j.taskId));
    for (const stale of staleJobs) {
      await unregisterCronJob(stale.taskId);
      console.log('[AgentRouter:cronBridge] Cleaned up stale cron entry:', stale.name, stale.taskId);
    }
    if (staleJobs.length > 0) {
      console.log(`[AgentRouter:cronBridge] Negative sync: cleaned ${staleJobs.length} stale cron entries`);
    }

    if (!tasks || tasks.length === 0) {
      console.log('[AgentRouter:cronBridge] No scheduled tasks to resync');
      return;
    }

    const active = tasks.filter((t) => t.enabled && (t.status === 'pending' || t.status === 'active'));
    console.log(`[AgentRouter:cronBridge] Resyncing ${active.length}/${tasks.length} active scheduled tasks with Agent服务`);

    for (const task of active) {
      registerCronJob({
        taskId: task.id,
        name: task.name,
        content: task.content,
        triggerType: task.triggerType as 'once' | 'interval' | 'cron',
        triggerConfig: task.triggerConfig,
        assigneeId: task.assigneeId,
        // ⭐ v1.0.35 / plan 133 —— 重新注册时**也要**带上执行参数
        //   （gateway 重启后内存里的注册全丢 ⇒ 少了这一项 ⇒ 恢复的任务会退回「无授权」）。
        runtimePrefs: task.runtimePrefs,
      }).then((ok) => {
        if (ok) {
          console.log('[AgentRouter:cronBridge] Resync registered:', task.name, task.id);
        }
      });
    }
  } catch (err) {
    console.warn('[AgentRouter:cronBridge] Failed to resync cron registrations (non-critical):', err);
  }
}
