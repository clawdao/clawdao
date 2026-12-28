/**
 * tokenUsageBridge.test.ts — Plan 048 W4
 */
import { describe, expect, test, beforeEach } from 'vitest';
import {
  handleSessionCompactedEvent,
  subscribeSessionCompactedEvents,
  _setFetcherForTest,
  fetchTokenUsage,
  manualCompactNow,
  fetchSessionContextWindow,
  _resetSessionContextWindowCacheForTest,
} from '../tokenUsageBridge';
import { store } from '../../../store';
import {
  applySessionCompactedEvent,
  selectCompactPhase,
  selectContextWindow,
} from '../../../store/slices/tokenUsage.slice';

describe('tokenUsageBridge.handleSessionCompactedEvent', () => {
  test('1. valid payload → dispatches applySessionCompactedEvent', () => {
    const before = store.getState();
    handleSessionCompactedEvent({
      sessionKey: 'clawdao:test-bridge-1',
      tokensBefore: 1000,
      tokensAfter: 100,
    });
    const after = store.getState();
    expect(after.tokenUsage.bySession['clawdao:test-bridge-1']?.tokens).toBe(100);
    void before;
  });

  test('2. invalid payload → returns false', () => {
    expect(handleSessionCompactedEvent(null)).toBe(false);
    expect(handleSessionCompactedEvent({})).toBe(false);
    expect(handleSessionCompactedEvent({ sessionKey: 'k' })).toBe(false);
  });

  test('3. subscriber receives event', () => {
    let received: unknown = null;
    const unsub = subscribeSessionCompactedEvents((e) => {
      received = e;
    });
    handleSessionCompactedEvent({
      sessionKey: 'clawdao:test-bridge-2',
      tokensBefore: 200,
      tokensAfter: 50,
    });
    expect((received as { tokensBefore: number }).tokensBefore).toBe(200);
    unsub();
  });
});

describe('tokenUsageBridge.fetchTokenUsage', () => {
  test('1. 404 clears local cache', async () => {
    _setFetcherForTest(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    }));
    const r = await fetchTokenUsage('clawdao:404-test');
    expect(r).toBe(null);
  });

  test('2. success dispatches setUsage', async () => {
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: 'clawdao:fetch-test',
        chars: 4000,
        tokens: 1000,
        lastEntryId: 'e1',
      }),
    }));
    const r = await fetchTokenUsage('clawdao:fetch-test');
    expect(r?.tokens).toBe(1000);
    expect(store.getState().tokenUsage.bySession['clawdao:fetch-test']?.tokens).toBe(1000);
  });
});

/* ── plan 065 Δ134 G-9「断网演练」 ────────────────────────────────────────
 *
 * 上面两条覆盖的是 **404** 与 **200**；而「断网」在这条链路上是**第三种**情况：
 * fetcher 本身 **throw**（fetch 失败 / 连接被拒 / 超时），根本拿不到 status。
 * 它的正确行为与 404 **恰好相反**：
 *
 *   404  → 会话文件没了 ⇒ `clearUsage`（显示 0 是对的）
 *   断网 → 只是**读不到** ⇒ 必须**保留**上次已知的数字
 *
 * ⚠️ 这两件事搞反的后果很具体：把断网也当 404 处理，用户在地铁里
 * 看到自己的 token 消耗一路归零，**重新联网也不会自己长回来**（因为
 * 只有下一次成功轮询才会写回）——「网络抖动」被显示成「消耗被清空了」。
 * 这与 plan 065 Δ47 / Δ51 反复在治的「读不到不许显示成 0」是同一条纪律。
 */
