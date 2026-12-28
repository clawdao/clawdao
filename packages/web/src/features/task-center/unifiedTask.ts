/**
 * `features/task-center/unifiedTask.ts` —— 任务中心的**唯一口径层**（plan 122 W6 / 设计底稿 §4 + §5①）
 *
 * ## 为什么必须有这一层
 *
 * 重构前任务中心「定义 / 历史 / 运行时」三层各写各的：
 * - 定义层：SQLite `scheduled_tasks`（`taskCenter.slice.ts`）
 * - 历史层：SQLite `task_executions`（同一 slice 的 `executions`）
 * - 运行时层：Redux `taskQueue.items`（**纯内存**，重启即归零）
 *
 * ⇒ 统计卡只数运行时那 4 个状态（还漏 `pending`/`scheduled`）⇒ 口径漂移；
 *   日历与列表各猜一套日期/状态 ⇒ 三个视图天然对不上。
 *
 * ## 本模块的职责（三件事，其余地方一律不许再算）
 *
 * 1. **状态归一**：`toCanonicalStatus()` —— 三层各自的枚举 → 一组 canonical 状态。
 * 2. **三层合并**：`selectUnifiedTasks` —— `scheduled_tasks`（骨架）+ `task_executions`
 *    （聚合出 runCount/failCount/累计耗时）+ `taskQueue`（实时态覆盖）+ **托管承接单**。
 * 3. **统计唯一出口**：`selectTaskStats` —— 页面任何地方都不许现算数字。
 *
 * ## ⚠️⚠️ React #185 红线（本仓已踩过，见 `App.tsx:1034` 的注释）
 *
 * selector 里**禁止** `.filter()` / `.map()` / `.sort()` / 字面量对象/数组返回 ——
 * 它们每次都产生**新引用** ⇒ `useSyncExternalStore` 用 `Object.is` 比较快照 ⇒
 * 永远判定「变了」⇒ 任何无关 store 变化都把根组件拽进重渲染 ⇒ 嵌套更新超过 50 层
 * ⇒ `Maximum update depth exceeded`。
 *
 * ⇒ 本文件里**所有**派生结果都走 `createSelector`（输入引用不变 ⇒ 输出引用不变）。
 *   ⚠️ 守卫 `taskCenterGuards.test.tsx` 的 **G11** 用 TS AST 盯着这件事。
 *
 * ## ⚠️ 双层状态**不合并、不比较**（plan 122 铁律 2 / Lead 裁决 1）
 *
 * 本地执行态（6 态）与远端 issue 12 态是**两套**：`remoteStatus` **只用于展示**，
 * **绝不参与任何本地判据**（不参与排序、不参与统计、不参与「能不能删/能不能执行」）。
 *
 * @module features/task-center/unifiedTask
 */
import { createSelector } from '@reduxjs/toolkit';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import type { ScheduledTask, TaskExecution } from './taskCenter.thunks';

// ─────────────────────────────────────────────────────────────────────────────
// 1. 统一形状
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 归一后的状态（**唯一**一套，三个视图共用）。
 *
 * | canonical | scheduled_tasks.status | taskQueue.status | task_executions.status |
 * |---|---|---|---|
 * | `pending`      | `active`/`pending` + 未启用 / 无 nextRun | `pending`  | — |
 * | `scheduled`    | `active`/`pending` + enabled + nextRun | `scheduled` | — |
 * | `queued`       | —                       | `queued`   | — |
 * | `running`      | —（⭐ 定义层**说不准**「在不在跑」） | `running`  | `running` |
 * | `verifying`    | —                       | ⭐ 托管承接单专用 | — |
 * | `done`         | `completed`             | `done`     | `completed` |
 * | `failed`       | `failed`                | `failed`   | `failed` |
 * | `cancelled`    | `cancelled`             | —          | — |
 *
 * ⚠️ `scheduled_tasks.status` **没有**「正在执行」这个语义（它建表即 `'active'`，
 *   之后不改）⇒ 定义层映射**永不产出 `running`** —— 详见 `toCanonicalFromScheduled`。
 */
