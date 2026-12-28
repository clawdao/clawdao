/**
 * approval-gate.test.ts — approval-state + approval-gate extension
 *
 * Covers the pre-execution 「授权」loop:
 *   - context set/clear (per-turn alwaysApprove wiring)
 *   - pending approval resolve / unknown id / fail-closed timeout
 *   - gate handler: non-gated tools, alwaysApprove, headless sessions,
 *     interactive approve / deny round-trip through the real ws-bus.
 *
 * Run with `bun test src/__tests__/approval-gate.test.ts` from the
 * agent-server directory.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ExtensionAPI, ToolCallEvent } from '@earendil-works/pi-coding-agent';
import {
  setApprovalContext,
  clearApprovalContext,
  getApprovalContext,
  createPendingApproval,
  resolveApproval,
  __resetApprovalState,
} from '../approval-state';
import approvalGateExtension from '../extensions/approval-gate';
import { busSubscribe, busGetSubscriberCount } from '../ws-bus';

const SESSION = 'clawdao:employee:test';

beforeEach(() => {
  __resetApprovalState();
  delete process.env.CLAWDAO_APPROVAL_GATE;
});

afterEach(() => {
  __resetApprovalState();
});

/**
 * Capture the registered tool_call handler from a fake ExtensionAPI.
 *
 * ⚠️ 返回类型必须**显式标注**：TS 对「只在闭包里被赋值」的变量不做收窄跟踪
 *   ⇒ 推导出来是 `never` ⇒ 调用处报 "Type 'never' has no call signatures"。
 */
function captureHandler(): (event: ToolCallEvent) => Promise<unknown> {
  let handler: ((event: ToolCallEvent) => Promise<unknown>) | null = null;
  const fakePi = {
    on: (_name: string, h: (event: ToolCallEvent) => Promise<unknown>) => {
      handler = h;
    },
  } as unknown as ExtensionAPI;
  approvalGateExtension(fakePi);
  if (!handler) throw new Error('extension did not register a tool_call handler');
  return handler;
}

function bashEvent(command: string): ToolCallEvent {
  return { type: 'tool_call', toolCallId: 'tc-1', toolName: 'bash', input: { command } } as ToolCallEvent;
}

describe('approval-state', () => {
  test('context set/get/clear', () => {
    expect(getApprovalContext()).toBeNull();
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    expect(getApprovalContext()?.sessionKey).toBe(SESSION);
    clearApprovalContext(SESSION);
    expect(getApprovalContext()).toBeNull();
  });

  test('clear does not drop another session\'s context', () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    clearApprovalContext('clawdao:employee:other');
    expect(getApprovalContext()?.sessionKey).toBe(SESSION);
  });

  test('resolveApproval resolves the pending promise', async () => {
    const p = createPendingApproval('a1', SESSION, 'bash', 1000);
    expect(resolveApproval('a1', { approved: true })).toBe(true);
    await expect(p).resolves.toEqual({ approved: true });
  });

  test('resolveApproval returns false for unknown id', () => {
    expect(resolveApproval('nope', { approved: true })).toBe(false);
  });

  test('pending approval fails closed on timeout', async () => {
    const p = createPendingApproval('a2', SESSION, 'bash', 30);
    const decision = await p;
    expect(decision.approved).toBe(false);
    expect(decision.reason).toContain('超时');
  });
});

describe('approval-gate extension', () => {
  test('ignores non-gated tools (read/ls/grep pass through)', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const handler = captureHandler();
    const event = { type: 'tool_call', toolCallId: 't', toolName: 'read', input: {} } as ToolCallEvent;
    await expect(handler(event)).resolves.toBeUndefined();
  });

  test('alwaysApprove=true lets gated tools through silently', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: true });
    const handler = captureHandler();
    await expect(handler(bashEvent('rm -rf /tmp/x'))).resolves.toBeUndefined();
  });

  test('no context (no active interactive turn) → allow', async () => {
    const handler = captureHandler();
    await expect(handler(bashEvent('ls'))).resolves.toBeUndefined();
  });

  test('headless session (no SSE subscriber) → allow, no event published', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    expect(busGetSubscriberCount(SESSION)).toBe(0);
    const handler = captureHandler();
    await expect(handler(bashEvent('ls'))).resolves.toBeUndefined();
  });

  test('CLAWDAO_APPROVAL_GATE=0 disables the gate entirely', async () => {
    process.env.CLAWDAO_APPROVAL_GATE = '0';
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const handler = captureHandler();
    await expect(handler(bashEvent('ls'))).resolves.toBeUndefined();
  });

  test('interactive approve round-trip → tool call proceeds', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      const handler = captureHandler();
      const pending = handler(bashEvent('npm test'));
      // Give the gate a tick to publish, then approve via the state API
      // (what POST /api/approval/:id calls).
      await new Promise((r) => setTimeout(r, 20));
      expect(events.length).toBe(1);
      expect(resolveApproval(events[0].approvalId, { approved: true })).toBe(true);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      unsub();
    }
  });

  test('interactive deny → tool call blocked with reason', async () => {
    setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      const handler = captureHandler();
      const pending = handler(bashEvent('rm -rf node_modules'));
      await new Promise((r) => setTimeout(r, 20));
      expect(events.length).toBe(1);
      expect(resolveApproval(events[0].approvalId, { approved: false, reason: '用户拒绝' })).toBe(true);
      const result = (await pending) as { block?: boolean; reason?: string } | undefined;
      expect(result?.block).toBe(true);
      expect(result?.reason).toBe('用户拒绝');
    } finally {
      unsub();
    }
  });
});
