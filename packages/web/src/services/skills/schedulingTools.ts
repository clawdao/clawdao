/**
 * schedulingTools — Sub-Plan U10
 *
 * Five ToolDefinitions that mirror the system skills at
 * `src/skills/system/{schedule-task,list-scheduled-tasks,...}/SKILL.md`.
 *
 * These tools encapsulate ALL scheduling operations (CRUD on Rust DB +
 * Pi Gateway cron registration) so the CEO chat and Pi sessions can
 * reuse them instead of hardcoding Tauri invocations in UI hooks.
 *
 * Naming convention: `schedule_task`, `list_scheduled_tasks`, etc.
 * match the `tool-name` fields in the system SKILL.md files.
 *
 * Each tool accepts a `transport` seam so tests can inject a mock
 * Tauri bridge.
 */
import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
// ⭐ v1.0.35 / plan 133 —— 执行参数与会话输入框共用同一份契约（单一机制）。
import type { ChatRuntimePrefs } from '../chat/types';

// ── Shared result types ────────────────────────────────────────────────

export interface ScheduledTaskResult {
  id: string;
  name: string;
  content: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  status: string;
  nextRun?: string;
}

// ── Transport interfaces (test seams) ──────────────────────────────────

export interface SchedulingTransport {
  createTask(input: {
    orgId: string;
    name: string;
    content: string;
    triggerType: string;
    triggerConfig: Record<string, unknown>;
    assigneeId?: string | null;
    priority?: string;
    /**
     * ⭐ v1.0.35 / plan 133 —— 执行参数（授权 / 能力 / 思考 / 浏览器）。
     *
     * ⚠️ **不暴露给 LLM**：LLM 不该给自己授予「始终授权」。
     *   ⇒ 工具层用 `DEFAULT_TASK_RUNTIME_PREFS` 兜底（无人值守 ⇒ 默认自动授权），
     *     用户可在任务中心改。
     */
    runtimePrefs?: ChatRuntimePrefs;
  }): Promise<ScheduledTaskResult>;

  listTasks(): Promise<ScheduledTaskResult[]>;

  deleteTask(id: string): Promise<void>;

  updateTask(input: {
    id: string;
    name?: string;
    content?: string;
    triggerType?: string;
    triggerConfig?: Record<string, unknown>;
    assigneeId?: string | null;
    priority?: string;
    enabled?: boolean;
    runtimePrefs?: ChatRuntimePrefs;
  }): Promise<ScheduledTaskResult>;

  triggerTask(id: string): Promise<ScheduledTaskResult>;

  registerCron(job: {
    taskId: string;
    name: string;
    content: string;
    triggerType: string;
    triggerConfig: Record<string, unknown>;
    assigneeId?: string | null;
    runtimePrefs?: ChatRuntimePrefs;
  }): Promise<void>;

  unregisterCron(taskId: string): Promise<void>;

  updateCron(job: {
    taskId: string;
    name: string;
    content: string;
    triggerType: string;
    triggerConfig: Record<string, unknown>;
    assigneeId?: string | null;
    runtimePrefs?: ChatRuntimePrefs;
  }): Promise<void>;
}

/**
 * ⭐ v1.0.35 / plan 133 —— **定时任务的默认执行参数**。
 *
 * ## 为什么默认「始终授权 = 开」
 *
 * 定时任务是**无人值守**的：到点时没有人能点审批弹窗 ⇒ 审批门每次等满 60s
 * ⇒ 连续 3 次熔断 ⇒ 任务停在「授权超时」（真机取证 2026-11-19：
 * `task_executions.result` 原文「连续两次授权超时（各 60 秒）」）。
 *
 * ⇒ 默认必须能自己跑完；用户可以在任务中心把它关掉（关掉后仍会走审批门）。
 */
export const DEFAULT_TASK_RUNTIME_PREFS: ChatRuntimePrefs = { alwaysApprove: true };

// ── Default transport: real Tauri invoke + Pi Gateway HTTP ─────────────

