// file-length-exempt: taskQueue.slice.ts: 1267 行（16+ thunk + 5+ selector + middleware）；v1.0.4 redux thunk 抽取时一起处理

import { createSlice, createAsyncThunk, createSelector, PayloadAction, type UnknownAction } from '@reduxjs/toolkit';
import type { Middleware } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import { invoke } from '../../services/tauri';
import { agentRuntime } from '../../services/piRuntimeManager';
import { buildEmployeeSystemPrompt, employeeAdapter, releaseEmployeeSession } from '../../services/adapters/employeeAdapter';
import { getAllSkillToolDefinitions } from '../../services/skillRegistry';
// ⭐ v1.0.33 / fix-37 —— 员工模型解析的**唯一口径**（跟随 CEO / 跟随引擎默认）。
import { resolveEmployeeLlm } from '../../services/llm/employeeLlm';
// ⭐ v1.0.34 / plan 109 —— 任务通知的落点判据 + 统一投递口。
//   （「结果必须回到发起它的会话」⇒ 不再落进「此刻用户正在看的会话」。）
import { resolveNoticeSessionId } from '../../services/chat/taskNoticeTarget';
import { deliverSessionNotice } from '../../services/chat/sessionNotice';
import { createProject } from './project.slice';
import {
  readProjectMeta,
  writeProjectMeta,
} from '../../apps/project/services/projectMeta';
import {
  sniffManifests,
  buildProjectMeta,
} from '../../apps/project/services/manifestSniffer';
import { createSession as createSessionThunk, addMessage, persistMessage } from '../sessionSlice';
import { generateId } from '@clawdao/shared-utils';
import { send } from '../../services/imReplyService';
import { unregisterCronJob } from '../../services/cronRegistrationService';
// ⭐ v1.0.35 / plan 133 —— 执行参数与会话输入框**共用同一份契约**（单一机制）。
import type { ChatRuntimePrefs } from '../../services/chat/types';
// ⭐ v1.0.35 / plan 134 —— 「上期结果注入」（替代 plan 133 的共享会话上下文）。
import {
  composeWithPreviousRun,
  loadPreviousRunResult,
} from '../../services/cron/previousRunContext';
// ⭐ v1.0.35 / plan 134 —— 会话 key 的**唯一**构造入口（前端侧）。
import { employeeTopicFor } from '../../services/session/sessionIdentity';
// ⭐ 2026-12-11 —— 定时会话标题前缀的**唯一真值**（侧栏认来源也用它，见 `sessionSource.ts`）。
import { SCHEDULED_SESSION_TITLE_PREFIX } from '../../services/session/sessionSource';
import type { Task, Employee } from '@clawdao/shared-types';

/** Truncate long text for CEO chat messages to prevent context bloat. */
function truncateForDisplay(text: string, maxLen = 200): string {
  if (!text || text.length <= maxLen) return text;
  return text.slice(0, maxLen) + '...';
}

/**
 * Build root context string for a delegated task (U7).
 * Traces the delegation chain back to the root task to reconstruct
 * the original CEO requirement and the task's position in the hierarchy.
 *
 * Returns undefined when the task IS the root (no delegation) so callers
 * can skip the injection entirely for backward compatibility.
 */
function buildRootContext(task: TaskItem, allTasks: TaskItem[]): string | undefined {
  // No rootTaskId, or this task IS the root — no delegation context to inject
  if (!task.rootTaskId || task.rootTaskId === task.id) return undefined;

  const rootTask = allTasks.find((t) => t.id === task.rootTaskId);
  if (!rootTask) return undefined;

  const parts: string[] = [];
  parts.push('这是来自 CEO 分配的任务。');

  if (rootTask.content) {
    parts.push(`原始需求: ${rootTask.content}`);
  }

  // Describe position in the delegation chain
  if (task.delegationChain && task.delegationChain.length > 1) {
    const chainStr = task.delegationChain.join(' → ');
    parts.push(`本任务在整个项目中的位置: ${chainStr}`);
  }

  return parts.join('\n');
}

/**
 * Record a scheduled task execution result in the DB.
 * Uses the `scheduled_task_record_execution` Tauri command.
 * This is a fire-and-forget call — errors are logged but not propagated.
 */
async function recordScheduledTaskExec(
  task: TaskItem,
  execStatus: 'completed' | 'failed',
  execResult: string | undefined,
  execError: string | undefined,
  /**
   * ⭐ v1.0.35 / plan 134 —— **这次执行用的会话 key**（落库 ⇒ 执行历史可寻址）。
   *
   * ⚠️ 为什么单独传而不是从 `task` 上读：`task` 是**执行开始时**的快照
   *   （Redux 不可变 ⇒ 后续 dispatch 不会反映到它身上）。
   */
  sessionKey?: string,
): Promise<void> {
  if (!task.scheduledTaskId) return;
  try {
    const execId = generateId();
    // ⭐⭐ v1.0.35 / plan 122 W6 —— **修「平均耗时永远为空」**（设计底稿 §7 P0 第 1 条）。
    //
    // 旧实现传的是 `durationSeconds: null`（写死）⇒ 任务中心的「平均耗时」**永远**算不出来。
    // 更糟的是 sidecar 侧 `started_at` 与 `finished_at` 用的是同一个 `now`
    // ⇒ 即使前端传了耗时也恒为 0（那一半由 sidecar 修，见 plan 122 W7）。
    //
    // ⇒ 现在传**真实**的 `startedAt` / `finishedAt`（`TaskItem` 上本来就是真时间戳，
    //   不是 `now`），耗时由 sidecar 自己算（显式传优先 → startedAt→finishedAt → 都没有才 null）。
    //   注意：`durationSeconds` **不再传** —— 一份事实只由一处算出，避免前端与 sidecar 各算一遍漂移。
    await invoke('scheduled_task_record_execution', {
      taskId: task.scheduledTaskId,
      execId,
      status: execStatus,
      result: execResult ?? null,
      error: execError ?? null,
      ...(task.startedAt ? { startedAt: task.startedAt } : {}),
      ...(task.completedAt ? { finishedAt: task.completedAt } : {}),
      // ⭐ v1.0.35 / plan 134 —— **当次用的会话 key**一起落库
      //   （⇒ 执行历史点得开；没有它 ⇒ 只能靠推导 ⇒ 策略一变就断链）。
      ...(sessionKey ? { sessionKey } : {}),
    });
  } catch (err) {
    console.warn('[TaskQueue] Failed to record scheduled task execution (non-critical):', err);
  }
}

/**
 * ⭐ v1.0.35 / plan 134 —— **系统保留的执行员工 id**（=「CEO 代跑」语义）。
 *
 * 这些 id **本来就不在** `employees` 表里（不是真员工）⇒
 * 「员工不存在」的判据必须把它们排除，否则会误杀：
 *   - `'ceo'` —— 即时派工的默认值（`CreateTaskModal` 的 instant 模式）；
 *   - `'ceo-director'` —— `resolveTargetEmployeeId` 的最终兜底。
 *
 * ⚠️ 「真员工被删了」和「这是系统 id」必须分开：
 *   前者要**显式失败**（不许静默换人），后者是**合法**的 CEO 代跑。
 */
const RESERVED_ASSIGNEE_IDS = new Set<string>(['ceo', 'ceo-director']);

/**
 * Count how many tasks are currently in 'running' state.
 * Used by the parallel-execution gate to decide whether to launch more.
 */
function countRunningTasks(items: TaskItem[]): number {
  let n = 0;
  for (const t of items) {
    if (t.status === 'running') n++;
  }
  return n;
}

/**
 * Read the maxParallel setting. Falls back to 3 (the recommended default)
 * when the settings slice hasn't loaded yet or the field is missing —
 * matches `defaultSettings.taskExecution.maxParallel` in services/settings.ts.
 */
function getMaxParallel(state: RootState): number {
  const cfg = state.settings?.settings?.taskExecution;
  if (!cfg) return 3;
  const n = Number(cfg.maxParallel);
  if (!Number.isFinite(n) || n < 1) return 1;
  if (n > 16) return 16; // hard cap — prevents accidental fork-bombing
  return Math.floor(n);
}

/**
 * Find the next ready task in FIFO order. A task is ready when:
 *   - status === 'pending'
 *   - all dependsOn entries are status 'done'
 *   - the assignee is NOT already running another task
 *
 * The per-assignee check is essential: the Pi SDK only allows one
 * prompt at a time on a given employee session ("Agent is already
 * processing. Specify streamingBehavior..."). The task queue's
 * maxParallel gate caps total concurrency, but does not by itself
 * prevent two tasks targeting the same employee from running in
 * parallel — that produces a 500 from the gateway. The check below
 * makes the drain loop skip such tasks (they stay 'pending' and
 * are picked up the moment the assignee finishes).
 *
 * Used by the parallel-execution drain loop in processNextTask. The
 * caller must have already verified the running-count < maxParallel
 * gate — otherwise we'd over-spawn.
 */
function findNextReadyTask(items: TaskItem[]): TaskItem | undefined {
  const busyAssignees = new Set<string>();
  for (const t of items) {
    if (t.status === 'running') busyAssignees.add(t.assigneeId);
  }
  return items.find(
    (t) =>
      t.status === 'pending' &&
      !busyAssignees.has(t.assigneeId) &&
      t.dependsOn.every((depId: any) => {
        const dep = items.find((i: any) => i.id === depId);
        return dep?.status === 'done';
      }),
  );
}

