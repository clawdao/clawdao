/**
 * `fix-43-async-dispatch-and-settlement.test.ts` —— **fix-43 的守卫**。
 *
 * ⭐⭐⭐ 本轮修的是**三件事**（同一批改动、同一份守卫）：
 *
 * | # | 问题 | 守卫 |
 * |---|---|---|
 * | ① | **派工同步阻塞**（CEO 回合被员工回合占死 20 分钟） | G5~G9 |
 * | ② | **服务端挂起的请求永不结算** | G1~G4 |
 * | ③ | **bus_events 全局预算挤掉当前会话** | G10~G13 |
 *
 * ## ⭐ 取证（真机，只读）
 *
 * **② 的铁证**（`~/.clawdao/logs/agent-server.log`，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:00:59  [gateway] POST …/prompt            ← 回合 1
 * 10:13:31  [gateway] POST …/prompt            ← 回合 2（排队进来）
 * 10:16:09  [gateway] promptEmployee returned  ← ⭐ 只有 1 次！
 * ```
 *
 * ⇒ **POST 2 次、returned 1 次** ⇒ 第二个请求**至今仍 pending**。
 *
 * **③ 的铁证**（`~/.clawdao/agent-server.db`）：
 *
 * ```
 * Lisa 主题（员工）      30000 行   ← 20 分钟 15324 条事件
 * ca1afc72 主题          23040 行
 * ceo-1793227794831-1     6960 行
 * 当前 CEO 会话主题          0 行   ← ⭐ 被整段挤没了
 * ```
 *
 * @module server/__tests__/fix-43-async-dispatch-and-settlement
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { stripComments } from './helpers/strip-comments';

import {
  registerSettlement,
  settleSession,
  pendingSettlementCount,
  raceWithSettlement,
  __resetSettlements,
  type Settlement,
} from '../prompt-settlement';
import {
  createTokenUsageThrottle,
  decideTokenUsagePublish,
  type TokenUsageSnapshot,
} from '../token-usage-throttle';
import {
  startAsyncDispatch,
  renderDispatchReportText,
  DISPATCH_STARTED_EVENT_TYPE,
  DISPATCH_COMPLETED_EVENT_TYPE,
  type DispatchReport,
} from '../extensions/dispatch-async';
import {
  recordDispatch,
  recordDispatchPending,
  recordDispatchSettled,
  resetTurnMetrics,
  getTurnMetrics,
  verdictA7,
  verdictA7DeferReason,
  __resetAllTurnMetrics,
} from '../extensions/dispatch-metrics';
import {
  _resetAgentDbForTests,
  getAgentDb,
} from '../db';
import {
  appendBusEvent,
  pruneBusLogBudget,
  readBusEventsSince,
} from '../bus-event-log';

/* ═══════════════════════════════════════════════════════════════ ② 结算 */