export const defaultSchedulingTransport: SchedulingTransport = {
  async createTask(input) {
    const { invoke } = await import('@/services/tauri');
    // ⭐ v1.0.35 / plan 133 —— 执行参数随任务落库（默认自动授权 ⇒ 无人值守能跑完）。
    return invoke<ScheduledTaskResult>('scheduled_task_create', {
      input: { ...input, runtimePrefs: input.runtimePrefs ?? DEFAULT_TASK_RUNTIME_PREFS },
    });
  },

  async listTasks() {
    const { invoke } = await import('@/services/tauri');
    return invoke<ScheduledTaskResult[]>('scheduled_task_list_all');
  },

  async deleteTask(id) {
    const { invoke } = await import('@/services/tauri');
    const { unregisterCronJob } = await import('../cronRegistrationService');
    // 1. Unregister from Pi Gateway cron service (in-memory scheduler)
    await unregisterCronJob(id);
    // 2. Delete from database
    await invoke<void>('scheduled_task_delete', { id });
  },

  async updateTask(input) {
    const { invoke } = await import('@/services/tauri');
    return invoke<ScheduledTaskResult>('scheduled_task_update', { input });
  },

  async triggerTask(id) {
    const { invoke } = await import('@/services/tauri');
    return invoke<ScheduledTaskResult>('scheduled_task_trigger', { id });
  },

  async registerCron(job) {
    const { registerCronJob } = await import('../cronRegistrationService');
    registerCronJob({
      taskId: job.taskId,
      name: job.name,
      content: job.content,
      triggerType: job.triggerType as 'once' | 'interval' | 'cron',
      triggerConfig: job.triggerConfig as { intervalSeconds?: number; onceAt?: string; cronExpression?: string },
      assigneeId: job.assigneeId,
      // ⭐ v1.0.35 / plan 133 —— 执行参数随注册一起进 gateway。
      runtimePrefs: job.runtimePrefs ?? DEFAULT_TASK_RUNTIME_PREFS,
    });
  },

  async unregisterCron(taskId) {
    const { unregisterCronJob } = await import('../cronRegistrationService');
    unregisterCronJob(taskId);
  },

  async updateCron(job) {
    const { updateCronJob } = await import('../cronRegistrationService');
    updateCronJob({
      taskId: job.taskId,
      name: job.name,
      content: job.content,
      triggerType: job.triggerType as 'once' | 'interval' | 'cron',
      triggerConfig: job.triggerConfig as { intervalSeconds?: number; onceAt?: string; cronExpression?: string },
      assigneeId: job.assigneeId,
      // ⭐ v1.0.35 / plan 133 —— 同上：更新时也带着执行参数。
      runtimePrefs: job.runtimePrefs ?? DEFAULT_TASK_RUNTIME_PREFS,
    });
  },
};

// ── Helper: clean task name (inline, no dependency on ceo-chat-service) ─