export interface ExecutionLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
}

export interface TaskItem {
  id: string;
  content: string;
  /**
   * 可选：面向用户的简短展示文案（会话标题、会话首条消息、CEO/IM 通知）。
   * 缺省时回落到 content。LLM 始终收到完整 content —— displayContent
   * 只影响展示，不影响执行（如应用市场安装任务的完整指令）。
   */
  displayContent?: string;
  assignerId: string;
  assigneeId: string;
  priority: 'low' | 'normal' | 'high';
  status: 'pending' | 'running' | 'done' | 'failed' | 'scheduled' | 'queued';
  dependsOn: string[];
  cancelledDueTo?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  result?: string;
  error?: string;
  errorDetail?: string;
  retryCount?: number;
  /** Execution trace logs (streamed from adapter progress events) */
  executionLogs: ExecutionLog[];
  /** Link to an execution Session for drill-down viewing */
  sessionId?: string;
  /**
   * ⭐⭐ v1.0.34 / plan 109 —— **这条任务的归属会话**（= 发起它的那次对话）。
   *
   * ## 为什么必须有
   *
   * 任务开始 / 完成 / 失败三条通知过去用 `addCeoMessage(...)` 投递
   * ⇒ 那个 action **没有会话参数** ⇒ 永远落进「此刻用户正在看的会话」
   * ⇒ 用户中途切了会话，结果就落到**另一个**会话（用户 2026-11-11 截图：
   * 「执行结果应该在本会话回复，但是显示在了另一个会话」）。
   *
   * ## 语义
   *
   * - 有值 ⇒ 三条通知**都**写进这个会话（开始与结束必同会话）。
   * - 无值 ⇒ 任务**开始时**补取一次 active 会话并写回本字段
   *   （老任务 / 系统任务也不丢通知），仍无 ⇒ **不往任何会话写通知**
   *   （只进任务中心 / 执行日志 / IM 推送）—— 不污染不相干的对话。
   */
  originSessionId?: string;
  /**
   * ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
   *
   * 与会话输入框共用 `ChatRuntimePrefs` 契约 ⇒ 定时任务与交互回合语义一致。
   *
   * ## 为什么必须有
   *
   * 定时任务是**无人值守**的：若不显式带 `alwaysApprove`，审批门会按「交互回合」
   * 处理 ⇒ `bash` / `write` / `edit` 每次等满 60s 等一个**没人能点的**弹窗
   * ⇒ 连续 3 次超时后熔断 ⇒ 任务停在「授权超时」。
   * （真机取证 2026-11-19：`task_executions.result` 原文「连续两次授权超时（各 60 秒）」。）
   */
  runtimePrefs?: ChatRuntimePrefs;
  /** IM conversation to send the result back to (for external IM platforms) */
  conversationId?: string;
  /** IM platform identifier (e.g., 'wechat') */
  platform?: string;
  /** Task type categorization */
  type?: 'aigc' | 'distribution' | 'scheduled';
  /** Progress 0-100 for running tasks */
  progress?: number;
  /** ISO timestamp for scheduled execution */
  scheduledAt?: string;
  /** Recurrence pattern */
  recurrence?: 'none' | 'daily' | 'weekly' | 'cron';
  /** Cron expression when recurrence is 'cron' */
  cronExpression?: string;
  /** Delegation chain: ordered list of employee ids from root to current assignee */
  delegationChain?: string[];
  /** Where the task was created: direct from CEO vs delegated by a manager */
  source?: 'direct' | 'delegated' | 'escalated';
  /** Employee id of who delegated this task (immediate parent in the chain) */
  delegatedBy?: string;
  /** Root task id this task descends from (for chain grouping) */
  rootTaskId?: string;

  /** 新增: 任务业务类型 — 用于 executor 路由 */
  taskType?: 'asr' | 'tts' | 'videoGen' | 'autoEdit' | 'publish' | 'generic';

  /** 新增: 执行参数（传递给 executor 的原始参数） */
  params?: Record<string, unknown>;

  /** 关联的定时任务 ID（为空则是普通任务） */
  scheduledTaskId?: string;

  /**
   * ⭐ v1.0.35 / plan 134 —— **本次执行的唯一标识**（定时任务专有）。
   *
   * 作用：让「每次执行一个会话」（会话 key 带 runId）⇒
   * 执行历史里点第 N 期 ⇒ 看到的就是**那一次**的会话，而不是 1..N 累积。
   */
  runId?: string;

}

export interface TaskQueueState {
  items: TaskItem[];
  isProcessing: boolean;
}

const initialState: TaskQueueState = {
  items: [],
  isProcessing: false,
};