describe('fix-43 ② —— 回合结算（请求必须结算）', () => {
  afterEach(() => {
    __resetSettlements();
  });

  test('⭐⭐⭐ G1 —— 被中止时，等待中的请求**立刻**返回（不等那个永不 resolve 的 promise）', async () => {
    // ⭐ 模拟真机：回合排进 SDK 队列后再也没被叫醒 ⇒ 这个 promise 永不 resolve。
    const never = new Promise<string>(() => {});
    let settled: Settlement | undefined;
    const raced = raceWithSettlement('sess-1', never);
    // 让 race 先注册好结算器。
    await Promise.resolve();
    expect(pendingSettlementCount('sess-1')).toBe(1);

    settleSession('sess-1', 'aborted', '回合已被中止');
    const result = await raced;
    expect(result.outcome).toBe('settled');
    if (result.outcome === 'settled') settled = result.settlement;
    expect(settled?.kind).toBe('aborted');
    expect(settled?.message).toContain('中止');
  });

  test('⭐⭐ G2 —— 结算只触发**一次**（重复结算不会二次回调）', async () => {
    let calls = 0;
    const unregister = registerSettlement('sess-2', () => {
      calls += 1;
    });
    expect(settleSession('sess-2', 'aborted', 'x')).toBe(1);
    expect(settleSession('sess-2', 'aborted', 'x')).toBe(0);
    expect(calls).toBe(1);
    unregister();
  });

  test('⭐⭐ G3 —— 回合正常跑完 ⇒ 走 completed 分支（结算器注销，不留残留）', async () => {
    const raced = raceWithSettlement('sess-3', Promise.resolve('done'));
    const result = await raced;
    expect(result.outcome).toBe('completed');
    if (result.outcome === 'completed') expect(result.value).toBe('done');
    // ⭐ 结算器必须**注销干净** ⇒ 否则会话会一直挂着幽灵结算器。
    expect(pendingSettlementCount('sess-3')).toBe(0);
  });

  test('⭐⭐ G4 —— 客户端断连也是一种结算（client-disconnected）', async () => {
    const never = new Promise<string>(() => {});
    const raced = raceWithSettlement('sess-4', never);
    await Promise.resolve();
    settleSession('sess-4', 'client-disconnected', '客户端已断开连接（回合提前结束）');
    const result = await raced;
    expect(result.outcome).toBe('settled');
    if (result.outcome === 'settled') {
      expect(result.settlement.kind).toBe('client-disconnected');
    }
  });

  test('⭐⭐⭐ G4b —— **接线断言**：用户点停止 ⇒ `cancelActivePrompt` 触发结算', async () => {
    // ⭐⭐⭐ 这条钉的是**接线**，不是纯函数：
    //   前端点「停止」⇒ POST /api/cancel ⇒ `cancelActivePrompt(sessionKey)`
    //   ⇒ **必须**顺带把该会话上所有在途请求结算掉。
    //
    // ⚠️ 真机现场（2026-10-29 10:16:09）：用户点了停止，
    //   回合 1 的请求返回了（500），**回合 2 的请求至今仍 pending**
    //   ⇒ 根因就是「取消路径只 abort、不结算」。
    const { cancelActivePrompt } = await import('../pi-runtime');
    let fired = 0;
    registerSettlement('sess-cancel', () => {
      fired += 1;
    });
    await cancelActivePrompt('sess-cancel');
    expect(fired).toBe(1);
  });

  test('⭐⭐⭐ G4c —— **接线断言**：`promptEmployee` 的外壳真的用了结算护栏', () => {
    // ⭐ 这条是**源码级**守卫（fix-39 M5 的教训：读源码必须**先剥注释**）。
    //
    // ⚠️ 为什么需要它：G1~G4 全是**纯函数级**的 ⇒ 它们证明
    //   「结算机制本身能用」，但**证明不了**「`promptEmployee` 真的被它包住了」
    //   ⇒ 只测纯函数就宣称守卫有效 = fix-42 M8 的同一个坑。
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf-8'),
    );
    const start = src.indexOf('export async function promptEmployee(');
    expect(start, '找不到导出的 promptEmployee —— 守卫前提不成立').toBeGreaterThan(-1);
    const open = src.indexOf('{', start);
    let depth = 0;
    let body = '';
    for (let i = open; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          body = src.slice(open, i + 1);
          break;
        }
      }
    }
    // ⭐ 外壳必须把整个内层实现放进 raceWithSettlement。
    expect(body).toContain('raceWithSettlement(');
    // ⭐ 被结算时必须**如实返回**（带 aborted 标记），不许吞掉。
    expect(body).toContain('aborted: true');
  });
});

/* ═══════════════════════════════════════════════════════════ ① 异步派工 */