export type CanonicalStatus =
  | 'running'
  | 'queued'
  | 'scheduled'
  | 'pending'
  | 'verifying'
  | 'failed'
  | 'done'
  | 'cancelled';

/** 任务来源（**定义层** / **运行时** / **托管承接单**）。 */
export type UnifiedSource = 'scheduled' | 'queue' | 'managed';

/** 触发方式（统计「按类型分布」用）。 */
export type UnifiedKind = 'once' | 'interval' | 'cron' | 'instant';

/** 等待原因（托管编排层，设计底稿 §10.4.3 S1 —— 已脱钩 GPU 语义）。 */
export type QueueReason = 'capacity' | 'not_before' | 'employee_busy' | 'dependency';

/**
 * ⭐ 托管事实（**服务端** `feedback_issues.auto_manage` 冻结契约的 11 键子集：
 *   `mgEnabled` / `mgMode` / `notBefore` / `assigneeId` / `instanceId` /
 *   `requestedAt` / `requestedBy` / `requestedFrom` / `managedAt` / `dispatchedAt` / `terminalAt`）。
 *
 * ⚠️ 键名**逐字**用服务端冻结表（ddn-hub `v1.8.14/022` §2 W0.2）——
 *   `mgMode` ≠ `mode`、`notBefore` ≠ `not_before`、`assigneeId` ≠ `assignee`。
 *   ⚠️ `not_before` 只是本地 `managed_issues` 的 **SQL 列名**，**不是** JSONB 键名。
 */
export interface AutoManage {
  mgEnabled?: boolean;
  mgMode?: 'urgent' | 'normal' | 'scheduled';
  notBefore?: string | null;
  assigneeId?: string | null;
  instanceId?: string | null;
  requestedAt?: string | null;
  requestedBy?: string | number | null;
  requestedFrom?: 'desktop' | 'website' | 'mobile' | null;
  managedAt?: string | null;
  dispatchedAt?: string | null;
  terminalAt?: string | null;
}

/**
 * ⭐ 托管承接单的**本机执行侧**事实（第 ③ 层 —— **不上报服务端**）。
 *
 * ⚠️ 真源是本机 sidecar 的 `managed_issues`；前端拿不到就**降级**（不伪造）。
 */
export interface ManagedExecution {
  /** 本地执行态（与远端 12 态**不合并**）。 */
  status: 'managed' | 'queued' | 'running' | 'verifying' | 'done' | 'failed' | 'cancelled';
  /** 0~100；**只在这台机器上**有意义（手机看不到）。 */
  percent?: number;
  /** 等待原因（`status === 'queued'` 时有意义）。 */
  queueReason?: QueueReason | null;
  /** 已下发给本机 sidecar 的时刻。 */
  dispatchedAt?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  /** 人话错误（G9：不甩原始异常）。 */
  error?: string | null;
}

/** 统一任务（`selectUnifiedTasks` 的输出形状）。 */
export interface UnifiedTask {
  /** 统一主键：定时任务用 uuid；运行时任务用队列 id；托管单用 `CL-xxxx`。 */
  id: string;
  name: string;
  content: string;
  kind: UnifiedKind;
  status: CanonicalStatus;
  source: UnifiedSource;
  assigneeId?: string;
  assigneeName?: string;
  priority: 'low' | 'normal' | 'high';
  /** 触发描述（「每天 09:00」/「每 30 分钟」/ cron 表达式）。 */
  triggerText?: string;
  /** 定义层下次触发时刻（ISO）。 */
  nextRun?: string;
  /** 一次性任务的计划时刻（`onceAt`，`YYYY-MM-DD HH:mm`）。 */
  onceAt?: string;
  startedAt?: string;
  finishedAt?: string;
  durationSeconds?: number;
  progress?: number;
  runCount: number;
  failCount: number;
  error?: string;
  sessionId?: string;
  scheduledTaskId?: string;
  /** 定义层是否启用（暂停）。 */
  enabled?: boolean;

