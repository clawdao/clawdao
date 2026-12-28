/**
 * assistant-failure.test.ts — v1.0.33
 *
 * 钉住「provider 失败 / 输出截断」的分类行为。
 *
 * 背景（2026-10-20 用户实测「29 步后莫名停止」）：provider 在上下文贴到
 * 窗口上限时**不报 error**，只回 `finish_reason=length` + 空 body。
 * 老实现只认 `stopReason === 'error'` ⇒ 侧写回 success + 空 reply ⇒ 前端
 * 显示「（CEO 没有返回内容）」⇒ 用户必须自己打「继续」。
 *
 * 取证自 CEO 会话 `ceo-1792458656569-15.jsonl`：
 *   usage: { input: 60, output: 1, cacheRead: 123965, totalTokens: 124026 }
 *   content: []            ← 空
 *   stopReason: 'length'
 */
import { describe, expect, test } from 'bun:test';
import {
  extractAssistantFailure,
  CONTEXT_PRESSURE_RATIO,
} from '../assistant-failure';

const CTX = 128_000;

function assistant(over: Record<string, unknown>) {
  return { role: 'assistant', ...over };
}

describe('extractAssistantFailure — provider 明确报错', () => {
  test('stopReason=error → kind=error，带 provider 原文', () => {
    const r = extractAssistantFailure([
      assistant({ stopReason: 'error', errorMessage: 'invalid params, tool id not found' }),
    ]);
    expect(r?.kind).toBe('error');
    expect(r?.message).toContain('invalid params, tool id not found');
  });

  test('stopReason=error 但无 errorMessage → 仍给出可读文案', () => {
    const r = extractAssistantFailure([assistant({ stopReason: 'error', content: [] })]);
    expect(r?.kind).toBe('error');
    expect(r?.message).toContain('未返回错误详情');
  });
});

describe('extractAssistantFailure — 输出被截断（stopReason=length）', () => {
  test('空 content + output=1 → 判为 truncated，不是「成功但没内容」', () => {
    const r = extractAssistantFailure([
      assistant({
        stopReason: 'length',
        content: [],
        usage: { input: 60, output: 1, cacheRead: 123_965, totalTokens: 124_026 },
      }),
    ], CTX);
    expect(r?.kind).toBe('truncated');
    // 上下文 124026 / 128000 = 96.9% ≥ 90% ⇒ 「没地方生成」
    expect(r?.cause).toBe('context');
    expect(r?.message).toContain('上下文已达模型上限');
    expect(r?.contextTokens).toBe(124_026);
  });

  test('上下文没满但输出预算烧完（长 thinking）→ cause=output', () => {
    const r = extractAssistantFailure([
      assistant({
        stopReason: 'length',
        content: [{ type: 'thinking', thinking: '……' }],
        usage: { input: 184, output: 16_238, reasoning: 16_203, totalTokens: 60_000 },
      }),
    ], CTX);
    expect(r?.kind).toBe('truncated');
    expect(r?.cause).toBe('output');
    expect(r?.message).toContain('本轮输出达到单次上限');
    expect(r?.message).toContain('继续');
  });

  test('⭐ 上下文也贴顶但吐了 16k 思考 → 归因 output（不是上下文）', () => {
    // 实测 line 705：output=16238 / reasoning=16203 / totalTokens=123967
    // （窗口的 96.8%）。只看上下文占比会误报成「上下文写满」。
    const r = extractAssistantFailure([
      assistant({
        stopReason: 'length',
        content: [{ type: 'thinking', thinking: '……' }],
        usage: { input: 184, output: 16_238, reasoning: 16_203, totalTokens: 123_967 },
      }),
    ], CTX);
    expect(r?.cause).toBe('output');
  });

  test('⭐ v1.0.33 / fix-24：没有 contextWindow 时不许说「上下文已达模型上限」', () => {
    // 归因仍然是 'context'（= **没有生成空间**：provider 一个 token 都没吐），
    // 但拿不到窗口 ⇒ 文案**不能**声称「上下文已达模型上限」
    // ⇒ 必须用「可用输出预算已被压到极限」这种不依赖窗口的措辞。
    const r = extractAssistantFailure([
      assistant({ stopReason: 'length', content: [], usage: { output: 1, totalTokens: 124_026 } }),
    ]);
    expect(r?.kind).toBe('truncated');
    expect(r?.cause).toBe('context');
    expect(r?.message).not.toContain('上下文已达模型上限');
    expect(r?.message).toContain('可用输出预算已被压到极限');
  });
  test('健康回合（stopReason=stop）→ null', () => {
    expect(extractAssistantFailure([assistant({ stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] })])).toBeNull();
  });

  test('toolUse 回合 → null（正常的工具调用不是失败）', () => {
    expect(extractAssistantFailure([assistant({ stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'c1' }] })])).toBeNull();
  });

  test('空消息列表 → null', () => {
    expect(extractAssistantFailure([])).toBeNull();
    expect(extractAssistantFailure(undefined)).toBeNull();
  });

  test('只看最后一条 assistant（更早的失败不影响当前轮）', () => {
    const r = extractAssistantFailure([
      assistant({ stopReason: 'error', errorMessage: 'boom' }),
      assistant({ stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] }),
    ]);
    expect(r).toBeNull();
  });
});

