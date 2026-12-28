/**
 * v2.10 调度任务 Thunks — 统一任务中心
 * 所有调度任务（定时/周期/Cron）通过这些 thunk 与 Rust/SQLite 交互
 */
import { createAsyncThunk } from '@reduxjs/toolkit';
import { invoke } from '@/services/tauri';
import {
  registerCronJob,
  unregisterCronJob,
  updateCronJob,
} from '../../services/cronRegistrationService';
// ⭐ v1.0.35 / plan 133 —— 执行参数复用**会话输入框**的契约（`ChatRuntimePrefs`）
//   ⇒ 定时任务与交互回合语义逐字段一致（单一机制，coding-standards §10）。
import type { ChatRuntimePrefs } from '../../services/chat/types';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface TriggerConfig {
  intervalSeconds?: number;
  onceAt?: string;
  cronExpression?: string;
}

export interface ScheduledTask {
  id: string;
  orgId: string;
  name: string;
  content: string;
  triggerType: 'once' | 'interval' | 'cron';
  triggerConfig: TriggerConfig;
  assigneeId?: string;
  priority: 'low' | 'normal' | 'high';
  channel?: string;
  enabled: boolean;
  status: 'pending' | 'active' | 'completed' | 'failed' | 'cancelled';
  lastRun?: string;
  nextRun?: string;
  runCount: number;
  failCount: number;
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   *
   * 与会话输入框同一个契约（`ChatRuntimePrefs`）⇒ 定时任务「继承」了用户在
   * 输入框里选的能力与授权 ⇒ 无人值守执行不再审批超时。
   */
  runtimePrefs?: ChatRuntimePrefs;
  createdAt: string;
  updatedAt: string;
}

export interface TaskExecution {
  id: string;
  taskId: string;
  startedAt: string;
  finishedAt?: string;
  /**
   * ⭐ 2026-12-11 —— 加 `cancelled`（承接单的执行记录会有「服务端已结算 / 不再执行」这一态；
   * 定时任务的历史里目前不会出现）。
   */
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  result?: string;
  error?: string;
  durationSeconds?: number;
  /**
   * ⭐ v1.0.35 / plan 134 —— **这次执行用的会话 key**（可寻址到那次员工会话）。
   *
   * ⚠️ 存量记录没有 ⇒ `null`/`undefined` ⇒ 界面**不显示**「查看会话」按钮。
   */
  sessionKey?: string | null;
}

// ── Thunks ────────────────────────────────────────────────────────────────────

export const loadScheduledTasks = createAsyncThunk(
  'taskCenter/loadScheduledTasks',
  async (params: { orgId?: string } = {}, { rejectWithValue }) => {
    try {
      // If orgId specified, use org-specific command; otherwise use global list_all
      if (params.orgId) {
        const tasks = await invoke<ScheduledTask[]>('scheduled_task_list', { orgId: params.orgId });
        return tasks || [];
      }
      // Global: list all scheduled tasks
      const tasks = await invoke<ScheduledTask[]>('scheduled_task_list_all');
      return tasks || [];
    } catch (err: any) {
      // ⚠️ 只留 `warn` + 一句人话：原实现把每条任务都 `console.log` 一遍
      //   （含 id/status），既污染控制台（A8 要求 0 error/0 warn），
      //   又把内部标识打出去。失败信息走 `rejectWithValue`，由界面统一转人话。
      console.warn('[taskCenter] loadScheduledTasks failed');
      return rejectWithValue(err?.message || 'Failed to load scheduled tasks');
    }
  }
);

export const createScheduledTask = createAsyncThunk(
  'taskCenter/createScheduledTask',
  async (input: {
    orgId: string;
    name: string;
    content: string;
    triggerType: 'once' | 'interval' | 'cron';
    triggerConfig: TriggerConfig;
    assigneeId?: string;
    priority?: 'low' | 'normal' | 'high';
    channel?: string;
    /** ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。 */
    runtimePrefs?: ChatRuntimePrefs;
  }, { rejectWithValue }) => {
    try {
      const task = await invoke<ScheduledTask>('scheduled_task_create', { input });
      // ⭐ v1.0.35 / plan 133 —— **立刻**注册进 gateway 的内存 cron。
      //   ⚠️ 以前这一步缺了 ⇒ 新建的定时任务要等 gateway 重启 / 重连才第一次触发
      //   （`rehydrateCronJobsFromDb` 或 `resyncCronRegistrations` 兜底）⇒
      //   「建完不跑」是必然的。
      //   ⇒ 现在建完就注册 ⇒ **并且把执行参数一起带上**（否则到点时又变回「无授权」）。
      //   注册失败**不阻断建任务**（DB 里的定义已经落库 ⇒ gateway 重启会恢复）。
      await registerCronJob({
        taskId: task.id,
        name: task.name,
        content: task.content,
        triggerType: task.triggerType,
        triggerConfig: task.triggerConfig as unknown as Record<string, unknown>,
        assigneeId: task.assigneeId ?? null,
        runtimePrefs: task.runtimePrefs ?? input.runtimePrefs,
      });
      return task;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to create scheduled task');
    }
  }
);