  // ── 托管承接单（`source === 'managed'`）──────────────────────────────
  /** 关联的远端 issue（承接单编号）。 */
  sourceRef?: { kind: 'issue'; publicNo: string };
  /** 排期时刻（**服务端** `auto_manage.notBefore`）—— 日历落点。 */
  notBefore?: string | null;
  /** 等待原因（本机执行侧）。 */
  queueReason?: QueueReason | null;
  /** ⚠️ 远端 12 态 —— **只用于展示**，绝不参与本地判据。 */
  remoteStatus?: string;
  /** 托管事实（服务端）。 */
  autoManage?: AutoManage;
  /** 本机执行侧事实（第 ③ 层，不上报）。 */
  managed?: ManagedExecution;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 状态归一
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 定义层状态归一（`scheduled_tasks.status`）。
 *
 * ## ⚠️⚠️ 定义层**永远不产出 `running`**（本函数最要紧的一条）
 *
 * `scheduled_tasks.status` 在全仓**只有一个写入点**：
 * `scheduled_task_create`（`packages/clawdao/src/server/commands/scheduled-task.ts:222`）
 * 建表即写 `'active'`；之后除了 `once` 型跑完改成 `'completed'`（`:489`），
 * **再没有第二处改它**（`scheduled_task_toggle` 只改 `enabled`）。
 *
 * ⇒ `'active'` 的真实语义是「**定义生效中**」，**不是**「此刻正在跑」。
 *
 * ⇒ 旧实现把 `'active'` 映射成 `running` ⇒ **每个已启用的定时/循环任务永远显示「运行中」**：
 *   实测（2026-11-18）`每日科技图文简报`（cron `0 6 * * *`，已执行 12 次，
 *   `enabled=1 / status='active' / next_run=未来`）挂着「运行中」+ 转圈图标 ⇒ **假的**。
 *
 * 「此刻在跑」只有**运行时层**知道（`taskQueue.items[].status === 'running'`）——
 *   cron 到点时前端会造一条带 `scheduledTaskId` 的队列项（`cronBridge.helpers.ts:66`），
 *   `mergeUnifiedTasks` 第 3 步再用运行时态**覆盖**定义层（见下）。
 */
export function toCanonicalFromScheduled(
  status: ScheduledTask['status'] | string,
  enabled: boolean,
  nextRun?: string | null,
): CanonicalStatus {
  switch (status) {
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    // ⭐ `active`（定义生效中）与 `pending`（还没生效）**都不代表在跑** ⇒ 一律按
    //   「有排期 ⇒ 待触发 / 其余 ⇒ 待处理」归一。
    //   - 已启用 + 有 nextRun ⇒ **待触发**（与「待处理」区分开：前者有排期，后者没有）。
    //   - 已暂停（`enabled === false`）⇒ 待处理（暂停态由界面的「启用/暂停」按钮表达，
    //     不另造一个 canonical 状态 —— 状态集合是全局唯一的，多一个状态会波及统计/筛选/日历）。
    default:
      return enabled && nextRun ? 'scheduled' : 'pending';
  }
}

/** 运行时队列状态归一（`taskQueue.items[].status`）。 */
export function toCanonicalFromQueue(status: TaskItem['status'] | string): CanonicalStatus {
  switch (status) {
    case 'running':
      return 'running';
    case 'queued':
      return 'queued';
    case 'scheduled':
      return 'scheduled';
    case 'done':
      return 'done';
    case 'failed':
      return 'failed';
    case 'pending':
      return 'pending';
    default:
      return 'pending';
  }
}

/** 托管单**本机执行态**归一（⚠️ 与远端 12 态是两套，不合并）。 */
export function toCanonicalFromManaged(
  status: ManagedExecution['status'],
): CanonicalStatus {
  switch (status) {
    case 'running':
      return 'running';
    case 'queued':
    case 'managed':
      return 'queued';
    case 'verifying':
      return 'verifying';
    case 'done':
      return 'done';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'queued';
  }
}

/** 状态排序权重（运行中 → 排队 → 待触发 → 待处理 → 待验收 → 失败 → 完成 → 取消）。 */
export const STATUS_ORDER: Record<CanonicalStatus, number> = {
  running: 0,
  queued: 1,
  scheduled: 2,
  pending: 3,
  verifying: 4,
  failed: 5,
  done: 6,
  cancelled: 7,
};

/** 状态的中文标签（**唯一一份**，界面别各写一套）。 */
export const CANONICAL_STATUS_LABEL: Record<CanonicalStatus, string> = {
  running: '运行中',
  queued: '排队中',
  scheduled: '待触发',
  pending: '待处理',
  verifying: '待验收',
  failed: '失败',
  done: '已完成',
  cancelled: '已取消',
};

/** 所有 canonical 状态的固定顺序（统计卡 / 筛选 chips 共用，**不要**用 `Object.keys`）。 */
export const CANONICAL_STATUSES: readonly CanonicalStatus[] = [
  'running',
  'queued',
  'scheduled',
  'pending',
  'verifying',
  'failed',
  'done',
  'cancelled',
] as const;

/** 等待原因的中文文案（**人话**，G8/G9：不出现字段名）。 */
export const QUEUE_REASON_LABEL: Record<QueueReason, string> = {
  capacity: '等容量',
  not_before: '等排期窗口',
  employee_busy: '等执行人空闲',
  dependency: '等前置任务',
};

/** 托管排期策略的中文标签（`mgMode` —— ⚠️ 不是本地触发方式的 `mode`）。 */
export const MG_MODE_LABEL: Record<'urgent' | 'normal' | 'scheduled', string> = {
  urgent: '紧急插队',
  normal: '正常排队',
  scheduled: '定时排期',
};

// ─────────────────────────────────────────────────────────────────────────────
// 3. 三层合并（纯函数部分 —— 便于直接单测）
// ─────────────────────────────────────────────────────────────────────────────

/** 排除 `undefined` 键（**合并顺序**用：运行时状态覆盖定义层时不能把字段冲成 undefined）。 */
function pickDefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out as Partial<T>;
}