export const enqueueTask = createAsyncThunk(
  'taskQueue/enqueue',
  async (
    task: Omit<TaskItem, 'id' | 'createdAt' | 'status' | 'executionLogs'>,
    { rejectWithValue, getState },
  ) => {
    try {
      const id = `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      // ⭐⭐ v1.0.34 / plan 109 —— **归属会话**在**入队这一刻**定下来。
      //
      // 为什么是入队时刻而不是「通知时刻」：任务开始与结束之间用户随时会切会话
      // ⇒ 若按「通知时刻」取，⏳ 与 ✅ 会落进两个会话（用户 2026-11-11 截图）。
      //
      // 调用方可以显式传 `originSessionId` 覆盖（= 「这条任务属于哪次对话」由创建方决定）。
      const originSessionId =
        task.originSessionId ??
        (getState() as RootState).ceoChat?.activeSessionId ??
        undefined;
      const item: TaskItem = {
        ...task,
        dependsOn: task.dependsOn ?? [],
        executionLogs: [],
        id,
        createdAt: new Date().toISOString(),
        status: 'pending',
        source: task.source ?? 'direct',
        delegationChain: task.delegationChain ?? [task.assigneeId],
        rootTaskId: task.rootTaskId ?? id,
        ...(originSessionId ? { originSessionId } : {}),
      };
      return item;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to enqueue task');
    }
  }
);

export const delegateTask = createAsyncThunk<
  TaskItem,
  { parentTaskId: string; assigneeId: string; content: string; priority?: TaskItem['priority']; reason?: string },
  { state: RootState }
>(
  'taskQueue/delegate',
  async ({ parentTaskId, assigneeId, content, priority, reason }, { getState, dispatch, rejectWithValue }) => {
    const state = getState();
    const parent = state.taskQueue.items.find((t: any) =>t.id === parentTaskId);
    if (!parent) return rejectWithValue('Parent task not found') as never;
    const chain = [...(parent.delegationChain ?? [parent.assigneeId]), assigneeId];
    const action = await dispatch(
      enqueueTask({
        content,
        assignerId: parent.assigneeId,
        assigneeId,
        priority: priority ?? parent.priority,
        dependsOn: [],
        delegationChain: chain,
        source: 'delegated',
        delegatedBy: parent.assigneeId,
        rootTaskId: parent.rootTaskId ?? parent.id,
      }),
    );
    const created = action.payload as TaskItem;
    if (reason) {
      dispatch(
        appendExecutionLog({
          taskId: created.id,
          log: { timestamp: new Date().toISOString(), level: 'info', message: `委派原因：${reason}` },
        }),
      );
    }
    return created;
  },
);

export const escalateTask = createAsyncThunk<
  TaskItem,
  { taskId: string; toAssigneeId: string; reason?: string },
  { state: RootState }
>(
  'taskQueue/escalate',
  async ({ taskId, toAssigneeId, reason }, { getState, dispatch, rejectWithValue }) => {
    const state = getState();
    const original = state.taskQueue.items.find((t: any) =>t.id === taskId);
    if (!original) return rejectWithValue('Task not found') as never;

    // ⚠️ v1.0.33 / plan 052 D-9：**接线 canEscalate** ——
    //   用户拍板「把死字段变活：canEscalate=false 要真的拦截上报」。
    //   在此之前 `canEscalate` 全仓零消费：上报走 `<<escalate>>` 标签，
    //   而标签解析出来的 `EscalateCommand` 只带 {to, reason, taskId}，
    //   **从不查这个开关** ⇒ 「不允许上报」这个配置形同虚设。
    //
    //   判据与 `ceoTools.ts:165` 的 canDelegate 闸门对称：
    //   源员工 `canEscalate === false` ⇒ 拒绝上报。
    //   `undefined` 默认为允许（向后兼容，老数据没这个字段不受影响）。
    const sourceEmployee = state.employee.items.find(
      (e: any) => e.id === original.assigneeId,
    );
    if (sourceEmployee && sourceEmployee.canEscalate === false) {
      return rejectWithValue(
        `员工「${sourceEmployee.name}」未开启向上级上报（canEscalate=false），无法上报`,
      ) as never;
    }

    const chain = [...(original.delegationChain ?? [original.assigneeId]), toAssigneeId];
    const action = await dispatch(
      enqueueTask({
        content: original.content,
        assignerId: original.assigneeId,
        assigneeId: toAssigneeId,
        priority: 'high',
        dependsOn: [],
        delegationChain: chain,
        source: 'escalated',
        delegatedBy: original.assigneeId,
        rootTaskId: original.rootTaskId ?? original.id,
      }),
    );
    const created = action.payload as TaskItem;
    if (reason) {
      dispatch(
        appendExecutionLog({
          taskId: created.id,
          log: { timestamp: new Date().toISOString(), level: 'warn', message: `上报原因：${reason}` },
        }),
      );
    }
    return created;
  },
);

/**
 * Resolve an agent adapter ID for a task.
 *
 * Priority: `employee.agentId` → undefined (don't default to "pi").
 * If the employee has no agentId, they cannot use an AgentAdapter and
 * should not have tasks routed through one. The caller should fall back
 * to using the employee's configured LLM model directly.
 */
function resolveAgentId(assigneeId: string, employees: Employee[]): string | undefined {
  const employee = employees.find((e: any) => e.id === assigneeId);
  if (employee?.agentId) return employee.agentId;
  return undefined;
}

/**
 * Execute ONE specific task by id — extracted from the old monolithic
 * `processNextTask` so the parallel-execution drain loop can fire it
 * fire-and-forget for each ready task.
 *
 * The function:
 *   - Looks up the task by id (re-fetches on every call so it sees the
 *     latest state, in case a higher-priority retry landed first).
 *   - Validates the employee has an adapter or direct LLM model.
 *   - Dispatches `startTask` (which flips status to 'running' and
 *     increments the `running` count via the existing isProcessing
 *     reducer logic).
 *   - Creates the execution session, subscribes to adapter progress
 *     events, builds the system prompt + tool set, runs the adapter
 *     (or the bare LLM fallback), and dispatches `completeTask` /
 *     `failTask` at the end.
 *
 * Returns when the task is in a terminal state ('done' | 'failed').
 * Any dispatch fired by the middleware (startTask / completeTask /
 * failTask) will re-trigger the drain loop in `processNextTask` so
 * the next ready task can take the freed slot.
 */
async function executeTaskById(
  taskId: string,
  ctx: { getState: () => RootState; dispatch: any },
): Promise<void> {
  const { getState, dispatch } = ctx;
  const state = getState();
  const items = state.taskQueue.items;
  const employees = state.employee.items;

  const ready = items.find((t) => t.id === taskId);
  // Tolerate 'running' too — the drain loop flips status before
  // calling this helper so the next iteration's runningCount gate
  // is accurate. If we see 'pending' instead, the loop is calling
  // us directly (e.g. a unit test) and we'll start the task below.
  if (!ready || (ready.status !== 'pending' && ready.status !== 'running')) {
    // Already started by another concurrent drain pass, or it was
    // cancelled. Nothing to do.
    return;
  }

  // Only flip to 'running' if the loop didn't already do it.
  if (ready.status === 'pending') {
    dispatch(startTask(ready.id));
  }

  // ── ⭐⭐ v1.0.34 / plan 109 —— 通知的落点会话（**一次定，三条通知共用**）──
  //
  // ⚠️ 过去三条通知都走 `addCeoMessage(...)` ⇒ **没有会话参数**
  // ⇒ 永远落进「此刻用户正在看的会话」
  // ⇒ 用户在任务执行期间切了会话 ⇒ 结果落到**另一个**会话
  // （用户 2026-11-11 截图：「执行结果应该在本会话回复，但是显示在了另一个会话」）。
  //
  // ⇒ 这里在**任务开始这一刻**把落点定死：
  //   ① 任务自带 `originSessionId`（发起时捕获）⇒ 用它；
  //   ② 没有 ⇒ 用此刻的 active 会话，**并写回任务条目**
  //      ⇒ 开始通知与结束通知必然同一个会话；
  //   ③ 仍没有 ⇒ `null` ⇒ **不往任何会话写通知**（不污染不相干的对话）。
  //
  // ⭐⭐ 2026-12-11 —— **定时任务一律不走上面这条 CEO 落点链**：
  //   用户批注「全部用客户端的当前 CEO 会话，导致正在执行的会话被定时任务污染」。
  //   定时任务的通知只进**它自己的执行会话**（下方 `taskOwnSessionId`），
  //   绝不写进用户正在聊的 CEO 会话 ⇒ `noticeSessionId` 对定时任务恒为 `null`。
  const isScheduledTask = Boolean(ready.scheduledTaskId);
  const noticeSessionId = isScheduledTask
    ? null
    : resolveNoticeSessionId({
      originSessionId: ready.originSessionId,
      activeSessionId: (state.ceoChat as { activeSessionId?: string | null } | undefined)
        ?.activeSessionId ?? null,
    });
  if (!isScheduledTask && noticeSessionId && noticeSessionId !== ready.originSessionId) {
    dispatch(setTaskOriginSession({ taskId: ready.id, originSessionId: noticeSessionId }));
  }

  /**
   * ⭐ 任务通知的统一投递口（2026-12-11）。
   *
   * - **定时任务** ⇒ 写进**任务自己的执行会话**（独立会话，标题带「定时 · 」标注）；
   *   会话还没建（早退分支）⇒ **不投递**（不污染任何会话）。
   * - **其它任务**（CEO 派工 / 即时任务）⇒ 保持原行为：落进归属的 CEO 会话。
   */
  let taskOwnSessionId: string | null = null;
  const notify = (text: string): void => {
    if (!isScheduledTask) {
      deliverSessionNotice({ dispatch, sessionId: noticeSessionId, text });
      return;
    }
    if (!taskOwnSessionId) return;
    const message = {
      id: generateId(),
      role: 'agent' as const,
      agentName: ready.assigneeId,
      content: text,
      timestamp: new Date().toISOString(),
    };
    dispatch(addMessage({ sessionId: taskOwnSessionId, message }));
    dispatch(persistMessage({ sessionId: taskOwnSessionId, message }));
  };

  // 展示文案：优先 displayContent（简短摘要），缺省回落完整 content。
  // LLM 执行始终使用 ready.content 全文（见下方 adapterTask / employeeTask payload）。
  const displayText = ready.displayContent ?? ready.content;

  // Resolve employee UUID → agent adapter ID
  const readyEmployee = employees.find((e: any) => e.id === ready.assigneeId);
  const agentId = resolveAgentId(ready.assigneeId, employees);
  const hasAdapter = agentId ? agentRuntime.getAdapter(agentId) : undefined;

  // ⭐ v1.0.35 / plan 134 —— **指定的员工不存在 ⇒ 显式失败**（不许静默换人）。
  //
  // 旧行为：员工被删/停用 ⇒ `readyEmployee` 是 undefined ⇒
  //   `resolveEmployeeLlm` 的兜底链会落到「跟随 CEO」⇒ **任务悄悄由 CEO 干了**。
  //   用户以为「这活儿是小王做的」，实际是 CEO 做的 ⇒ **静默错配**。
  //
  // ⚠️ 例外：`ceo` / `ceo-director` 是**系统保留 id**（=「CEO 代跑」语义，
  //   见 `resolveTargetEmployeeId` 的兜底链）⇒ 它们本来就不在 employees 表里
  //   ⇒ 不算「员工不存在」。
  // ⚠️ 定时任务 `assignee_id` 为空（存量任务）⇒ 不在此判失败
  //   （兜底到 CEO 继续跑，UI 上标注「未指定执行员工」；见 plan 134 §2）。
  if (
    ready.assigneeId &&
    !readyEmployee &&
    !RESERVED_ASSIGNEE_IDS.has(ready.assigneeId)
  ) {
    const errorMsg =
      `执行员工已不存在（${ready.assigneeId}）—— 任务未执行。请在任务中心编辑该任务，重新指定执行员工。`;
    dispatch(failTask({ taskId: ready.id, error: errorMsg }));
    dispatch(appendExecutionLog({
      taskId: ready.id,
      log: { timestamp: new Date().toISOString(), level: 'error', message: errorMsg },
    }));
    // ⭐ v1.0.35 / plan 134 —— 执行结果也要落库（否则执行历史里看不到这次失败）。
    recordScheduledTaskExec(ready, 'failed', undefined, errorMsg).catch(() => {});
    notify(`❌ 任务失败：${truncateForDisplay(displayText)}\n\n错误：${errorMsg}`);
    void send({
      conversationId: ready.conversationId,
      platform: ready.platform,
      content: `❌ 任务失败：${truncateForDisplay(displayText)}\n\n错误：${errorMsg}`,
    });
    return;
  }

  // ⭐ v1.0.33 / fix-37 —— 员工模型解析走**唯一口径**
  //   （`services/llm/employeeLlm.ts`）。
  //
  //   旧判据：`readyEmployee?.modelProvider && readyEmployee?.modelName`
  //   ⇒ 要求两个字段**同时非空** ⇒ 而员工设置里「跟随 CEO / 跟随引擎默认」
  //   的**落库形态就是两个字段都空**（`characterCardToUpdateInput` 的
  //   `|| undefined`）⇒ **默认配置的员工被判成「未配置模型」**
  //   ⇒ 派工直接失败，CEO 只看到「未配置 LLM 模型，请在员工设置的『模型』里指定」。
  //
  //   现在：解析器把「跟随」落成代码（引擎留空 ⇒ 跟随 CEO；模型留空 ⇒
  //   跟随引擎默认）⇒ 默认配置**照常派工**。
  const llmResolution = resolveEmployeeLlm({
    employee: readyEmployee,
    employees,
    // CEO 的真身是 employees 表里那条 role='director' 的记录（真机：Alex）。
    ceo: employees.find((e: any) => e.role === 'director') ?? null,
    modelState: state.model,
  });
  const hasDirectLlm = llmResolution.ok;


  // If no adapter and no usable LLM anywhere, fail the task
  //
  // ⭐ v1.0.33 / fix-37 —— 走到这里只可能是「**系统里一个可用 LLM 都没有**」
  //   （解析器已把「员工没显式配置」判成可执行 —— 那是 UI 里的「跟随」）。
  //   ⇒ 提示必须指向**全局**的「设置 → 模型」，
  //   **不能**再指向「员工设置 → 模型」（那里本来就有「跟随 CEO」，
  //   让用户去那儿找一个根本没有的必填项 = 把人引向一条死路）。
  if (!hasAdapter && !hasDirectLlm) {
    const name = readyEmployee?.name || ready.assigneeId;
    const errorMsg = `没有可用的 LLM 模型（员工「${name}」无法执行）`;
    dispatch(failTask({
      taskId: ready.id,
      error: errorMsg,
    }));
    const displayMsg = `❌ 任务失败: ${truncateForDisplay(displayText)}\n\n原因: 系统里没有可用的 LLM 模型，员工「${name}」无法执行。请在「设置 → 模型」里添加并启用一个 LLM 模型`;
    // ⭐ plan 109 —— 落进**归属会话**（不是「此刻用户正在看的会话」）。
    notify(displayMsg);
    // v1.0.29 plan 043 W8 — single send(opts) API. 1-shot path:
    // opts.stream absent → sidecar dispatches
    // `output:gen-ai:chat:message` → adapter.sendOneShot.
    void send({ conversationId: ready.conversationId, platform: ready.platform, content: displayMsg });
    return;
  }

  // If no adapter but employee has direct LLM model, fall back to direct chat
  const useDirectLlm = !hasAdapter && hasDirectLlm;

  // (startTask already dispatched in the drain loop or in the early
  //  'pending' branch above — do NOT dispatch it again here, as that
  //  would be a no-op throw on a non-pending task.)

  // Create execution session for observability
  const empName = employees.find((e: any) => e.id === ready.assigneeId)?.name || ready.assigneeId;
  const sessionAgentIds = useDirectLlm ? [] : (agentId ? [agentId] : []);
  // 2026-08-20: 必须传 characterId=assigneeId，否则 SessionPanel 拿不到 employee
  // 数据，sessionEmployeeMissing=true，handleSendMessage 被挡，UI 提示「员工数据缺失」。
  // 原 taskQueue 只传 agentIds 不传 characterId，是 SessionPanel v1.0.23+ bug 003
  // 的设计假设「有 agentIds 就够」—— 但 taskSession 的 agentIds 是 runtime adapter id
  // (e.g. 'pi')，不是 employee id，SessionPanel 走 characters.find(characterId)
  // 找不到就报错。改：characterId=assigneeId (employee id) + agentIds=runtime id。
  const sessionResult = await dispatch(createSessionThunk({
    // ⭐ 2026-12-11 —— 定时任务的会话**标注来源**（「定时 · 」），与会话列表里的
    //   「承接单」标注同一套约定；非定时任务保持历史标题。
    title: isScheduledTask ? `${SCHEDULED_SESSION_TITLE_PREFIX}${displayText}` : `Task: ${displayText}`,
    agentIds: sessionAgentIds,
    characterId: ready.assigneeId,
  }));
  const session = sessionResult.payload as { id: string } | undefined;
  if (session?.id) {
    taskOwnSessionId = session.id;
    dispatch(linkTaskSession({ taskId: ready.id, sessionId: session.id }));
    // Write the user's task instruction as the opening message of the session.
    // 展示层只写 displayText（摘要），完整指令仍通过 payload 发给 LLM。
    const userMsg = {
      id: generateId(),
      role: 'user' as const,
      content: displayText,
      timestamp: new Date().toISOString(),
    };
    dispatch(addMessage({ sessionId: session.id, message: userMsg }));
    dispatch(persistMessage({ sessionId: session.id, message: userMsg }));
  }

  // Subscribe to adapter progress events (only when using an adapter)
  let unsubscribe: (() => void) | null = null;
  if (agentId) {
    unsubscribe = agentRuntime.subscribe(agentId, (event) => {
      const log: ExecutionLog = {
        timestamp: new Date().toISOString(),
        level: event.type === 'error' ? 'error' : event.type === 'warn' ? 'warn' : 'info',
        message: typeof event.payload?.message === 'string' ? event.payload.message : JSON.stringify(event.payload),
      };
      dispatch(appendExecutionLog({ taskId: ready.id, log }));

      // Also mirror to session messages
      if (session?.id) {
        const execMsg = {
          id: `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'agent' as const,
          agentId,
          agentName: empName,
          content: log.message,
          timestamp: log.timestamp,
        };
        dispatch(addMessage({ sessionId: session.id, message: execMsg }));
        dispatch(persistMessage({ sessionId: session.id, message: execMsg }));
      }
    });
  }

  // Build root context for delegated tasks (U7) — traces the delegation
  // chain back to the root task and injects the CEO's original requirement
  // into the employee's prompt as context.
  const rootContext = buildRootContext(ready, items);

  // ⭐ v1.0.35 / plan 134 —— **上期结果注入**（替代 plan 133 的「共享会话看上下文」）。
  //   「每日日报第 2 期参考第 1 期」这个真实需求，由**上期产物**满足，
  //   而不是靠共享会话 ⇒ 共享会话的副作用（无限增长 + 跨期污染）就消失了。
  //
  // ⚠️ 只影响**发给 LLM 的正文**；任务卡片上显示的仍是用户写的那段
  //   （`displayText` 取自 `TaskItem.content`）。
  // ⚠️ 查失败**降级为「无上期」**，不让历史查询拖垮本次执行（见模块内注释）。
  const previousRunResult = ready.scheduledTaskId
    ? await loadPreviousRunResult(ready.scheduledTaskId)
    : null;
  const effectiveContent = previousRunResult
    ? composeWithPreviousRun(ready.content, previousRunResult)
    : ready.content;

  // Self-evolution fix (v2.16): build the full system prompt + tool set for
  // the employee and attach them to the adapter task payload. Previously
  // processNextTask only forwarded `content` and `rootContext`, so the
  // Pi adapter fell back to the bare "You are employee X." with no tools —
  // which is why scheduled tasks like "查询北京的天气" could not use
  // web_search or suggest_capability to find a real answer.
  const skillTools = getAllSkillToolDefinitions();
  const employeeSystemPrompt = buildEmployeeSystemPrompt(
    {
      roleTitle: (readyEmployee as any)?.roleTitle,
      roleGoal: (readyEmployee as any)?.roleGoal,
      roleBackstory: (readyEmployee as any)?.roleBackstory,
      personality: (readyEmployee as any)?.personality,
      systemPrompt: (readyEmployee as any)?.systemPrompt,
    },
    skillTools,
  );

  // Convert TaskItem to shared-types Task for adapter execution
  const adapterTask: Task = {
    id: ready.id,
    type: 'task',
    payload: {
      content: effectiveContent,
      priority: ready.priority,
      ...(rootContext ? { rootContext } : {}),
      ...(agentId ? { employeeId: agentId, systemPrompt: employeeSystemPrompt, tools: skillTools } : {}),
      // ⭐ 2026-11-30 记忆/梦境审计修复 —— 同 direct-LLM 路：知识库绑定下发。
      ...(agentId
        ? {
            employee: {
              id: agentId,
              knowledgeBaseIds: ((readyEmployee as any)?.knowledgeBaseIds ?? []) as string[],
            },
          }
        : {}),
      // ⭐ v1.0.35 / plan 133 —— 执行参数（同 direct-LLM 路）。
      ...(ready.runtimePrefs ? { runtimePrefs: ready.runtimePrefs } : {}),
    },
  };

  // Add a started log
  // Avoid rendering the literal string "agent: undefined" when the
  // employee has no agent adapter binding — that was confusing in
  // scheduled-task failure logs (e.g. "agent: undefined" looked like
  // a config bug even though useDirectLlm was correctly routing
  // through the Pi Gateway with the full tool set).
  const agentLabel = agentId ? agentId : 'direct-llm';
  dispatch(appendExecutionLog({
    taskId: ready.id,
    log: { timestamp: new Date().toISOString(), level: 'info', message: `Task started — assigned to ${empName} (route: ${agentLabel})` },
  }));

  // Notify user that task has started executing
  // ⭐⭐ v1.0.34 / plan 109 —— 落进**归属会话**（任务开始这一刻定死 ⇒
  //   后面无论用户切到哪个会话，**结束通知也会回到这里**）。
  //   ⭐ 2026-12-11：定时任务改为落进**它自己的执行会话**（见 `notify`）。
  notify(`⏳ 任务执行中：${truncateForDisplay(displayText)}\n\n已分配给 ${empName}，请稍候...`);

  // ⭐ v1.0.35 / plan 134 —— **每次执行一个会话**（推翻 plan 133 的「一任务一会话」）。
  //   · 会话缓存键带上 runId ⇒ 每次执行都**新建**会话对象
  //     （不新建的话，第 2 次执行会复用第 1 次的 session 对象 ⇒ 发到第 1 次的 key）。
  //   · 侧写会话 key（第三段）也带 runId ⇒ `clawdao:employee:<emp>:task-<task>-<run>`
  //     ⇒ 「执行历史点第 N 期」看到的就是**那一次**的会话。
  //   · 非定时任务（CEO 派工等）保持原行为（按员工共享）。
  //
  // ⚠️ 每次执行都新建 ⇒ `activeSessions` 会**逐次增长** ⇒ 必须执行完就释放
  //   （见完成/失败分支里的 `releaseEmployeeSession`）⇒ 否则长期运行会漏内存 + 漏订阅。
  const runSuffix = ready.scheduledTaskId && ready.runId ? `-${ready.runId}` : '';
  const taskSessionKey = ready.scheduledTaskId
    ? `pi-task-${ready.assigneeId}-${ready.scheduledTaskId}${runSuffix}`
    : `pi-task-${ready.assigneeId}`;
  // ⭐ 任务级会话 id（⇒ 侧写开一个独立会话）。
  //   定时任务用它 ⇒ ① 授权策略说了算（交互会话的实时覆盖值管不到它）
  //   ② 定时任务的对话不污染用户正在聊的员工会话。
  const taskSessionId = ready.scheduledTaskId
    ? `task-${ready.scheduledTaskId}${runSuffix}`
    : undefined;
  // ⭐ v1.0.35 / plan 134 —— sidecar 侧**真实**的会话 key（随执行结果落库）。
  //   必须与 `employeeAdapter` 里 `createEmployeeSession` 用的那条**逐字一致**
  //   ⇒ 两边都走 `employeeTopicFor`（唯一构造入口，见 sessionIdentity.ts）。
  const taskSessionKeyFull = taskSessionId
    ? employeeTopicFor(ready.assigneeId, taskSessionId)
    : undefined;

  try {
    let resultText: string;
    let success: boolean;
    let errorMsg: string | undefined;

    if (useDirectLlm) {
      // v2.16 — self-evolution fix for direct-LLM employees (e.g. "Alex").
      //
      // When an employee has no Pi agent binding but HAS a direct LLM model,
      // `useDirectLlm` is true and the original code routed through the bare
      // `chat()` API — which has NO tool support. The LLM received only a
      // user message like "查询北京的天气" with zero tools, which is why
      // scheduled tasks always answered "抱歉我无法联网查询实时天气数据".
      //
      // Fix: route through the Pi adapter instead, which provides the full
      // tool set (web_search, kb_search, suggest_capability, etc.) via the
      // Pi Gateway. The employee's identity is preserved via employeeId in
      // the task payload.
      //
      // 2026-08-21 fix: 直接使用 import 的 employeeAdapter，不要走
      // `agentRuntime.getAdapter('pi')` —— pi 被有意排除在
      // piRuntimeManager.adapterMap 之外（见该文件头部注释），getAdapter('pi')
      // 恒返回 undefined，导致这里总是落入旧的裸 chat() 兜底：伪造的 provider
      // 配置（baseUrl: ''、models: []）必然调用失败，且 catch 不回填
      // errorMsg，用户只能看到 "Unknown execution error"。
      // （应用市场安装任务走的就是这条路径。）
      // v2.16 — cache session per-employee so different employees don't
      // share the same GatewayPiSession (which captures employeeId,
      // systemPrompt, and tools in its closure at creation time).
      //
      const employeeTask: Task = {
        id: ready.id,
        type: 'task',
        payload: {
          content: effectiveContent,
          ...(rootContext ? { rootContext } : {}),
          employeeId: ready.assigneeId,
          systemPrompt: employeeSystemPrompt,
          // ⭐ 2026-11-30 记忆/梦境审计修复 —— 员工绑定的知识库随任务下发，
          //   employeeAdapter 用它做统一检索的 KB 路（此前该字段无任何消费点）。
          employee: {
            id: ready.assigneeId,
            knowledgeBaseIds: ((readyEmployee as any)?.knowledgeBaseIds ?? []) as string[],
          },
          // ⭐ v1.0.35 / plan 133 —— **执行参数**（授权 / 能力 / 思考 / 浏览器）。
          //   定时任务带着它跑 ⇒ 无人值守任务不再卡在「等一个没人能点的审批弹窗」。
          ...(ready.runtimePrefs ? { runtimePrefs: ready.runtimePrefs } : {}),
          ...(taskSessionId ? { sessionId: taskSessionId } : {}),
          // ⭐ v1.0.33 / fix-37 —— 把**解析出来的**模型钉给 sidecar。
          //   此前 `modelProvider` / `modelName` 只被当成「有没有配模型」的
          //   闸门，**从不**下发 ⇒ 员工实际跑的是 sidecar 的默认模型，
          //   员工设置里选的模型是**摆设**。
          //   现在「跟随 CEO」真的 = CEO 那个模型，显式绑定真的 = 选中的那个。
    ...(llmResolution.binding
      ? {
          modelProvider: llmResolution.binding.providerId,
          modelName: llmResolution.binding.modelName,
          // ⭐ v1.0.36 —— 与 CEO 聊天路（llm-handler.ts:154-155）逐字同名同结构：
          //   协议 + 端点下发后，sidecar resolvePinnedModel 的 Path 2 合成兜底
          //   才能覆盖「条目刚保存、providers/sync 还没落盘」的竞态窗口。
          ...(llmResolution.binding.api ? { modelApi: llmResolution.binding.api } : {}),
          ...(llmResolution.binding.baseUrl ? { modelBaseUrl: llmResolution.binding.baseUrl } : {}),
        }
      : {}),
          tools: skillTools,
        },
      };
      const result = await employeeAdapter.execute(taskSessionKey, employeeTask);
      success = result.success;
      resultText = success
        ? (typeof result.data?.text === 'string' ? result.data.text : JSON.stringify(result.data ?? { message: 'Completed' }))
        : '';
      errorMsg = !success ? (result.error || 'Pi 执行失败（未返回错误详情）') : undefined;
    } else {
      // Adapter path: execute via agent runtime
      const result = await agentRuntime.execute(agentId, adapterTask);
      success = result.success;
      if (result.success) {
        if (result.data?.mode === 'bus-event-driven') {
          resultText = '任务已通过事件流执行，请在会话中查看完整结果';
        } else if (typeof result.data?.text === 'string') {
          resultText = result.data.text;
        } else {
          resultText = JSON.stringify(result.data ?? { message: 'Task completed' });
        }
      } else {
        resultText = '';
        // P0 follow-up bugfix: the adapter path wasn't propagating
        // `result.error` into the failTask dispatch — the user saw
        // "Unknown execution error" instead of the real reason. Mirror
        // the same errorMsg plumbing that the useDirectLlm path uses.
        errorMsg = result.error || `Agent ${agentId} 执行失败（未返回错误详情）`;
      }
    }

    if (unsubscribe) unsubscribe();

    if (success) {
      dispatch(appendExecutionLog({
        taskId: ready.id,
        log: { timestamp: new Date().toISOString(), level: 'info', message: `Task completed: ${resultText}` },
      }));
      // Write execution result back to DB if this is a scheduled task
      recordScheduledTaskExec(ready, 'completed', resultText, undefined, taskSessionKeyFull).catch(() => {});
      dispatch(completeTask({ taskId: ready.id, result: resultText }));
      // ⭐ v1.0.35 / plan 134 —— **释放本次执行新建的会话**。
      //   每次执行都新建会话对象（run 级 key）⇒ 不释放的话 `activeSessions`
      //   会**逐次增长**（内存 + SSE 订阅双泄漏）⇒ 定时任务每天跑一次，
      //   一年就是 365 条僵尸条目。
      //   ⚠️ 只释放**定时任务**的（run 级 key）；非定时任务按员工共享，
      //     释放掉会让下一个任务重新建会话（无害但没必要）。
      if (ready.scheduledTaskId) releaseEmployeeSession(taskSessionKey);
      // 应用市场安装任务：成功后把安装目录确定性注册进「应用」列表
      // （等价于手动「导入 → 使用现有文件夹」），不再依赖 LLM 自觉。
      if (ready.params?.marketplace) {
        await registerMarketplaceProject(ready, dispatch);
      }
      const displayResult = truncateForDisplay(resultText, 300);
      const completionText = `✅ 任务完成：${truncateForDisplay(displayText)}\n\n结果：${displayResult}`;
      // ⭐⭐ v1.0.34 / plan 109 —— 落进**归属会话**（与「任务执行中」同一个）。
      notify(completionText);
      // Send task result back to IM platform if originated from an IM conversation
      // v1.0.29 plan 043 W8 — single send(opts) API. 1-shot path.
      void send({
        conversationId: ready.conversationId,
        platform: ready.platform,
        content: completionText,
      });
      // Mirror final result to the execution session
      if (session?.id) {
        const resultMsg = {
          id: generateId(),
          role: 'agent' as const,
          agentId: agentId ?? empName,
          agentName: empName,
          content: resultText,
          timestamp: new Date().toISOString(),
        };
        dispatch(addMessage({ sessionId: session.id, message: resultMsg }));
        dispatch(persistMessage({ sessionId: session.id, message: resultMsg }));
      }
    } else {
      const error = errorMsg || 'Unknown execution error';
      dispatch(appendExecutionLog({
        taskId: ready.id,
        log: { timestamp: new Date().toISOString(), level: 'error', message: `Task failed: ${error}` },
      }));
      // Write execution result back to DB if this is a scheduled task
      recordScheduledTaskExec(ready, 'failed', undefined, error, taskSessionKeyFull).catch(() => {});
      dispatch(failTask({ taskId: ready.id, error }));
      // ⭐ v1.0.35 / plan 134 —— 失败也要释放（否则失败的任务同样漏一个会话条目）。
      if (ready.scheduledTaskId) releaseEmployeeSession(taskSessionKey);
      const failureText = `❌ 任务失败：${truncateForDisplay(displayText)}\n\n错误：${error}`;
      // ⭐⭐ v1.0.34 / plan 109 —— 落进**归属会话**（与「任务执行中」同一个）。
      notify(failureText);
      // Send failure notice back to IM platform if originated from an IM conversation
      // v1.0.29 plan 043 W8 — single send(opts) API. 1-shot path.
      void send({
        conversationId: ready.conversationId,
        platform: ready.platform,
        content: failureText,
      });
      // Mirror failure to the execution session
      if (session?.id) {
        const failMsg = {
          id: generateId(),
          role: 'agent' as const,
          agentId: agentId ?? empName,
          agentName: empName,
          content: `❌ 任务执行失败：${error}`,
          timestamp: new Date().toISOString(),
        };
        dispatch(addMessage({ sessionId: session.id, message: failMsg }));
        dispatch(persistMessage({ sessionId: session.id, message: failMsg }));
      }
    }
  } catch (err: any) {
    if (unsubscribe) unsubscribe();
    const error = err?.message || String(err);

    // ── Race protection: if the Pi session was already busy (e.g. the
    // user clicked "execute" on a second task before this one finished,
    // or a previous scheduled-task instance is still draining), the
    // SDK throws "Agent is already processing. Specify
    // streamingBehavior...". In that case: do NOT fail the task, just
    // put it back to 'pending' so the drain loop picks it up when the
    // assignee is free. The drain loop already skips tasks whose
    // assignee is currently running, so this is a safe re-queue.
    const isAgentBusy =
      /Agent is already processing/i.test(error) ||
      /already processing/i.test(error) ||
      /streamingBehavior/i.test(error);
    if (isAgentBusy) {
      dispatch(appendExecutionLog({
        taskId: ready.id,
        log: { timestamp: new Date().toISOString(), level: 'warn', message: `员工 ${empName} 正在处理上一个任务，本任务已回到等待队列` },
      }));
      // Reset to pending so the drain loop picks it up later.
      dispatch(resetTaskToPending({ taskId: ready.id }));
      // ⭐ plan 109 —— 落进**归属会话**（与「任务执行中」同一个）。
      notify(`⏸️ 任务暂缓：${truncateForDisplay(displayText)}\n\n${empName} 还在处理上一个任务，本任务已回到等待队列，完成后会自动继续。`);
      // Don't mirror to IM as a failure — the user will see it run later.
      // Force the drain loop to re-evaluate immediately rather than wait
      // for the next adapter progress event.
      void dispatch(processNextTask());
      return;
    }

    dispatch(appendExecutionLog({
      taskId: ready.id,
      log: { timestamp: new Date().toISOString(), level: 'error', message: `Task failed: ${error}` },
    }));
    // Write execution result back to DB if this is a scheduled task
    recordScheduledTaskExec(ready, 'failed', undefined, error, taskSessionKeyFull).catch(() => {});
    dispatch(failTask({ taskId: ready.id, error }));
    // ⭐ v1.0.35 / plan 134 —— 异常终态**也要**释放会话
    //   （`execute` 抛异常时不会走到下面的失败分支 ⇒ 不释放就会漏）。
    //   ⚠️ 上面的「重排队」分支**不**释放：那个任务还要用**同一个** key 重跑。
    if (ready.scheduledTaskId) releaseEmployeeSession(taskSessionKey);
    const exceptionFailureText = `❌ 任务失败：${truncateForDisplay(displayText)}\n\n错误：${error}`;
    // ⭐ plan 109 —— 落进**归属会话**（与「任务执行中」同一个）。
    notify(exceptionFailureText);
    // Send failure notice back to IM platform if originated from an IM conversation
    // v1.0.29 plan 043 W8 — single send(opts) API. 1-shot path.
    void send({
      conversationId: ready.conversationId,
      platform: ready.platform,
      content: exceptionFailureText,
    });
    // Mirror exception failure to the execution session
    if (session?.id) {
      const failMsg = {
        id: generateId(),
        role: 'agent' as const,
        agentId,
        agentName: empName,
        content: `❌ 任务执行失败：${error}`,
        timestamp: new Date().toISOString(),
      };
      dispatch(addMessage({ sessionId: session.id, message: failMsg }));
      dispatch(persistMessage({ sessionId: session.id, message: failMsg }));
    }
  }
}

