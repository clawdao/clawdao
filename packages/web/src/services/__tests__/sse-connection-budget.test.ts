/**
 * **SSE 连接预算**守卫 —— plan 137（v1.0.36）。
 *
 * ## ⭐⭐ 这条守卫为什么被**重写**（而不是修补）
 *
 * 旧版（plan 076 R8）断言的是：
 *
 * ```ts
 * expect(callSites).toEqual(['services/adapters/agent-server.ts']);
 * // 注释：只有一处开 SSE ⇒ 每次 prompt 一条 ⇒ 实际并发 1~2 ⇒ 离上限 6 有余量
 * ```
 *
 * ⇒ 它守的是「**调用点数量**」，而故障是「**连接数量**」。
 * 两者之间隔着一个**没被守住的连接泄漏**（适配器成功路径不退订
 * ⇒ 每个发过言的历史会话永久留一条 SSE）。
 * ⇒ 实测（2026-11-20，桌面端已装版）：WebKit 网络进程 **6 / 6 全是 SSE**
 * ⇒ **守卫恒绿、故障照旧**。
 *
 * ⭐ 这是「守卫测的东西 ≠ 出问题的东西」的典型：不是断言写错了，
 *   而是**判据选错了对象** ⇒ 必须换判据，不是加断言。
 *
 * ## 新判据：量「连接数」本身
 *
 * | # | 不变量 | 怎么量的 |
 * |---|---|---|
 * | G1 | 预算常量存在且 **< per-origin 上限（6）** | 源码 |
 * | G2 | **同时打开的 EventSource ≤ 预算** | ⭐ **运行时**（mock `EventSource`） |
 * | G3 | 预算满 ⇒ **排队**（不抢占）⇒ 空出名额后**自动连上** | ⭐ **运行时** |
 * | G4 | 淘汰后重订阅 **不退回 `since=0`**（游标不丢） | ⭐ **运行时** |
 * | G5 | 「一轮订阅何时结束」只有**一个**实现位置，且认 `session.turn_end` | 源码 |
 * | G6 | 守卫**自证**：判据不是空判据 | 运行时（把预算打满 ⇒ 数量被钉住） |
 *
 * ⭐ G2/G3/G4 是**运行时**断言 ⇒ 它们量的是**连接数**，
 *   正是旧守卫缺的（§1.3 的「前提已被实测证伪」）。
 */

import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _resetAgentEventsForTests,
  subscribeAgentEvents,
  MAX_OPEN_SSE_CONNECTIONS,
} from '../agent-events';

// ⚠️ 用 `fileURLToPath(import.meta.url)` 而不是 `import.meta.dir`
//   （后者是 Bun 专有 ⇒ vitest 下是 undefined ⇒ join 直接抛 TypeError）。
const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ⚠️ 必须在被测模块**加载前**替换 ⇒ vitest 会把 `vi.mock` 提升到文件顶部。
vi.mock('../http/gatewayService', () => ({
  getGatewayUrl: () => 'http://127.0.0.1:5291',
  getGatewayToken: async () => 'test-token',
}));

/** 可控的 `EventSource` 假实现（记录每次构造 + 每次派发）。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  readyState: number = 0;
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
    this.readyState = 2; // CLOSED
  }

  sendOpen(): void {
    this.readyState = 1; // OPEN
    this.onopen?.();
  }

  sendMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

/** 当前**仍然打开**的连接数（已 close 的不算）。 */
function openConnectionCount(): number {
  return FakeEventSource.instances.filter((i) => !i.closed).length;
}