/** 执行历史的按任务聚合（`runCount` / `failCount` / 累计耗时）。 */
export interface ExecutionAggregate {
  runCount: number;
  failCount: number;
  totalSeconds: number;
  timedCount: number;
  lastFinishedAt?: string;
}

/**
 * 把 `task_executions` 按 `taskId` 聚合。
 *
 * ⚠️ 只在 `createSelector` 里调用（返回值是新对象 ⇒ 必须 memo 化）。
 */
export function aggregateExecutions(
  executions: Record<string, TaskExecution[]> | undefined,
): Record<string, ExecutionAggregate> {
  const out: Record<string, ExecutionAggregate> = {};
  if (!executions) return out;
  for (const taskId of Object.keys(executions)) {
    const list = executions[taskId];
    if (!Array.isArray(list) || list.length === 0) continue;
    let runCount = 0;
    let failCount = 0;
    let totalSeconds = 0;
    let timedCount = 0;
    let lastFinishedAt: string | undefined;
    for (const exec of list) {
      runCount += 1;
      if (exec.status === 'failed') failCount += 1;
      if (typeof exec.durationSeconds === 'number' && Number.isFinite(exec.durationSeconds)) {
        totalSeconds += exec.durationSeconds;
        timedCount += 1;
      }
      if (exec.finishedAt && (!lastFinishedAt || exec.finishedAt > lastFinishedAt)) {
        lastFinishedAt = exec.finishedAt;
      }
    }
    out[taskId] = { runCount, failCount, totalSeconds, timedCount, lastFinishedAt };
  }
  return out;
}