/**
 * Process the next ready task(s) from the queue.
 *
 * P0 follow-up to "一次只能运行 1 个任务" — this is now a **drain loop**
 * that keeps launching ready tasks (fire-and-forget) until either:
 *   1. the running-task count reaches `settings.taskExecution.maxParallel`
 *      (the parallel-execution gate, default 3), OR
 *   2. there are no more ready tasks in the queue.
 *
 * The old `if (isProcessing) return` early-out has been replaced with the
 * running-count gate. Each launched task is fully self-contained — when
 * it dispatches `completeTask` / `failTask` at the end, the middleware
 * re-triggers this thunk so the freed slot gets filled by the next ready
 * task on the same tick.
 *
 * Setting `maxParallel = 1` restores the old strict-serial behavior.
 *
 * See TaskExecutionTab.tsx for the user-facing setting.
 */
/**
 * 应用市场安装成功后的确定性注册（2026-08-21）。
 *
 * 等价于用户在「应用」页手动执行「导入 → 使用现有文件夹」：
 * 把安装目录写进项目库（project.slice → localStorage），
 * 「应用」页和会话的项目选择框即可看到新应用。
 *
 * 不依赖 LLM 自觉汇报——marketplace.targetDir 在任务创建时就是确定的；
 * 若 LLM 实际 clone 到了仓库名目录（git 默认行为），用 URL 最后一段兜底探测。
 * 找不到目录时只记 warn 日志，不把已成功的任务翻转成失败。
 *
 * 2026-08-22 — 注册时补全元数据：读 .clawdao/project.json（缺失则 manifest
 * 嗅探 + README 描述兜底，并写回一份 project.json），description / tags /
 * author / version 不再硬编码为空。
 */
