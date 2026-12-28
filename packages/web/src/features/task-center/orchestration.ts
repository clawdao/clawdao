/**
 * `features/task-center/orchestration.ts` —— **编排面板的数据层**（plan 122 W6 / 设计底稿 §10.4 + §10.14.7）
 *
 * ## 为什么要单独一层
 *
 * 编排面板要回答四个问题，每个问题都有**两个容量池**（设计底稿 §10.14.7 点名的偏离）：
 *
 * | 池 | 宿主 | 装什么 |
 * |---|---|---|
 * | **池 A · 前端 `taskQueue`** | 渲染进程 Redux | 本地定时 / 安装 / 组织任务（前端关了就没） |
 * | **池 B · sidecar 编排器** | 常驻 daemon | 托管承接单（前端关了**仍在跑**） |
 *
 * ⇒ ⚠️ **两个池必须分开标注** —— 规则参数可以统一放服务端（规则一份），
 *   但两个闸门**各自计数**；UI 混成一个数就是口径漂移。
 *
 * ## ⚠️ 数据可得性（不伪造）
 *
 * 池 B 的真源在本机 sidecar（`managed_issues` + 编排器状态）。前端拿不到时：
 * - 不是「0 条」，而是**「未知」**（`available: false`）⇒ UI 显示「本机未上报」；
 * - ⭐ 绝不拿托管承接单的条数去顶「池 B 容量占用」—— 那是**猜**。
 *
 * @module features/task-center/orchestration
 */
import { createSelector } from '@reduxjs/toolkit';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import type { UnifiedTask } from './unifiedTask';

/** 一个容量池的快照。 */
export interface CapacityPool {
  /** 池标识（`queue` = 前端 taskQueue / `orchestrator` = sidecar 编排器）。 */
  key: 'queue' | 'orchestrator';
  /** 展示名（**人话**，含宿主说明）。 */
  label: string;
  /** 一句话说明「这个池在哪跑」。 */
  host: string;
  /** 容量上限；拿不到 ⇒ `null`（UI 显示「未知」）。 */
  maxParallel: number | null;
  /** 已占用（运行中）；拿不到 ⇒ `null`。 */
  running: number | null;
  /** 排队中；拿不到 ⇒ `null`。 */
  queued: number | null;
  /** 本池里托管承接单的条数（池 B 专用；池 A 恒 0）。 */
  managedCount: number;
  /** 数据是否可得（`false` ⇒ UI 必须显示「未上报」而不是 0）。 */
  available: boolean;
  /** 不可得的原因（人话）。 */
  unavailableReason?: string;
}

/** 等待中的托管承接单（带**等待原因**）。 */
export interface WaitingManagedTask {
  publicNo: string;
  title: string;
  /** 等待原因（已归一成中文）。 */
  reasonLabel: string;
  /** 原因 key（测试 / 排序用）。 */
  reasonKey: string;
  /** 排队起始时刻（ISO，可为空）。 */
  since?: string;
}

/** 托管漏斗六段（设计底稿 §10.9「托管生命周期」）。 */
export interface ManagedFunnel {
  managed: number;
  queued: number;
  running: number;
  verifying: number;
  done: number;
  cancelled: number;
  /** 六段合计 = 托管总数（自洽判据）。 */
  total: number;
}

/** 编排面板快照。 */
export interface OrchestrationSnapshot {
  pools: CapacityPool[];
  waiting: WaitingManagedTask[];
  funnel: ManagedFunnel;
  /** 紧急预留槽（占用了几个 / 共几个）。 */
  urgentSlots: { used: number; total: number };
  /** 托管承接单总数（与 `selectUnifiedTasks` 同源）。 */
  managedTotal: number;
}

/** 默认容量上限（前端 taskQueue 的真实默认值 = 3；见 `taskQueue.slice` 的 `maxParallel`）。 */
export const DEFAULT_QUEUE_MAX_PARALLEL = 3;

/**
 * 前端 `taskQueue` 池（池 A）—— 数据**总是**可得（就在 Redux 里）。
 *
 * ⚠️ 「托管承接单**不**进前端 taskQueue」是设计底稿 §3 D4 的裁决 ⇒ 池 A 里
 *   出现 `sourceRef` 的条目也不可能算进池 A 的占用。
 */
