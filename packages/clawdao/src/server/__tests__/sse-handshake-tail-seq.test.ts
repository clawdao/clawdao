/**
 * sse-handshake-tail-seq.test.ts —— v1.0.39 回归守卫（sidecar 侧）：
 * SSE 的 `connected` 握手必须带回本 topic 的**水位线** `tailSeq`。
 *
 * ## 为什么必须有它（与 web 端 `agent-events-turn-anchor.test.ts` 配对）
 *
 * 客户端在「页面刚起来、游标未知（`lastSeq = -1`）」时只能请求
 * `?since=0` ⇒ 服务端会把整个 topic 的历史**全量重放**。
 * 重放的帧里就含着**上一轮**的流式 `text` delta ——
 * 客户端如果没法区分「历史重放」与「订阅之后新增」，那些 delta 就会被
 * 新回合的占位气泡吃进去 ⇒ 用户看到「发送指令时把上面的输出又打了一遍」。
 *
 * ⇒ 判据只有一个：`connected` 帧里带着 `tailSeq`（= 连上那一刻本 topic
 *   已经发布到哪），客户端拿它当水位线。
 *
 * ⚠️ 这里**真的**把路由跑起来读 SSE 帧（不是源码级断言）：
 *   量具必须是「服务端实际发出的第一帧」，而不是「源码里写了 tailSeq」。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Hono } from 'hono';
import { _resetAgentDbForTests } from '../db';
import { _resetBusForTests, busLatestSeq, busPublish } from '../ws-bus';
import { registerSseRoutes } from '../routes/sse';

let tmpConfigHome: string;
let savedConfigHome: string | undefined;
let savedToken: string | undefined;

beforeEach(() => {
  tmpConfigHome = mkdtempSync(join(tmpdir(), 'clawdao-sse-tail-'));
  savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
  savedToken = process.env.PI_GATEWAY_TOKEN;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfigHome;
  process.env.PI_GATEWAY_TOKEN = 'test-token';
  _resetBusForTests();
  _resetAgentDbForTests();
});

afterEach(() => {
  _resetBusForTests();
  _resetAgentDbForTests();
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  if (savedToken === undefined) delete process.env.PI_GATEWAY_TOKEN;
  else process.env.PI_GATEWAY_TOKEN = savedToken;
  if (tmpConfigHome) rmSync(tmpConfigHome, { recursive: true, force: true });
});

/** 从 SSE 响应体里读出前 n 个 `data:` 帧（读够就 abort 清理心跳）。 */
async function readFrames(
  res: Response,
  ac: AbortController,
  want: number,
): Promise<Array<Record<string, unknown>>> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Array<Record<string, unknown>> = [];
  let buf = '';
  try {
    while (frames.length < want) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx = buf.indexOf('\n\n');
      while (idx >= 0) {
        const raw = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 2);
        if (raw.startsWith('data: ')) {
          frames.push(JSON.parse(raw.slice('data: '.length)) as Record<string, unknown>);
        }
        idx = buf.indexOf('\n\n');
      }
    }
  } finally {
    // 让路由里的 abort 监听器收掉心跳定时器 / 总线订阅。
    ac.abort();
    try { await reader.cancel(); } catch { /* already closed */ }
  }
  return frames;
}

function makeApp(): Hono {
  const app = new Hono();
  registerSseRoutes(app);
  return app;
}

describe('/api/sse/:topic 握手 —— tailSeq 水位线（v1.0.39）', () => {
  test('⭐ connected 帧带回本 topic 的 tailSeq；重放帧在其后', async () => {
    const topic = 'clawdao:employee:sse-tail-1';
    busPublish(topic, { type: 'text', payload: { text: '上一轮 A' } } as never);
    busPublish(topic, { type: 'text', payload: { text: '上一轮 B' } } as never);
    busPublish(topic, { type: 'text', payload: { text: '上一轮 C' } } as never);
    expect(busLatestSeq(topic)).toBe(3);

    const app = makeApp();
    const ac = new AbortController();
    const res = await app.request(`/api/sse/${encodeURIComponent(topic)}?since=0&token=test-token`, {
      signal: ac.signal,
    });
    expect(res.status).toBe(200);

    // connected + 3 条重放 + replay-complete
    const frames = await readFrames(res, ac, 5);
    const hello = frames[0]!;
    expect(hello.type).toBe('connected');
    // ⭐ 判据：客户端靠这个数字把「历史重放」与「订阅之后」分开。
    expect(hello.tailSeq).toBe(3);
    expect(frames.slice(1, 4).map((f) => f.seq)).toEqual([1, 2, 3]);
    expect(frames[4]).toMatchObject({ type: 'replay-complete', since: 3 });
  });

  test('⭐ 游标已在尾巴上（since=tail）⇒ 无重放，tailSeq 仍等于当前水位线', async () => {
    const topic = 'clawdao:employee:sse-tail-2';
    busPublish(topic, { type: 'text', payload: { text: 'x' } } as never);
    busPublish(topic, { type: 'text', payload: { text: 'y' } } as never);

    const app = makeApp();
    const ac = new AbortController();
    const res = await app.request(`/api/sse/${encodeURIComponent(topic)}?since=2&token=test-token`, {
      signal: ac.signal,
    });

    // connected + replay-complete（中间没有重放帧）
    const frames = await readFrames(res, ac, 2);
    expect(frames[0]).toMatchObject({ type: 'connected', since: 2, tailSeq: 2 });
    expect(frames[1]).toMatchObject({ type: 'replay-complete', since: 2 });
  });

  test('空 topic ⇒ tailSeq = 0（水位线存在且为数字，不是 undefined）', async () => {
    const app = makeApp();
    const ac = new AbortController();
    const res = await app.request('/api/sse/clawdao%3Aemployee%3Asse-tail-empty?since=0&token=test-token', {
      signal: ac.signal,
    });
    const frames = await readFrames(res, ac, 2);
    expect(frames[0]).toMatchObject({ type: 'connected', tailSeq: 0 });
  });
});
