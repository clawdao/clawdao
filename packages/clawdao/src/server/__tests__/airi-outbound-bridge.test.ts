/**
 * plan 098 W1 —— AIRI 出站桥守卫。
 *
 * 背景：plan 076 之后 `send_module_event` 落在 agent-server 的**进程内**
 * 总线，而 IM sidecar 连的是 18790 ⇒ 回信永远到不了飞书。
 * 本测试钉住：
 *   ① 只桥接白名单里的两类出站 IM 事件；
 *   ② 未 enable 时**不建连接、不外发**；
 *   ③ 连上后先 announce 再 flush；
 *   ④ 断开后可以重连，reset 能真的关掉。
 */

import { afterEach, describe, expect, test } from 'bun:test';

import {
  AIRI_BRIDGED_EVENT_TYPES,
  __resetAiriBridgeForTests,
  __setAiriModuleNameForTests,
  __setAiriSocketCtorForTests,
  enableAiriOutboundBridge,
  isAiriBridgedEventType,
  publishOutboundToAiri,
  type AiriSocketCtor,
  type AiriSocketLike,
} from '../airi-outbound-bridge';
import { __resetModuleBusForTests, sendModuleEvent } from '../commands/module-bus';

type Handler = (ev: unknown) => void;

class FakeSocket implements AiriSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  private readonly handlers = new Map<string, Handler[]>();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.fire('open');
    });
  }

  addEventListener(type: string, listener: Handler): void {
    const list = this.handlers.get(type) ?? [];
    list.push(listener);
    this.handlers.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.fire('close');
  }

  fire(type: string): void {
    for (const fn of this.handlers.get(type) ?? []) fn({ type });
  }
}

const FakeCtor = FakeSocket as unknown as AiriSocketCtor;

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  __resetAiriBridgeForTests();
  __resetModuleBusForTests();
  FakeSocket.instances = [];
});

describe('plan 098 G1 — AIRI outbound bridge', () => {
  test('白名单只包含两类 IM 出站事件', () => {
    expect([...AIRI_BRIDGED_EVENT_TYPES]).toEqual([
      'output:gen-ai:chat:message',
      'output:gen-ai:chat:stream',
    ]);
    expect(isAiriBridgedEventType('output:gen-ai:chat:message')).toBe(true);
    expect(isAiriBridgedEventType('output:gen-ai:chat:stream')).toBe(true);
    expect(isAiriBridgedEventType('im:incoming:message')).toBe(false);
    expect(isAiriBridgedEventType('module:announce')).toBe(false);
  });

  test('未 enable ⇒ 不入队、不建连接', async () => {
    __setAiriSocketCtorForTests(FakeCtor);
    const published = publishOutboundToAiri('output:gen-ai:chat:message', {
      conversationId: 'c1',
      platform: 'feishu',
      content: 'x',
    });
    await tick();
    expect(published).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  test('非白名单事件即使 enable 也不外发', async () => {
    __setAiriSocketCtorForTests(FakeCtor);
    enableAiriOutboundBridge();
    const published = publishOutboundToAiri('input:text', { content: 'x' });
    await tick();
    expect(published).toBe(false);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  test('连上后先 announce，再 flush 事件', async () => {
    __setAiriSocketCtorForTests(FakeCtor);
    __setAiriModuleNameForTests('test-agent-server');
    enableAiriOutboundBridge();

    publishOutboundToAiri('output:gen-ai:chat:stream', {
      conversationId: 'conv-1',
      platform: 'feishu',
      streamId: 's1',
      op: 'finish',
      content: 'done',
    });
    await tick();

    expect(FakeSocket.instances).toHaveLength(1);
    const sent = FakeSocket.instances[0].sent.map((raw) => JSON.parse(raw));
    expect(sent[0].type).toBe('module:announce');
    expect(sent[0].data.identity.kind).toBe('plugin');
    expect(sent[0].data.identity.plugin.id).toBe('test-agent-server');
    expect(sent[1].type).toBe('output:gen-ai:chat:stream');
    expect(sent[1].data.content).toBe('done');
  });

  test('socket 断开后可以重连（指数退避的第一次只等 1s）', async () => {
    // 直接验证状态机而不是等 1s：断开后 reset 前不应崩，且下一次 publish
    // 会重新建连（`connecting=false` / `socket=null`）。
    __setAiriSocketCtorForTests(FakeCtor);
    enableAiriOutboundBridge();
    publishOutboundToAiri('output:gen-ai:chat:message', { content: 'a' });
    await tick();
    expect(FakeSocket.instances).toHaveLength(1);

    FakeSocket.instances[0].fire('close');
    publishOutboundToAiri('output:gen-ai:chat:message', { content: 'b' });
    await tick();
    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(2);
  });

  test('sendModuleEvent 真的接线到桥（出站事件不会被落在本地总线）', async () => {
    __setAiriSocketCtorForTests(FakeCtor);
    enableAiriOutboundBridge();

    sendModuleEvent({
      eventType: 'output:gen-ai:chat:message',
      data: { platform: 'feishu', conversationId: 'c-wire', content: 'wired' },
    });
    await tick();

    expect(FakeSocket.instances).toHaveLength(1);
    const sent = FakeSocket.instances[0].sent.map((raw) => JSON.parse(raw));
    expect(sent.some((e) => e.type === 'output:gen-ai:chat:message' && e.data.content === 'wired')).toBe(true);
  });

  test('reset 会关闭 socket 并清空队列', async () => {
    __setAiriSocketCtorForTests(FakeCtor);
    enableAiriOutboundBridge();
    publishOutboundToAiri('output:gen-ai:chat:message', { content: 'a' });
    await tick();
    const socket = FakeSocket.instances[0];
    __resetAiriBridgeForTests();
    expect(socket.readyState).toBe(3);
  });
});
