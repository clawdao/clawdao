/**
 * commands/managed-issue.ts —— ⭐ **托管承接单**的 sidecar 命令面
 * （v1.0.35 / plan 122 W7）。
 *
 * 三条命令（形状在实施前已与 desktop-web 定死，字段名不得随意漂移）：
 *
 * | 命令 | 谁调 | 语义 |
 * |---|---|---|
 * | `managed_issue_list` | 前端（只读） | 本机 `instanceId` + 池 B 容量/占用/排队 + 本机执行侧列表 |
 * | `managed_issue_enqueue` | 前端（写服务端成功后） | 「托管后本机纳管」：登记执行态 + 入队 + 唤醒长轮询 |
 * | `managed_issue_execute_now` | 前端（写 `mgMode='urgent'` 后） | 「立即执行」：唤醒长轮询，≤1s 接走 |
 *
 * ## 边界（Lead 裁决 + G6）
 *
 * - **判据不在本机做**：本机只认「服务端把这条下发给本机」（`view=auto-managed` 命中）；
 *   命令里**没有**任何「是不是我的 issue / 能不能认领」的判断。
 * - `deviceToken` / `leaseToken` 明文**绝不**出现在返回值里；`instanceId` 不是凭据
 *   （它本来就要给前端打 `X-Instance-Id`）。
 * - 写服务端 `auto_manage` 只能由**登录态前端**做（sidecar 只有窄权限设备令牌）。
 *
 * @module server/commands/managed-issue
 */
import { existsSync } from 'node:fs';

import { loadInstanceIdentity } from '../issue-agent/instance';
import { getManagedOrchestrator, managedOrchestratorStatus } from '../managed-issues/boot';
import { managedExecutionHistory } from '../managed-issues/execution';
import {
  bindManagedIssueWorkdir,
  listManagedIssues,
  readAutoManageSnapshot,
  upsertManagedIssue,
  type ManagedIssueRow,
} from '../managed-issues/store';

function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function requirePublicNo(args: Record<string, unknown>): string {
  const publicNo = optionalString(args.publicNo);
  if (!publicNo) throw new Error('缺少 issue 编号（publicNo）');
  return publicNo;
}

/** 命令入参 → store/编排器输入（**只透传字段白名单**，不认识的键丢弃）。 */
function enqueueInputOf(args: Record<string, unknown>): {
  publicNo: string;
  title?: string;
  issueType?: string;
  priority?: number;
  assigneeId?: string;
  workdir?: string | null;
  notBefore?: string | null;
  remoteStatus?: string;
  autoManage?: Record<string, unknown> | null;
} {
  const autoManage = args.autoManage && typeof args.autoManage === 'object' && !Array.isArray(args.autoManage)
    ? args.autoManage as Record<string, unknown>
    : undefined;
  return {
    publicNo: requirePublicNo(args),
    title: optionalString(args.title),
    issueType: optionalString(args.issueType),
    priority: optionalNumber(args.priority),
    assigneeId: optionalString(args.assigneeId),
    workdir: args.workdir === null ? null : optionalString(args.workdir),
    notBefore: args.notBefore === null ? null : optionalString(args.notBefore),
    remoteStatus: optionalString(args.remoteStatus),
    ...(autoManage === undefined ? {} : { autoManage }),
  };
}

function managedView(row: ManagedIssueRow): Record<string, unknown> {
  return {
    status: row.state,
    percent: row.percent,
    queueReason: row.queue_reason,
    dispatchedAt: row.dispatched_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
    workdir: row.workdir,
    // ⭐ 2026-12-11 —— 本机登记的**执行员工**（执行时真正用的就是它，
    //   见 `managed-issues/employee.ts`）⇒ 前端能如实显示「这条单由谁跑」。
    assigneeId: row.assignee_id || null,
  };
}

