/**
 * agent-events-turn-anchor.test.ts —— v1.0.39 回归守卫：
 * **「一轮新指令只渲染本轮新增的事件」**（`anchorToNow` + seq 幂等）。
 *
 * ## 被守的故障（用户原话）
 *
 * 「员工页面，当我直接发送指令的时候，它怎么重复输出上面的信息」
 *
 * ## 根因链（代码级）
 *
 * ```
 * 页面冷启动 ⇒ agent-events 的 topic 条目 lastSeq = -1（游标无从得知）
 *   ⇒ openEventSource 拼出 `?since=0`
 *   ⇒ 服务端「全量重放」该 topic 的历史（上一轮的 text delta，上限 8 MB）
 *   ⇒ 这些 delta 走同一条 fan-out，被**新回合**的占位气泡订阅者收到
 *   ⇒ SessionPanel 的 `textBuffer += txt` 把上一轮的正文又打了一遍
 * ```
 *
 * ⇒ 修复不是「前端过滤重复文本」，而是两个根上的不变量：
 *   ① **水位线**：服务端 `connected` 握手带回 `tailSeq`（连上那一刻该 topic
 *      已经发布到哪）⇒ `anchorToNow` 的订阅者把 `seq <= 水位线` 的帧
 *      （= 历史重放）整团丢掉；同一回合断线重连补回来的缺口（seq > 水位线）
 *      仍然照收。
 *   ② **幂等**：同一个 `seq` 只投一次（重连边界上 DB 重放 + ring 尾巴
 *      与实时扇出可能重叠 ⇒ 旧实现会把同一帧再投一遍）。
 *
 * ⚠️ 这里同时保留了一条**对照用例**（不带 `anchorToNow` 时必须能收到重放帧）——
 * 否则守卫会对着「反正什么都不投」恒绿（量具失明的老坑）。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../http/gatewayService', () => ({
  getGatewayUrl: () => 'http://127.0.0.1:5291',
  getGatewayToken: async () => 'test-token',
}));

import {
  _resetAgentEventsForTests,
  subscribeAgentEvents,
  type AgentStreamEvent,
} from '../agent-events';

const TOPIC = 'clawdao:employee:anchor-topic';

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  static last(): FakeEventSource {
    const last = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    if (!last) throw new Error('no FakeEventSource created');
    return last;
  }

  url: string;
  readyState: number = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }

  send(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

/** 冲干净微任务队列（`getGatewayToken` 是 async ⇒ 开连接跨几个微任务）。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

/** 模拟「服务端连上后的握手 + 上一轮的重放 + 本轮的新帧」这个真实帧序列。 */
function replayThenLive(es: FakeEventSource, opts: { oldSeqs: number[]; tailSeq: number; liveSeq: number }): void {
  es.send({ type: 'connected', topic: TOPIC, since: 0, tailSeq: opts.tailSeq });
  for (const seq of opts.oldSeqs) {
    es.send({ type: 'text', seq, payload: { text: `旧回合 delta #${seq}` } });
  }
  es.send({ type: 'replay-complete', since: opts.tailSeq });
  es.send({ type: 'text', seq: opts.liveSeq, payload: { text: '本轮的新输出' } });
}

let originalEventSource: typeof EventSource | undefined;

beforeEach(() => {
  FakeEventSource.instances = [];
  originalEventSource = (globalThis as { EventSource?: typeof EventSource }).EventSource;
  (globalThis as { EventSource?: unknown }).EventSource =
    FakeEventSource as unknown as typeof EventSource;
  _resetAgentEventsForTests();
});

afterEach(() => {
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
  _resetAgentEventsForTests();
});

