/**
 * managed-issues/orchestrator.ts —— ⭐ **池 B：托管承接单编排器（sidecar 常驻）**
 * （v1.0.35 / plan 122 W7）。
 *
 * ## 它是什么 / 不是什么
 *
 * ✅ 它做四件事：**准入**（只认服务端下发给本机的单）/ **定序**（urgent → normal →
 *    scheduled，`notBefore` 未到点不跑）/ **容量闸门**（池 B，`maxParallel` /
 *    紧急预留槽）/ **执行 + 终态回传一次**。
 * ⛔ 它**不新建执行引擎、不新建调度器**：执行复用 `IssueAgentRunner.runManagedClaim`
 *    （内核 = 既有 `promptEmployee` 无头回合）；也**不走 `dispatch`**（派工是会话内
 *    临时子任务，托管是跨端持久任务）。
 * ⛔ 它**不判断「是不是我的 issue」**（Lead 裁决 1）：`view=auto-managed` 命中即有权。
 * ⛔ 它**不上报执行进度**（G14）：百分比 / 当前步骤 / 产物只留本机；只回传终态。
 *
 * ## 两个容量池（§10.14.7）
 *
 * 池 A = 前端 `taskQueue`（本地定时任务）；**池 B = 本模块**。两个闸门**各自计数**，
 * UI 必须分开标注。规则参数（`maxParallel` / 紧急预留槽 / 长轮询秒数）来自
 * `managed-issues/config.ts` ⇒ **单一来源**（服务端规则端点落地前它就是唯一一份）。
 *
 * ## 状态机（本地执行态，与远端 12 态**不合并、不比较**）
 *
 * `managed` → `queued` → `running` → `done` / `failed` / `cancelled`
 * （`verifying` 保留给「已申请结案、等平台审批」——本轮无租约降级路径不会进入）。
 *
 * ## 幂等 / 重启
 *
 * - 终态回传：本地 `sync_state` 守卫 + 服务端 `terminalAt IS NULL` 幂等 ⇒ **重放结果不变**；
 * - 重启：上次停在 `running` 的行收敛成 `failed` 并**重试终态回传**（不吞掉一次执行）；
 * - 对账：只有**曾经被服务端下发过**（`polled_at` 非空）且这次不再出现的可运行行，
 *   才判定「服务端已撤销」⇒ 避免「刚 enqueue、首轮还没返回」被误撤销。
 *
 * @module server/managed-issues/orchestrator
 */
import {
  IssueAgentApiError,
  type AgentClaim,
  type AgentIssue,
  type IssueAgentClient,
} from '../issue-agent/client';
import type { ManagedRunResult } from '../issue-agent/runner';
import { beginManagedRun, endManagedRun } from './execution';
import { humanizeManagedError } from './error-copy';
import {
  TERMINAL_STATES,
  claimForRun,
  countByState,
  countScheduledWaiting,
  finishManagedIssue,
  getManagedIssue,
  isRunnable,
  listPendingTerminalSync,
  listRevokedCandidates,
  listRunnableCandidates,
  markDispatched,
  markPolled,
  markTerminalSynced,
  markTerminalSyncFailed,
  readAutoManageSnapshot,
  recoverInterruptedRuns,
  setQueueReason,
  updateManagedIssue,
  upsertManagedIssue,
  type ManagedIssueRow,
  type ManagedIssueUpsert,
} from './store';
import { daemonConfigPath } from './config';

export interface ManagedPoolConfig {
  maxParallel: number;
  urgentReserve: number;
  pollWaitSeconds: number;
}

/**
 * ⭐ 注册状态 / 退避策略 / 定时器注入 —— **唯一实现**在 `./registration`
 * （plan 178：从编排器拆出，避免 ① 编排器超 800 行硬阈值 ② 终态与可重试混在一个 catch 里）。
 * 这里只**转出口**，不另写一份。
 */
export {
  InstanceRegistrationLoop,
  POLL_RETRY_BASE_MS,
  POLL_RETRY_MAX_MS,
  REGISTER_INTERVAL_MS,
  REGISTER_RETRY_BASE_MS,
  REGISTER_RETRY_MAX_MS,
  backoffDelay,
  type RegistrationSnapshot,
  type RegistrationState,
  type RegistrationTimers,
} from './registration';
import {
  InstanceRegistrationLoop,
  POLL_RETRY_BASE_MS,
  POLL_RETRY_MAX_MS,
  backoffDelay,
  type RegistrationState,
  type RegistrationTimers,
} from './registration';

/** 定时器注入的对外名字（保留给 deps / 测试用）。 */
export type ManagedOrchestratorTimers = RegistrationTimers;

