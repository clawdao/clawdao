/**
 * approval-service.timeout.test.ts — 审批弹窗的自毁（v1.0.33 起，v1.0.34 改口径）。
 *
 * ## 线上故障（为什么要有自毁）
 *
 * sidecar 的审批门（`extensions/approval-gate.ts`）60s 后 fail-closed
 * 放弃这次工具调用。FE 之前**不知道**这件事：审批 Promise 一直挂着，
 * 弹窗一直挂在屏幕上。用户离开一段时间再回来，看到的是一个「点了也
 * 没用」的僵尸弹窗 —— 它等的那个 sidecar Promise 早就不存在了。
 *
 * ## ⭐⭐ v1.0.34 / plan 085 W3 改了什么
 *
 * 旧实现写死 **135s**（当时 sidecar 是 120s，取「稍长」）。fix-26 把 sidecar
 * 改成 60s 之后 FE 没跟 ⇒ 僵尸窗口 = 75 秒。现在**自毁时长由 sidecar 随
 * `approval_required` 事件下发**（`options.timeoutMs`）；没下发才用兜底
 * {@link APPROVAL_DIALOG_FALLBACK_MS}（**明确小于** sidecar 的 60s）。
 *
 * ## ⭐⭐ v1.0.34 / plan 085 W4 改了什么
 *
 * 单槽 → FIFO 队列：第 2 个审批不再顶掉第 1 个；超限（第 4 个）**立即**
 * 按「超时」结算（fail-closed，不放行）+ 用户可见 toast，**不静默丢弃**。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import {
  APPROVAL_DIALOG_FALLBACK_MS,
  approvalService,
} from '../approval-service';
import {
  APPROVAL_QUEUE_MAX,
  selectApprovalDialog,
  selectApprovalQueue,
  resetDialog,
} from '../../../store/slices/approvalSlice';
import { store } from '../../../store';
import type { ApprovalRequest } from '@clawdao/shared-types';

const REQ: ApprovalRequest = {
  type: 'command',
  command: 'rm -rf build',
  severity: 'dangerous',
  justification: 'rm -rf 可批量删除文件',
  matchedRules: [],
} as unknown as ApprovalRequest;

function makeReq(command: string): ApprovalRequest {
  return { ...REQ, command } as unknown as ApprovalRequest;
}

describe('approvalService — 弹窗超时自毁（v1.0.33 / 085 W3）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 清掉上一条用例留下的 pending（用例中途失败会让它悬着）。
    approvalService.cancelAll('test-reset');
    store.dispatch(resetDialog());
  });

  afterEach(() => {
    approvalService.cancelAll('test-reset');
    vi.useRealTimers();
  });

  it('缺省（调用方没下发）⇒ 兜底时长内自毁，并关闭弹窗', async () => {
    expect(APPROVAL_DIALOG_FALLBACK_MS).toBeLessThan(60_000);

    const pending = approvalService.requestApproval(REQ);

    // 还没到点：Promise 仍然挂着，弹窗仍然在。
    await vi.advanceTimersByTimeAsync(APPROVAL_DIALOG_FALLBACK_MS - 1_000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(selectApprovalDialog(store.getState()).id).not.toBeNull();

    // 到点：自毁。
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await pending;

    expect(result.approved).toBe(false);
    expect(result.reason).toBe('timeout');
    expect(selectApprovalDialog(store.getState()).id).toBeNull();
  });

  it('⭐ 调用方下发的 timeoutMs 就是自毁时长（不再写死 135s）', async () => {
    // sidecar 的 approval_required 现在会带 timeoutMs（真实口径 60_000）。
    const pending = approvalService.requestApproval(REQ, { timeoutMs: 60_000 });

    await vi.advanceTimersByTimeAsync(59_000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(2_000);
    expect((await pending).reason).toBe('timeout');
  });

  it('用户先点了「允许」→ 正常放行，超时定时器不误伤', async () => {
    const pending = approvalService.requestApproval(REQ);
    const id = selectApprovalDialog(store.getState()).id;
    expect(id).toBeTruthy();

    approvalService.resolvePending(id!, 'approved');
    const result = await pending;

    expect(result.approved).toBe(true);
    expect(result.reason).toBe('approved_once');

    // 定时器已被清掉 —— 再推进时间也不会二次 resolve。
    await vi.advanceTimersByTimeAsync(APPROVAL_DIALOG_FALLBACK_MS + 60_000);
    expect(approvalService._pendingCountForTest()).toBe(0);
  });

  it('超时后 pending 计数归零（不留悬挂条目）', async () => {
    const pending = approvalService.requestApproval(REQ);
    expect(approvalService._pendingCountForTest()).toBe(1);
    await vi.advanceTimersByTimeAsync(APPROVAL_DIALOG_FALLBACK_MS + 5_000);
    await pending;
    expect(approvalService._pendingCountForTest()).toBe(0);
  });
});

describe('approvalService — 审批队列（v1.0.34 / plan 085 W4）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    approvalService.cancelAll('test-reset');
    store.dispatch(resetDialog());
  });

  afterEach(() => {
    approvalService.cancelAll('test-reset');
    vi.useRealTimers();
  });

  it('⭐⭐ 第 2 个审批**不顶掉**第 1 个（两个都在，队首仍是第 1 个）', async () => {
    const first = approvalService.requestApproval(makeReq('echo 1'));
    const firstId = selectApprovalDialog(store.getState()).id;
    expect(firstId).toBeTruthy();

    const second = approvalService.requestApproval(makeReq('echo 2'));
    const queue = selectApprovalQueue(store.getState());
    expect(queue).toHaveLength(2);
    // 队首没变 ⇒ 用户仍能回答第 1 个（旧实现这里已经被覆盖，永远点不到）。
    expect(queue[0].id).toBe(firstId);
    expect(selectApprovalDialog(store.getState()).pendingCount).toBe(1);

    // 回答第 1 个 ⇒ 队列前进到第 2 个，而不是被一起清掉。
    approvalService.resolvePending(firstId!, 'approved');
    expect((await first).approved).toBe(true);
    const head = selectApprovalDialog(store.getState());
    expect(head.id).not.toBeNull();
    expect(head.id).not.toBe(firstId);
    expect(head.pendingCount).toBe(0);

    approvalService.resolvePending(head.id!, 'denied');
    expect((await second).approved).toBe(false);
    expect(selectApprovalDialog(store.getState()).id).toBeNull();
  });

  it('⭐ 第 4 个（超限）⇒ 立即按「超时」结算（fail-closed），不静默丢弃', async () => {
    const pending = [
      approvalService.requestApproval(makeReq('echo 1')),
      approvalService.requestApproval(makeReq('echo 2')),
      approvalService.requestApproval(makeReq('echo 3')),
    ];
    expect(selectApprovalQueue(store.getState())).toHaveLength(APPROVAL_QUEUE_MAX);

    // 第 4 个：**同步**拿到失败结果（不排队、不弹窗、不静默）。
    const fourth = await approvalService.requestApproval(makeReq('echo 4'));
    expect(fourth.approved).toBe(false);
    expect(fourth.reason).toContain('timeout');
    // 队列仍然只有 3 个 —— 没有第 4 个偷偷挤进来。
    expect(selectApprovalQueue(store.getState())).toHaveLength(APPROVAL_QUEUE_MAX);
    expect(approvalService._pendingCountForTest()).toBe(APPROVAL_QUEUE_MAX);

    // 清理，避免 afterEach 之外的悬挂
    approvalService.cancelAll('test-reset');
    await Promise.all(pending);
  });
});