describe('一轮新指令只渲染本轮新增的事件（v1.0.39）', () => {
  test('① ⭐ 冷启动（游标未知 ⇒ since=0）⇒ 重放的上一轮 delta 不得投给本轮订阅', async () => {
    const seen: AgentStreamEvent[] = [];
    const unsub = subscribeAgentEvents(TOPIC, (e) => seen.push(e), { anchorToNow: true });
    await flush();

    const es = FakeEventSource.last();
    // 冷启动没有游标 ⇒ 仍然请求 since=0（全量重放请求照旧，由水位线挡住投递）
    expect(es.url).toContain('since=0');

    replayThenLive(es, { oldSeqs: [90, 91, 92], tailSeq: 92, liveSeq: 93 });

    // ⇒ 只收到本轮那一帧；上一轮的 90/91/92 一帧都不许进来
    expect(seen.map((e) => e.seq)).toEqual([93]);
    expect(seen.every((e) => e.type !== 'text' || (e.payload as { text: string }).text === '本轮的新输出')).toBe(true);

    unsub();
  });

  test('② 对照自证：不带 anchorToNow 时重放帧**照常**投递（守卫不是空判据）', async () => {
    const seen: AgentStreamEvent[] = [];
    const unsub = subscribeAgentEvents(TOPIC, (e) => seen.push(e));
    await flush();

    replayThenLive(FakeEventSource.last(), { oldSeqs: [90, 91, 92], tailSeq: 92, liveSeq: 93 });

    expect(seen.map((e) => e.seq)).toEqual([90, 91, 92, 93]);
    unsub();
  });

  test('③ ⭐⭐ 同一回合断线重连 ⇒ 缺口帧（seq > 水位线）**必须**补回来（不是一味丢）', async () => {
    const seen: AgentStreamEvent[] = [];
    const unsub = subscribeAgentEvents(TOPIC, (e) => seen.push(e), { anchorToNow: true });
    await flush();

    const first = FakeEventSource.last();
    // 连上时的水位线 = 50（本轮开跑前该 topic 已经走到 50）
    first.send({ type: 'connected', topic: TOPIC, since: 0, tailSeq: 50 });
    first.send({ type: 'replay-complete', since: 50 });
    // 上一轮的历史（≤50）⇒ 丢
    first.send({ type: 'text', seq: 49, payload: { text: '上一轮' } });
    // 本轮的帧（>50）⇒ 收
    first.send({ type: 'text', seq: 51, payload: { text: '本轮 A' } });

    // 断线（浏览器即将自动重连）⇒ App 自接管：用当前游标 51 重开
    first.readyState = FakeEventSource.CONNECTING;
    first.onerror?.();
    await flush();
    const second = FakeEventSource.last();
    expect(second).not.toBe(first);

    // 服务端补发缺口：51 之后新增 52/53（水位线仍然是 50 ⇒ 全都要收）
    second.send({ type: 'connected', topic: TOPIC, since: 51, tailSeq: 53 });
    second.send({ type: 'text', seq: 52, payload: { text: '本轮 B' } });
    second.send({ type: 'text', seq: 53, payload: { text: '本轮 C' } });
    second.send({ type: 'replay-complete', since: 53 });

    expect(seen.map((e) => e.seq)).toEqual([51, 52, 53]);
    unsub();
  });

  test('④ ⭐ 同一个 seq 重复到达 ⇒ **只投一次**（幂等去重）', async () => {
    const seen: AgentStreamEvent[] = [];
    const unsub = subscribeAgentEvents(TOPIC, (e) => seen.push(e));
    await flush();

    const es = FakeEventSource.last();
    es.send({ type: 'connected', topic: TOPIC, since: 0, tailSeq: 0 });
    es.send({ type: 'text', seq: 7, payload: { text: 'A' } });
    es.send({ type: 'text', seq: 7, payload: { text: 'A' } }); // 重放/实时重叠
    es.send({ type: 'text', seq: 8, payload: { text: 'B' } });

    expect(seen.map((e) => e.seq)).toEqual([7, 8]);
    unsub();
  });

  test('⑤ 已连接的 topic 上新加入的 anchored 订阅者：照样收得到之后的新帧（不会焊死）', async () => {
    const unsubA = subscribeAgentEvents(TOPIC, () => {});
    await flush();
    const es = FakeEventSource.last();
    es.send({ type: 'connected', topic: TOPIC, since: 0, tailSeq: 10 });
    es.send({ type: 'text', seq: 11, payload: { text: 'A' } });

    const seenB: AgentStreamEvent[] = [];
    const unsubB = subscribeAgentEvents(TOPIC, (e) => seenB.push(e), { anchorToNow: true });
    // 同一个连接（不需要新开）
    expect(FakeEventSource.instances.length).toBe(1);

    es.send({ type: 'text', seq: 12, payload: { text: 'B' } });
    expect(seenB.map((e) => e.seq)).toEqual([12]);

    unsubA();
    unsubB();
  });

  test('⑥ 接线守卫：回合订阅（agent-server-turn-sub）必须开 anchorToNow', () => {
    // 只测「文件里真的传了那个选项」——行为侧由 ①~⑤ 覆盖。
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(resolve(here, '..', 'adapters'), 'agent-server-turn-sub.ts'), 'utf-8');
    expect(src).toMatch(/subscribeAgentEvents\s*\(/);
    expect(src).toContain('anchorToNow: true');
  });
});
