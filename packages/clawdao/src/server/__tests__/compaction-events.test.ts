/**
 * src/server/__tests__/compaction-events.test.ts
 *
 * v1.0.33 / fix-30 —— **SDK 的压缩事件 ⇒ 前端可见的提示**。
 *
 * ## 为什么需要（2026-10-25 真机取证）
 *
 * 用户反馈：「每次会话压缩，正常应该输出一行文字提醒…但是目前没有从执行的步骤里
 * 看到任何关于会话压缩的步骤。」
 *
 * ⭐ 取证：
 * · 真机 CEO 会话 JSONL 里有 **6 个 `compaction` entry** ⇒ 压缩**确实发生了**；
 * · `~/.clawdao/logs/agent-server.log` 里 `auto-compact` **一行都没有**
 *   ⇒ 侧写自己那套 auto-compact **根本没跑**；
 * ⇒ 真机上的压缩是 **Pi SDK 自己贴窗时压的**（`compaction_start` / `compaction_end`），
 *   而**侧写压根没监听** ⇒ 事件被丢弃 ⇒ 前端的提示通道永远是空的。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-C1 | `compaction_start` ⇒ 产出 `session.compacting`（含 tokensBefore / reason） |
 * | G-C2 | `compaction_end`（成功）⇒ 产出 `session.compacted`（tokensBefore/After 来自 SDK 的权威 result） |
 * | G-C3 | `compaction_end`（aborted）⇒ 产出 `session.compact_failed` |
 * | G-C4 | ⭐ **形状必须与前端 `handleSessionCompactedEvent` 的校验一致**（顶层 sessionKey / tokensBefore / tokensAfter）⇒ 否则前端会静默丢弃 |
 * | G-C5 | 手动压缩（reason='manual'）⇒ `manual: true` |
 * | G-C6 | 无关事件不产出任何东西（不刷屏） |
 */
import { describe, expect, test } from 'bun:test';
import { createCompactionEventBridge, type CompactionFrontendEvent } from '../compaction-events';

function makeBridge(opts?: { estimateTokensAfter?: () => number | null }) {
  const published: { sessionKey: string; event: CompactionFrontendEvent }[] = [];
  const bridge = createCompactionEventBridge({
    publish: (sessionKey, event) => published.push({ sessionKey, event }),
    estimateTokensAfter: opts?.estimateTokensAfter,
    now: () => 1_700_000_000_000,
  });
  return { bridge, published };
}

const KEY = 'clawdao:ceo:ceo-1792902787233-1';

describe('G-C1 — 压缩开始 ⇒ 前端「正在压缩」', () => {
  test('⭐ compaction_start ⇒ session.compacting', () => {
    const { bridge, published } = makeBridge();
    const out = bridge.handle(KEY, { type: 'compaction_start', reason: 'threshold' });
    expect(out).not.toBeNull();
    expect(out!.type).toBe('session.compacting');
    expect(published.length).toBe(1);
    expect(published[0].sessionKey).toBe(KEY);
    expect((published[0].event as { reason?: string }).reason).toBe('threshold');
    expect(typeof (published[0].event as { at?: string }).at).toBe('string');
  });
});

describe('G-C2 — 压缩完成 ⇒ 前端「已压缩」（权威 token 数）', () => {
  test('⭐ compaction_end ⇒ session.compacted，token 数取自 SDK 的 result', () => {
    const { bridge, published } = makeBridge();
    bridge.handle(KEY, { type: 'compaction_start', reason: 'threshold' });
    const out = bridge.handle(KEY, {
      type: 'compaction_end',
      reason: 'threshold',
      result: { tokensBefore: 114_434, estimatedTokensAfter: 22_598 },
    });
    expect(out!.type).toBe('session.compacted');
    const evt = published[1].event as { tokensBefore: number; tokensAfter: number };
    expect(evt.tokensBefore).toBe(114_434);
    expect(evt.tokensAfter).toBe(22_598);
  });

  test('⭐ 拿不到 estimatedTokensAfter ⇒ 退回 tokensBefore（不假装压到 0）', () => {
    const { bridge } = makeBridge();
    const out = bridge.handle(KEY, {
      type: 'compaction_end',
      reason: 'threshold',
      result: { tokensBefore: 114_434 },
    }) as { tokensAfter: number };
    expect(out.tokensAfter).toBe(114_434);
  });
});

describe('G-C3 — 压缩失败/中止 ⇒ session.compact_failed', () => {
  test('⭐ aborted ⇒ session.compact_failed（带原因）', () => {
    const { bridge, published } = makeBridge();
    const out = bridge.handle(KEY, {
      type: 'compaction_end',
      reason: 'threshold',
      aborted: true,
      errorMessage: 'summary request failed',
    });
    expect(out!.type).toBe('session.compact_failed');
    expect((published[0].event as { reason?: string }).reason).toBe('summary request failed');
  });
});

describe('G-C4 — 形状必须与前端 handler 的校验一致', () => {
  test('⭐ session.compacted 必须顶层带 sessionKey / tokensBefore / tokensAfter', () => {
    // ⭐ 前端 `handleSessionCompactedEvent`（packages/web/src/services/bus/tokenUsageBridge.ts）
    //   的校验就是这三个字段**在顶层** ⇒ 少一个就静默丢弃 ⇒ 用户什么都看不到。
    const { bridge, published } = makeBridge();
    bridge.handle(KEY, {
      type: 'compaction_end',
      reason: 'threshold',
      result: { tokensBefore: 100, estimatedTokensAfter: 50 },
    });
    const evt = published[0].event as Record<string, unknown>;
    expect(typeof evt.sessionKey).toBe('string');
    expect(typeof evt.tokensBefore).toBe('number');
    expect(typeof evt.tokensAfter).toBe('number');
    // ⇒ 顺便确认 payload 里**没有**嵌套一层（老 bug 就是形状对不上被丢弃）。
    expect(evt.payload, '不许再套一层 payload（旧 bug）').toBeUndefined();
  });
});

describe('G-C5 / G-C6 — 手动压缩与无关事件', () => {
  test('⭐ 手动压缩（reason=manual）⇒ manual: true', () => {
    const { bridge } = makeBridge();
    const out = bridge.handle(KEY, {
      type: 'compaction_end',
      reason: 'manual',
      result: { tokensBefore: 10, estimatedTokensAfter: 5 },
    }) as { manual?: boolean };
    expect(out.manual).toBe(true);
  });

  test('⭐ 无关事件不产出任何东西（不刷屏）', () => {
    const { bridge, published } = makeBridge();
    expect(bridge.handle(KEY, { type: 'message_end' })).toBeNull();
    expect(bridge.handle(KEY, { type: 'tool_call' })).toBeNull();
    expect(published.length).toBe(0);
  });
});
