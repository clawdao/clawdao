/**
 * token-stats.test.ts — v1.0.33
 *
 * 钉住「一次扫描产出权威占用 + 累计消耗」的新统计口径。
 *
 * 背景（2026-10-20 用户实测）：
 *   - 用户反馈「token 达到 100% 也没看到自动压缩，停止之后再发消息从 0
 *     开始，总消耗的 token 也没有记录」。
 *   - 取证 CEO 会话 `ceo-1792458656569-15.jsonl`：
 *       · provider 报的当前上下文 = **124,026** tokens（窗口 128,000，97%）；
 *       · 旧的文件估算（chars/4）只给出 **90,612** ⇒ 判定「还没到阈值」
 *         ⇒ 不压缩 ⇒ provider 没有生成空间 ⇒ 回合被静默截断。
 *       · 会话总消耗（所有 assistant 响应的 input+output 之和）此前
 *         **完全没有被记录**。
 */
import { describe, expect, test } from 'bun:test';
import { writeFileSync, unlinkSync } from 'fs';
import {
  _resetTokenCountCacheForTests,
  accumulateUsage,
  readSessionTokenStats,
} from '../token-count';

function assistantLine(
  id: string,
  usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number },
) {
  return JSON.stringify({
    type: 'message',
    id,
    message: { role: 'assistant', content: [{ type: 'text', text: 'x' }], usage },
  });
}

describe('accumulateUsage', () => {
  test('prompt 侧含 cacheRead / cacheWrite', () => {
    const acc = { input: 0, output: 0, cacheRead: 0 };
    accumulateUsage({ input: 10, output: 5, cacheRead: 100, cacheWrite: 7 }, acc);
    expect(acc.input).toBe(117);
    expect(acc.output).toBe(5);
  });

  test('缺字段按 0 处理；undefined usage 不炸', () => {
    const acc = { input: 0, output: 0, cacheRead: 0 };
    accumulateUsage(undefined, acc);
    accumulateUsage({}, acc);
    expect(acc).toEqual({ input: 0, output: 0, cacheRead: 0 });
  });

  test('⭐ 缓存命中单独记账（provider 侧按折扣价计费，不能混在「消耗」里）', () => {
    // v1.0.33 / plan 075：agentic 循环里每次调用都重发整个上下文，
    // provider 的前缀缓存命中后只按折扣价计费 ⇒ 累计里 90%+ 是 cacheRead。
    const acc = { input: 0, output: 0, cacheRead: 0 };
    accumulateUsage({ input: 10, output: 5, cacheRead: 100, cacheWrite: 0 }, acc);
    accumulateUsage({ input: 2, output: 3, cacheRead: 120, cacheWrite: 0 }, acc);
    expect(acc.cacheRead).toBe(220);
    // 累计总量仍然包含它（不改变既有口径），但**能单独拆出来**给 UI 如实标注
    expect(acc.input + acc.output).toBe(240);
  });
});

describe('readSessionTokenStats', () => {
  test('文件不存在 → null', () => {
    _resetTokenCountCacheForTests();
    expect(readSessionTokenStats('/tmp/definitely-missing-stats.jsonl')).toBe(null);
  });

  test('⭐ 权威口径：当前上下文 = 最后一条 assistant 的 usage.totalTokens', () => {
    _resetTokenCountCacheForTests();
    const tmp = `/tmp/token-stats-${Date.now()}.jsonl`;
    try {
      writeFileSync(
        tmp,
        [
          assistantLine('a1', { input: 100, output: 50, totalTokens: 150 }),
          assistantLine('a2', { input: 60, output: 1, cacheRead: 123_965, totalTokens: 124_026 }),
        ].join('\n'),
      );
      const r = readSessionTokenStats(tmp)!;
      expect(r.contextTokens).toBe(124_026);
    } finally {
      unlinkSync(tmp);
    }
  });

  test('⭐ 累计消耗 = 所有 assistant 响应的 usage 之和（不随压缩清零）', () => {
    _resetTokenCountCacheForTests();
    const tmp = `/tmp/token-stats-cum-${Date.now()}.jsonl`;
    try {
      writeFileSync(
        tmp,
        [
          assistantLine('a1', { input: 100, output: 50, totalTokens: 150 }),
          assistantLine('a2', { input: 60, output: 1, cacheRead: 123_965, totalTokens: 124_026 }),
        ].join('\n'),
      );
      const r = readSessionTokenStats(tmp)!;
      // prompt 侧 = (100+0+0) + (60+123965+0) = 124_125
      expect(r.cumulativeInputTokens).toBe(124_125);
      expect(r.cumulativeOutputTokens).toBe(51);
      expect(r.cumulativeTotalTokens).toBe(124_176);
    } finally {
      unlinkSync(tmp);
    }
  });

  test('没有任何响应时 contextTokens = null（冷启动），累计为 0', () => {
    _resetTokenCountCacheForTests();
    const tmp = `/tmp/token-stats-empty-${Date.now()}.jsonl`;
    try {
      writeFileSync(tmp, '{"id":"e1","type":"message","message":{"role":"user"}}');
      const r = readSessionTokenStats(tmp)!;
      expect(r.contextTokens).toBe(null);
      expect(r.cumulativeTotalTokens).toBe(0);
      expect(r.lastEntryId).toBe('e1');
    } finally {
      unlinkSync(tmp);
    }
  });

  test('user 消息不计入累计消耗', () => {
    _resetTokenCountCacheForTests();
    const tmp = `/tmp/token-stats-user-${Date.now()}.jsonl`;
    try {
      writeFileSync(
        tmp,
        [
          JSON.stringify({ id: 'u1', type: 'message', message: { role: 'user', content: [] } }),
          assistantLine('a1', { input: 10, output: 2, totalTokens: 12 }),
        ].join('\n'),
      );
      const r = readSessionTokenStats(tmp)!;
      expect(r.cumulativeInputTokens).toBe(10);
      expect(r.cumulativeOutputTokens).toBe(2);
    } finally {
      unlinkSync(tmp);
    }
  });

  test('估算值仍然提供（冷启动兜底）', () => {
    _resetTokenCountCacheForTests();
    const tmp = `/tmp/token-stats-est-${Date.now()}.jsonl`;
    try {
      writeFileSync(tmp, 'x'.repeat(4000));
      const r = readSessionTokenStats(tmp)!;
      expect(r.estimatedTokens).toBeGreaterThan(0);
      expect(r.chars).toBeGreaterThan(0);
    } finally {
      unlinkSync(tmp);
    }
  });
});