function cleanTaskName(text: string): string {
  // Reject obvious LLM meta-talk placeholders outright. If the
  // caller (LLM) sent a name like "好的 我来创建..." or a truncated
  // identifier ending in a backtick, fall back to a derived name
  // from the content later, or to a generic default.
  if (
    !text ||
    /^(好的|没问题|可以|明白|收到|了解)\s*$/.test(text.trim()) ||
    /好的[，,。.!?！]?\s*我来\s*(创建|准备|获取|需要)/.test(text) ||
    /['"`]\s*[-—:：]/.test(text) ||
    /<<\w+>>/.test(text)
  ) {
    return '定时任务';
  }

  let name = text
    // Strip politeness + scheduling time prefixes
    .replace(/^(?:请|帮[我]?|帮我|帮忙|麻烦)\s*/g, '')
    .replace(/^(?:好的|没问题|可以|明白|收到|了解)[，,。.!！]?\s*/g, '')
    .replace(/(?:在|于)\s*\d{1,2}[.:]\d{2}(?:\s*分)?\s*/g, '')
    .replace(/(?:在|于)\s*\d{1,2}\s*点\s*\d{0,2}\s*分?\s*/g, '')
    .replace(/\s*\d+\s*(?:秒|分钟|分|小时|时|天)\s*(?:后|之前|之内|内)?\s*/g, '')
    .replace(/每\s*\d+\s*(?:秒|分钟|分|小时|时|天|周|月)/g, '')
    .replace(/(?:定时|周期|重复|每天|每周|每月|每隔|每\s*隔|自动|循环|立即|马上|立刻)/g, '')
    // Strip tool-call trace markers
    .replace(/<<\/?\w+>>/g, '')
    .replace(/['"`]/g, '')
    .replace(/[，。！？、；：""''（）【】《》\s]+/g, ' ')
    .trim();
  if (!name || name.length < 4) {
    name = text
      .replace(/[请帮我在于定时周期重复每天每周每月每隔自动循环立即马上立刻]/g, '')
      .replace(/<<\/?\w+>>/g, '')
      .replace(/['"`]/g, '')
      .replace(/[\d.:]+/g, '')
      .trim();
  }
  // Cap at 20 chars (matches the SKILL.md guidance)
  return name.slice(0, 20) || '定时任务';
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  1. schedule_task  — 创建定时任务（匹配 system/schedule-task SKILL.md）
//  tool-name: schedule_task
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

const scheduleTaskParams: TSchema = Type.Object({
  name: Type.String({ description: '任务名称（简短，最多30字），如"查询上海天气"' }),
  content: Type.String({ description: '任务详细内容或 AI 执行提示' }),
  triggerType: Type.Union(
    [Type.Literal('once'), Type.Literal('interval'), Type.Literal('cron')],
    { description: '触发类型：once(一次性) | interval(间隔) | cron(CRON表达式)' },
  ),
  triggerConfig: Type.Object({
    onceAt: Type.Optional(Type.String({ description: '一次性执行时间（格式：YYYY-MM-DD HH:mm）' })),
    intervalSeconds: Type.Optional(Type.Number({ description: '间隔秒数（如 3600 = 1小时）' })),
    cronExpression: Type.Optional(Type.String({ description: 'CRON表达式（5字段，如 "0 9 * * *" 每天早上9点）' })),
  }),
  assigneeId: Type.Optional(Type.String({ description: '执行员工的ID（可选）' })),
  priority: Type.Optional(
    Type.Union([Type.Literal('low'), Type.Literal('normal'), Type.Literal('high')], {
      description: '优先级，默认 normal',
    }),
  ),
  orgId: Type.Optional(Type.String({ description: '组织ID，默认 default-org' })),
});

export interface ScheduleTaskToolOptions {
  transport?: SchedulingTransport;
}

export function createScheduleTaskTool(options: ScheduleTaskToolOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultSchedulingTransport;

  return {
    name: 'schedule_task',
    label: 'Schedule Task',
    description:
      '创建定时/周期/CRON 任务。支持三种触发类型：once（一次性）、interval（间隔执行）、cron（CRON表达式）。' +
      '创建后自动注册到调度器，到期自动执行。',
    parameters: scheduleTaskParams,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as {
        name?: unknown;
        content?: unknown;
        triggerType?: unknown;
        triggerConfig?: unknown;
        assigneeId?: unknown;
        priority?: unknown;
        orgId?: unknown;
      };

      if (typeof p.name !== 'string' || p.name.trim().length === 0) {
        return encodeError('schedule_task', 'INVALID_NAME', 'name 必须是非空字符串');
      }
      if (typeof p.content !== 'string' || p.content.trim().length === 0) {
        return encodeError('schedule_task', 'INVALID_CONTENT', 'content 必须是非空字符串');
      }
      if (typeof p.triggerType !== 'string' || !['once', 'interval', 'cron'].includes(p.triggerType)) {
        return encodeError('schedule_task', 'INVALID_TRIGGER_TYPE', 'triggerType 必须是 once | interval | cron');
      }

      const triggerConfig = (p.triggerConfig ?? {}) as Record<string, unknown>;
      const orgId = typeof p.orgId === 'string' ? p.orgId : 'default-org';
      const cleanedName = cleanTaskName(String(p.name));

      try {
        // Step 1: Create in Rust DB
        const task = await transport.createTask({
          orgId,
          name: cleanedName,
          content: String(p.content),
          triggerType: String(p.triggerType),
          triggerConfig,
          assigneeId: typeof p.assigneeId === 'string' ? p.assigneeId : null,
          priority: typeof p.priority === 'string' ? p.priority : 'normal',
        });

        // Step 2: Register with Pi Gateway cron service (fire-and-forget)
        transport.registerCron({
          taskId: task.id,
          name: cleanedName,
          content: String(p.content),
          triggerType: String(p.triggerType),
          triggerConfig,
          assigneeId: typeof p.assigneeId === 'string' ? p.assigneeId : null,
        }).catch((err: Error) => {
          console.warn('[schedule_task] Cron registration failed (non-fatal):', err);
        });

        return {
          content: [{ type: 'text' as const, text: JSON.stringify(task) }],
          details: task,
        };
      } catch (err) {
        return encodeError(
          'schedule_task',
          'CREATE_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
    },
  } as unknown as ToolDefinition;
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  2. list_scheduled_tasks  — 列出所有定时任务
//  tool-name: list_scheduled_tasks
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

const listTasksParams: TSchema = Type.Object({
  enabledOnly: Type.Optional(
    Type.Boolean({ description: '是否只列出启用的任务，默认 false' }),
  ),
});

export interface ListScheduledTasksToolOptions {
  transport?: SchedulingTransport;
}

export function createListScheduledTasksTool(options: ListScheduledTasksToolOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultSchedulingTransport;

  return {
    name: 'list_scheduled_tasks',
    label: 'List Scheduled Tasks',
    description: '列出所有定时任务，包含 ID、名称、类型、状态和下次执行时间。需要获取任务 ID 以进行取消/更新操作时使用。',
    parameters: listTasksParams,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as { enabledOnly?: unknown };

      try {
        const tasks = await transport.listTasks();
        const filtered = p.enabledOnly === true ? tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled') : tasks;

        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ total: filtered.length, tasks: filtered }) }],
          details: { total: filtered.length, tasks: filtered },
        };
      } catch (err) {
        return encodeError(
          'list_scheduled_tasks',
          'LIST_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
    },
  } as unknown as ToolDefinition;
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  3. cancel_scheduled_task  — 删除定时任务（永久）
//  tool-name: cancel_scheduled_task
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

const cancelTaskParams: TSchema = Type.Object({
  taskId: Type.String({ description: '要删除的任务 ID（从 list_scheduled_tasks 获取）' }),
});

export interface CancelScheduledTaskToolOptions {
  transport?: SchedulingTransport;
}

export function createCancelScheduledTaskTool(options: CancelScheduledTaskToolOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultSchedulingTransport;

  return {
    name: 'cancel_scheduled_task',
    label: 'Cancel Scheduled Task',
    description: '【永久删除】指定的定时任务。删除后无法恢复。如需暂停请使用 update_scheduled_task 设置 enabled=false。',
    parameters: cancelTaskParams,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as { taskId?: unknown };

      if (typeof p.taskId !== 'string' || p.taskId.trim().length === 0) {
        return encodeError('cancel_scheduled_task', 'INVALID_TASK_ID', 'taskId 必须是非空字符串');
      }

      try {
        // 1. Unregister from Pi Gateway cron
        await transport.unregisterCron(p.taskId).catch(() => {
          // Non-fatal — cron may not be registered
        });

        // 2. Delete from Rust DB
        await transport.deleteTask(p.taskId);

        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ deleted: true, taskId: p.taskId }) }],
          details: { deleted: true, taskId: p.taskId },
        };
      } catch (err) {
        return encodeError(
          'cancel_scheduled_task',
          'DELETE_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
    },
  } as unknown as ToolDefinition;
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  4. update_scheduled_task  — 更新定时任务设置（不删除）
//  tool-name: update_scheduled_task
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

const updateTaskParams: TSchema = Type.Object({
  taskId: Type.String({ description: '要修改的任务 ID' }),
  name: Type.Optional(Type.String({ description: '新任务名称' })),
  content: Type.Optional(Type.String({ description: '新任务内容' })),
  triggerType: Type.Optional(
    Type.Union([Type.Literal('once'), Type.Literal('interval'), Type.Literal('cron')], {
      description: '新触发类型',
    }),
  ),
  triggerConfig: Type.Optional(Type.Object({
    onceAt: Type.Optional(Type.String({ description: '新执行时间' })),
    intervalSeconds: Type.Optional(Type.Number({ description: '新间隔秒数' })),
    cronExpression: Type.Optional(Type.String({ description: '新 CRON 表达式' })),
  })),
  assigneeId: Type.Optional(Type.String({ description: '新执行员工ID' })),
  priority: Type.Optional(
    Type.Union([Type.Literal('low'), Type.Literal('normal'), Type.Literal('high')]),
  ),
  enabled: Type.Optional(Type.Boolean({ description: '启用/暂停任务（false=暂停，true=恢复）' })),
});

export interface UpdateScheduledTaskToolOptions {
  transport?: SchedulingTransport;
}

export function createUpdateScheduledTaskTool(options: UpdateScheduledTaskToolOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultSchedulingTransport;

  return {
    name: 'update_scheduled_task',
    label: 'Update Scheduled Task',
    description: '修改定时任务设置（不删除任务）。可修改名称、内容、触发配置、启用状态等。暂停任务请设置 enabled=false，恢复请设置 enabled=true。',
    parameters: updateTaskParams,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as Record<string, unknown>;

      if (typeof p.taskId !== 'string' || p.taskId.trim().length === 0) {
        return encodeError('update_scheduled_task', 'INVALID_TASK_ID', 'taskId 必须是非空字符串');
      }

      try {
        const input: {
          id: string;
          name?: string;
          content?: string;
          triggerType?: string;
          triggerConfig?: Record<string, unknown>;
          assigneeId?: string | null;
          priority?: string;
          enabled?: boolean;
        } = { id: p.taskId as string };

        if (typeof p.name === 'string') input.name = cleanTaskName(p.name);
        if (typeof p.content === 'string') input.content = p.content;
        if (typeof p.triggerType === 'string') input.triggerType = p.triggerType;
        if (p.triggerConfig != null) input.triggerConfig = p.triggerConfig as Record<string, unknown>;
        if (typeof p.assigneeId === 'string') input.assigneeId = p.assigneeId;
        if (typeof p.priority === 'string') input.priority = p.priority;
        if (typeof p.enabled === 'boolean') input.enabled = p.enabled;

        // 1. Update in Rust DB
        const task = await transport.updateTask(input);

        // 2. Re-register with Pi Gateway cron (fire-and-forget)
        if (input.triggerType || input.triggerConfig || input.name || input.content) {
          transport.updateCron({
            taskId: p.taskId as string,
            name: input.name ?? task.name,
            content: input.content ?? task.content,
            triggerType: input.triggerType ?? task.triggerType,
            triggerConfig: input.triggerConfig ?? task.triggerConfig,
            assigneeId: input.assigneeId ?? null,
          }).catch((err: Error) => {
            console.warn('[update_scheduled_task] Cron update failed (non-fatal):', err);
          });
        }

        return {
          content: [{ type: 'text' as const, text: JSON.stringify(task) }],
          details: task,
        };
      } catch (err) {
        return encodeError(
          'update_scheduled_task',
          'UPDATE_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
    },
  } as unknown as ToolDefinition;
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  5. trigger_scheduled_task  — 立即触发定时任务（不等待计划时间）
//  tool-name: trigger_scheduled_task
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

const triggerTaskParams: TSchema = Type.Object({
  taskId: Type.String({ description: '要触发执行的任务 ID' }),
});

export interface TriggerScheduledTaskToolOptions {
  transport?: SchedulingTransport;
}

export function createTriggerScheduledTaskTool(options: TriggerScheduledTaskToolOptions = {}): ToolDefinition {
  const transport = options.transport ?? defaultSchedulingTransport;

  return {
    name: 'trigger_scheduled_task',
    label: 'Trigger Scheduled Task',
    description: '立即触发执行指定的定时任务，不需要等待计划时间。适用于测试任务或提前执行。不影响原有的执行计划。',
    parameters: triggerTaskParams,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = (params ?? {}) as { taskId?: unknown };

      if (typeof p.taskId !== 'string' || p.taskId.trim().length === 0) {
        return encodeError('trigger_scheduled_task', 'INVALID_TASK_ID', 'taskId 必须是非空字符串');
      }

      try {
        const task = await transport.triggerTask(p.taskId);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ triggered: true, task }) }],
          details: { triggered: true, task },
        };
      } catch (err) {
        return encodeError(
          'trigger_scheduled_task',
          'TRIGGER_FAILED',
          err instanceof Error ? err.message : String(err),
        );
      }
    },
  } as unknown as ToolDefinition;
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  Error helper (same pattern as file_read.ts, write_file.ts, etc.)
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

