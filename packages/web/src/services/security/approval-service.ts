/**
 * v1.0.26 — 审批服务（plan 32 §6.1 / Stage C C-2）。
 *
 * `requestApproval(req)` 是拦截层的唯一入口：
 *   1. restricted + dangerous severity → 直接拒绝（plan §6.1 + §12.1）
 *   2. 命中 session 缓存 → 直接通过
 *   3. 判队列容量 ⇒ 满则**立即**按「超时」结算（fail-closed，不静默丢弃）
 *   4. 派发 approvalSlice.showDialog → 等用户决策
 *   5. 决策回调（dialog click → resolvePending）→ 缓存 + 返回结果
 *
 * 决策由 dialog 组件 / 其它拦截点通过 `resolvePending()` 触发；
 * 与 Redux 状态变更解耦（计划 §10 单一机制：审批事件唯一来源）。
 *
 * ⭐⭐ v1.0.34 / plan 085 W3+W4 的两处行为变化：
 *   · **自毁时长由 sidecar 下发**（`options.timeoutMs`）。旧实现写死 135s，
 *     而 sidecar 60s 就 fail-closed ⇒ 用户看到的是「点了也没用」的僵尸弹窗
 *     （真实僵尸窗口 75 秒）。现在两端**同一个数**，谁也不猜。
 *   · **单槽改队列**：第 2 个审批不再顶掉第 1 个（见 `approvalSlice`）。
 *
 * @module services/security/approval-service
 */
import { store } from '../../store';
import type {
  ApprovalDecision,
  ApprovalResult,
  SecurityMode,
} from '@clawdao/shared-types';
// ⭐ v1.0.33 / fix-46 —— 「安装应用」也是审批请求的一种（web 包内定义，
//   不塞进共享包；机制仍是**这一套**）。
import {
  approvalSubject,
  type AnyApprovalRequest,
} from './install-approval-request';
import { approvalStore } from './approval-store';
import {
  APPROVAL_QUEUE_MAX,
  removeDialog,
  resetDialog,
  showDialog,
} from '../../store/slices/approvalSlice';
import { auditLog } from './audit-log';
import { showAppToast } from '../toast';

type Resolver = (decision: ApprovalDecision) => void;

interface PendingApproval {
  resolve: Resolver;
  /** v1.0.33 — 弹窗自毁定时器。 */
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * 兜底自毁时长（**只在调用方没下发 `timeoutMs` 时**用）。
 *
 * ⭐ v1.0.34 / plan 085 W3 —— 旧实现写死 135s，那是在 sidecar 旧口径 120s
 * 之上加的「稍长宽限」。sidecar 后来改成 60s（fix-26），这里却一直没跟
 * ⇒ 60s~135s 之间是一个「点了也没用」的僵尸窗口（084 §3 #2）。
 *
 * ⇒ 现在：**主路径由 sidecar 在 `approval_required` payload 里下发 `timeoutMs`**
 *   （= 它真正要等待的时长）；本常量只是「payload 没带」时的兜底，
 *   **必须明确小于** sidecar 的默认 60s（`approval-gate.ts` 的 60_000），
 *   否则又会造出僵尸窗口。
 */
export const APPROVAL_DIALOG_FALLBACK_MS = 55_000;

/** 调用方下发的自毁时长；非法值/缺省 ⇒ 兜底。 */
function resolveDialogTimeout(timeoutMs: number | undefined): number {
  return typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : APPROVAL_DIALOG_FALLBACK_MS;
}

export interface RequestApprovalOptions {
  allowSessionCache?: boolean;
  /**
   * 弹窗自毁时长（毫秒）——**由等待方（sidecar / 安装通道）下发**。
   * 缺省用 {@link APPROVAL_DIALOG_FALLBACK_MS}。
   */
  timeoutMs?: number;
}

class ApprovalService {
  private pending = new Map<string, PendingApproval>();

  /** 发起审批请求。返回 Promise<ApprovalResult>。 */
  async requestApproval(
    req: AnyApprovalRequest,
    options: RequestApprovalOptions = {},
  ): Promise<ApprovalResult> {
    const mode = this.getMode();
    const allowCache = options.allowSessionCache !== false;

    if (mode === 'restricted' && req.severity === 'dangerous') {
      return { approved: false, reason: 'restricted_mode' };
    }

    if (allowCache && approvalStore.isApprovedForSession(req)) {
      return { approved: true, cached: true };
    }

    // ⭐ v1.0.34 / plan 085 W4 —— 队列满 ⇒ **立即**按「超时」结算
    //   （与 084 #14 给问答立的同一条口径：**不许静默丢弃**）。
    //   ⚠️ 审批的「fail-open」是**不放行**（fail-closed）—— 安全语义不能反。
    //   reason 里带「超时」⇒ sidecar 的熔断计数与真实超时同一条路径。
    if (this.pending.size >= APPROVAL_QUEUE_MAX) {
      showAppToast(
        `审批队列已满（${APPROVAL_QUEUE_MAX} 个待审批），本次已按超时拦截`,
        'error',
      );
      auditLog.record({
        type: 'approval',
        subject: approvalSubject(req),
        decision: 'denied',
        approved: false,
        justification: '审批队列已满，按超时处理（未放行）',
      });
      return { approved: false, reason: 'timeout: 审批队列已满（未放行）' };
    }

    const id = `ap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const dialogTimeoutMs = resolveDialogTimeout(options.timeoutMs);
    return new Promise<ApprovalResult>((resolve) => {
      const finish = (approved: boolean, sessionCached: boolean, reason: string): void => {
        const entry = this.pending.get(id);
        if (entry?.timer) clearTimeout(entry.timer);
        this.pending.delete(id);
        // 只关**这一个**弹窗（队列里其它的必须留下 —— plan 085 W4）。
        store.dispatch(removeDialog({ id }));
        resolve({ approved, sessionCached, reason });
      };

      this.pending.set(id, {
        resolve: (decision) => {
          const approved = decision !== 'denied';
          const sessionCached = decision === 'approved_session';
          if (sessionCached) approvalStore.approveForSession(req);
          auditLog.record({
            type: 'approval',
            subject: approvalSubject(req),
            decision,
            approved,
            justification: req.justification,
          });
          finish(
            approved,
            sessionCached,
            approved ? (sessionCached ? 'session_cached' : 'approved_once') : 'user_denied',
          );
        },
        // 到点自毁。时长由**等待方**下发（sidecar / 安装通道），两端同源。
        timer: setTimeout(() => {
          console.warn(
            `[approval-service] approval dialog timed out after ${dialogTimeoutMs}ms — closing`,
          );
          showAppToast('审批超时，本次操作已被拦截', 'error');
          finish(false, false, 'timeout');
        }, dialogTimeoutMs),
      });
      store.dispatch(showDialog({ id, request: req }));
    });
  }

  /** 取消所有 pending 审批（plan 12.1 紧急中止用）。 */
  cancelAll(reason: string = 'shutdown'): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve('denied');
    }
    this.pending.clear();
    approvalStore.clearSession();
    store.dispatch(resetDialog());
  }

  /** 测试用：取当前 pending 数量。 */
  _pendingCountForTest(): number {
    return this.pending.size;
  }

  /** Dialog 层调用：注入用户决策。 */
  resolvePending(id: string, decision: ApprovalDecision): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve(decision);
  }

  private getMode(): SecurityMode {
    const state = store.getState() as { security?: { mode?: SecurityMode } };
    return state.security?.mode ?? 'review';
  }
}

export const approvalService = new ApprovalService();