/** 定义层 → 统一任务。 */
export function scheduledToUnified(
  task: ScheduledTask,
  agg?: ExecutionAggregate,
): UnifiedTask {
  const kind: UnifiedKind =
    task.triggerType === 'once' ? 'once' : task.triggerType === 'interval' ? 'interval' : 'cron';
  const triggerText =
    task.triggerType === 'cron'
      ? task.triggerConfig?.cronExpression
      : task.triggerType === 'interval'
        ? `每 ${task.triggerConfig?.intervalSeconds ?? 0}s`
        : task.triggerConfig?.onceAt;
  return {
    id: task.id,
    name: task.name,
    content: task.content,
    kind,
    status: toCanonicalFromScheduled(task.status, task.enabled, task.nextRun),
    source: 'scheduled',
    assigneeId: task.assigneeId,
    priority: task.priority,
    triggerText,
    nextRun: task.nextRun,
    onceAt: task.triggerConfig?.onceAt,
    runCount: Math.max(task.runCount ?? 0, agg?.runCount ?? 0),
    failCount: Math.max(task.failCount ?? 0, agg?.failCount ?? 0),
    finishedAt: agg?.lastFinishedAt,
    durationSeconds:
      agg && agg.timedCount > 0 ? agg.totalSeconds / agg.timedCount : undefined,
    enabled: task.enabled,
    scheduledTaskId: task.id,
  };
}

/** 运行时队列项 → 统一任务。 */
export function queueToUnified(item: TaskItem): UnifiedTask {
  const startedAt = item.startedAt;
  const finishedAt = item.completedAt;
  const durationSeconds =
    startedAt && finishedAt
      ? Math.max(0, (new Date(finishedAt).getTime() - new Date(startedAt).getTime()) / 1000)
      : undefined;
  const done = item.status === 'done';
  const failed = item.status === 'failed';
  return pickDefined({
    id: item.id,
    name: item.displayContent || item.content,
    content: item.content,
    kind: 'instant' as const,
    status: toCanonicalFromQueue(item.status),
    source: 'queue' as const,
    assigneeId: item.assigneeId,
    priority: item.priority,
    triggerText: item.scheduledAt,
    startedAt,
    finishedAt,
    durationSeconds,
    progress: item.progress,
    runCount: done ? 1 : 0,
    failCount: failed ? 1 : 0,
    error: failed ? item.error : undefined,
    sessionId: item.sessionId,
    scheduledTaskId: item.scheduledTaskId,
  }) as UnifiedTask;
}

/**
 * 一条管理化的远端 issue → 统一任务（`source: 'managed'`）。
 *
 * ⚠️ ⭐ 关键不变量：
 * - `remoteStatus` **只展示**，不参与排序/统计/判据；
 * - 执行侧 `managed.status` 缺失 ⇒ 按「已托管待编排」渲染（**不伪造进度**）；
 * - `notBefore` 决定日历落点（**计划何时开始跑**，不是「何时被提出」）。
 */
export function managedToUnified(input: {
  publicNo: string;
  title: string;
  type?: string;
  remoteStatus?: string;
  autoManage?: AutoManage | null;
  managed?: ManagedExecution | null;
  assigneeName?: string | null;
}): UnifiedTask {
  const autoManage = input.autoManage || undefined;
  const managed = input.managed || undefined;
  const localStatus = managed?.status ?? 'managed';
  return {
    id: input.publicNo,
    name: `${input.publicNo} ${input.title}`,
    content: input.title,
    kind: 'instant',
    status: toCanonicalFromManaged(localStatus),
    source: 'managed',
    assigneeId: autoManage?.assigneeId ?? undefined,
    assigneeName: input.assigneeName ?? undefined,
    priority: 'normal',
    triggerText: autoManage?.mgMode ? MG_MODE_LABEL[autoManage.mgMode] : undefined,
    nextRun: autoManage?.notBefore ?? undefined,
    notBefore: autoManage?.notBefore ?? null,
    runCount: localStatus === 'done' ? 1 : 0,
    failCount: localStatus === 'failed' ? 1 : 0,
    error: managed?.error ?? undefined,
    progress: managed?.percent,
    startedAt: managed?.startedAt ?? undefined,
    finishedAt: managed?.finishedAt ?? undefined,
    sourceRef: { kind: 'issue', publicNo: input.publicNo },
    queueReason: managed?.queueReason ?? null,
    remoteStatus: input.remoteStatus,
    autoManage,
    managed,
  };
}