describe('fix-43 ① —— 异步派工 + 回报通道', () => {
  beforeEach(() => {
    __resetAllTurnMetrics();
  });
  afterEach(() => {
    __resetAllTurnMetrics();
  });

  test('⭐⭐⭐ G5 —— 派工**立刻返回**（员工回合永不结束也不影响调用方）', async () => {
    let published: Array<{ topic: string; event: Record<string, unknown> }> = [];
    const handle = startAsyncDispatch({
      sessionKey: 'ceo-sess',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      request: { prompt: '干活' },
      deps: {
        // ⭐ 永不 resolve ⇒ 派工若还在等它 ⇒ 测试必然超时。
        promptEmployee: () => new Promise(() => {}),
        publish: (topic, event) => published.push({ topic, event }),
      },
    });
    expect(handle.dispatchId.length).toBeGreaterThan(0);
    expect(handle.employeeId).toBe('lisa');
    // ⭐ fix-52：立刻返回的同时会发一条 `dispatch.started`（任务 Tab 用）。
    //   它发生在**返回前**（同步 publish），但仍然**没有**等员工回合。
    expect(published).toHaveLength(1);
    expect(published[0]!.event.type).toBe(DISPATCH_STARTED_EVENT_TYPE);
  });

  test('⭐⭐⭐ G6 —— 回报走 bus 事件 `dispatch.completed`（含正文）', async () => {
    const published: Array<{ topic: string; event: Record<string, unknown> }> = [];
    let persisted: string | null = null;
    const done = new Promise<void>((resolve) => {
      startAsyncDispatch({
        sessionKey: 'ceo-sess',
        employeeId: 'lisa',
        employeeName: 'Lisa',
        request: { prompt: '干活' },
        deps: {
          promptEmployee: async () => ({ success: true, reply: 'Lisa 说：已完成' }),
          publish: (topic, event) => published.push({ topic, event }),
          persist: (_key, _report, text) => {
            persisted = text;
          },
          onSettled: () => resolve(),
        },
      });
    });
    await done;

    // ⭐ fix-52：一次派工现在发两条 —— started（立刻）+ completed（回报）。
    expect(published).toHaveLength(2);
    expect(published[0]!.event.type).toBe(DISPATCH_STARTED_EVENT_TYPE);
    const completed = published.find((p) => p.event.type === DISPATCH_COMPLETED_EVENT_TYPE);
    expect(completed, '缺 dispatch.completed').toBeDefined();
    expect(completed!.topic).toBe('ceo-sess');
    expect(completed!.event.ok).toBe(true);
    expect(String(completed!.event.text)).toContain('Lisa 说：已完成');
    // ⭐ 落库通道也被调用（重载后回报仍在）。
    expect(persisted ?? '').toContain('Lisa 说：已完成');
  });

  test('⭐⭐ G7 —— 失败也要**如实回报**（不许静默）', async () => {
    const published: Array<Record<string, unknown>> = [];
    const done = new Promise<void>((resolve) => {
      startAsyncDispatch({
        sessionKey: 'ceo-sess',
        employeeId: 'lisa',
        employeeName: 'Lisa',
        request: { prompt: '干活' },
        deps: {
          promptEmployee: async () => ({ success: false, reply: '', error: '员工回合失败' }),
          publish: (_t, event) => published.push(event),
          onSettled: () => resolve(),
        },
      });
    });
    await done;
    const completed = published.find((e) => e.type === DISPATCH_COMPLETED_EVENT_TYPE);
    expect(completed, '缺 dispatch.completed').toBeDefined();
    expect(completed!.ok).toBe(false);
    expect(String(completed!.text)).toContain('失败');
    expect(String(completed!.text)).toContain('员工回合失败');
  });

  test('⭐⭐⭐ G8 —— A7 口径同步：在途派工 ⇒ **暂缓**；回报到达 ⇒ 重判', async () => {
    // 先记一次派工（与真实链路一致：派工已发生 + 在途）。
    recordDispatch('ceo-sess', 'lisa', 'employee:lisa');
    recordDispatchPending('ceo-sess');

    const during = getTurnMetrics('ceo-sess');
    expect(during.dispatches).toBe(1);
    expect(during.pendingDispatches).toBe(1);
    // ⭐ 在途 ⇒ A7 **暂缓**（不是 FAIL）—— 否则异步派工永远假 FAIL。
    expect(verdictA7DeferReason(during)).toContain('回报未到');

    // 回报到达（员工回话非空 = 一次交付）。
    recordDispatchSettled('ceo-sess', { hadReply: true });
    const after = getTurnMetrics('ceo-sess');
    expect(after.pendingDispatches).toBe(0);
    expect(after.delegateAnswers).toBe(1);
    // ⭐ 没有在途了 ⇒ 不再暂缓 ⇒ 可以正常判定。
    expect(verdictA7DeferReason(after)).toBeNull();
    const verdict = verdictA7(after);
    expect(verdict.pass).toBe(true);
    expect(verdict.reason).toContain('交付物唯一来自员工');
  });

  test('⭐⭐⭐ G9 —— 有在途派工时，`resetTurnMetrics` **不清空**度量桶', () => {
    recordDispatch('ceo-sess', 'lisa', 'employee:lisa');
    recordDispatchPending('ceo-sess');
    // 新回合开始 ⇒ 会调 resetTurnMetrics。
    resetTurnMetrics('ceo-sess');
    // ⭐ 桶必须还在 ⇒ 否则回报到达时员工产出会落到一个空桶里 ⇒ A7 永远看不到交付物。
    const m = getTurnMetrics('ceo-sess');
    expect(m.dispatches).toBe(1);
    expect(m.pendingDispatches).toBe(1);
  });

  test('⭐⭐ G9b —— 没有在途派工时，`resetTurnMetrics` 照旧清零', () => {
    recordDispatch('ceo-sess', 'lisa', 'employee:lisa');
    expect(getTurnMetrics('ceo-sess').dispatches).toBe(1);
    resetTurnMetrics('ceo-sess');
    expect(getTurnMetrics('ceo-sess').dispatches).toBe(0);
  });

  test('⭐ G9c —— 回报正文的渲染（唯一真相源：实时事件与落库文本共用）', () => {
    const base: DispatchReport = {
      dispatchId: 'd1',
      sessionKey: 's',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      ok: true,
      reply: '干完了',
      durationMs: 10,
      at: '2026-10-29T00:00:00.000Z',
    };
    expect(renderDispatchReportText(base)).toContain('Lisa');
    expect(renderDispatchReportText(base)).toContain('干完了');
    expect(renderDispatchReportText({ ...base, ok: false, error: '炸了' })).toContain('失败');
    expect(renderDispatchReportText({ ...base, reply: '' })).toContain('没有回话');
  });
});