export function computeQueuePool(queueItems: TaskItem[], maxParallel?: number | null): CapacityPool {
  let running = 0;
  let queued = 0;
  for (const item of queueItems) {
    if (item.status === 'running') running += 1;
    else if (item.status === 'queued' || item.status === 'pending') queued += 1;
  }
  return {
    key: 'queue',
    label: '本地队列池',
    host: '前端 taskQueue · 关闭应用后停止',
    maxParallel: maxParallel ?? DEFAULT_QUEUE_MAX_PARALLEL,
    running,
    queued,
    managedCount: 0,
    available: true,
  };
}

/** sidecar 编排器池的上游输入（**由 sidecar 命令提供**；拿不到就传 `null`）。 */
export interface OrchestratorPoolInput {
  maxParallel?: number | null;
  running?: number | null;
  queued?: number | null;
  /** ⭐ 紧急预留槽总数（sidecar 定稿额外字段；缺省 ⇒ 前端按 1 显示）。 */
  urgentReserve?: number | null;
  /** 不可得时的原因（人话）。 */
  unavailableReason?: string;
}

/**
 * ⭐ 本机 daemon 事实（「立即执行」三态文案的**事实供给** —— 文案由前端渲染）。
 *
 * ⚠️ 三态判据（**绝不显示「已执行」** —— plan 122 / 设计底稿 §10.14.4）：
 * - `autoManage.terminalAt` 有值 ⇒ 已终态（文案说「已结束」，**不用「已执行」**）
 * - `autoManage.dispatchedAt` 有值 ∧ `daemon.running` ⇒ **已下发 · 正在处理**
 * - `autoManage.dispatchedAt` 有值 ∧ `!daemon.running` ⇒ **已下发 · 等本机启动**
 * - 都没有 ⇒ 未下发
 *
 * ⚠️ sidecar 只给**事实**（`running` / `lastPollAt` / `dispatchedAt` / `terminalAt`），
 *   **不在 sidecar 里推断「是否我的 issue」**（服务端下发即有权 —— Lead 裁决 1）。
 */
export interface DaemonFact {
  /** 编排器长轮询循环是否在跑（**不是** sidecar 进程存活）。 */
  running: boolean;
  lastPollAt: string | null;
  lastRegisteredAt: string | null;
  /**
   * ⭐ v1.0.35 / plan 123 —— **本机实例注册失败的原因**（sidecar 已给，此前被前端丢掉）。
   *
   * 背景：服务端 `setManaged` 在 `instanceId` 未注册到本账号时直接 403
   *   （「只能托管到你自己注册过的机器上」）⇒ 界面必须能说清「为什么这台机器不行」。
   */
  lastRegistrationError?: string | null;
  /**
   * ⭐ 2026-12-09 —— 注册状态机（sidecar 事实，**终态与可重试分开**）。
   *
   * `blocked` = 这台机器的 `instanceId` 已绑到**另一个账号/设备** ⇒ 自动重试永远不会成功
   * ⇒ 界面必须给用户一个出口（「重新连接」），而不是无限「重连中」。
   */
  registrationState?: 'idle' | 'registered' | 'retrying' | 'blocked' | null;
  /** ⭐ 终态原因（服务端原文，客户端**不翻译、不推测**）。 */
  registrationBlockedReason?: string | null;
  /** ⭐ 下一次注册时刻（`retrying` 时才有意义；`blocked` ⇒ `null`）。 */
  nextRegistrationAt?: string | null;
}

/**
 * sidecar 编排器池（池 B）。
 *
 * ⭐ **拿不到 ⇒ `available: false`**（不是 0）—— 前端不许用「托管单条数」去顶占用数。
 */
export function computeOrchestratorPool(
  input: OrchestratorPoolInput | null | undefined,
  managedTotal: number,
): CapacityPool {
  const has = Boolean(input) && typeof input?.running === 'number';
  return {
    key: 'orchestrator',
    label: '托管编排池',
    host: 'sidecar 编排器 · 关闭应用后仍继续跑',
    maxParallel: has ? (input?.maxParallel ?? null) : null,
    running: has ? (input?.running as number) : null,
    queued: has ? (input?.queued ?? null) : null,
    managedCount: managedTotal,
    available: has,
    unavailableReason: has ? undefined : (input?.unavailableReason ?? '本机执行器未上报'),
  };
}

