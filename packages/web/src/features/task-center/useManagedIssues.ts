/**
 * `features/task-center/useManagedIssues.ts` —— 托管承接单的**取数 hook**（plan 122 W6）
 *
 * ## 数据来自哪
 *
 * 第 ③ 层（**执行进度**）的真源是本机 sidecar（`managed_issues` + 编排器状态），
 * **不上报服务端** ⇒ 前端只能通过 sidecar 命令拿。
 *
 * ⚠️ **拿不到 ⇒ 降级**（不伪造，不显示 0）：
 * - 命令不存在 / sidecar 未运行 ⇒ `available: false` + 人话原因，
 *   编排面板显示「本机执行器未上报」，承接任务 Tab 显示空态 + 原因说明。
 *
 * ⚠️ **G6 红线**：本 hook 只认 `publicNo` / 执行态 / 计数，**不接触任何令牌**。
 *
 * @module features/task-center/useManagedIssues
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { invoke, isTauriMode } from '../../services/tauri';
import { toUserFacingError } from '../../services/gatewayError';
import type { ManagedIssueInput } from './unifiedTask';
import type { DaemonFact, OrchestratorPoolInput } from './orchestration';

export type { DaemonFact, OrchestratorPoolInput } from './orchestration';

/**
 * sidecar 命令名（⭐ 与 `sidecar-orchestrator` 约定的契约）。
 *
 * ⚠️ 命令**还不存在**时 `invoke` 会抛「Unknown command」⇒ 降级成「未上报」，
 *   不是「0 条」（这两件事在界面上必须分开）。
 */
export const MANAGED_ISSUES_COMMAND = 'managed_issue_list';

export interface ManagedIssuesState {
  /** 托管承接单（喂给 `selectUnifiedTasksWithManaged`）。 */
  items: ManagedIssueInput[];
  /** ⭐ 本机 daemon 事实（缺省 ⇒ `null`，界面按「未运行」渲染）。 */
  daemon: DaemonFact | null;
  /** 池 B（sidecar 编排器）容量。 */
  orchestrator: OrchestratorPoolInput | null;
  /** 本机实例 id（有就用于 `X-Instance-Id` 头）。 */
  instanceId: string | null;
  /** 数据是否可得。 */
  available: boolean;
  /** 不可得的人话原因。 */
  unavailableReason: string | null;
  loading: boolean;
  /** 手动刷新。 */
  refresh: () => void;
}

/** 稳定空数组（避免每次渲染新引用 ⇒ memo 永远 miss）。 */
const NO_ITEMS: ManagedIssueInput[] = [];

/**
 * 把命令返回的裸对象**规范化**成前端形状（字段缺失 ⇒ 缺省，不猜）。
 *
 * ⚠️ `remoteStatus` 只是**展示**用；`managed`（执行侧）缺失 ⇒ `null`（不伪造进度）。
 */