/* ═════════════════════════════════════ ③ bus_events 公平回收 + 降噪 */

describe('fix-43 ③ —— bus_events 按 topic 公平回收 + token_usage 降噪', () => {
  let tmpConfigHome: string;
  let savedConfigHome: string | undefined;

  beforeEach(() => {
    tmpConfigHome = mkdtempSync(join(tmpdir(), 'clawdao-fix43-bus-'));
    savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
    process.env.CLAWDAO_CONFIG_HOME = tmpConfigHome;
    _resetAgentDbForTests();
  });

  afterEach(() => {
    _resetAgentDbForTests();
    if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
    else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
    rmSync(tmpConfigHome, { recursive: true, force: true });
  });

  test('⭐⭐⭐ G10 —— 高频 topic **不能**把另一个 topic 挤成 0 行', () => {
    // 模拟真机：Lisa 主题 30000 行、当前 CEO 主题 2000 行，
    // 而全局行预算只够装下「高频主题的一部分」。
    for (let i = 1; i <= 400; i++) {
      appendBusEvent('hot:topic', i, { type: 'x', n: i } as never);
    }
    for (let i = 1001; i <= 1200; i++) {
      appendBusEvent('cold:topic', i, { type: 'y', n: i } as never);
    }
    // 预算只够 300 行 ⇒ 旧实现会按全局 seq 截止 ⇒ cold:topic 被**整段删光**。
    pruneBusLogBudget({ maxRows: 300, maxBytes: 0 });

    const cold = readBusEventsSince('cold:topic', 0, 10_000);
    const hot = readBusEventsSince('hot:topic', 0, 10_000);
    // ⭐ 核心断言：**冷 topic 必须还有行**（旧实现这里是 0）。
    expect(cold.items.length).toBeGreaterThan(0);
    // ⭐ 而且它保住的应该是**较新**的行（老行先被削）。
    expect(cold.items[cold.items.length - 1]!.seq).toBe(1200);
    // ⭐ 总量必须在预算内。
    const total = getAgentDb()
      .prepare('SELECT COUNT(*) AS c FROM bus_events')
      .get() as { c: number };
    expect(total.c).toBeLessThanOrEqual(300);
    expect(hot.items.length).toBeGreaterThan(0);
  });

  test('⭐⭐ G11 —— 每个 topic 至少留 1 行（不许被归零）', () => {
    for (let i = 1; i <= 50; i++) appendBusEvent('a:t', i, { type: 'x' } as never);
    for (let i = 1; i <= 50; i++) appendBusEvent('b:t', i, { type: 'x' } as never);
    pruneBusLogBudget({ maxRows: 1, maxBytes: 0 });
    const a = readBusEventsSince('a:t', 0, 100);
    const b = readBusEventsSince('b:t', 0, 100);
    expect(a.items.length).toBeGreaterThanOrEqual(1);
    expect(b.items.length).toBeGreaterThanOrEqual(1);
  });

  test('⭐⭐ G12 —— 字节预算也必须**真的**被强制（不许削过头）', () => {
    const blob = 'z'.repeat(1000);
    for (let i = 1; i <= 40; i++) {
      appendBusEvent('bytes', i, { type: 'x', blob } as never);
    }
    pruneBusLogBudget({ maxRows: 0, maxBytes: 8000 });
    const bytes = getAgentDb()
      .prepare('SELECT COALESCE(SUM(LENGTH(CAST(event_json AS BLOB))),0) AS b FROM bus_events')
      .get() as { b: number };
    expect(bytes.b).toBeLessThanOrEqual(8000);
  });

  test('⭐⭐⭐ G13 —— token_usage 节流：窗口内只发**最后一条**（不丢信息）', () => {
    const sent: TokenUsageSnapshot[] = [];
    let now = 1_000;
    const throttle = createTokenUsageThrottle({
      intervalMs: 1000,
      now: () => now,
      send: (_key, snapshot) => sent.push(snapshot),
    });
    // 第一条 ⇒ 立刻发。
    throttle.publish('sess', { input: 1, output: 1, total: 2 });
    expect(sent.length).toBe(1);
    // 窗口内的后续 ⇒ **不**立刻发（但会被记住）。
    now = 1_200;
    throttle.publish('sess', { input: 2, output: 2, total: 4 });
    throttle.publish('sess', { input: 3, output: 3, total: 6 });
    expect(sent.length).toBe(1);
    // ⭐ 纯函数判据：窗口内 + 已有 pending ⇒ 'no-op'（只覆盖 pending）。
    expect(
      decideTokenUsagePublish({
        entry: { lastSentAt: 1_000, pending: { input: 3, output: 3, total: 6 } },
        now: 1_300,
        intervalMs: 1000,
      }),
    ).toBe('no-op');
    // 窗口过去 ⇒ 立刻发。
    now = 2_100;
    throttle.publish('sess', { input: 4, output: 4, total: 8 });
    expect(sent.length).toBe(2);
    expect(sent[1]!.total).toBe(8);
    throttle.reset();
  });
});