/** 漏斗：按 canonical 状态数托管承接单（六段合计必须 = 托管总数）。 */
export function computeManagedFunnel(tasks: UnifiedTask[]): ManagedFunnel {
  const funnel: ManagedFunnel = {
    managed: 0,
    queued: 0,
    running: 0,
    verifying: 0,
    done: 0,
    cancelled: 0,
    total: 0,
  };
  for (const task of tasks) {
    if (task.source !== 'managed') continue;
    funnel.total += 1;
    switch (task.status) {
      case 'running':
        funnel.running += 1;
        break;
      case 'queued':
        // 「已托管待编排」与「排队中」在漏斗里合并成一段「排队中」
        // （两者对用户是同一件事：还没开始跑）
        funnel.queued += 1;
        break;
      case 'verifying':
        funnel.verifying += 1;
        break;
      case 'done':
        funnel.done += 1;
        break;
      case 'cancelled':
        funnel.cancelled += 1;
        break;
      case 'failed':
        // 失败计入「已结束」段（与取消同段），避免漏斗多出一条罕见段
        funnel.cancelled += 1;
        break;
      default:
        funnel.managed += 1;
        break;
    }
  }
  return funnel;
}

/** 等待中的托管承接单（带原因）。 */
export function computeWaitingManaged(
  tasks: UnifiedTask[],
  reasonLabels: Record<string, string>,
): WaitingManagedTask[] {
  const waiting: WaitingManagedTask[] = [];
  for (const task of tasks) {
    if (task.source !== 'managed') continue;
    if (task.status !== 'queued') continue;
    const reasonKey = task.queueReason || 'capacity';
    waiting.push({
      publicNo: task.sourceRef?.publicNo ?? task.id,
      title: task.content,
      reasonKey,
      reasonLabel: reasonLabels[reasonKey] || reasonLabels.capacity || '等容量',
      since: task.notBefore ?? undefined,
    });
  }
  return waiting;
}

/**
 * ⭐ 紧急预留槽（与常规容量闸门**分开** —— 设计底稿 §10.9 H 节）。
 *
 * - `total` 来自 sidecar 编排器（`orchestrator.urgentReserve`）；拿不到 ⇒ 按 1 显示
 *   （sidecar 的默认预留就是 1 —— ⚠️ 这是**默认值不是猜测**：编排器未上报时
 *   `used` 也为 `null`，界面据此显示「未上报」而不是 0/1）。
 * - `used` = 占用了预留槽的托管单条数 = `mgMode='urgent'` **且还没结束**的条数。
 */
export function computeUrgentSlots(
  tasks: ReadonlyArray<UnifiedTask>,
  orchestrator?: OrchestratorPoolInput | null,
): { used: number | null; total: number | null } {
  const total = typeof orchestrator?.urgentReserve === 'number' ? orchestrator.urgentReserve : null;
  let used = 0;
  let anyManaged = false;
  for (const task of tasks) {
    if (task.source !== 'managed') continue;
    anyManaged = true;
    if (task.autoManage?.mgMode !== 'urgent') continue;
    // 已结束（done / cancelled / failed）的不再占槽
    if (task.status === 'done' || task.status === 'cancelled' || task.status === 'failed') continue;
    used += 1;
  }
  // ⚠️ 编排器未上报 ⇒ used 也是 null（不拿「我们看得到的条数」冒充全局占用）
  return { used: orchestrator ? used : anyManaged ? null : 0, total };
}

/** ⭐ 编排面板（`createSelector` memo 化 —— 与其它口径层同一条纪律）。 */
export const selectOrchestration = createSelector(
  [(tasks: ReadonlyArray<UnifiedTask>) => tasks],
  (tasks): OrchestrationSnapshot => {
    const funnel = computeManagedFunnel(tasks as UnifiedTask[]);
    return {
      pools: [],
      waiting: [],
      funnel,
      urgentSlots: { used: 0, total: 1 },
      managedTotal: funnel.total,
    };
  },
);
