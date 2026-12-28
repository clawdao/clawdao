/**
 * auto-compact.test.ts — Plan 047 W3 + v1.0.33
 *
 * v1.0.33 的变化：
 *   - 决策从「文件字符数」改成「**token 口径**」（`shouldAutoCompactTokens`）。
 *     旧的 `chars/4` 估算在本项目实测低估 ~27%（provider 报 124,026 tokens，
 *     我们估 90,612），而且完全没算 system prompt ⇒ 判定「还没到阈值」
 *     ⇒ 不压缩 ⇒ provider 没有生成空间 ⇒ 静默空回复。
 *   - `maybeAutoCompact`（自己写折叠标记）**已移除**：压缩只有一套实现
 *     = Pi SDK 的 `session.compact()`（LLM 摘要 + 安全切点 + 保留最近
 *     2 万 token）。详见 auto-compact.ts 的文件头。
 *   - 折叠边界改成**预算式**（`findSafeCompactBoundary`），见
 *     compaction-boundary.test.ts。
 */
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_AUTO_COMPACT_SETTINGS,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  defaultCompactSummary,
  defaultParseEntries,
  effectiveContextChars,
  estimateEffectiveContext,
  shouldAutoCompact,
  shouldAutoCompactTokens,
} from '../auto-compact';

const ctx128k = 128_000;

describe('shouldAutoCompactTokens — token 口径决策（v1.0.33）', () => {
  test('under threshold → false', () => {
    const r = shouldAutoCompactTokens(100_000, ctx128k);
    expect(r.trigger).toBe(false);
    expect(r.thresholdTokens).toBe(Math.ceil(ctx128k * 0.8));
  });

  test('at threshold → false（严格大于才触发）', () => {
    const r = shouldAutoCompactTokens(Math.ceil(ctx128k * 0.8), ctx128k);
    expect(r.trigger).toBe(false);
  });

  test('over threshold → true', () => {
    const r = shouldAutoCompactTokens(120_000, ctx128k);
    expect(r.trigger).toBe(true);
    expect(r.estimatedTokens).toBe(120_000);
  });

  test('disabled → 永远 false', () => {
    const r = shouldAutoCompactTokens(999_999, ctx128k, { enabled: false, threshold: 0.8 });
    expect(r.trigger).toBe(false);
  });

  test('contextWindow 未知（0 / undefined）→ false', () => {
    expect(shouldAutoCompactTokens(999_999, 0).trigger).toBe(false);
    expect(shouldAutoCompactTokens(999_999, undefined).trigger).toBe(false);
  });

  test('默认阈值是 80%', () => {
    expect(DEFAULT_AUTO_COMPACT_THRESHOLD).toBe(0.8);
    expect(DEFAULT_AUTO_COMPACT_SETTINGS.enabled).toBe(true);
  });

  test('⭐ 实测回归：provider 报 124,026 / 窗口 128,000 必须触发', () => {
    // 这就是 2026-10-20 那次「上下文贴到窗口上限却没压缩」的数字。
    // 旧的 chars/4 估算给出 90,612 ⇒ 判定不触发 ⇒ 回合被 provider 截断。
    expect(shouldAutoCompactTokens(124_026, ctx128k).trigger).toBe(true);
    // 而旧估算口径下这个值不触发 —— 钉住两者的差异。
    expect(shouldAutoCompact(90_612 * 4, ctx128k).trigger).toBe(false);
  });
});

describe('shouldAutoCompact — 字符口径兼容入口', () => {
  test('内部换算成 token 后与 token 口径一致', () => {
    const chars = 120_000 * 4;
    expect(shouldAutoCompact(chars, ctx128k).trigger).toBe(
      shouldAutoCompactTokens(120_000, ctx128k).trigger,
    );
  });

  test('0 字符 → 不触发', () => {
    expect(shouldAutoCompact(0, ctx128k).trigger).toBe(false);
  });
});

describe('defaultCompactSummary', () => {
  test('mentions both token counts + sessionKey', () => {
    const s = defaultCompactSummary(1000, 150, 'clawdao:ceo:x');
    expect(s).toContain('1000');
    expect(s).toContain('150');
    expect(s).toContain('clawdao:ceo:x');
  });
});

describe('defaultParseEntries', () => {
  test('skips malformed lines, keeps valid ones', () => {
    const raw = [
      '{"id":"a","type":"message","message":{"role":"user"}}',
      '{not json',
      '{"id":"b","type":"message","message":{"role":"assistant"}}',
    ].join('\n');
    const entries = defaultParseEntries(raw);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.id).toBe('a');
    expect(entries[1]?.id).toBe('b');
  });
});

describe('effectiveContextChars — 折叠后的有效上下文', () => {
  test('没有 compaction 条目 → 整个文件', () => {
    const raw = 'x'.repeat(1000);
    expect(effectiveContextChars(raw)).toBe(1000);
  });

  test('有 compaction 条目 → 从 firstKeptEntryId 起算', () => {
    const raw = [
      JSON.stringify({ id: 'e1', type: 'message' }),
      JSON.stringify({ id: 'e2', type: 'compaction', firstKeptEntryId: 'e2' }),
      JSON.stringify({ id: 'e3', type: 'message' }),
    ].join('\n');
    const eff = effectiveContextChars(raw);
    expect(eff).toBeLessThan(raw.length);
    expect(eff).toBeGreaterThan(0);
  });

  test('estimateEffectiveContext 返回 chars + tokens', () => {
    const r = estimateEffectiveContext('x'.repeat(400));
    expect(r.chars).toBe(400);
    expect(r.tokens).toBe(100);
  });
});