const defaultTimers: RegistrationTimers = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface ManagedOrchestratorDeps {
  client: Pick<
    IssueAgentClient,
    'listAutoManaged' | 'requestManagedLease' | 'reportTerminal' | 'registerInstance'
  >;
  /** ⭐ 持久化的本机实例 id（注册 / 长轮询 / 终态校验都用它）。 */
  instanceId: string;
  deviceName: string;
  pool: ManagedPoolConfig;
  /**
   * 执行一条托管单 —— 由 `boot.ts` 注入（内部复用
   * `IssueAgentRunner.runManagedClaim` + `promptEmployee`）。
   * ⚠️ `lease=false` ⇒ 无租约降级执行（不伪造租约）。
   * ⭐ 2026-12-11：`employeeId` / `sessionId` 由编排器定死（**每次执行一个会话**、
   *   执行人取用户指定的那位）⇒ 注入方**必须**按它们跑，不许再各自兜底。
   */
  runManaged: (
    claim: AgentClaim,
    opts: { workdir: string; lease: boolean; employeeId?: string; sessionId?: string },
  ) => Promise<ManagedRunResult>;
  /** 该单的工作目录（D2）：`managed_issues.workdir` 优先，缺省回落默认仓库路径。 */
  resolveWorkdir?: (row: ManagedIssueRow) => string;
  /** 默认仓库路径（`CLAWDAO_ISSUE_REPO_PATH` / 配置文件的 `issueAgent.repoPath`）。 */
  defaultWorkdir?: string;
  now?: () => Date;
  log?: (event: string, payload?: Record<string, unknown>) => void;
  /**
   * 是否启动后台长轮询循环（默认 `true`）。
   * 测试置 `false` ⇒ 用公开的 `pollOnce()` **确定性**推进，不依赖定时器。
   */
  autoPoll?: boolean;
  /** ⭐ 定时器注入（测试用假时钟推进退避；缺省 `globalThis`）。 */
  timers?: ManagedOrchestratorTimers;
}

/** 编排器对外状态（命令面 / 三态文案的事实供给）。 */
export interface ManagedOrchestratorStatus {
  running: boolean;
  instanceId: string;
  lastPollAt: string | null;
  lastRegisteredAt: string | null;
  lastPollError: string | null;
  lastRegistrationError: string | null;
  /** ⭐ 注册状态机（`blocked` = 终态，不再重试）。 */
  registrationState: RegistrationState;
  /** ⭐ 终态原因（`instanceId` 已绑到别的账号/设备）—— UI 据此给「重新连接」出口。 */
  registrationBlockedReason: string | null;
  /** 连续可恢复失败次数（成功即清零）。 */
  registrationAttempts: number;
  /** 下一次注册时刻（`null` = 没有排定，含 `blocked`）。 */
  nextRegistrationAt: string | null;
  capacity: {
    pool: 'B';
    max: number;
    used: number;
    queued: number;
    urgentReserve: number;
    scheduledWaiting: number;
  };
}

/** 入队（「托管后本机纳管」/「立即执行」）的输入。 */
export interface ManagedEnqueueInput {
  publicNo: string;
  title?: string;
  issueType?: string;
  priority?: number;
  assigneeId?: string;
  workdir?: string | null;
  notBefore?: string | null;
  remoteStatus?: string;
  autoManage?: Record<string, unknown> | null;
}

const URGENT = 'urgent';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `auto_manage.mgMode` → 排序档位（服务端事实，客户端只消费）。 */
function modeRank(row: ManagedIssueRow): number {
  const snapshot = readAutoManageSnapshot(row);
  const mode = String(snapshot?.mgMode || 'normal');
  if (mode === URGENT) return 0;
  if (mode === 'scheduled') return 2;
  return 1;
}

function isUrgent(row: ManagedIssueRow): boolean {
  return String(readAutoManageSnapshot(row)?.mgMode || '') === URGENT;
}

/**
 * ⭐ 区分「**路由不存在**」与「**业务 404**」（server-core 2026-11-15 要求）。
 *
 * - 404 且响应体**是我们的信封** ⇒ 业务 404（`/lease` = 不存在 / 不是托管给这台机器）
 *   ⇒ **不执行**（否则会把「不是给本机的单」当降级跑来）；
 * - 404 且**没有信封**（Egg 默认空体）⇒ 端点没上线 / 路径写错 ⇒ 降级无租约执行。
 */
function isRouteMissing(err: unknown): boolean {
  return err instanceof IssueAgentApiError && err.status === 404 && !err.envelope;
}

/** 业务 404：这条托管**不是发给本机的**（或已不存在）⇒ 不执行。 */
function isNotManagedToThisMachine(err: unknown): boolean {
  return err instanceof IssueAgentApiError && err.status === 404 && err.envelope;
}