/** 让 `await` 链（`getGatewayToken` → `new EventSource`）跑完。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
  await new Promise((r) => setTimeout(r, 0));
}

let originalEventSource: typeof EventSource | undefined;

beforeEach(() => {
  FakeEventSource.instances = [];
  originalEventSource = (globalThis as { EventSource?: typeof EventSource }).EventSource;
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource as unknown as typeof EventSource;
});

afterEach(() => {
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
  _resetAgentEventsForTests();
  vi.restoreAllMocks();
});

describe('⭐⭐ SSE 连接预算（plan 137）', () => {
  test('G1 ⭐ 预算常量存在且 **< per-origin 上限（6）**', () => {
    // ⚠️ 这条是**上限**的锚点：把预算调大到 6 ⇒ 池又会被吃干 ⇒ 必须红。
    expect(MAX_OPEN_SSE_CONNECTIONS).toBeGreaterThan(0);
    expect(MAX_OPEN_SSE_CONNECTIONS).toBeLessThanOrEqual(4);
    // 源码里必须真的有这个常量（防止有人把它改成局部变量绕开导出）。
    const code = readFileSync(join(SRC_ROOT, 'services', 'agent-events.ts'), 'utf-8');
    expect(code).toMatch(/MAX_OPEN_SSE_CONNECTIONS\s*=\s*\d+/);
  });

  test('G2 ⭐⭐ **同时打开的 EventSource ≤ 预算**（运行时 —— 量的是连接数，不是调用点数）', async () => {
    const unsubs: Array<() => void> = [];
    // 订阅远多于预算条数的 topic ⇒ 若没有预算，连接数就会 = topic 数。
    for (let i = 0; i < MAX_OPEN_SSE_CONNECTIONS + 4; i++) {
      unsubs.push(subscribeAgentEvents(`clawdao:employee:e${i}`, () => {}));
    }
    await flush();

    expect(openConnectionCount()).toBe(MAX_OPEN_SSE_CONNECTIONS);
    // ⭐ **构造过**的连接总数也可能 > 预算（被关掉的算历史）⇒
    //   真正的不变量是「**同时打开**的 ≤ 预算」。
    expect(openConnectionCount()).toBeLessThanOrEqual(MAX_OPEN_SSE_CONNECTIONS);

    unsubs.forEach((u) => u());
    await flush();
  });

  test('G3 ⭐⭐ 预算满 ⇒ **排队不抢占**；空出名额后队首**自动连上**', async () => {
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < MAX_OPEN_SSE_CONNECTIONS; i++) {
      unsubs.push(subscribeAgentEvents(`clawdao:employee:q${i}`, () => {}));
    }
    await flush();
    const before = FakeEventSource.instances.length;
    expect(before).toBe(MAX_OPEN_SSE_CONNECTIONS);

    // 第 N+1 个 topic ⇒ 预算满 ⇒ **排队**（不新开连接，也不抢别人的）。
    const queuedUnsub = subscribeAgentEvents('clawdao:employee:queued', () => {});
    await flush();
    expect(FakeEventSource.instances.length).toBe(MAX_OPEN_SSE_CONNECTIONS);
    expect(
      FakeEventSource.instances.some((i) => i.url.includes('queued')),
    ).toBe(false);

    // 空出一个名额 ⇒ 队首**自动连上**（连接数仍然是预算，不超发）。
    unsubs[0]!();
    await flush();
    expect(FakeEventSource.instances.length).toBe(MAX_OPEN_SSE_CONNECTIONS + 1);
    expect(
      FakeEventSource.instances.some((i) => i.url.includes('queued')),
    ).toBe(true);
    expect(openConnectionCount()).toBe(MAX_OPEN_SSE_CONNECTIONS);

    queuedUnsub();
    unsubs.slice(1).forEach((u) => u());
    await flush();
  });

  test('G4 ⭐⭐ **淘汰后重订阅不退回 `since=0`**（游标不丢 ⇒ 不触发全量重放）', async () => {
    // ① 订阅 A ⇒ 收到一帧 seq=42 ⇒ 游标推进。
    const unsubA = subscribeAgentEvents('clawdao:employee:keeper', () => {});
    await flush();
    const esA = FakeEventSource.instances[0]!;
    esA.sendOpen();
    esA.sendMessage({ type: 'text', seq: 42, payload: { text: 'x' } });
    unsubA();
    await flush();

    // ② 造足够多的休眠条目 ⇒ 把 A 挤掉（LRU 淘汰）。
    //    ⚠️ `lastTouchedAt` 是毫秒精度 ⇒ 逐个错开 1ms ⇒ 淘汰顺序确定。
    for (let i = 0; i < 70; i++) {
      const u = subscribeAgentEvents(`clawdao:employee:filler${i}`, () => {});
      await flush();
      u();
      await new Promise((r) => setTimeout(r, 1));
    }

    // ③ 重新订阅 A ⇒ URL 必须带 `since=42`（**不是** `since=0`）。
    const unsubAgain = subscribeAgentEvents('clawdao:employee:keeper', () => {});
    await flush();
    const reopened = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
    expect(reopened.url).toContain('since=42');
    expect(reopened.url).not.toContain('since=0&');

    unsubAgain();
    await flush();
  });

  test('G5 ⭐ 「一轮订阅何时结束」只有**一个**实现位置，且认回合终态', () => {
    const turnSub = readFileSync(
      join(SRC_ROOT, 'services', 'adapters', 'agent-server-turn-sub.ts'),
      'utf-8',
    );
    const adapter = readFileSync(
      join(SRC_ROOT, 'services', 'adapters', 'agent-server.ts'),
      'utf-8',
    );
    // ① 终态事件名必须在这一个模块里（单一机制）。
    expect(turnSub).toContain('session.turn_end');
    // ② 适配器**不再**直接订阅（否则「订阅生命周期」就有两个实现位置）。
    const adapterCode = adapter
      .split('\n')
      .map((line) => {
        const t = line.trimStart();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
        const m = line.match(/^(.*?)\s+\/\/.*$/);
        return m ? m[1] : line;
      })
      .join('\n');
    expect(adapterCode).not.toMatch(/subscribeAgentEvents\s*\(/);
    expect(adapterCode).toMatch(/createTurnSubscription\s*\(/);
  });

  test('G6 ⭐ 守卫**自证**：把预算打满时，连接数被**钉住**在预算上（不是空判据）', async () => {
    // ⭐ 这条的意义：如果哪天有人把预算闸删了，G2 会红 —— 证明 G2 不是恒绿。
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < MAX_OPEN_SSE_CONNECTIONS + 4; i++) {
      unsubs.push(subscribeAgentEvents(`clawdao:employee:probe${i}`, () => {}));
    }
    await flush();
    // 「多订阅 4 条」**没有**多开 4 条连接 ⇒ 预算真的在拦。
    expect(openConnectionCount()).toBe(MAX_OPEN_SSE_CONNECTIONS);
    expect(MAX_OPEN_SSE_CONNECTIONS).toBeLessThan(MAX_OPEN_SSE_CONNECTIONS + 4);
    unsubs.forEach((u) => u());
    await flush();
  });
});
