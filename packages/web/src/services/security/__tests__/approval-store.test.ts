/**
 * v1.0.26 — approvalStore + approvalService 单元测试（plan 32 Stage C）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { approvalStore } from '../approval-store';
import { approvalService } from '../approval-service';
import { store } from '../../../store';
import { setMode } from '../../../store/slices/securitySlice';
import { resetDialog, selectApprovalDialog } from '../../../store/slices/approvalSlice';
import type { CommandApproval } from '@clawdao/shared-types';

const BASE_REQ: CommandApproval = {
  type: 'command',
  command: 'rm -rf /tmp/build',
  severity: 'dangerous',
  justification: 'rm -rf 批量删除',
  matchedRules: [],
};

beforeEach(() => {
  approvalStore.clearSession();
  store.dispatch(setMode('review'));
  store.dispatch(resetDialog());
});

describe('approvalStore', () => {
  it('session 缓存：approveForSession 后再次 isApproved 通过', () => {
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(false);
    approvalStore.approveForSession(BASE_REQ);
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(true);
  });

  it('不同 subject 互不影响', () => {
    approvalStore.approveForSession(BASE_REQ);
    expect(
      approvalStore.isApprovedForSession({ ...BASE_REQ, command: 'rm -rf /var/log' }),
    ).toBe(false);
  });

  it('clearSession 清空', () => {
    approvalStore.approveForSession(BASE_REQ);
    approvalStore.clearSession();
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(false);
  });

  it('key 包含 severity：危险和敏感分离', () => {
    approvalStore.approveForSession(BASE_REQ);
    expect(approvalStore.isApprovedForSession({ ...BASE_REQ, severity: 'sensitive' })).toBe(false);
  });
});

describe('approvalService.requestApproval', () => {
  it('restricted + dangerous 直拒', async () => {
    store.dispatch(setMode('restricted'));
    const result = await approvalService.requestApproval(BASE_REQ);
    expect(result.approved).toBe(false);
    expect(result.reason).toBe('restricted_mode');
    expect(approvalService._pendingCountForTest()).toBe(0);
  });

  it('review 档：弹窗 → approved_session → 缓存命中', async () => {
    const first = approvalService.requestApproval(BASE_REQ);
    await Promise.resolve();
    const state = { approval: selectApprovalDialog(store.getState()) };
    const id = state.approval.id;
    expect(id).not.toBeNull();
    approvalService.resolvePending(id!, 'approved_session');
    const result = await first;
    expect(result.approved).toBe(true);
    expect(result.sessionCached).toBe(true);
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(true);

    // 第二次直接命中缓存
    const second = await approvalService.requestApproval(BASE_REQ);
    expect(second.cached).toBe(true);
    expect(second.approved).toBe(true);
  });

  it('approved 不进缓存：再次需要审批', async () => {
    const first = approvalService.requestApproval(BASE_REQ);
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    approvalService.resolvePending(id, 'approved');
    const result = await first;
    expect(result.approved).toBe(true);
    expect(result.sessionCached).toBe(false);
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(false);

    // 第二次又得弹窗
    const second = approvalService.requestApproval(BASE_REQ);
    await Promise.resolve();
    const id2 = selectApprovalDialog(store.getState()).id!;
    expect(id2).not.toBeNull();
    approvalService.resolvePending(id2, 'denied');
    const result2 = await second;
    expect(result2.approved).toBe(false);
    expect(result2.reason).toBe('user_denied');
  });

  it('cancelAll 清空 pending + 缓存', async () => {
    const p = approvalService.requestApproval(BASE_REQ);
    await Promise.resolve();
    approvalService.cancelAll();
    const result = await p;
    expect(result.approved).toBe(false);
    const state = { approval: selectApprovalDialog(store.getState()) };
    expect(state.approval.id).toBeNull();
    expect(approvalStore.isApprovedForSession(BASE_REQ)).toBe(false);
  });

  it('未知 id resolvePending 静默忽略', () => {
    expect(() => approvalService.resolvePending('nope', 'denied')).not.toThrow();
  });
});