/**
 * ⭐ 凭据失效（401/403，server-core 2026-11-15 语义）：token 无效/被吊销/不属于该账号。
 *
 * 处置：**停止编排器**（不再每 3s 打一次服务端），把原因留在 `lastPollError` 里
 * ⇒ 前端显示「本机执行器离线：凭据失效，请重新登录配对」。重新配对会重启编排器。
 */
function isAuthFailure(err: unknown): boolean {
  return err instanceof IssueAgentApiError && (err.status === 401 || err.status === 403);
}

export class ManagedOrchestrator {
  private deps: ManagedOrchestratorDeps;
  private timers: ManagedOrchestratorTimers;
  private running = false;
  private pollAbort: AbortController | null = null;
  /** ⭐ 注册循环（终态 / 指数退避 / 一条日志 —— 实现只在 `./registration`）。 */
  private registration: InstanceRegistrationLoop;
  private terminalRetryTimer: ReturnType<typeof setInterval> | null = null;
  private sleepTimer: unknown = null;
  private sleepResolve: (() => void) | null = null;
  /** ⭐ 长轮询连续失败数（成功即清零；用于退避）。 */
  private pollFailures = 0;
  /** 当前正在执行的单（防重入）。 */
  private activeRunIds = new Set<string>();
  private activeRuns = 0;
  /** 其中**普通档**在跑的数量（紧急预留槽只约束普通档）。 */
  private activeNormalRuns = 0;
  /** 最近一次轮询到的完整 issue（含正文/上下文；内存态，重启后由下一次轮询填回）。 */
  private lastItems = new Map<string, AgentIssue>();
  /** 在途执行（测试 / 优雅停机可等它们收敛）。 */
  private inFlight = new Set<Promise<void>>();
  lastPollAt: string | null = null;
  lastPollError: string | null = null;