/**
 * `managed_issue_list` —— 只读：本机 `instanceId` + 池 B + 本机执行侧列表。
 *
 * ⚠️ `autoManage` 是**服务端事实的本地缓存**（非判据）；`remoteStatus` 同理。
 * 前端渲染用，**不得**据此推断「是否托管 / 排期到点」。
 */
export async function managedIssueList(): Promise<Record<string, unknown>> {
  const identity = loadInstanceIdentity();
  const status = managedOrchestratorStatus();
  const items = listManagedIssues().map(row => ({
    publicNo: row.public_no,
    title: row.title,
    // ⚠️ 服务端 12 态**快照**（只展示）
    remoteStatus: row.remote_status || '',
    // ⚠️ 11 键冻结契约的本地缓存（缺字段就没有，不补默认值 —— 不伪造服务端事实）
    autoManage: readAutoManageSnapshot(row),
    managed: managedView(row),
    polledAt: row.polled_at,
  }));

  return {
    instanceId: identity?.instanceId ?? null,
    // ⭐ 「立即执行」三态文案的**事实供给**（在线 = running + lastPollAt 新鲜；
    //    已下发 = 服务端 auto_manage.dispatchedAt 有值；文案由前端渲染）
    daemon: {
      running: status?.running ?? false,
      lastPollAt: status?.lastPollAt ?? null,
      lastRegisteredAt: status?.lastRegisteredAt ?? null,
      lastPollError: status?.lastPollError ?? null,
      lastRegistrationError: status?.lastRegistrationError ?? null,
      // ⭐ 2026-12-09：注册**终态**与可重试分开给（前端据此给「重新连接」出口，
      //   而不是无限“重连中”）。`blocked` = `instanceId` 已绑到别的账号/设备。
      registrationState: status?.registrationState ?? null,
      registrationBlockedReason: status?.registrationBlockedReason ?? null,
      nextRegistrationAt: status?.nextRegistrationAt ?? null,
    },
    // ⭐ 池 B（desktop-web 的类型：null ⇒ 「本机执行器未上报」）
    orchestrator: status
      ? {
        maxParallel: status.capacity.max,
        running: status.capacity.used,
        queued: status.capacity.queued,
        urgentReserve: status.capacity.urgentReserve,
        scheduledWaiting: status.capacity.scheduledWaiting,
      }
      : null,
    // ⭐ Lead 裁决：池 B 容量显式标注（池 A 是前端 taskQueue —— 两个池分开标注）
    capacity: status
      ? {
        pool: 'B',
        max: status.capacity.max,
        used: status.capacity.used,
        queued: status.capacity.queued,
        urgentReserve: status.capacity.urgentReserve,
        scheduledWaiting: status.capacity.scheduledWaiting,
      }
      : null,
    items,
  };
}

/**
 * `managed_issue_enqueue` —— **托管后本机纳管**。
 *
 * 前置：前端**已成功**写服务端 `POST /api/v1/issues/:publicNo/managed`。
 * 本命令只登记本机执行态 + 入队 + 唤醒长轮询 ⇒ 服务端下一轮 `view=auto-managed`
 * 返回这条单后（≤1s），编排器才会真正执行它。
 */
export async function managedIssueEnqueue(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const input = enqueueInputOf(args);
  const orchestrator = getManagedOrchestrator();
  if (orchestrator) {
    const { row, queuePosition } = orchestrator.enqueue(input);
    return {
      ok: true,
      publicNo: row.public_no,
      instanceId: loadInstanceIdentity()?.instanceId ?? null,
      state: row.state,
      queuePosition,
      orchestratorRunning: orchestrator.status().running,
    };
  }
  // 编排器没起（未配对 / 被显式关闭）⇒ 仍登记执行态（前端要能看到「已纳管 · 本机未运行」），
  // 但**不假装它会执行**。
  const row = upsertManagedIssue({ ...input, requeueTerminal: true });
  return {
    ok: true,
    publicNo: row.public_no,
    instanceId: loadInstanceIdentity()?.instanceId ?? null,
    state: row.state,
    queuePosition: null,
    orchestratorRunning: false,
  };
}

