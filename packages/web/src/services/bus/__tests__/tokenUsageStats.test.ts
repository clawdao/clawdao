/**
 * tokenUsageStats.test.ts — v1.0.33
 *
 * 钉住「权威口径 + 累计消耗 + 自动压缩提示」三条新行为。
 *
 * 背景（2026-10-20 用户实测）：
 *   - 「token 达到 100% 也没看到自动启动会话压缩」
 *   - 「停止之后，再发消息，从 0 开始记录了」
 *   - 「总消耗的 token 也没有记录」
 *
 * 三条分别对应：
 *   1. 压缩事件（`session.compacted`）之前**没有任何生产调用方** ——
 *      `handleSessionCompactedEvent` 只在单测里被调过 ⇒ 用户看不到信号。
 *   2. 轮询用 `chars/4` 的文件估算把 provider 权威值覆盖掉 ⇒ 数字乱跳。
 *   3. 压根没有累计口径。
 */
import { describe, expect, test, beforeEach } from 'vitest';
import { store } from '../../../store';
import {
  applySessionCompactedEvent,
  selectAutoCompactNotice,
  selectContextWindow,
  selectCumulativeTokens,
  selectTokenPercent,
} from '../../../store/slices/tokenUsage.slice';
import {
  _setFetcherForTest,
  fetchTokenUsage,
  handleSessionCompactedEvent,
} from '../tokenUsageBridge';

const KEY = 'clawdao:ceo:ceo-test-stats';

describe('token 口径统一：权威值优先于文件估算', () => {
  beforeEach(() => {
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: KEY,
        chars: 400_000,
        // provider 权威口径
        contextTokens: 124_026,
        // 文件估算（偏低）
        estimatedTokens: 90_612,
        tokens: 124_026,
        contextWindow: 128_000,
        cumulativeTotalTokens: 500_000,
        cumulativeInputTokens: 400_000,
        cumulativeOutputTokens: 100_000,
        lastEntryId: 'e1',
      }),
    }));
  });

  test('① 轮询写入的是权威占用，不是文件估算', async () => {
    await fetchTokenUsage(KEY);
    const pct = selectTokenPercent(store.getState(), KEY);
    expect(pct.used).toBe(124_026);
    // 真实窗口 128k ⇒ 97%（旧的 1M 兜底会显示 12%）
    expect(pct.total).toBe(128_000);
    expect(pct.percent).toBe(97);
  });

  test('② 分母用侧写给的真实窗口，不再是 1,000,000 兜底', async () => {
    await fetchTokenUsage(KEY);
    expect(selectContextWindow(store.getState(), KEY)).toBe(128_000);
  });

  test('③ 累计消耗被记录下来', async () => {
    await fetchTokenUsage(KEY);
    const cum = selectCumulativeTokens(store.getState(), KEY);
    expect(cum.total).toBe(500_000);
    expect(cum.input).toBe(400_000);
    expect(cum.output).toBe(100_000);
  });

  test('④ 压缩不把累计消耗清零（那是已经烧掉的 token）', async () => {
    await fetchTokenUsage(KEY);
    handleSessionCompactedEvent({
      sessionKey: KEY,
      tokensBefore: 124_026,
      tokensAfter: 20_000,
      manual: false,
    });
    const cum = selectCumulativeTokens(store.getState(), KEY);
    expect(cum.total).toBe(500_000);
    // 占用被更新为压缩后的值
    expect(selectTokenPercent(store.getState(), KEY).used).toBe(20_000);
  });

  test('⑤ 自动压缩留下可见提示（用户要「看到自动压缩」）', async () => {
    await fetchTokenUsage(KEY);
    handleSessionCompactedEvent({
      sessionKey: KEY,
      tokensBefore: 124_026,
      tokensAfter: 20_000,
      manual: false,
      via: 'sdk',
    });
    const notice = selectAutoCompactNotice(store.getState(), KEY);
    expect(notice).not.toBeNull();
    expect(notice?.tokensBefore).toBe(124_026);
    expect(notice?.tokensAfter).toBe(20_000);
    expect(notice?.via).toBe('sdk');
  });

  test('⑥ 手动压缩不产生「自动整理」提示（它有 modal 反馈）', async () => {
    // 另一个 key：store 单例，上面 ⑤ 已经给 KEY 留了一条自动压缩提示。
    const manualKey = 'clawdao:ceo:ceo-test-stats-manual';
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: manualKey,
        chars: 400_000,
        contextTokens: 124_026,
        estimatedTokens: 90_612,
        tokens: 124_026,
        contextWindow: 128_000,
        cumulativeTotalTokens: 500_000,
        cumulativeInputTokens: 400_000,
        cumulativeOutputTokens: 100_000,
        lastEntryId: 'e1',
      }),
    }));
    await fetchTokenUsage(manualKey);
    handleSessionCompactedEvent({
      sessionKey: manualKey,
      tokensBefore: 124_026,
      tokensAfter: 20_000,
      manual: true,
    });
    expect(selectAutoCompactNotice(store.getState(), manualKey)).toBeNull();
  });

  test('⑦ 压缩事件形状不对时安全丢弃（不炸）', () => {
    expect(handleSessionCompactedEvent(null)).toBe(false);
    expect(handleSessionCompactedEvent({ sessionKey: KEY })).toBe(false);
  });
});

describe('轮询不得把权威值降级回文件估算', () => {
  test('侧写没给权威值时，才退回估算值', async () => {
    // 用另一个 key：store 是单例，上面的用例已经把 KEY 的占用写成了 20,000。
    const coldKey = 'clawdao:ceo:ceo-test-stats-cold';
    _setFetcherForTest(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        sessionKey: coldKey,
        chars: 400_000,
        contextTokens: null,
        estimatedTokens: 90_612,
        tokens: 90_612,
        contextWindow: 128_000,
        cumulativeTotalTokens: 0,
        cumulativeInputTokens: 0,
        cumulativeOutputTokens: 0,
        lastEntryId: 'e1',
      }),
    }));
    await fetchTokenUsage(coldKey);
    const pct = selectTokenPercent(store.getState(), coldKey);
    expect(pct.used).toBe(90_612);
    expect(pct.total).toBe(128_000);
  });
});