async function registerMarketplaceProject(
  task: TaskItem,
  dispatch: (action: unknown) => void,
): Promise<void> {
  const mp = task.params?.marketplace as
    | { name?: string; url?: string; targetDir?: string }
    | undefined;
  if (!mp?.targetDir) return;

  const candidates = [mp.targetDir];
  const repoName = (mp.url || '').split('/').pop()?.replace(/\.git$/, '') || '';
  const parentDir = mp.targetDir.slice(0, mp.targetDir.lastIndexOf('/'));
  if (repoName && parentDir) {
    candidates.push(`${parentDir}/${repoName}`);
  }

  let finalDir: string | null = null;
  for (const dir of candidates) {
    try {
      if (await invoke<boolean>('path_exists', { path: dir })) {
        finalDir = dir;
        break;
      }
    } catch {
      // 探测失败则尝试下一个候选目录
    }
  }

  const displayName = mp.name || repoName || '应用';
  if (!finalDir) {
    dispatch(appendExecutionLog({
      taskId: task.id,
      log: {
        timestamp: new Date().toISOString(),
        level: 'warn',
        message: `安装任务完成但未找到安装目录（${candidates.join(' / ')}），「${displayName}」未注册到应用列表`,
      },
    }));
    return;
  }

  // 元数据补全（2026-08-22）：.clawdao/project.json > manifest 嗅探（含 README 兜底）。
  // 缺 project.json 时顺带写回一份（复用 plan 24 机制），卡片不再显示「元数据不可用」。
  // 补全失败不影响注册主流程——只降级为最小字段注册。
  let description = '';
  let tags: string[] = [];
  let author: string | undefined;
  let version = '1.0.0';
  try {
    const metaResult = await readProjectMeta(finalDir);
    const existing = metaResult.status === 'ok' ? metaResult.meta : null;
    const sniff = await sniffManifests(finalDir);
    description = (existing?.description || sniff.meta.description || '').trim();
    tags = existing?.tags?.length ? existing.tags : (sniff.meta.tags ?? []);
    author = existing?.author || sniff.meta.author;
    // version：manifest（package.json 等）是真实值，project.json 可能是 backfill 默认值
    version = sniff.meta.version || existing?.version || '1.0.0';
    if (!existing) {
      await writeProjectMeta(finalDir, {
        ...buildProjectMeta(sniff, { description, tags, author, version }),
        name: displayName,
      });
    }
  } catch (err) {
    console.warn('[TaskQueue] metadata enrichment failed for', finalDir, err);
  }

  dispatch(createProject({
    name: displayName,
    description,
    path: finalDir,
    sourceType: (mp.url || '').toLowerCase().endsWith('.zip') ? 'downloaded' : 'git',
    sourceUrl: mp.url,
    tags,
    author,
    version,
  }));
  dispatch(appendExecutionLog({
    taskId: task.id,
    log: {
      timestamp: new Date().toISOString(),
      level: 'info',
      message: `已注册到「应用」列表：${displayName} → ${finalDir}`,
    },
  }));
}