/**
 * `managed_issue_list_executions` —— ⭐ 某条承接单的**执行历史**（2026-12-11）。
 *
 * 与定时任务的 `scheduled_task_list_executions` **同一形状**（`id / taskId / status /
 * startedAt / finishedAt / durationSeconds / error / sessionKey`）⇒ 前端复用同一个
 * 执行历史面板（`ExecutionHistoryPanel`），「查看会话」也走同一条链路。
 *
 * ⚠️ 只读；不返回任何令牌（`sessionKey` 是会话寻址用的内部 key，不是凭据）。
 */
export async function managedIssueListExecutions(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const publicNo = requirePublicNo(args);
  const limit = optionalNumber(args.limit) ?? 20;
  const executions = managedExecutionHistory(publicNo, limit).map(row => ({
    id: row.exec_id,
    taskId: row.public_no,
    // ⭐ 对齐定时任务的三态（`done` → `completed`）；`cancelled` 原样给，前端显示「已取消」。
    status: row.status === 'done' ? 'completed' : row.status,
    startedAt: row.started_at,
    ...(row.finished_at ? { finishedAt: row.finished_at } : {}),
    ...(row.duration_seconds == null ? {} : { durationSeconds: row.duration_seconds }),
    ...(row.error ? { error: row.error } : {}),
    ...(row.session_key ? { sessionKey: row.session_key } : {}),
    // 额外事实（当次是谁 / 在哪个仓库跑的）—— 面板不消费，留给排查与后续 UI。
    employeeId: row.employee_id,
    workdir: row.workdir,
  }));
  return { publicNo, executions };
}

/**
 * `managed_issue_bind_project` —— ⭐ 把承接单**绑定到本机某个项目仓库**（2026-12-11）。
 *
 * 用户口径：「反馈提交时指定了项目/模块 ⇒ 服务端能拿到项目名称；客户端据此判断或
 * 查找本地仓库位置并绑定；或者提供一个客户端工具把找到的项目仓库路径绑定」。
 *
 * 本命令是那个**绑定工具**：前端按项目名匹配到本机项目后，把它的路径传进来。
 * 只改本机执行侧（`managed_issues.workdir`），**不动服务端托管事实**。
 */
export async function managedIssueBindProject(
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const publicNo = requirePublicNo(args);
  const workdir = optionalString(args.workdir);
  if (!workdir) throw new Error('缺少项目路径（workdir）');
  if (!existsSync(workdir)) throw new Error(`项目路径不存在：${workdir}`);
  const ok = bindManagedIssueWorkdir(publicNo, workdir);
  if (!ok) {
    throw new Error(`本机没有这条承接单（${publicNo}）—— 请先在「发现 › 反馈」里开启托管`);
  }
  return { ok: true, publicNo, workdir };
}

/**
 * `managed_issue_execute_now` —— **立即执行**。
 *
 * 前置：前端已把 `auto_manage.mgMode='urgent'` 写到服务端。
 * 本命令唤醒正在 wait 的长轮询 + 立刻调度（≤1s 接走）。
 */
export async function managedIssueExecuteNow(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const input = enqueueInputOf(args);
  const orchestrator = getManagedOrchestrator();
  if (orchestrator) {
    const { row, queuePosition } = orchestrator.executeNow(input);
    return {
      ok: true,
      publicNo: row.public_no,
      accepted: true,
      instanceId: loadInstanceIdentity()?.instanceId ?? null,
      state: row.state,
      queuePosition,
      pickedUp: 'polling',
      orchestratorRunning: orchestrator.status().running,
    };
  }
  const row = upsertManagedIssue({ ...input, requeueTerminal: true });
  return {
    ok: true,
    publicNo: row.public_no,
    accepted: false,
    instanceId: loadInstanceIdentity()?.instanceId ?? null,
    state: row.state,
    queuePosition: null,
    pickedUp: 'queued',
    orchestratorRunning: false,
  };
}