/**
 * **合并规则**（设计底稿 §4.2 逐条落地）：
 *
 * 1. 以 `scheduled_tasks` 为骨架（每条定义都出现，即使还没跑过）
 * 2. `task_executions` 聚合出 runCount / failCount / 平均耗时
 * 3. `taskQueue` 按 `scheduledTaskId`（或 id）匹配 ⇒ **命中则用运行时状态覆盖**
 *    （实时态优先：队列知道「这一刻在跑」，DB 定义只是「有没有这个定义」）
 *    ⭐ **运行时层是「运行中」的唯一来源** —— 定义层（`scheduled_tasks`）压根没有这个语义。
 * 4. 队列里存在但 DB 无对应定义的（纯运行时任务）⇒ 直接并成独立条目
 * 5. 托管承接单并入（`source: 'managed'`）
 */
export function mergeUnifiedTasks(params: {
  scheduledTasks: ScheduledTask[];
  executions: Record<string, TaskExecution[]>;
  queueItems: TaskItem[];
  managedIssues?: ReadonlyArray<{
    publicNo: string;
    title: string;
    type?: string;
    remoteStatus?: string;
    autoManage?: AutoManage | null;
    managed?: ManagedExecution | null;
    assigneeName?: string | null;
  }>;
}): UnifiedTask[] {
  const agg = aggregateExecutions(params.executions);
  const queueByScheduledId = new Map<string, TaskItem>();
  const queueByOwnId = new Map<string, TaskItem>();
  for (const item of params.queueItems) {
    queueByOwnId.set(item.id, item);
    if (item.scheduledTaskId) queueByScheduledId.set(item.scheduledTaskId, item);
  }

  const usedQueueIds = new Set<string>();
  const merged: UnifiedTask[] = [];

  for (const task of params.scheduledTasks) {
    const base = scheduledToUnified(task, agg[task.id]);
    const live = queueByScheduledId.get(task.id);
    if (live) {
      usedQueueIds.add(live.id);
      merged.push({
        ...base,
        status: toCanonicalFromQueue(live.status),
        progress: live.progress,
        startedAt: live.startedAt,
        finishedAt: live.completedAt,
        error: live.status === 'failed' ? live.error : base.error,
        sessionId: live.sessionId,
      });
    } else {
      merged.push(base);
    }
  }

  for (const item of params.queueItems) {
    if (usedQueueIds.has(item.id)) continue;
    // 定义了但队列里带着 scheduledTaskId 的，已经在上面被「覆盖」过 ⇒ 这里只收**纯运行时**条目
    if (item.scheduledTaskId && params.scheduledTasks.some(t => t.id === item.scheduledTaskId)) {
      continue;
    }
    merged.push(queueToUnified(item));
  }

  for (const issue of params.managedIssues || []) {
    merged.push(managedToUnified(issue));
  }

  return merged;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 稳定排序（createSelector 结果里做 —— 输入不变 ⇒ 输出引用不变）
// ─────────────────────────────────────────────────────────────────────────────

/** 稳定排序：先按状态权重，再按时间（新的在前）。 */
export function sortUnifiedTasks(tasks: UnifiedTask[]): UnifiedTask[] {
  return [...tasks].sort((a, b) => {
    const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    const ta = a.finishedAt || a.startedAt || a.nextRun || a.notBefore || '';
    const tb = b.finishedAt || b.startedAt || b.nextRun || b.notBefore || '';
    if (ta === tb) return a.id.localeCompare(b.id);
    return tb.localeCompare(ta);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. React #185 安全的 selectors
// ─────────────────────────────────────────────────────────────────────────────

/** 稳定空引用（`?? []` 每次新建数组 ⇒ selector 输入永远「变了」）。 */
const EMPTY_SCHEDULED: ScheduledTask[] = [];
const EMPTY_QUEUE: TaskItem[] = [];
const EMPTY_EXECUTIONS: Record<string, TaskExecution[]> = {};
const EMPTY_MANAGED: ReadonlyArray<{
  publicNo: string;
  title: string;
  type?: string;
  remoteStatus?: string;
  autoManage?: AutoManage | null;
  managed?: ManagedExecution | null;
  assigneeName?: string | null;
}> = [];
const EMPTY_UNIFIED: UnifiedTask[] = [];

/** 定义层（引用稳定）。 */
export const selectScheduledTasksSafe = (state: Record<string, any>): ScheduledTask[] =>
  state.taskCenter?.tasks ?? EMPTY_SCHEDULED;

/** 执行历史（引用稳定）。 */
export const selectExecutionsSafe = (
  state: Record<string, any>,
): Record<string, TaskExecution[]> => state.taskCenter?.executions ?? EMPTY_EXECUTIONS;

/** 运行时队列（引用稳定）。 */
export const selectQueueItemsSafe = (state: Record<string, any>): TaskItem[] =>
  state.taskQueue?.items ?? EMPTY_QUEUE;

/**
 * 托管承接单的原始输入（**由调用方注入** —— 数据来自 sidecar / 服务端，
 * 不进 Redux 之前先兜成稳定空数组）。
 *
 * ⚠️ 刻意**不**做成 `state.xxx` selector：托管数据的真源在 sidecar（第 ③ 层不上报），
 *   放进 Redux 反而会让「谁是真源」再次分叉。
 */
export interface ManagedIssueInput {
  publicNo: string;
  title: string;
  type?: string;
  remoteStatus?: string;
  autoManage?: AutoManage | null;
  managed?: ManagedExecution | null;
  assigneeName?: string | null;
}

/** ⭐ 三层合并（**唯一**出口）—— `createSelector` memo 化，零现算。 */
export const selectUnifiedTasks = createSelector(
  [
    (state: Record<string, any>) => selectScheduledTasksSafe(state),
    (state: Record<string, any>) => selectExecutionsSafe(state),
    (state: Record<string, any>) => selectQueueItemsSafe(state),
  ],
  (scheduledTasks, executions, queueItems) =>
    sortUnifiedTasks(
      mergeUnifiedTasks({
        scheduledTasks,
        executions,
        queueItems,
        managedIssues: EMPTY_MANAGED as ManagedIssueInput[],
      }),
    ),
);

/**
 * 带托管承接单的合并（同上，托管数据由调用方传入）。
 *
 * ⚠️ 这是**唯一**另一个出口 —— `selectUnifiedTasks` 是「无托管」特例（保持向后兼容）。
 */
export const selectUnifiedTasksWithManaged = createSelector(
  [
    (state: Record<string, any>) => selectScheduledTasksSafe(state),
    (state: Record<string, any>) => selectExecutionsSafe(state),
    (state: Record<string, any>) => selectQueueItemsSafe(state),
    (_state: Record<string, any>, managedIssues: ReadonlyArray<ManagedIssueInput>) =>
      Array.isArray(managedIssues) ? managedIssues : EMPTY_MANAGED,
  ],
  (scheduledTasks, executions, queueItems, managedIssues) =>
    sortUnifiedTasks(
      mergeUnifiedTasks({ scheduledTasks, executions, queueItems, managedIssues }),
    ),
);

/** 空选择结果的稳定引用（无任务时用）。 */
export const NO_UNIFIED_TASKS = EMPTY_UNIFIED;
