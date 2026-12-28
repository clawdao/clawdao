/**
 * approval-gate-mcp-behavior.test.ts —— v1.0.39 / plan 172 W2-1 **行为级**守卫。
 *
 * 静态断言（`approval-gate-mcp.test.ts`）只能证明「判定函数写对了」；
 * 这里跑**真实的 gate**（`createApprovalGateExtension` 的 `tool_call` 处理器），
 * 证明三件真事：
 *
 * ① **可写 MCP 工具**在**有**渲染订阅者时 ⇒ 真的发 `approval_required`
 *    （载荷里带 server / 工具 / 只读徽标 / 判定依据），并**阻塞**等决定；
 * ② **没有订阅者**（派工 / 定时任务）⇒ **放行 + 记日志**，不拦死
 *    （167 D3=A；plan 166 §4.29 的后台整理靠这条活着）；
 * ③ **只读** MCP 工具 ⇒ 直接放行，一次弹窗都不发。
 *
 * @module server/extensions/__tests__/approval-gate-mcp-behavior
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApprovalGateExtension } from '../approval-gate';
import { registerMcpToolAccess, listMcpToolAccess } from '../mcp-tool-access';
import { __resetApprovalState, resolveApproval, setApprovalContext } from '../../approval-state';
import { busSubscribe } from '../../ws-bus';

const SESSION = 'clawdao:employee:plan172';

/** 拿到 gate 注册的 `tool_call` 处理器。 */
function captureGateHandler(): (event: unknown) => Promise<unknown> {
  let handler: ((event: unknown) => Promise<unknown>) | undefined;
  const pi = {
    on: (evt: string, cb: (event: unknown) => Promise<unknown>) => {
      if (evt === 'tool_call') handler = cb;
    },
  };
  createApprovalGateExtension(SESSION)(pi as never);
  if (!handler) throw new Error('gate 没有注册 tool_call 处理器');
  return handler;
}

beforeEach(() => {
  __resetApprovalState();
  for (const key of listMcpToolAccess().keys()) listMcpToolAccess().delete(key);
  setApprovalContext({ sessionKey: SESSION, alwaysApprove: false });
});

afterEach(() => {
  __resetApprovalState();
  vi.useRealTimers();
});

describe('plan 172 W2-1（行为级）—— 有订阅者 ⇒ 可写 MCP 工具真弹审批', () => {
  it('⭐⭐ 发 approval_required（含 mcp 载荷）并阻塞等决定', async () => {
    registerMcpToolAccess('mcp__tencent_docs__create_doc', {
      serverId: 'tencent-docs',
      toolName: 'create_doc',
      readOnly: false,
      basis: '工具没有声明 annotations.readOnlyHint ⇒ 按可写处理（fail-closed）',
    });

    const events: Array<Record<string, unknown>> = [];
    const unsubscribe = busSubscribe(SESSION, (evt) => {
      events.push(evt as unknown as Record<string, unknown>);
    });

    const handler = captureGateHandler();
    const decisionPromise = handler({
      toolCallId: 'tc-1',
      toolName: 'mcp__tencent_docs__create_doc',
      input: { title: '周报' },
    });

    // 等 gate 把事件发出去（busPublish 是同步的，这里让微任务跑一轮）。
    await Promise.resolve();

    const approvalEvt = events.find((e) => e.type === 'approval_required');
    expect(approvalEvt, '可写 MCP 工具必须触发 approval_required').toBeDefined();
    const payload = approvalEvt!.payload as Record<string, unknown>;
    expect(payload.toolName).toBe('mcp__tencent_docs__create_doc');
    expect(payload.mcp).toBeDefined();
    const mcp = payload.mcp as Record<string, unknown>;
    expect(mcp.serverId).toBe('tencent-docs');
    expect(mcp.toolName).toBe('create_doc');
    expect(mcp.readOnly).toBe(false);
    expect(String(mcp.basis)).toContain('fail-closed');
    expect(String(mcp.argsSummary)).toContain('周报');

    // 用户批准 ⇒ gate 放行（返回 undefined 而不是 block）。
    // ⚠️ sidecar 侧的 `ApprovalDecision` 是 `{ approved, reason? }`（不是共享包的字符串联合）
    //   —— 字符串那套是 HTTP 路由层（routes/approval.ts）负责映射的。
    resolveApproval(String(payload.approvalId), { approved: true });
    await expect(decisionPromise).resolves.toBeUndefined();

    unsubscribe();
  }, 10_000);

  it('⭐ 用户拒绝 ⇒ 拦下（block: true）', async () => {
    registerMcpToolAccess('mcp__srv__write', {
      serverId: 'srv',
      toolName: 'write',
      readOnly: false,
      basis: 'x',
    });
    const events: Array<Record<string, unknown>> = [];
    const unsubscribe = busSubscribe(SESSION, (evt) => {
      events.push(evt as unknown as Record<string, unknown>);
    });

    const handler = captureGateHandler();
    const decisionPromise = handler({ toolCallId: 'tc-2', toolName: 'mcp__srv__write', input: {} });
    await Promise.resolve();

    const approvalEvt = events.find((e) => e.type === 'approval_required');
    const payload = approvalEvt!.payload as Record<string, unknown>;
    resolveApproval(String(payload.approvalId), { approved: false, reason: '用户拒绝了本次操作' });

    const result = (await decisionPromise) as { block?: boolean } | undefined;
    expect(result?.block).toBe(true);
    unsubscribe();
  }, 10_000);
});

describe('plan 172 W2-1（行为级）—— 无订阅者 ⇒ 放行（167 D3=A，不拦死后台）', () => {
  it('⭐⭐ 派工 / 定时任务会话（零订阅者）调可写 MCP 工具 ⇒ 直接放行', async () => {
    registerMcpToolAccess('mcp__srv__write', {
      serverId: 'srv',
      toolName: 'write',
      readOnly: false,
      basis: 'x',
    });
    // 没有 busSubscribe ⇒ subscriberCount === 0。
    const handler = captureGateHandler();
    const result = await handler({ toolCallId: 'tc-3', toolName: 'mcp__srv__write', input: {} });
    // 放行 = 不返回 block（gate 只在拦的时候返回 { block: true, ... }）。
    expect((result as { block?: boolean } | undefined)?.block).not.toBe(true);
  }, 10_000);

  it('⭐⭐ 无订阅者时**不会**傻等 60 秒（立刻返回）', async () => {
    registerMcpToolAccess('mcp__srv__write', {
      serverId: 'srv',
      toolName: 'write',
      readOnly: false,
      basis: 'x',
    });
    const handler = captureGateHandler();
    const started = Date.now();
    await handler({ toolCallId: 'tc-4', toolName: 'mcp__srv__write', input: {} });
    expect(Date.now() - started).toBeLessThan(1000);
  }, 10_000);
});

describe('plan 172 W2-1（行为级）—— 只读 MCP 工具不打扰用户', () => {
  it('⭐ 只读 MCP 工具 ⇒ 不发 approval_required，直接放行', async () => {
    registerMcpToolAccess('mcp__srv__list', {
      serverId: 'srv',
      toolName: 'list',
      readOnly: true,
      basis: 'readOnlyHint=true',
    });
    const events: Array<Record<string, unknown>> = [];
    const unsubscribe = busSubscribe(SESSION, (evt) => {
      events.push(evt as unknown as Record<string, unknown>);
    });

    const handler = captureGateHandler();
    await handler({ toolCallId: 'tc-5', toolName: 'mcp__srv__list', input: {} });
    expect(events.filter((e) => e.type === 'approval_required')).toHaveLength(0);
    unsubscribe();
  }, 10_000);
});