export const processNextTask = createAsyncThunk<void, void, { state: RootState }>(
  'taskQueue/processNext',
  async (_, { getState, dispatch }) => {
    const maxParallel = getMaxParallel(getState());

    // Drain loop: launch as many ready tasks in parallel as the gate allows.
    // Each launch is fire-and-forget so the loop can fill the next slot
    // without waiting for the in-flight task to complete.
    for (let safetyCounter = 0; safetyCounter < maxParallel; safetyCounter++) {
      const state = getState();
      const items = state.taskQueue.items;
      const runningCount = countRunningTasks(items);

      // Re-read maxParallel on every iteration so a settings change
      // takes effect on the next drain (no app restart needed).
      const gate = getMaxParallel(state);
      if (runningCount >= gate) {
        break;
      }

      const ready = findNextReadyTask(items);
      if (!ready) {
        // No more ready tasks — drain complete.
        break;
      }

      // Mark running synchronously so the NEXT iteration's runningCount
      // check sees the increment immediately. Without this, two parallel
      // drains would both think they have a free slot.
      dispatch(startTask(ready.id));
      console.log(
        `[TaskQueue] Launching task ${ready.id} (running ${runningCount + 1}/${gate})`,
      );

      // Fire-and-forget the rest of the work. The helper handles its own
      // completion lifecycle (completeTask/failTask dispatch).
      void executeTaskById(ready.id, { getState, dispatch });
    }
  },
);