export function normalizeManagedCommandResult(raw: unknown): {
  items: ManagedIssueInput[];
  orchestrator: OrchestratorPoolInput | null;
  instanceId: string | null;
  daemon: DaemonFact | null;
} {
  const payload = (raw ?? {}) as Record<string, any>;
  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  const items: ManagedIssueInput[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const publicNo = typeof item.publicNo === 'string' ? item.publicNo : '';
    if (!publicNo) continue;
    items.push({
      publicNo,
      title: typeof item.title === 'string' ? item.title : publicNo,
      type: typeof item.type === 'string' ? item.type : undefined,
      remoteStatus: typeof item.remoteStatus === 'string' ? item.remoteStatus : undefined,
      autoManage: item.autoManage && typeof item.autoManage === 'object' ? item.autoManage : null,
      managed: item.managed && typeof item.managed === 'object' ? item.managed : null,
      assigneeName: typeof item.assigneeName === 'string' ? item.assigneeName : null,
    });
  }
  const orch = payload.orchestrator;
  const orchestrator: OrchestratorPoolInput | null =
    orch && typeof orch === 'object'
      ? {
          maxParallel: typeof orch.maxParallel === 'number' ? orch.maxParallel : null,
          running: typeof orch.running === 'number' ? orch.running : null,
          queued: typeof orch.queued === 'number' ? orch.queued : null,
          urgentReserve:
            typeof orch.urgentReserve === 'number' ? orch.urgentReserve : null,
        }
      : null;
  const rawDaemon = payload.daemon;
  const daemon: DaemonFact | null =
    rawDaemon && typeof rawDaemon === 'object'
      ? {
          running: rawDaemon.running === true,
          lastPollAt: typeof rawDaemon.lastPollAt === 'string' ? rawDaemon.lastPollAt : null,
          lastRegisteredAt:
            typeof rawDaemon.lastRegisteredAt === 'string' ? rawDaemon.lastRegisteredAt : null,
          // ⭐ plan 123：本机实例注册失败的原因（此前被丢掉 ⇒ 界面说不清「为什么这台机器不行」）
          lastRegistrationError:
            typeof rawDaemon.lastRegistrationError === 'string' ? rawDaemon.lastRegistrationError : null,
          // ⭐ 2026-12-09：注册**终态**事实（`blocked` ⇒ 界面给「重新连接」出口）
          registrationState:
            rawDaemon.registrationState === 'idle'
            || rawDaemon.registrationState === 'registered'
            || rawDaemon.registrationState === 'retrying'
            || rawDaemon.registrationState === 'blocked'
              ? rawDaemon.registrationState
              : null,
          registrationBlockedReason:
            typeof rawDaemon.registrationBlockedReason === 'string'
              ? rawDaemon.registrationBlockedReason
              : null,
          nextRegistrationAt:
            typeof rawDaemon.nextRegistrationAt === 'string' ? rawDaemon.nextRegistrationAt : null,
        }
      : null;
  return {
    items,
    orchestrator,
    instanceId: typeof payload.instanceId === 'string' ? payload.instanceId : null,
    daemon,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 共享单例数据源（⭐ 单一机制：全应用**只有一个**轮询器、一份快照）
// ─────────────────────────────────────────────────────────────────────────────
//
// 为什么要共享：托管承接单的真源是 sidecar 的 `managed_issue_list`，而读它的地方
// 至少三处 —— ① 任务中心面板 ② 「发现 › 反馈」 ③ **左栏「任务」角标**（本次新增）。
// 若每个调用方各自 `useState` + `setInterval`：
//   · 同一命令被重复轮询（20s / 30s / 20s ⇒ 3 条 IPC 链路）；
//   · 同一屏上「角标」与「列表」可能读到**不同批次**的数据 ⇒ 数字对不上。
// ⇒ 收敛成模块级快照 + `useSyncExternalStore`：订阅者 ≥1 才轮询，订阅者归零即停表并复位。

type ManagedSnapshot = Omit<ManagedIssuesState, 'refresh'>;

const INITIAL_SNAPSHOT: ManagedSnapshot = {
  items: NO_ITEMS,
  orchestrator: null,
  instanceId: null,
  daemon: null,
  available: false,
  unavailableReason: null,
  loading: true,
};

let snapshot: ManagedSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
let subscriberCount = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let timerIntervalMs = 0;
let inflight: Promise<void> | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * 发布新快照；**内容没变就不发**（否则根组件会被每 20s 的轮询白白重渲染一次）。
 */
function publish(next: ManagedSnapshot): void {
  const unchanged =
    snapshot.loading === next.loading &&
    snapshot.available === next.available &&
    snapshot.unavailableReason === next.unavailableReason &&
    snapshot.instanceId === next.instanceId &&
    JSON.stringify(snapshot.items) === JSON.stringify(next.items) &&
    JSON.stringify(snapshot.orchestrator) === JSON.stringify(next.orchestrator) &&
    JSON.stringify(snapshot.daemon) === JSON.stringify(next.daemon);
  if (unchanged) return;
  snapshot = next;
  emit();
}

async function runLoad(): Promise<void> {
  // 同一时刻只允许一条在途请求（多个订阅者同时刷新不叠加）
  if (inflight) return inflight;
  const task = (async () => {
    if (!isTauriMode()) {
      // 纯浏览器 dev 模式：没有 sidecar ⇒ 明确降级（不是「0 条」）
      publish({
        ...snapshot,
        items: NO_ITEMS,
        orchestrator: null,
        daemon: null,
        available: false,
        unavailableReason: '本机执行器未运行（当前不在桌面端环境）',
        loading: false,
      });
      return;
    }
    try {
      const raw = await invoke<unknown>(MANAGED_ISSUES_COMMAND);
      const normalized = normalizeManagedCommandResult(raw);
      publish({
        items: normalized.items.length > 0 ? normalized.items : NO_ITEMS,
        orchestrator: normalized.orchestrator,
        instanceId: normalized.instanceId,
        daemon: normalized.daemon,
        available: true,
        unavailableReason: null,
        loading: false,
      });
    } catch (error) {
      publish({
        ...snapshot,
        items: NO_ITEMS,
        orchestrator: null,
        daemon: null,
        available: false,
        // ⭐ 只显示人话（G9）：`toUserFacingError` 会剥掉 `[tauri/web]` / `Command "x" failed`
        unavailableReason: toUserFacingError(error),
        loading: false,
      });
    }
  })();
  inflight = task;
  try {
    await task;
  } finally {
    inflight = null;
  }
}

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
    timerIntervalMs = 0;
  }
}

function startTimer(intervalMs: number): void {
  stopTimer();
  timerIntervalMs = intervalMs;
  timer = setInterval(() => void runLoad(), intervalMs);
}

function subscribe(listener: () => void, pollMs: number): () => void {
  listeners.add(listener);
  subscriberCount += 1;
  if (subscriberCount === 1) void runLoad();
  // 多个订阅者请求不同间隔时，按**最短**的那个轮询（谁要得更勤就按谁）
  if (pollMs > 0 && (timer === null || pollMs < timerIntervalMs)) startTimer(pollMs);
  return () => {
    listeners.delete(listener);
    subscriberCount -= 1;
    if (subscriberCount <= 0) {
      subscriberCount = 0;
      stopTimer();
      // 订阅者归零 ⇒ 复位（避免把上一次挂载的数据带进下一个页面 / 下一个用例）
      snapshot = INITIAL_SNAPSHOT;
    }
  };
}

function getSnapshot(): ManagedSnapshot {
  return snapshot;
}

/**
 * 取托管承接单（含池 B 容量 + 本机实例 id）。
 *
 * ⭐ 全应用**共享同一份快照与同一个轮询器**（见上方「共享单例数据源」）。
 *
 * @param pollMs 轮询间隔（毫秒）；`0` ⇒ 不轮询（测试 / 只拉一次）。
 */
export function useManagedIssues(pollMs = 20_000): ManagedIssuesState {
  const subscribeFn = useCallback((listener: () => void) => subscribe(listener, pollMs), [pollMs]);
  const current = useSyncExternalStore(subscribeFn, getSnapshot, getSnapshot);
  const refresh = useCallback(() => {
    void runLoad();
  }, []);
  return useMemo(() => ({ ...current, refresh }), [current, refresh]);
}
