/**
 * plan139-boot-hydration.test.ts — v1.0.36 / plan 139
 *
 * 守卫「**启动期的会话全量水合不要跑多遍**」这条不变量。
 *
 * ── 背景（2026-11-21 真机取证，见 plan 139 §1）────────────────────
 *   · 桌面 dev 形态一次启动：sidecar 收到 **2229** 次
 *     `GET /api/sessions/:key/entries`（274 个 CEO 会话 × **6 遍** +
 *     289 个员工/裸会话 × 2 遍）；
 *   · 会话正文在磁盘上共 **390 MB** ⇒ **一次启动 ≈ 2.3 GB**；
 *   ⇒ 这就是「webview 10 小时 ~6 GB」的来源（plan 135 §7 当时写的是
 *     「SSE 流量」⇒ **前提被证伪**，真因见 plan 139）。
 *
 * ── 多跑几遍的两个机制（都已被本 plan 修掉）────────────────────────
 *   ① `restoreCeoChatFromDisk` 的 once-guard **在 `await` 之后**才置位
 *      ⇒ 并发派发全部穿过 ⇒ Boss 页反复挂载 ⇒ 多遍；
 *   ② `loadSessions` 在 `bootReady` 翻真时派发 ⇒ 闸门抖动 ⇒ 并发两遍。
 *
 * ── 判据分三层（⭐ 为什么不是「在 store 层数调用次数」）────────────
 *   L1 **纯机制**：`services/async/inFlightOnce.ts` 的行为（纯单测，
 *      无 mock ⇒ 不会被「动态 import 拿到真模块」污染）⇒
 *      见 `services/async/__tests__/inFlightOnce.test.ts`；
 *   L2 **接线**（本文件，源码级）：两个调用点是否在**第一个 `await` 之前**
 *      拿执行权、结束后是否释放 ⇒ 变异必红；
 *   L3 **端到端**（真机）：桌面 dev 形态一次启动的
 *      `GET /api/sessions/:key/entries` 次数（见 plan 139 §4）。
 *
 * ──⭐⭐ 写这条守卫时连踩三轮「量具失明」的坑（证据都留在注释里）──
 *   ① `vi.resetModules()` ⇒ 被测模块里的 `await import(...)` 拿到**真实
 *      模块** ⇒ mock 失效；
 *   ② `vi.hoisted` 的普通对象在模块图重置后被**重新求值** ⇒ 测试侧与工厂侧
 *      拿到**不同的对象** ⇒ 计数恒为 0；
 *   ③ 把计数挂在 mock 的 `hydrateSession` 上 ⇒ `vi.mock` 对**动态 import**
 *      **只在部分调用点生效** ⇒ 只数到一半（第二遍调的是真模块）。
 *   ⇒ 结论：**别在 store 层数调用次数** ⇒ 判据下沉到纯原语 + 接线守卫。
 */
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** 读一份源码。 */
function readSrc(rel: string): string {
  return readFileSync(join(SRC_ROOT, rel), 'utf-8');
}

/** 取某个导出函数（含它的函数体）的源码片段。 */
function sliceFn(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, `源码里找不到 ${marker}`).toBeGreaterThan(-1);
  return src.slice(at);
}

// ── L2：接线守卫（源码级）───────────────────────────────────────────

describe('G1/G2/G3/G4 启动水合的去重接线（plan 139 W1）', () => {
  test('G1 ⭐ CEO 磁盘恢复：**第一个 await 之前**就拿到执行权', () => {
    const src = readSrc('store/slices/ceoChat.slice.ts');
    const body = sliceFn(src, 'export const restoreCeoChatFromDisk');
    const acquireAt = body.indexOf('_restoreOnce.tryAcquire()');
    const firstAwait = body.indexOf('await ');
    expect(acquireAt).toBeGreaterThan(-1);
    expect(firstAwait).toBeGreaterThan(-1);
    expect(acquireAt).toBeLessThan(firstAwait);
  });

  test('G2 ⭐ 全量会话加载：**第一个 await 之前**就拿到执行权', () => {
    const src = readSrc('store/sessionSlice.ts');
    const body = sliceFn(src, 'export const loadSessions');
    const acquireAt = body.indexOf('_loadSessionsOnce.tryAcquire()');
    const firstAwait = body.indexOf('await ');
    expect(acquireAt).toBeGreaterThan(-1);
    expect(firstAwait).toBeGreaterThan(-1);
    expect(acquireAt).toBeLessThan(firstAwait);
  });

  test('G3 ⭐ 结束（或失败）都要**释放**执行权 ⇒ 串行刷新不被误伤', () => {
    const sessionSrc = readSrc('store/sessionSlice.ts');
    const sessionBody = sliceFn(sessionSrc, 'export const loadSessions');
    expect(sessionBody).toContain('finally');
    expect(sessionBody).toContain('_loadSessionsOnce.release()');

    const ceoSrc = readSrc('store/slices/ceoChat.slice.ts');
    const ceoBody = sliceFn(ceoSrc, 'export const restoreCeoChatFromDisk');
    // 失败路径必须释放 ⇒ 否则「sidecar 还没起来」就永远恢复不了。
    const catchAt = ceoBody.indexOf('catch (err)');
    expect(catchAt).toBeGreaterThan(-1);
    expect(ceoBody.slice(catchAt, catchAt + 400)).toContain('_restoreOnce.release()');
  });

  test('G4 ⭐ 单一机制：两个调用点共用**同一个**原语实现（没有第二份「在飞」标志位）', () => {
    const sessionSrc = readSrc('store/sessionSlice.ts');
    const ceoSrc = readSrc('store/slices/ceoChat.slice.ts');
    expect(sessionSrc).toContain("from '../services/async/inFlightOnce'");
    expect(ceoSrc).toContain("from '../../services/async/inFlightOnce'");
    // ⭐ 两个调用点都必须**由原语创建**闸（不许自己手写一个同形状的对象）。
    expect(sessionSrc).toContain('const _loadSessionsOnce = createInFlightOnce();');
    expect(ceoSrc).toContain('const _restoreOnce = createInFlightOnce();');
    // 全仓只有一处 `createInFlightOnce` 的**实现**（模块本身）。
    const implSrc = readSrc('services/async/inFlightOnce.ts');
    expect(implSrc.match(/export function createInFlightOnce/g) ?? []).toHaveLength(1);
    // ⇒ 不得再有「自己手写的在飞标志位」。
    expect(sessionSrc).not.toMatch(/let _loadSessionsRunning/);
    expect(ceoSrc).not.toMatch(/let _restoreStarted/);
  });
});