export const retryTask = createAsyncThunk(
  'taskQueue/retry',
  async (taskId: string, { getState, rejectWithValue }) => {
    try {
      const state = getState() as RootState;
      const original = state.taskQueue.items.find((t: any) =>t.id === taskId);
      if (!original) return rejectWithValue('Task not found');

      const item: TaskItem = {
        ...original,
        id: `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        status: 'pending',
        startedAt: undefined,
        completedAt: undefined,
        result: undefined,
        error: undefined,
        errorDetail: undefined,
        retryCount: (original.retryCount ?? 0) + 1,
      };
      return item;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to retry task');
    }
  }
);

// ⭐⭐ v1.0.35 / plan 122 W6 —— **`scheduleTask` 死 thunk 已删除**（设计底稿 §10.4.5 / §7 P3）。
//
// 为什么删（三条，都是实测）：
// ① **零 dispatch 点** —— 全仓 grep 只有三处自引用：定义、middleware、extraReducer；
//    没有任何业务代码 dispatch 它。
// ② **形状错误** —— 它 `invoke('scheduled_task_create', { task: {...} })`，
//    而 sidecar 的命令契约是 `{ input }` ⇒ **就算被调用也一定失败**。
// ③ **它是「第二套 CRUD 实现」的种子** —— 定时任务的唯一 CRUD 出口是
//    `features/task-center/taskCenter.thunks.ts`（create/update/delete/toggle/trigger 齐全）。
// ⇒ 留着的唯一效果是让后来者以为「有一条不用走 taskCenter.thunks 的建任务路子」。

/**
 * Cancel a scheduled task in the Rust scheduler and Pi Gateway cron service.
 * The sync action `cancelScheduledTask` (below) handles the Redux-side removal.
 */
export const cancelScheduledTaskRemote = createAsyncThunk(
  'taskQueue/cancelScheduledRemote',
  async (taskId: string, { rejectWithValue }) => {
    try {
      // 1. Unregister from Pi Gateway cron service (in-memory scheduler)
      await unregisterCronJob(taskId);
      // 2. Delete from database
      await invoke('scheduled_task_delete', { id: taskId });
      return taskId;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to cancel scheduled task');
    }
  }
);

/**
 * Middleware: event-driven task processing.
 *
 * 双路径设计：
 * 1. 对于带有 `taskType` 字段的任务（2.14 统一任务系统），通过 TaskExecutorRegistry 执行
 * 2. 对于不带 `taskType` 的老任务（CEO/AgentRuntime 路径），通过 processNextTask 执行
 */
export const taskQueueMiddleware: Middleware<unknown, RootState> = (store) => (next) => (action) => {
  const result = next(action);

  if (
    enqueueTask.fulfilled.match(action) ||
    retryTask.fulfilled.match(action)
  ) {
    // 传统路径：通过 AgentRuntime 执行 CEO 任务
    store.dispatch(processNextTask() as unknown as UnknownAction);
  }

  // addTaskItem 双路径检测
  if (addTaskItem.match(action)) {
    const task = action.payload;
    if (task.taskType) {
      // 新路径：通过 TaskExecutorRegistry 执行（2.14 统一任务系统）
      executeTaskViaRegistry(store, task);
    } else {
      // 传统路径
      store.dispatch(processNextTask() as unknown as UnknownAction);
    }
  }

  // addTaskItems 批处理 — 检测所有 task
  if (addTaskItems.match(action)) {
    for (const task of action.payload) {
      if (task.taskType) {
        executeTaskViaRegistry(store, task);
      } else {
        store.dispatch(processNextTask() as unknown as UnknownAction);
      }
    }
  }

  // 传统路径的任务状态变更触发
  // P0 parallel follow-up: re-dispatch processNextTask on EVERY startTask
  // / completeTask / failTask — not just when isProcessing === false. The
  // drain loop's own runningCount < maxParallel gate will prevent
  // over-spawning; we just need to wake the loop up so the freed slot
  // gets filled on the same tick. The old behavior (only when
  // isProcessing flips to false) was correct for strict-serial, but with
  // maxParallel=3 we need to fill slots 1, 2, 3 independently.
  if (startTask.match(action) || completeTask.match(action) || failTask.match(action)) {
    store.dispatch(processNextTask() as unknown as UnknownAction);
  }

  return result;
};

/**
 * 通过 TaskExecutorRegistry 执行任务。
 * 延迟导入 taskExecutorRegistry 以避免循环依赖和测试干扰。
 * 自动 startTask → executor.execute(任务, 进度回调) → completeTask/failTask。
 */
function executeTaskViaRegistry(
  store: { dispatch: any; getState: () => RootState },
  task: TaskItem,
): void {
  // 立即标记为 running
  store.dispatch(startTask(task.id));

  // 异步执行，不阻塞 middleware
  (async () => {
    try {
      // 延迟导入，避免顶层循环依赖
      const { taskExecutorRegistry } = await import('../../services/taskExecutorRegistry');
      const result = await taskExecutorRegistry.execute(task, (progress, statusMsg) => {
        store.dispatch(updateTaskProgress({ taskId: task.id, progress }));
        if (statusMsg) {
          store.dispatch(
            appendExecutionLog({
              taskId: task.id,
              log: {
                timestamp: new Date().toISOString(),
                level: 'info',
                message: statusMsg,
              },
            }),
          );
        }
      });

      if (result.success) {
        store.dispatch(
          completeTask({
            taskId: task.id,
            result: JSON.stringify(result.data ?? { message: 'Task completed' }),
          }),
        );
      } else {
        store.dispatch(
          failTask({ taskId: task.id, error: result.error || 'Task failed' }),
        );
      }
    } catch (err: any) {
      store.dispatch(
        failTask({ taskId: task.id, error: err?.message || String(err) }),
      );
    }
  })();
}

const taskQueueSlice = createSlice({
  name: 'taskQueue',
  initialState,
  reducers: {
    startTask: (state, action: PayloadAction<string>) => {
      const task = state.items.find((t: any) =>t.id === action.payload);
      if (task && task.status === 'pending') {
        task.status = 'running';
        task.startedAt = new Date().toISOString();
        state.isProcessing = true;
      }
    },
    completeTask: (
      state,
      action: PayloadAction<{ taskId: string; result: string }>
    ) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task) {
        // If this is a recurring scheduled task, recalculate next run
        if (task.status === 'scheduled' && task.recurrence && task.recurrence !== 'none' && task.scheduledAt) {
          const nextDate = calculateNextRecurrence(task.scheduledAt, task.recurrence);
          if (nextDate) {
            task.scheduledAt = nextDate;
            task.status = 'scheduled';
            // Don't mark as done — keep it scheduled
            return;
          }
        }
        task.status = 'done';
        task.result = action.payload.result;
        task.completedAt = new Date().toISOString();
      }
      state.isProcessing = state.items.some((t) => t.status === 'running');
    },
    failTask: (
      state,
      action: PayloadAction<{ taskId: string; error: string }>
    ) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task) {
        task.status = 'failed';
        task.error = action.payload.error;
        task.completedAt = new Date().toISOString();
      }
      // Cascade failure: fail all pending tasks that depend on the failed task
      for (const t of state.items) {
        if (t.dependsOn.includes(action.payload.taskId) && t.status === 'pending') {
          t.status = 'failed';
          t.error = `Cancelled due to dependency failure: ${action.payload.taskId}`;
          t.cancelledDueTo = action.payload.taskId;
          t.completedAt = new Date().toISOString();
        }
      }
      state.isProcessing = state.items.some((t) => t.status === 'running');
    },
    /**
     * Put a 'running' task back to 'pending' so the drain loop can
     * pick it up later. Used when the SDK reports the employee's
     * session was busy with another prompt — we don't fail the task,
     * we just defer it. `startedAt` is cleared so the elapsed-time
     * counter resets.
     */
    resetTaskToPending: (
      state,
      action: PayloadAction<{ taskId: string }>
    ) => {
      const task = state.items.find((t: any) => t.id === action.payload.taskId);
      if (task && task.status === 'running') {
        task.status = 'pending';
        task.startedAt = undefined;
        task.progress = undefined;
      }
      state.isProcessing = state.items.some((t) => t.status === 'running');
    },
    appendExecutionLog: (
      state,
      action: PayloadAction<{ taskId: string; log: ExecutionLog }>
    ) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task) {
        task.executionLogs.push(action.payload.log);
      }
    },
    linkTaskSession: (
      state,
      action: PayloadAction<{ taskId: string; sessionId: string }>
    ) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task) {
        task.sessionId = action.payload.sessionId;
      }
    },
    /**
     * ⭐ v1.0.34 / plan 109 —— 记下这条任务的**归属会话**。
     *
     * 用途：任务开始时若还没有归属会话（老任务 / 定时任务），
     * 就在这里补一次并写回条目 ⇒ **开始通知与结束通知必然落在同一个会话**，
     * 即便用户在任务执行期间切了会话。
     */
    setTaskOriginSession: (
      state,
      action: PayloadAction<{ taskId: string; originSessionId: string }>
    ) => {
      const task = state.items.find((t: any) => t.id === action.payload.taskId);
      if (task && action.payload.originSessionId) {
        task.originSessionId = action.payload.originSessionId;
      }
    },
    removeTask: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter((t: any) =>t.id !== action.payload);
    },
    clearCompletedTasks: (state) => {
      state.items = state.items.filter((t: any) =>t.status !== 'done' && t.status !== 'failed');
    },
    /** Synchronous action to add a task directly (bypasses async thunk) */
    addTaskItem: (state, action: PayloadAction<TaskItem>) => {
      state.items.push(action.payload);
    },
    /** Batch add tasks (for workflows, multi-task submission, etc.) */
    addTaskItems: (state, action: PayloadAction<TaskItem[]>) => {
      state.items.push(...action.payload);
    },
    /** Update task progress (0-100) */
    updateTaskProgress: (
      state,
      action: PayloadAction<{ taskId: string; progress: number }>
    ) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task) {
        task.progress = Math.min(100, Math.max(0, action.payload.progress));
      }
    },
    /** Cancel a scheduled task — removes it entirely */
    cancelScheduledTask: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter(
        (t) => !(t.id === action.payload && t.status === 'scheduled')
      );
    },
    /**
     * Cancel ALL task queue items linked to a scheduled task by scheduledTaskId.
     *
     * When a scheduled task is deleted from the list, any TaskItem that was
     * already triggered (pending/running/queued) still exists in the queue.
     * This reducer ensures complete cleanup by matching on scheduledTaskId
     * rather than the task queue item's own id.
     */
    cancelTasksByScheduledId: (state, action: PayloadAction<string>) => {
      const scheduledId = action.payload;
      state.items = state.items.filter(
        (t) => !(t.scheduledTaskId === scheduledId)
      );
      state.isProcessing = state.items.some((t) => t.status === 'running');
    },
    /** Cancel a running task — marks it as failed */
    cancelTask: (state, action: PayloadAction<{ taskId: string; reason?: string }>) => {
      const task = state.items.find((t: any) =>t.id === action.payload.taskId);
      if (task && task.status === 'running') {
        task.status = 'failed';
        task.error = action.payload.reason || '用户取消';
        task.completedAt = new Date().toISOString();
      }
      state.isProcessing = state.items.some((t) => t.status === 'running');
    },
    /** Mark a task as queued (waiting for GPU) */
    setTaskQueued: (state, action: PayloadAction<string>) => {
      const task = state.items.find((t: any) =>t.id === action.payload);
      if (task && task.status === 'pending') {
        task.status = 'queued';
      }
    },
    /** Promote a queued task back to pending when GPU becomes available */
    promoteQueuedTask: (state, action: PayloadAction<string>) => {
      const task = state.items.find((t: any) =>t.id === action.payload);
      if (task && task.status === 'queued') {
        task.status = 'pending';
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(enqueueTask.fulfilled, (state, action) => {
      state.items.push(action.payload);
    });
    builder.addCase(retryTask.fulfilled, (state, action) => {
      state.items.push(action.payload);
    });
    // （原 `scheduleTask.fulfilled` 的 reducer 随死 thunk 一起删除）
  },
});

export const { startTask, completeTask, failTask, resetTaskToPending, appendExecutionLog, linkTaskSession, setTaskOriginSession, removeTask, clearCompletedTasks, addTaskItem, addTaskItems, updateTaskProgress, cancelScheduledTask, cancelTasksByScheduledId, setTaskQueued, promoteQueuedTask, cancelTask } =
  taskQueueSlice.actions;

/**
 * Calculate the next recurrence date based on the current scheduled date and recurrence pattern.
 */
function calculateNextRecurrence(
  currentScheduledAt: string,
  recurrence: 'daily' | 'weekly' | 'cron'
): string | null {
  const current = new Date(currentScheduledAt);
  if (isNaN(current.getTime())) return null;

  let next: Date;
  switch (recurrence) {
    case 'daily': {
      next = new Date(current);
      next.setDate(next.getDate() + 1);
      break;
    }
    case 'weekly': {
      next = new Date(current);
      next.setDate(next.getDate() + 7);
      break;
    }
    case 'cron': {
      // v1: simple daily fallback for cron — full parser deferred
      next = new Date(current);
      next.setDate(next.getDate() + 1);
      break;
    }
    default:
      return null;
  }

  return next.toISOString();
}

// Selectors
export const selectTaskQueue = (state: RootState) => state.taskQueue.items;

export const selectPendingTasks = createSelector(
  [selectTaskQueue],
  (items) => items.filter((t: any) =>t.status === 'pending')
);

export const selectRunningTasks = createSelector(
  [selectTaskQueue],
  (items) => items.filter((t: any) =>t.status === 'running')
);

export const selectTasksByEmployee = (employeeId: string) => (state: RootState) =>
  state.taskQueue.items.filter((t: any) =>t.assigneeId === employeeId);

export const selectPendingTaskCountByEmployee = (employeeId: string) => (state: RootState) =>
  state.taskQueue.items.filter(
    (t) => t.assigneeId === employeeId && (t.status === 'pending' || t.status === 'running')
  ).length;

export const selectDelegatedTaskCountByEmployee = (employeeId: string) => (state: RootState) =>
  state.taskQueue.items.filter(
    (t) =>
      t.delegatedBy === employeeId &&
      (t.status === 'pending' || t.status === 'running'),
  ).length;

// ====== 2.14 新增 Selectors ======

export const selectTasksByType = (type: TaskItem['taskType']) =>
  createSelector([selectTaskQueue], (items) =>
    items.filter((t) => t.taskType === type)
  );

export const selectTaskById = (id: string) =>
  createSelector([selectTaskQueue], (items) =>
    items.find((t) => t.id === id)
  );

export interface DelegationChainView {
  rootTaskId: string;
  chain: string[];
  status: 'active' | 'completed' | 'failed';
  startedAt: string;
  updatedAt: string;
  taskIds: string[];
}

export const selectDelegationChainsView = createSelector(
  [selectTaskQueue],
  (items): DelegationChainView[] => {
    const grouped = new Map<string, TaskItem[]>();
    for (const item of items) {
      if (!item.delegationChain || item.delegationChain.length <= 1) continue;
      const key = item.rootTaskId ?? item.id;
      const bucket = grouped.get(key) ?? [];
      bucket.push(item);
      grouped.set(key, bucket);
    }
    const result: DelegationChainView[] = [];
    for (const [rootTaskId, tasks] of grouped.entries()) {
      const sorted = [...tasks].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const latest = sorted[sorted.length - 1];
      const chain = latest.delegationChain ?? [latest.assigneeId];
      const hasFailed = sorted.some((t) => t.status === 'failed');
      const allDone = sorted.every((t) => t.status === 'done');
      const status: DelegationChainView['status'] = hasFailed
        ? 'failed'
        : allDone
          ? 'completed'
          : 'active';
      result.push({
        rootTaskId,
        chain,
        status,
        startedAt: sorted[0].createdAt,
        updatedAt: latest.completedAt ?? latest.startedAt ?? latest.createdAt,
        taskIds: sorted.map((t: any) =>t.id),
      });
    }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
);

export default taskQueueSlice.reducer;