export const updateScheduledTask = createAsyncThunk(
  'taskCenter/updateScheduledTask',
  async (input: {
    id: string;
    name?: string;
    content?: string;
    triggerType?: 'once' | 'interval' | 'cron';
    triggerConfig?: TriggerConfig;
    assigneeId?: string;
    priority?: 'low' | 'normal' | 'high';
    enabled?: boolean;
    /** ⭐ v1.0.35 / plan 133 —— 执行参数（`undefined` = 不改）。 */
    runtimePrefs?: ChatRuntimePrefs;
  }, { rejectWithValue }) => {
    try {
      const task = await invoke<ScheduledTask>('scheduled_task_update', { input });
      // ⭐ v1.0.35 / plan 133 —— 改完**同步** gateway 的内存 cron（含执行参数）。
      //   不做这一步 ⇒ 改了授权/技能但下次触发仍是旧的那份 ⇒ 用户会以为「没生效」。
      //   失败不阻断（DB 已更新 ⇒ gateway 重启会恢复）。
      await updateCronJob({
        taskId: task.id,
        name: task.name,
        content: task.content,
        triggerType: task.triggerType,
        triggerConfig: task.triggerConfig as unknown as Record<string, unknown>,
        assigneeId: task.assigneeId ?? null,
        runtimePrefs: task.runtimePrefs ?? input.runtimePrefs,
      });
      return task;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update scheduled task');
    }
  }
);

export const deleteScheduledTask = createAsyncThunk(
  'taskCenter/deleteScheduledTask',
  async (id: string, { rejectWithValue, dispatch }) => {
    try {
      // ⭐ plan 122 W6 / 设计底稿 §5③ —— **删除三步清理**（三步缺一 ⇒「删了还在跑」）。
      //
      //   ① DB 定义 + 执行记录：`scheduled_task_delete`（sidecar 侧连带删 `task_executions`）
      //   ② Pi Gateway **内存 cron**：`unregisterCronJob`（不注销 ⇒ 到点仍会发
      //      `cron:task:due` ⇒ 任务复活）
      //   ③ **运行中/排队中的队列实例**：`cancelTasksByScheduledId`
      //      （旧的 `taskQueue.cancelScheduledTaskRemote` 只做 ②+①，**没清队列**）
      //
      // ⚠️ 顺序：先清「会再生的入口」（② 内存 cron）→ 再删定义（①）→ 最后清队列实例（③）。
      //    反过来的话，删除期间到点触发的那一次会重新入队 ⇒ 残留。
      await unregisterCronJob(id);
      await invoke('scheduled_task_delete', { id });
      // ③ 运行中队列实例 —— 从 taskQueue 里摘掉所有关联条目（同步 reducer，不会失败）。
      const { cancelTasksByScheduledId } = await import('../../store/slices/taskQueue.slice');
      dispatch(cancelTasksByScheduledId(id));
      return id;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to delete scheduled task');
    }
  }
);

export const toggleScheduledTask = createAsyncThunk(
  'taskCenter/toggleScheduledTask',
  async ({ id, enabled }: { id: string; enabled: boolean }, { rejectWithValue }) => {
    try {
      const task = await invoke<ScheduledTask>('scheduled_task_toggle', { id, enabled });
      return task;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to toggle scheduled task');
    }
  }
);

export const loadTaskExecutions = createAsyncThunk(
  'taskCenter/loadTaskExecutions',
  async ({ taskId, limit }: { taskId: string; limit?: number }, { rejectWithValue }) => {
    try {
      const executions = await invoke<TaskExecution[]>('scheduled_task_list_executions', {
        taskId,
        limit: limit ?? 50,
      });
      return { taskId, executions };
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to load task executions');
    }
  }
);

export const triggerTask = createAsyncThunk(
  'taskCenter/triggerTask',
  async (id: string, { rejectWithValue }) => {
    try {
      const task = await invoke<ScheduledTask>('scheduled_task_trigger', { id });
      return task;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to trigger task');
    }
  }
);