// ── G6：SSE 自动重连必须用**当前**游标（plan 137 的洞）──────────────────

vi.mock('../../../services/http/gatewayService', () => ({
  getGatewayUrl: () => 'http://127.0.0.1:5291',
  // ⚠️ 用 `globalThis` 当可变把手，而不是模块级变量 / `vi.hoisted`：
  //   ① `vi.mock` 工厂会被**提升**到文件顶部 ⇒ 直接读模块级 const 会 TDZ；
  //   ② `vi.hoisted` 的对象在模块图重置后会被**重新求值** ⇒ 测试侧与工厂侧
  //      拿到**不同的对象**（前面已经因此踩过一次「计数恒 0」的坑）。
  //   `globalThis` 两者都不是 ⇒ 是这里唯一稳的把手。
  getGatewayToken: async () => {
    const holder = (globalThis as { __gwFailNext?: number }).__gwFailNext ?? 0;
    if (holder > 0) {
      (globalThis as { __gwFailNext?: number }).__gwFailNext = holder - 1;
      throw new Error('token boom');
    }
    return 'test-token';
  },
}));

import {
  _resetAgentEventsForTests,
  subscribeAgentEvents,
} from '../../../services/agent-events';

/** 冲干净微任务队列（`getGatewayToken` 是 async，开连接会跨几个微任务）。 */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

/** 可控的 `EventSource` 假实现（记录每次构造 + 每次派发）。 */
class FakeEventSource {
  // ⚠️⚠️ **必须**把 `CONNECTING / OPEN / CLOSED` 这三个静态常量补齐！
  //   生产代码里写的是 `EventSource.CLOSED`（运行时读**全局** EventSource）
  //   ⇒ 假实现缺这个常量 ⇒ `es.readyState === EventSource.CLOSED`
  //   恒为 `2 === undefined` = false ⇒ **「连接已关闭」那条分支永远进不去**
  //   ⇒ 守卫会对着一条走不到的分支写测试 ⇒ **量具失明**（本次真的踩到了：
  //   删掉「过期连接守卫」后 G8 依然全绿）。
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  static instances: FakeEventSource[] = [];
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

  sendMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

describe('G6 SSE 自动重连用当前游标（plan 139 W3）', () => {
  let originalEventSource: typeof EventSource | undefined;

  beforeEach(() => {
    FakeEventSource.instances = [];
    originalEventSource = (globalThis as { EventSource?: typeof EventSource }).EventSource;
    (globalThis as { EventSource?: unknown }).EventSource =
      FakeEventSource as unknown as typeof EventSource;
    (globalThis as { __gwFailNext?: number }).__gwFailNext = 0;
    _resetAgentEventsForTests();
  });

  afterEach(() => {
    (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
    _resetAgentEventsForTests();
  });

  test('⭐ 自动重连（浏览器复用旧 URL）⇒ App 自接管并用当前 since 重开', async () => {
    const unsub = subscribeAgentEvents('clawdao:ceo:plan139-topic', () => {});
    await flush();

    expect(FakeEventSource.instances.length).toBe(1);
    const first = FakeEventSource.instances[0];
    expect(first.url).toContain('since=0');

    // 收到一帧 ⇒ 游标前进到 42。
    first.sendMessage({ type: 'other', seq: 42 });

    // 模拟「浏览器即将自动重连」（readyState = CONNECTING）。
    first.readyState = 0;
    first.onerror?.();

    await flush();

    // ⇒ App 自己重开了一条，且 URL 上的 since 是**当前游标**（不是 0）。
    expect(FakeEventSource.instances.length).toBe(2);
    expect(FakeEventSource.instances[1].url).toContain('since=42');
    expect(first.closed).toBe(true);

    unsub();
    _resetAgentEventsForTests();
  });

  // ── G7/G8/G9：同一条 topic 不得开出两条 TCP 连接 ────────────────────
  //
  // ⭐ 这三条守的是**同一个**不变量：**「连接预算数的是名额，池里躺的是套接字」**
  //   ⇒ 任何「一条 topic 实际开了 ≥2 条套接字」的路子都必须被堵死。
  //   ⇒ 这正是用户报的原始故障「6 条 topic 就占满 webview 连接池」的一个真实来源。

  test('G7 ⭐ 同一条 topic 并发订阅 ⇒ 只开**一条**连接（不是两条）', async () => {
    // 两个组件在**同一个 tick** 内订阅同一条 topic。
    // ⚠️ `openEventSource` 里有一个 `await`（取 token）⇒ 在这个窗口里
    //   `entry.es` 仍是 null ⇒ 两次调用都会认为「需要开连接」。
    const unsubA = subscribeAgentEvents('clawdao:ceo:plan139-dup', () => {});
    const unsubB = subscribeAgentEvents('clawdao:ceo:plan139-dup', () => {});
    await flush();

    expect(FakeEventSource.instances.length).toBe(1);

    unsubA();
    unsubB();
  });

  test('G8 ⭐ 自接管重连后，旧连接的迟到 error 不得再开第三条', async () => {
    const statuses: string[] = [];
    const unsub = subscribeAgentEvents('clawdao:ceo:plan139-stale', () => {}, {
      onStatus: (s) => statuses.push(s),
    });
    await flush();

    const first = FakeEventSource.instances[0];
    first.sendMessage({ type: 'other', seq: 42 });
    first.readyState = 0;
    first.onerror?.(); // ⇒ 自接管：关旧 + 开新
    await flush();
    expect(FakeEventSource.instances.length).toBe(2);

    // 旧连接的 error **再来一次**（真实浏览器里排队中的事件就是这样）。
    first.onerror?.();
    await flush();

    // ⇒ 不得再开第三条（否则同一条 topic 两条活连接 ⇒ 突破预算）。
    expect(FakeEventSource.instances.length).toBe(2);
    // ⇒ 也不得把新连接误判成「已关闭」。
    expect(statuses).not.toContain('closed');

    unsub();
  });

  test('G9 ⭐ 开连接失败**不能把条目焊死**（in-flight 标志必须释放）', async () => {
    (globalThis as { __gwFailNext?: number }).__gwFailNext = 1;

    const unsubA = subscribeAgentEvents('clawdao:ceo:plan139-fail', () => {});
    await flush();
    // 第一次：取 token 抛错 ⇒ 没开出连接。
    expect(FakeEventSource.instances.length).toBe(0);

    // 再订阅一次 ⇒ 必须能开成。
    // （若「开连接中」标志被焊死 ⇒ 这里会是 0 ⇒ 条目永远好不了。）
    const unsubB = subscribeAgentEvents('clawdao:ceo:plan139-fail', () => {});
    await flush();
    expect(FakeEventSource.instances.length).toBe(1);

    unsubA();
    unsubB();
  });

  test('G10 ⭐ 当前连接真被关掉时**仍要重开**（过期连接守卫不能误伤正常重连）', async () => {
    const unsub = subscribeAgentEvents('clawdao:ceo:plan139-closed', () => {});
    await flush();
    expect(FakeEventSource.instances.length).toBe(1);

    // 当前连接（`entry.es === es`）真的进入 CLOSED ⇒ 走「关闭」分支。
    const first = FakeEventSource.instances[0];
    first.readyState = FakeEventSource.CLOSED;
    first.onerror?.();
    await flush();

    // ⇒ 有人订阅 ⇒ 必须重开一条（守卫不能把正常重连也拦掉）。
    expect(FakeEventSource.instances.length).toBe(2);

    unsub();
  });

  test('G11 ⭐ 退订后**立刻**重订阅（同 tick）⇒ 必须能开出新连接', async () => {
    const unsubA = subscribeAgentEvents('clawdao:ceo:plan139-resub', () => {});
    await flush();
    expect(FakeEventSource.instances.length).toBe(1);

    // ⚠️ 退订与重订阅在**同一个 tick**里 ⇒ 「开连接中」标志必须已经是 false
    //   （否则这条 topic 再也开不出连接 ⇒ 表现为「切回旧会话就没反应」）。
    unsubA();
    const unsubB = subscribeAgentEvents('clawdao:ceo:plan139-resub', () => {});
    await flush();
    expect(FakeEventSource.instances.length).toBe(2);

    unsubB();
  });
});