describe('extractAssistantFailure — 归因阈值', () => {
  test('恰好在 90% 边界上算「上下文写满」', () => {
    const at = Math.floor(CTX * CONTEXT_PRESSURE_RATIO);
    const r = extractAssistantFailure([
      assistant({ stopReason: 'length', content: [], usage: { output: 1, totalTokens: at } }),
    ], CTX);
    expect(r?.cause).toBe('context');
  });

  test('⭐ v1.0.33 / fix-24：上下文没贴顶但「一个 token 都没吐」⇒ 也是「没有生成空间」', () => {
    // 真实死局（2026-10-23 21:31:43）：上下文 112,994 / 128,000 = **86%**
    // （远没贴顶），但 `output=16 / reasoning=16 / stopReason=length`
    // ⇒ 因为 SDK 钳 `max_output_tokens` 的基线是**上一轮**的陈旧用量
    //   ⇒ available 为负 ⇒ `max_output_tokens` 塌到 16。
    //
    // ⭐ 老规则（要「上下文 ≥ 90%」才判 'context'）会把它判成 'output'
    //   ⇒ 文案是「可以发送「继续」让任务接着往下做」
    //   ⇒ **正是用户实测里无效的那句建议**（连打 6 次「继续」每次都空手）。
    const below = Math.floor(CTX * CONTEXT_PRESSURE_RATIO) - 1;
    const r = extractAssistantFailure([
      assistant({ stopReason: 'length', content: [], usage: { output: 16, totalTokens: below } }),
    ], CTX);
    expect(r?.cause).toBe('context');
    expect(r?.message).toContain('可用输出预算已被压到极限');
    // 建议必须是「压缩 / 新建会话」，不是「发继续」。
    expect(r?.message).toContain('压缩会话');
  });

  test('思考烧完输出预算（吐了 16k）⇒ 仍然是 output（不是 context）', () => {
    // 上下文贴着窗口，但模型吐了 16,238 个 token（几乎全是 thinking）
    // ⇒ 是「输出预算烧完」，不是「没地方生成」。
    const below = Math.floor(CTX * CONTEXT_PRESSURE_RATIO) - 1;
    const r = extractAssistantFailure([
      assistant({
        stopReason: 'length',
        content: [{ type: 'thinking', thinking: '……' }],
        usage: { output: 16_238, reasoning: 16_203, totalTokens: below },
      }),
    ], CTX);
    expect(r?.cause).toBe('output');
  });
});
