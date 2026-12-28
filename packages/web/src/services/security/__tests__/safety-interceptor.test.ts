/**
 * v1.0.26 — SafetyInterceptor 集成测试（plan 32 Stage D D-3）。
 * 覆盖：trusted/review/restricted 三档下 bash / filewrite 路径 + 审批拒绝。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SafetyInterceptor } from '../safety-interceptor';
import { approvalStore } from '../approval-store';
import { store } from '../../../store';
import { setMode } from '../../../store/slices/securitySlice';
import { resetDialog, selectApprovalDialog } from '../../../store/slices/approvalSlice';
import { secretGuard } from '../secret-guard';

const HOME = '/Users/tester';
const execLog: string[] = [];

function freshExecutor() {
  execLog.length = 0;
  return vi.fn(async (cmd: string) => {
    execLog.push(cmd);
    return { stdout: `out(${cmd})`, stderr: '' };
  });
}

beforeEach(() => {
  approvalStore.clearSession();
  store.dispatch(setMode('review'));
  store.dispatch(resetDialog());
});

afterEach(() => {
  secretGuard.clear();
});

describe('SafetyInterceptor.checkBash', () => {
  it('trusted 档：危险命令直接执行', async () => {
    store.dispatch(setMode('trusted'));
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkBash('rm -rf /');
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe('allow');
    expect(execLog).toEqual(['rm -rf /']);
  });

  it('review 档：危险命令走审批，弹窗后拒绝', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const p = interceptor.checkBash('rm -rf /tmp/build');
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    expect(id).not.toBeNull();
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'denied');
    const result = await p;
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompt');
    expect(result.reason).toBe('user_denied');
    expect(execLog).toHaveLength(0);
  });

  it('review 档：审批通过则执行', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const p = interceptor.checkBash('sudo apt update');
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'approved_session');
    const result = await p;
    expect(result.allowed).toBe(true);
    expect(result.stdout).toBe('out(sudo apt update)');
    expect(execLog).toEqual(['sudo apt update']);
  });

  it('restricted 档：危险命令直接拒绝', async () => {
    store.dispatch(setMode('restricted'));
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkBash('sudo apt update');
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('forbidden');
    expect(execLog).toHaveLength(0);
  });

  it('安全命令不弹窗直接执行', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkBash('ls -la');
    expect(result.allowed).toBe(true);
    expect(execLog).toEqual(['ls -la']);
  });

  // v1.0.27-pi follow-up — 授权 toggle（alwaysApprove）真正生效：
  // 需要审批的命令在 alwaysApprove=true 时不再弹窗，直接放行。
  it('alwaysApprove=true：需审批命令跳过弹窗直接执行', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const p = interceptor.checkBash('sudo apt update', 'sess-1', { alwaysApprove: true });
    const result = await p;
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe('prompt');
    expect(execLog).toEqual(['sudo apt update']);
    expect(selectApprovalDialog(store.getState()).id).toBeNull();
  });

  it('alwaysApprove=false：需审批命令仍走弹窗', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const p = interceptor.checkBash('sudo apt update', 'sess-1', { alwaysApprove: false });
    await Promise.resolve();
    const id = selectApprovalDialog(store.getState()).id!;
    expect(id).not.toBeNull();
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'denied');
    const result = await p;
    expect(result.allowed).toBe(false);
  });

  it('alwaysApprove=true 不绕过 forbidden（危险命令仍拒绝）', async () => {
    store.dispatch(setMode('restricted'));
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkBash('sudo apt update', 'sess-1', { alwaysApprove: true });
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('forbidden');
    expect(execLog).toHaveLength(0);
  });
});

describe('SafetyInterceptor.checkFileWrite', () => {
  it('review 档：~/.ssh/config 直接拒绝', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkFileWrite(`${HOME}/.ssh/config`);
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('forbidden');
  });

  it('review 档：workspace 写入放行', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const result = await interceptor.checkFileWrite('/repo/workspace/note.md');
    expect(result.allowed).toBe(true);
  });

  it('review 档：.env 写入需审批，拒绝则阻断', async () => {
    const interceptor = new SafetyInterceptor(freshExecutor());
    const p = interceptor.checkFileWrite('/repo/workspace/prod.env', 'KEY=secret');
    // 策略判定前有几个 await（home / 沙箱根的动态 import），单次
    // microtask 不够 —— 等到审批真的挂起为止。
    const id = await vi.waitFor(() => {
      const cur = selectApprovalDialog(store.getState()).id;
      if (!cur) throw new Error('approval 尚未挂起');
      return cur;
    });
    expect(id).not.toBeNull();
    const { approvalService } = await import('../approval-service');
    approvalService.resolvePending(id, 'denied');
    const result = await p;
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe('prompt');
  });

  it('restricted 档：~/** 之外都拒绝', async () => {
    store.dispatch(setMode('restricted'));
    const interceptor = new SafetyInterceptor(freshExecutor());
    const denied = await interceptor.checkFileWrite(`${HOME}/Documents/note.md`);
    expect(denied.allowed).toBe(false);
    const allowed = await interceptor.checkFileWrite('/repo/workspace/note.md');
    expect(allowed.allowed).toBe(true);
  });
});

describe('SecretGuard', () => {
  it('注册 + 掩码 + 反注册', () => {
    secretGuard.register('sk-1234567890abcdef');
    expect(secretGuard.mask('我的 key 是 sk-1234567890abcdef，别泄露')).toBe(
      '我的 key 是 sk-1****，别泄露',
    );
    expect(secretGuard.detect('foo sk-1234567890abcdef bar')).toBe(true);
    secretGuard.unregister('sk-1234567890abcdef');
    expect(secretGuard.mask('see sk-1234567890abcdef')).not.toContain('****');
  });

  it('4+ 字符密钥掩码（短于 4 不注册）', () => {
    secretGuard.register('abcd');
    expect(secretGuard.mask('inline abcd')).toBe('inline abcd****');
  });
  it('短密钥不注册（< 4 字符）', () => {
    secretGuard.register('ab');
    expect(secretGuard.size()).toBe(0);
  });
});