function encodeError(tool: string, code: string, message: string) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: code, tool, message }),
      },
    ],
    details: { error: true, code },
  };
}

// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──
//  Convenience API — programmatic helpers for direct use from code
//  (not through the LLM tool-calling path).
//  These wrap the same transport but return typed results.
// ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ── ──

/**
 * Create a scheduled task programmatically.
 * Convenience wrapper around `createScheduleTaskTool` for use from
 * UI hooks (useCeoChat, agentRouter) without going through Pi session.
 *
 * Returns the created task on success, or throws on error.
 */
export async function scheduleTask(input: {
  name: string;
  content: string;
  triggerType: 'once' | 'interval' | 'cron';
  triggerConfig: Record<string, unknown>;
  assigneeId?: string | null;
  priority?: 'low' | 'normal' | 'high';
  orgId?: string;
}): Promise<ScheduledTaskResult> {
  const transport = defaultSchedulingTransport;
  const cleanedName = cleanTaskName(input.name);
  const orgId = input.orgId || 'default-org';

  // Step 1: Create in Rust DB
  const task = await transport.createTask({
    orgId,
    name: cleanedName,
    content: input.content,
    triggerType: input.triggerType,
    triggerConfig: input.triggerConfig,
    assigneeId: input.assigneeId || null,
    priority: input.priority || 'normal',
  });

  // Step 2: Register with Pi Gateway cron service (fire-and-forget)
  transport.registerCron({
    taskId: task.id,
    name: cleanedName,
    content: input.content,
    triggerType: input.triggerType,
    triggerConfig: input.triggerConfig,
    assigneeId: input.assigneeId || null,
  }).catch((err: Error) => {
    console.warn('[scheduleTask] Cron registration failed (non-fatal):', err);
  });

  return task;
}
