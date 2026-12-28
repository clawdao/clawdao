/**
 * create-employee bus 端到端往返（v1.0.33 / plan 052 §0.2.5）
 *
 * ⚠️ 为什么必须有这条：前面的单测都 mock 掉了 bus，
 *   **证明不了「事件真的能到达桌面」**。而第一版架构正是死在这里
 *   （以为有sidecar→Rust 直连，实际不存在）⇒ 单测全绿、功能却是死的。
 *
 * 本测试用**真实的 busPublish / busSubscribe** 走一遍完整往返：
 *   sidecar 发 → 订阅者收到 → 桌面回填 → Promise resolve
 *   以及「桌面不回填 ⇒ 超时且必须清理挂起项」（防长会话泄漏）。
 */
import { describe, expect, it } from 'bun:test';

// 端到端：sidecar 发 bus 事件 → 模拟桌面订阅收到 → 回填结果 → Promise resolve
describe('create-employee 端到端往返', () => {
  it('bus 事件能到达订阅者并被回填 resolve', async () => {
    // ⭐ plan 076 S1.1：原先这里写的是**开发机上的绝对路径**
    //   （`/Users/devuser/.../resources/embedded/agent-server/src/...`）⇒
    //   换台机器 / 换个目录就必红。改成相对 import。
    const mod = await import('../desktop-command');
    const bus = await import('../../ws-bus');

    const received: any[] = [];
    const unsub = bus.busSubscribe('clawdao:ceo:e2e', (evt: any) => {
      received.push(evt);
    });

    // ① sidecar 侧发起
    const p = mod.createEmployeeViaDesktop('clawdao:ceo:e2e', {
      name: '环境工程师', systemPrompt: 'p', role: 'member',
      toolAccess: 'readwrite', isFallback: true,
    });

    // ② 桌面订阅者收到
    expect(received.length).toBe(1);
    expect(received[0].kind).toBe('create-employee-request');
    const callId = received[0].payload.callId;
    expect(typeof callId).toBe('string');
    expect(received[0].payload.draft.name).toBe('环境工程师');

    // ③ 桌面回填
    const ok = mod.submitDesktopCommandResult(callId, { ok: true, id: 'emp-e2e' });
    expect(ok).toBe(true);

    const res = await p;
    expect(res.ok).toBe(true);
    expect(res.id).toBe('emp-e2e');
    unsub();

    // ④ 未知 callId 幂等忽略
    expect(mod.submitDesktopCommandResult('nope', { ok: true })).toBe(false);
  });

  it('桌面不回填 ⇒ 超时并清理挂起项（不留泄漏）', async () => {
    const mod = await import('../desktop-command');
    const bus = await import('../../ws-bus');
    const unsub = bus.busSubscribe('clawdao:ceo:e2e2', () => {});

    const before = mod.pendingCount();
    const p = mod.requestDesktopCommand('clawdao:ceo:e2e2', 'create-employee-request', {}, 50);
    expect(mod.pendingCount()).toBe(before + 1);
    await expect(p).rejects.toThrow(/未响应/);
    // ⭐ 超时后必须清理，否则长会话会累积挂起 Promise
    expect(mod.pendingCount()).toBe(before);
    unsub();
  });
});