describe('tokenUsageBridge.fetchTokenUsage —— 断网（fetcher 抛异常）', () => {
  test('断网：返回 null，且**不**把已知的消耗清零', async () => {
    const key = 'clawdao:offline-keep';
    // 先成功读到一次，让 slice 里有「上次已知的数字」
    _setFetcherForTest(async () => ({
      ok: true, status: 200,
      json: async () => ({ sessionKey: key, chars: 4000, tokens: 4321, lastEntryId: 'e1' }),
    }));
    await fetchTokenUsage(key);
    expect(store.getState().tokenUsage.bySession[key]?.tokens).toBe(4321);

    // 现在断网
    _setFetcherForTest(async () => { throw new TypeError('Failed to fetch'); });
    const r = await fetchTokenUsage(key);

    expect(r).toBe(null);
    // ⭐ 核心断言：断网**不得**触发 clearUsage
    expect(store.getState().tokenUsage.bySession[key]?.tokens).toBe(4321);
  });

  test('断网：不得抛出到调用方（5s 轮询一次，抛出去就是 unhandled rejection）', async () => {
    _setFetcherForTest(async () => { throw new Error('ECONNREFUSED'); });
    // 不是 toThrow，而是「安静地返回 null」—— 调用方 TokenUsageStrip 的 tick()
    // 是不 await 也不 catch 的，抛出去就变成进程级 unhandled rejection。
    await expect(fetchTokenUsage('clawdao:offline-throw')).resolves.toBe(null);
  });

  test('⚠️ 对照：404 仍然要清零（断网与「会话没了」不能搞混）', async () => {
    const key = 'clawdao:offline-vs-404';
    _setFetcherForTest(async () => ({
      ok: true, status: 200,
      json: async () => ({ sessionKey: key, chars: 4000, tokens: 777, lastEntryId: 'e1' }),
    }));
    await fetchTokenUsage(key);
    expect(store.getState().tokenUsage.bySession[key]?.tokens).toBe(777);

    _setFetcherForTest(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    await fetchTokenUsage(key);
    // 404 = 会话文件没了 ⇒ 清零是**对的**，与断网行为相反
    expect(store.getState().tokenUsage.bySession[key]?.tokens).toBeUndefined();
  });
});

describe('tokenUsageBridge.manualCompactNow', () => {
  test('1. success path sets compactPhase=success + dispatchResult', async () => {
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        sessionKey: 'clawdao:compact-ok',
        tokensBefore: 80000,
        tokensAfter: 8000,
        percentBefore: 80,
        percentAfter: 8,
      }),
    }));
    await manualCompactNow('clawdao:compact-ok', 100000);
    expect(selectCompactPhase(store.getState(), 'clawdao:compact-ok')).toBe('success');
    const result = store.getState().tokenUsage.compactResultBySession['clawdao:compact-ok'];
    expect((result as { tokensAfter: number }).tokensAfter).toBe(8000);
  });

  test('2. failure path sets phase=error + result.error', async () => {
    _setFetcherForTest(async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: 'sidecar down' }),
    }));
    await manualCompactNow('clawdao:compact-fail', 128000);
    expect(selectCompactPhase(store.getState(), 'clawdao:compact-fail')).toBe('error');
    const r = store.getState().tokenUsage.compactResultBySession['clawdao:compact-fail'];
    expect((r as { error: string }).error).toBe('sidecar down');
  });
});

describe('tokenUsageBridge.fetchSessionContextWindow — v1.0.32 Plan 049', () => {
  beforeEach(() => {
    _resetSessionContextWindowCacheForTest();
  });

  test('1. 404 → returns null, does not pollute the slice', async () => {
    _setFetcherForTest(async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    }));
    const cw = await fetchSessionContextWindow('clawdao:cw-404');
    expect(cw).toBe(null);
    // slice still has the 1M default → selectContextWindow returns 1M,
    // the strip's prop > stored > fetched > fallback chain keeps working.
    expect(selectContextWindow(store.getState(), 'clawdao:cw-404')).toBe(1_000_000);
  });

  test('2. success path: 1M for MiniMax-M3 → caches + dispatches setContextWindow', async () => {
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: 'clawdao:cw-m3',
        provider: 'minimax-cn',
        modelId: 'MiniMax-M3',
        contextWindow: 1_000_000,
      }),
    }));
    const cw = await fetchSessionContextWindow('clawdao:cw-m3');
    expect(cw).toBe(1_000_000);
    expect(selectContextWindow(store.getState(), 'clawdao:cw-m3')).toBe(1_000_000);
  });

  test('3. subsequent calls hit the in-module cache (no second fetch)', async () => {
    let calls = 0;
    _setFetcherForTest(async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          sessionKey: 'clawdao:cw-cache',
          provider: 'minimax-cn',
          modelId: 'MiniMax-M3',
          contextWindow: 1_000_000,
        }),
      };
    });
    const first = await fetchSessionContextWindow('clawdao:cw-cache');
    const second = await fetchSessionContextWindow('clawdao:cw-cache');
    expect(first).toBe(1_000_000);
    expect(second).toBe(1_000_000);
    expect(calls).toBe(1);
  });

  test('4. invalid payload (contextWindow <= 0) → null, no dispatch', async () => {
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: 'clawdao:cw-bad',
        provider: 'x',
        modelId: 'y',
        contextWindow: 0,
      }),
    }));
    const cw = await fetchSessionContextWindow('clawdao:cw-bad');
    expect(cw).toBe(null);
    expect(selectContextWindow(store.getState(), 'clawdao:cw-bad')).toBe(1_000_000);
  });
});