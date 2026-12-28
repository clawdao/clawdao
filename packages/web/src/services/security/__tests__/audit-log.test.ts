/**
 * v1.0.26 — AuditLog 单元测试 + 集成测试（plan 32 Stage E）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../audit-log';
import { SafetyInterceptor } from '../safety-interceptor';
import { approvalStore } from '../approval-store';
import { store } from '../../../store';
import { setMode } from '../../../store/slices/securitySlice';
import { resetDialog, selectApprovalDialog } from '../../../store/slices/approvalSlice';

beforeEach(() => {
  auditLog.clear();
  approvalStore.clearSession();
  store.dispatch(setMode('review'));
  store.dispatch(resetDialog());
});

describe('AuditLog', () => {
  it('record → list 含记录', () => {
    auditLog.record({
      type: 'command',
      subject: 'rm -rf /',
      decision: 'forbidden',
      approved: false,
    });
    const events = auditLog.list({ limit: 10 });
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('command');
    expect(events[0].subject).toBe('rm -rf /');
  });

  it('list reverse-chronological + filter by type', () => {
    auditLog.record({ type: 'command', subject: 'a', decision: 'allow' });
    auditLog.record({ type: 'approval', subject: 'b', decision: 'approved' });
    auditLog.record({ type: 'command', subject: 'c', decision: 'forbidden' });
    const all = auditLog.list();
    expect(all.map((e) => e.subject)).toEqual(['c', 'b', 'a']);
    const onlyCommand = auditLog.list({ type: 'command' });
    expect(onlyCommand.map((e) => e.subject)).toEqual(['c', 'a']);
  });

  it('subscribe 监听新事件', () => {
    const received: string[] = [];
    const unsubscribe = auditLog.subscribe((e) => received.push(e.subject));
    auditLog.record({ type: 'command', subject: 'x', decision: 'allow' });
    auditLog.record({ type: 'command', subject: 'y', decision: 'allow' });
    unsubscribe();
    auditLog.record({ type: 'command', subject: 'z', decision: 'allow' });
    expect(received).toEqual(['x', 'y']);
  });

  it('capacity 滚动：保留最新 N 条', () => {
    for (let i = 0; i < 600; i++) {
      auditLog.record({ type: 'command', subject: `cmd-${i}`, decision: 'allow' });
    }
    expect(auditLog.size()).toBeLessThanOrEqual(500);
    const all = auditLog.list();
    expect(all[0].subject).toBe('cmd-599');
  });

  it('E2E：SafetyInterceptor 审核流程落审计', async () => {
    const interceptor = new SafetyInterceptor();
    const p = interceptor.checkBash('rm -rf /tmp/build');
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'approved_session');
    const result = await p;
    expect(result.allowed).toBe(true);

    const events = auditLog.list();
    const types = events.map((e) => e.type);
    expect(types).toContain('command');
    expect(types).toContain('approval');
    const approvalEvent = events.find((e) => e.type === 'approval');
    expect(approvalEvent?.decision).toBe('approved_session');
    expect(approvalEvent?.approved).toBe(true);
  });

  it('E2E：拒绝路径也落审计', async () => {
    const interceptor = new SafetyInterceptor();
    const p = interceptor.checkBash('sudo rm -rf /var');
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'denied');
    await p;

    const approvalEvent = auditLog.list().find((e) => e.type === 'approval');
    expect(approvalEvent?.approved).toBe(false);
    expect(approvalEvent?.decision).toBe('denied');
  });
});