  constructor(deps: ManagedOrchestratorDeps) {
    this.deps = deps;
    this.timers = deps.timers || defaultTimers;
    this.registration = new InstanceRegistrationLoop({
      register: () => this.deps.client.registerInstance({
        instanceId: this.deps.instanceId,
        deviceName: this.deps.deviceName,
      }),
      instanceId: this.deps.instanceId,
      now: () => this.now(),
      log: (event, payload) => this.log(event, payload),
      timers: this.timers,
      isRunning: () => this.running,
    });
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private log(event: string, payload?: Record<string, unknown>): void {
    try {
      this.deps.log?.(event, payload);
    } catch {
      // 日志失败绝不能影响编排
    }
  }

  /** 池 B 普通闸门（紧急预留槽不参与普通准入）。 */
  private normalCapacity(): number {
    const { maxParallel, urgentReserve } = this.deps.pool;
    return Math.max(1, maxParallel - Math.max(0, urgentReserve));
  }

  /**
   * 某档位**此刻**还能不能再起一条。
   *
   * - **硬上限**：总并发 ≤ `maxParallel`（两个档位共用池 B 的容量）；
   * - **普通档额外受限**：普通档 ≤ `maxParallel - urgentReserve` ⇒
   *   紧急预留槽永远留给 urgent（§10.14.7「占紧急预留槽」）。
   */
  private canStart(urgent: boolean): boolean {
    if (this.activeRuns >= this.deps.pool.maxParallel) return false;
    if (urgent) return true;
    return this.activeNormalRuns < this.normalCapacity();
  }

  /** ⭐ 启动：恢复上次中断 → 注册实例 → 起长轮询 / 定时注册 / 终态重试。
   *
   * ⭐ 2026-12-09：**不再**用 `setInterval(60s)` 盲重注册 —— 续注册的节奏由
   *   `register()` 自己排（成功 60s / 可恢复错误指数退避 / 终态 **不排**）。
   */
  async start(): Promise<{ started: boolean; reason?: string }> {
    if (this.running) return { started: true };
    this.running = true;
    recoverInterruptedRuns('本机重启，上一轮执行中断（终态将重试回传）');
    await this.registration.runOnce();
    this.terminalRetryTimer = setInterval(() => {
      void this.flushTerminalReports();
    }, 30_000);
    this.terminalRetryTimer.unref?.();
    if (this.deps.autoPoll !== false) void this.pollLoop();
    void this.flushTerminalReports();
    return { started: true };
  }

  stop(): void {
    this.running = false;
    this.registration.stop();
    if (this.terminalRetryTimer) clearInterval(this.terminalRetryTimer);
    this.terminalRetryTimer = null;
    this.pollAbort?.abort();
    this.pollAbort = null;
    this.wakeSleep();
  }

  /** 唤醒正在 wait 的长轮询（「立即执行」≤1s 接走的关键）。 */
  wake(): void {
    this.pollAbort?.abort();
    this.wakeSleep();
    this.drain();
  }

  /** 池 B 状态（`managed_issue_list` / 前端三态文案的事实供给）。 */
  status(): ManagedOrchestratorStatus {
    const counts = countByState();
    const registration = this.registration.snapshot();
    return {
      running: this.running,
      instanceId: this.deps.instanceId,
      lastPollAt: this.lastPollAt,
      lastRegisteredAt: registration.lastRegisteredAt,
      lastPollError: this.lastPollError,
      lastRegistrationError: registration.lastError,
      registrationState: registration.state,
      registrationBlockedReason: registration.blockedReason,
      registrationAttempts: registration.attempts,
      nextRegistrationAt: registration.nextRegistrationAt,
      capacity: {
        pool: 'B',
        max: this.deps.pool.maxParallel,
        used: counts.running,
        queued: counts.queued,
        urgentReserve: this.deps.pool.urgentReserve,
        scheduledWaiting: countScheduledWaiting(this.nowIso()),
      },
    };
  }

  /**
   * 「托管后本机纳管」：登记本机执行态 + 入队 + 唤醒长轮询。
   *
   * ⚠️ 前端必须**先**写服务端 `auto_manage` 成功再调本命令 —— 服务端没下发的单，
   * 本机**不会执行**（准入只认 `view=auto-managed` 命中，Lead 裁决 1）。
   */
  enqueue(input: ManagedEnqueueInput): { row: ManagedIssueRow; queuePosition: number | null } {
    const row = this.upsert(input, true);
    this.wake();
    return { row, queuePosition: this.queuePositionOf(input.publicNo) };
  }

  /** 「立即执行」：前端已把 `mgMode='urgent'` 写到服务端 ⇒ 唤醒长轮询 + 立刻调度。 */
  executeNow(input: ManagedEnqueueInput): { row: ManagedIssueRow; queuePosition: number | null } {
    const row = this.upsert(input, true);
    this.wake();
    return { row, queuePosition: this.queuePositionOf(input.publicNo) };
  }

  /** 清理本机执行态（取消托管后调用；**不动服务端事实**）。 */
  forget(publicNo: string): void {
    // 不直接删行：保留展示快照（前端列表会显示 cancelled），只把它从可运行集合移出。
    const row = getManagedIssue(publicNo);
    if (row && isRunnable(row.state)) {
      updateManagedIssue(publicNo, {
        state: 'cancelled',
        queue_reason: null,
        sync_state: 'synced',
        finished_at: this.nowIso(),
      });
    }
  }

  private upsert(input: ManagedEnqueueInput, requeueTerminal: boolean): ManagedIssueRow {
    const payload: ManagedIssueUpsert = {
      publicNo: input.publicNo,
      title: input.title,
      issueType: input.issueType,
      priority: input.priority,
      assigneeId: input.assigneeId,
      workdir: input.workdir,
      notBefore: input.notBefore,
      remoteStatus: input.remoteStatus,
      ...(input.autoManage === undefined ? {} : { autoManage: input.autoManage }),
      requeueTerminal,
    };
    return upsertManagedIssue(payload);
  }

  private queuePositionOf(publicNo: string): number | null {
    const index = listRunnableCandidates(this.nowIso()).findIndex(row => row.public_no === publicNo);
    return index < 0 ? null : index + 1;
  }

  /* ------------------------------------------------------------ 实例注册 */

  /* 注册的全部规则（终态不重试 / 指数退避 / 只一条日志）在 `./registration` 里，
     本类只负责「在 start/stop 时驱动它」+ 把快照透给 status()。 */

  /* ------------------------------------------------------------ 长轮询 */

  private wakeSleep(): void {
    if (this.sleepTimer !== null) this.timers.clearTimeout(this.sleepTimer);
    this.sleepTimer = null;
    const resolve = this.sleepResolve;
    this.sleepResolve = null;
    resolve?.();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
      this.sleepResolve = resolve;
      this.sleepTimer = this.timers.setTimeout(() => {
        this.sleepTimer = null;
        this.sleepResolve = null;
        resolve();
      }, ms);
    });
  }

  /**
   * ⭐ 一次定向长轮询：取「服务端下发给本机」的托管单 → 对账 → 调度。
   *
   * 公开出来有两个用处：① `pollLoop` 的循环体只有这一处实现（不重复）；
   * ② 测试可以**确定性地**推进一轮，不必等真实定时器。
   */
  async pollOnce(signal?: AbortSignal): Promise<{ ok: boolean; aborted?: boolean }> {
    try {
      const list = await this.deps.client.listAutoManaged({
        instanceId: this.deps.instanceId,
        wait: this.deps.pool.pollWaitSeconds,
        signal,
      });
      if (!this.running) return { ok: false };
      this.lastPollAt = this.nowIso();
      this.lastPollError = null;
      this.reconcile(Array.isArray(list.items) ? list.items : []);
      this.drain();
      return { ok: true };
    } catch (err) {
      if (err instanceof IssueAgentApiError && err.code === 'ABORTED') {
        return { ok: false, aborted: true };
      }
      if (err instanceof IssueAgentApiError && err.code === 'NETWORK_ERROR' && signal?.aborted) {
        return { ok: false, aborted: true };
      }
      this.lastPollError = errorMessage(err).slice(0, 500);
      if (isAuthFailure(err)) {
        // ⭐ token 失效 ⇒ 停止循环（不重试），等用户重新配对（会重新启动编排器）。
        this.lastPollError = `凭据失效（HTTP ${(err as IssueAgentApiError).status}），请重新登录配对：${this.lastPollError}`;
        this.log('auth-failure-stop', { error: this.lastPollError });
        this.stop();
        return { ok: false };
      }
      this.log('poll-failed', { error: this.lastPollError });
      return { ok: false };
    }
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      const controller = new AbortController();
      this.pollAbort = controller;
      const startedAt = Date.now();
      try {
        const result = await this.pollOnce(controller.signal);
        if (!this.running) break;
        if (result.aborted) {
          // 「立即执行」主动唤醒 ⇒ 立刻重发，不等待、不退避。
          continue;
        }
        if (!result.ok) {
          // ⭐ 2026-12-09：可恢复错误（网络 / 5xx）**指数退避**（旧实现固定 3s 无限打）。
          this.pollFailures += 1;
          await this.sleep(backoffDelay(this.pollFailures, POLL_RETRY_BASE_MS, POLL_RETRY_MAX_MS));
          continue;
        }
        this.pollFailures = 0;
        // 服务端未实现长轮询时会立刻返回 ⇒ 防热循环（不影响正常 ≤1s 语义）。
        if (Date.now() - startedAt < 300) await this.sleep(1_000);
      } finally {
        this.pollAbort = null;
      }
    }
  }

  /**
   * 等所有在途执行收敛（测试 / 优雅停机用）。
   *
   * ⚠️ 先 `drain()` 一次再判断：调用方可能在上一条 `drain` 还没被调度时就等
   *    （「等待点早于工作点」）⇒ 必然误判成「已经空了」。这里用**确定性条件**
   *    （队列真的没有可起的 + 没有 in-flight），**不用 sleep**（sleep 只会把竞态藏起来）。
   */
  async waitForIdle(): Promise<void> {
    for (;;) {
      this.drain();
      if (this.inFlight.size === 0) return;
      await Promise.allSettled(Array.from(this.inFlight));
    }
  }

  /* ------------------------------------------------------------ 准入 / 对账 */

  private reconcile(items: AgentIssue[]): void {
    const nowIso = this.nowIso();
    const seen = new Set<string>();
    for (const issue of items) {
      const publicNo = String(issue?.publicNo || '').trim();
      if (!publicNo) continue;
      seen.add(publicNo);
      const autoManage =
        issue.autoManage && typeof issue.autoManage === 'object'
          ? issue.autoManage as Record<string, unknown>
          : null;

      // 服务端明确说「没托管」⇒ 本机不执行（判据以服务端为准，不自己推断）。
      if (autoManage && autoManage.mgEnabled === false) {
        this.forget(publicNo);
        continue;
      }
      const mgMode = String(autoManage?.mgMode || 'normal');
      const notBefore =
        mgMode === 'scheduled' && autoManage?.notBefore
          ? String(autoManage.notBefore)
          : null;

      // ⭐⭐ 2026-12-10 真机报（plan 047 §9）——「已托管了，本机却显示『本机已取消』且不执行」。
      //   根因：用户取消托管又重新勾上后，服务端把它重新下发（列表过滤 = mgEnabled=true
      //   ∧ terminalAt IS NULL ⇒ **出现在列表里 = 服务端要本机执行**），但下面的
      //   upsert **不带 requeueTerminal** ⇒ 本机终态行（cancelled）永不复活 ⇒
      //   UI 永远「已取消」、编排器永远不跑。
      //   修法：本机处于 cancelled 终态 ∧ 服务端仍下发 ⇒ 视为「重新托管」，复活入队。
      //   ⚠️ plan 047 §9 原口径：只复活 `cancelled`，不动 done/failed（防重复执行）。
      //   ⭐⭐ plan 183 收窄例外：服务端把 managedAt 刷新（= 重新托管新一轮）时，
      //      failed/done 也要复活；同一轮的重放仍不复活。
      const existing = getManagedIssue(publicNo);
      const reviveCancelled = existing?.state === 'cancelled';
      // ⭐⭐ plan 183 —— **新一轮托管**要让 failed/done 行也重新入队。
      //   plan 048（服务端）在重新托管时清掉 terminalAt 并刷新 managedAt；
      //   若本机只复活 cancelled，08:03 失败过的 CL-3 在 12:02 重新托管后
      //   仍停在 failed ⇒ 服务端已下发、本机永远不跑（用户报「状态和操作跟不上」）。
      //   ⚠️ 只认 **managedAt 真的变新**：同一轮的重放（终态回传未生效窗口）
      //      managedAt 不变 ⇒ 仍不复活，保留 plan 047 §9 的防重复执行裁决。
      const previousManagedAt = existing
        ? String(readAutoManageSnapshot(existing)?.managedAt || '')
        : '';
      const nextManagedAt = String(autoManage?.managedAt || '');
      const newRound = Boolean(
        existing
          && (existing.state === 'failed' || existing.state === 'done')
          && nextManagedAt
          && Date.parse(nextManagedAt) > Date.parse(previousManagedAt || nextManagedAt),
      );
      const reviveTerminal = reviveCancelled || newRound;

      const row = upsertManagedIssue({
        publicNo,
        title: issue.title,
        issueType: issue.type,
        priority: issue.priority,
        notBefore,
        remoteStatus: issue.status,
        autoManage,
        ...(reviveTerminal ? { requeueTerminal: true } : {}),
      });
      this.lastItems.set(publicNo, issue);
      markPolled(publicNo, nowIso);
      if (row.state === 'running') continue;
      if (!isRunnable(row.state)) continue;
      if (notBefore && notBefore > nowIso) setQueueReason(publicNo, 'not_before');
      else if (!this.canStart(mgMode === URGENT)) setQueueReason(publicNo, 'capacity');
    }

    // 服务端已撤销 / 已终态：曾经下发过（polled_at 非空）但这次不在列表里。
    for (const row of listRevokedCandidates()) {
      if (seen.has(row.public_no)) continue;
      this.lastItems.delete(row.public_no);
      this.forget(row.public_no);
    }
  }

  /* ------------------------------------------------------------ 调度 */

  private drain(): void {
    if (!this.running) return;
    const nowIso = this.nowIso();
    const candidates = listRunnableCandidates(nowIso)
      .map(row => ({ row, rank: modeRank(row), urgent: isUrgent(row) }))
      // ⭐ 定序：先按服务端 `mgMode`（urgent → normal → scheduled），同档沿用 SQL 的
      //    priority / 入队时刻顺序（SQL 已排好，sort 稳定）。
      .sort((a, b) => a.rank - b.rank);

    for (const { row, urgent } of candidates) {
      if (!this.canStart(urgent)) {
        setQueueReason(row.public_no, 'capacity');
        continue;
      }
      if (this.activeRunIds.has(row.public_no)) continue;
      if (!claimForRun(row.public_no, nowIso)) continue;
      markDispatched(row.public_no);
      this.activeRunIds.add(row.public_no);
      this.activeRuns += 1;
      if (!urgent) this.activeNormalRuns += 1;
      const execution = this.execute(row.public_no).finally(() => {
        this.activeRunIds.delete(row.public_no);
        this.activeRuns = Math.max(0, this.activeRuns - 1);
        if (!urgent) this.activeNormalRuns = Math.max(0, this.activeNormalRuns - 1);
        this.inFlight.delete(execution);
        this.drain();
      });
      this.inFlight.add(execution);
    }
  }

  private workdirOf(row: ManagedIssueRow): string {
    if (this.deps.resolveWorkdir) return this.deps.resolveWorkdir(row);
    const explicit = String(row.workdir || '').trim();
    return explicit || String(this.deps.defaultWorkdir || '').trim();
  }

  private issueOf(row: ManagedIssueRow): AgentIssue {
    const cached = this.lastItems.get(row.public_no);
    if (cached) return cached;
    // ⭐ 兜底：本地库里只有「编号 / 类型 / 状态 / 标题 / 优先级」⇒ 其余**如实留空**
    //   （不猜、不编 —— 客户端不制造服务端没给的事实）。
    // ⭐ v1.0.35 / plan 126 W3：真正的诊断字段来自 **`/lease` 响应里的 issue**
    //   （服务端 W0.2 C3 随租约下发）⇒ 这条兜底路径只影响「还没拿到租约」的降级执行。
    return {
      publicNo: row.public_no,
      type: row.issue_type || 'bug',
      status: row.remote_status || 'in_progress',
      title: row.title || '',
      priority: row.priority ?? 2,
      bodyMd: '',
      env: {},
      labels: [],
      answers: {},
      votes: 0,
      comments: 0,
      createdAt: null,
      updatedAt: null,
    };
  }

  private async execute(publicNo: string): Promise<void> {
    const row = getManagedIssue(publicNo);
    if (!row) return;
    const workdir = this.workdirOf(row);
    if (!workdir) {
      // ⭐ 没有工作目录也要留一条执行记录（否则「历史」里这次为什么没跑查不到）。
      const skipped = beginManagedRun({ row, workdir: '' });
      endManagedRun({
        execId: skipped.execId,
        status: 'failed',
        error: '没有可用的工作目录（未绑定项目，且未配置默认仓库路径）',
      });
      finishManagedIssue({
        publicNo,
        state: 'failed',
        error: `没有可用的工作目录：请在 ${daemonConfigPath()} 里配置 issueAgent.repoPath（等价环境变量 CLAWDAO_ISSUE_REPO_PATH），或在任务中心给这条承接单绑定项目，然后重启本机执行器`,
      });
      await this.reportTerminalOnce(publicNo);
      return;
    }

    // ⭐ 2026-12-11 —— **本次执行的身份**（会话 / 执行人）在这里定死，并落一条
    //   `running` 记录 ⇒ 之后无论成功失败，历史里都有这一次的痕迹与它的会话。
    const run = beginManagedRun({ row, workdir, startedAt: this.nowIso() });

    // ① 先试着拿租约（服务端 `POST …/lease`）；拿不到 ⇒ 无租约降级，**绝不伪造**。
    //
    // ⚠️ 服务端 `/lease` 的响应按 **W0.2 C3** = `{ leaseToken, leaseExpiresAt, issue, context }`
    //    ⇒ `issue` = 修复终端视图（**含** env/answers/**crash**）、`context.crash` = 崩溃摘要
    //    ⇒ **提示词里的诊断字段是齐的**（旧实现只能靠轮询到的那点信息 ⇒ 恒为 {}）。
    const polledIssue = this.issueOf(row);
    let claim: AgentClaim = { issue: polledIssue, leaseToken: '', leaseExpiresAt: '' };
    let lease = false;
    try {
      const leased = await this.deps.client.requestManagedLease(publicNo);
      if (leased && String(leased.leaseToken || '').trim()) {
        claim = {
          // ⭐ 服务端随租约下发的视图优先（它才有 B 档 crash / 完整 env+answers）。
          issue: leased.issue ?? polledIssue,
          leaseToken: leased.leaseToken,
          leaseExpiresAt: leased.leaseExpiresAt,
          // ⭐ 崩溃摘要（B 档）**只**在持租约时才有 ⇒ 无租约降级时这里就是空。
          ...(leased.context ? { context: leased.context } : {}),
        };
        lease = true;
      }
    } catch (err) {
      // ⭐ 409 = **服务端已回传过终态**（已结算）⇒ 绝不能重跑；本地直接结算。
      if (err instanceof IssueAgentApiError && err.status === 409) {
        endManagedRun({ execId: run.execId, status: 'cancelled', error: '服务端已结算，本机不再重复执行' });
        this.settleAlreadySettled(publicNo);
        return;
      }
      // ⭐ 业务 404（有信封）= 不是托管给本机的单 ⇒ 不执行（可能是列表/租约之间的竞态）。
      if (isNotManagedToThisMachine(err)) {
        endManagedRun({ execId: run.execId, status: 'cancelled', error: '服务端说这条托管不是发给本机的' });
        this.settleNotManaged(publicNo);
        return;
      }
      // 其余（路由不存在 / 5xx / 网络抖动）⇒ 降级无租约执行（端点上线后自动走租约链路）。
      // ⚠️ 路由不存在要**单独记一条**日志：否则「路径写错/端点没上线」会被静默降级掩盖。
      this.log(isRouteMissing(err) ? 'lease-endpoint-missing' : 'lease-unavailable', {
        publicNo,
        error: errorMessage(err).slice(0, 300),
      });
    }

    // ② 执行（复用 runner 内核 + promptEmployee 无头回合）。
    let result: ManagedRunResult;
    try {
      result = await this.deps.runManaged(claim, {
        workdir,
        lease,
        employeeId: run.employeeId,
        sessionId: run.sessionId,
      });
    } catch (err) {
      result = { success: false, error: errorMessage(err), artifact: null };
    }

    // ③ 落终态 + 回传一次（幂等）。若期间被外部取消 ⇒ 不覆盖。
    const current = getManagedIssue(publicNo);
    if (!current || current.state !== 'running') {
      // 外部取消 / 已被别处结算 ⇒ 这次执行如实记 cancelled（不留悬空的 running）。
      endManagedRun({ execId: run.execId, status: 'cancelled' });
      return;
    }
    endManagedRun({
      execId: run.execId,
      status: result.success ? 'done' : 'failed',
      error: result.success ? null : String(result.error || '').slice(0, 2000),
    });
    finishManagedIssue({
      publicNo,
      state: result.success ? 'done' : 'failed',
      error: result.success ? null : this.humanizeError(result.error),
      percent: result.success ? 100 : 0,
    });
    this.log('managed-finished', {
      publicNo,
      success: result.success,
      lease,
      changedFiles: result.artifact?.changedFiles.length ?? 0,
      // ⭐ v1.0.39 / plan 181 —— **原文进日志、不进前端**（G16）。
      //   下面的 `humanizeError` 会把 provider 原文换成人话 ⇒ 证据只留在日志里。
      ...(result.success ? {} : { error: String(result.error || '').slice(0, 500) }),
    });
    await this.reportTerminalOnce(publicNo);
  }

  /**
   * ⭐ 服务端 `/lease` 409 的处理：这条托管**已经结算过**（终态已回传）。
   *
   * 语义：**不执行、不重写终态**。本地把执行态收敛为 `cancelled` 并标 `synced`
   * （没有待回传的事实），`error` 写一句人话让 UI 说得清「为什么没跑」。
   */
  private settleNotManaged(publicNo: string): void {
    updateManagedIssue(publicNo, {
      state: 'cancelled',
      queue_reason: null,
      sync_state: 'synced',
      sync_error: null,
      finished_at: this.nowIso(),
      error: '服务端说这条托管不是发给本机的（可能已被撤销），本机不执行',
    });
    this.log('managed-not-managed-to-this-machine', { publicNo });
  }

  private settleAlreadySettled(publicNo: string): void {
    updateManagedIssue(publicNo, {
      state: 'cancelled',
      queue_reason: null,
      sync_state: 'synced',
      sync_error: null,
      finished_at: this.nowIso(),
      error: '这条托管已在服务端结算（终态已回传），本机不再重复执行',
    });
    this.log('managed-already-settled', { publicNo });
  }

  /** 失败原因 → **人话**（G16：不把原始异常/端点/JSON 丢给前端）。 */
  private humanizeError(error?: string): string {
    return humanizeManagedError(error);
  }

  /* ------------------------------------------------------------ 终态回传（幂等） */

  /** 回传一条终态；本地 `sync_state` 与服务端 `terminalAt IS NULL` 双幂等。 */
  async reportTerminalOnce(publicNo: string): Promise<void> {
    const row = getManagedIssue(publicNo);
    if (!row) return;
    if (!TERMINAL_STATES.includes(row.state)) return;
    if (row.sync_state === 'synced') return;
    try {
      await this.deps.client.reportTerminal(publicNo, {
        state: row.state as 'done' | 'failed' | 'cancelled',
        finishedAt: row.finished_at || this.nowIso(),
        ...(row.error ? { error: row.error } : {}),
      });
      markTerminalSynced(publicNo);
    } catch (err) {
      // ⭐ 确定性客户端错误（400 参数非法 / 403 不是本机托管 / 404 不存在）⇒
      //    **重试永远不会成功** ⇒ 停止重试（否则每 30s 一次永久打服务端）。
      //    仍如实记下原因（`sync_state='synced'` = 「这件事有结论了」，不是「回传成功」）。
      if (err instanceof IssueAgentApiError
        && (err.status === 400 || err.status === 403 || err.status === 404)) {
        markTerminalSynced(publicNo);
        updateManagedIssue(publicNo, {
          sync_error: `服务端已结算/拒绝（HTTP ${err.status}），不再重试：${errorMessage(err).slice(0, 200)}`,
        });
        this.log('terminal-report-rejected', { publicNo, status: err.status });
        return;
      }
      markTerminalSyncFailed(publicNo, errorMessage(err));
      this.log('terminal-report-failed', { publicNo, error: errorMessage(err).slice(0, 300) });
    }
  }

  /** 重试所有「待回传」的终态（重启后也继续 ⇒ 不丢终态）。 */
  async flushTerminalReports(): Promise<void> {
    for (const row of listPendingTerminalSync()) {
      if (!this.running) return;
      await this.reportTerminalOnce(row.public_no);
    }
  }
}
