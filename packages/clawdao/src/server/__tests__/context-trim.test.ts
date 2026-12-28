/**
 * context-trim.test.ts — v1.0.33 / plan 074 W1（分级上下文裁剪）
 *
 * 覆盖：
 *   1. `findRecentCutoffIndex` —— 按 user 消息数算「近期工作记忆」的起点
 *   2. `trimDistantToolOutputs` —— L2：远期巨量工具输出的中段裁剪
 *   3. `foldDistantThinkingBlocks` —— L2b：远期长 thinking 折叠
 *   4. `keepRecentTurnsForPressure` —— L3 的降级阶梯
 *   5. ⭐ 不变式：裁剪**不产生孤儿 toolResult**（toolCall/toolResult 配对不破）
 */
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_TRIM_OPTIONS,
  estimateMessageTokens,
  findRecentCutoffIndex,
  foldDistantThinkingBlocks,
  keepRecentTurnsForPressure,
  trimDistantToolOutputs,
} from '../context-trim';

const user = (text = 'hi') => ({ role: 'user', content: [{ type: 'text', text }] });
const assistant = (text = 'ok') => ({ role: 'assistant', content: [{ type: 'text', text }] });
const assistantThinking = (thinking: string) => ({
  role: 'assistant',
  content: [{ type: 'thinking', thinking }],
});
const toolResult = (text: string, toolCallId = 'c1') => ({
  role: 'toolResult',
  toolCallId,
  content: [{ type: 'text', text }],
});
/** 造一条「巨量」工具输出：多行 + 大体积。 */
const hugeToolResult = (lines: number, toolCallId = 'c1') =>
  toolResult(Array.from({ length: lines }, (_, i) => `line-${i}`).join('\n'), toolCallId);

describe('findRecentCutoffIndex', () => {
  test('keepRecentTurns=0 ⇒ messages.length（无受保护区域 ⇒ 当前回合也裁）', () => {
    const msgs = [user(), assistant()];
    expect(findRecentCutoffIndex(msgs, 0)).toBe(msgs.length);
  });

  test('按 user 消息数倒推：keepRecentTurns=2 ⇒ 倒数第 2 条 user 的下标', () => {
    const msgs = [user('1'), assistant(), user('2'), assistant(), user('3'), assistant()];
    expect(findRecentCutoffIndex(msgs, 2)).toBe(2);
  });

  test('user 消息不足 ⇒ 0', () => {
    expect(findRecentCutoffIndex([user(), assistant()], 5)).toBe(0);
  });
});

describe('trimDistantToolOutputs（L2）', () => {
  test('远期巨量输出 ⇒ 中段换成占位，首尾各保留 3 行', () => {
    const msgs = [user('1'), hugeToolResult(50), user('2'), assistant()];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 1 });
    expect(r.trimmedCount).toBe(1);
    const text = (r.messages[1] as any).content[0].text as string;
    expect(text).toContain('[Tool output trimmed:');
    expect(text).toContain('line-0');
    expect(text).toContain('line-49');
    // 首尾之外的内容应当没了
    expect(text).not.toContain('line-25');
  });

  test('近期内容不动（keepRecentTurns 保护当前回合）', () => {
    const msgs = [user('1'), hugeToolResult(50), user('2'), hugeToolResult(50, 'c2')];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 1 });
    // 最后一条 user（index 2）之后的内容受保护 ⇒ 原文完整
    const recent = r.messages[3] as any;
    expect(recent.content[0].text).toContain('line-49');
    expect(recent.content[0].text).not.toContain('[Tool output trimmed:');
    // 而它**之前**那条（上一回合的）属于远期 ⇒ 被裁
    expect(r.trimmedCount).toBe(1);
    expect((r.messages[1] as any).content[0].text).toContain('[Tool output trimmed:');
  });

  test('小输出不裁（低于 minLines / minBytes）', () => {
    const msgs = [user('1'), toolResult('just one line'), user('2')];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 1 });
    expect(r.trimmedCount).toBe(0);
  });

  test('已裁过的（有占位）不重复裁', () => {
    const msgs = [
      user('1'),
      toolResult(`head\n... [Tool output trimmed: 40 lines / 100 bytes] ...\ntail`),
      user('2'),
    ];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 1 });
    expect(r.trimmedCount).toBe(0);
  });

  test('⭐ 不变式：toolCallId 不动 ⇒ 不产生孤儿 toolResult', () => {
    const msgs = [
      user('1'),
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }] },
      hugeToolResult(50, 'c1'),
      user('2'),
    ];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 1 });
    const ids = r.messages
      .map((m: any) => m.toolCallId)
      .filter((x: any) => typeof x === 'string');
    expect(ids).toEqual(['c1']);
    // toolCall 侧仍然是 c1
    const call = (r.messages[1] as any).content[0];
    expect(call.id).toBe('c1');
  });
});

describe('foldDistantThinkingBlocks（L2b）', () => {
  test('远期长 thinking ⇒ 折叠成占位', () => {
    const msgs = [user('1'), assistantThinking('x'.repeat(2000)), user('2')];
    const r = foldDistantThinkingBlocks(msgs, { keepRecentTurns: 1 });
    expect(r.foldedCount).toBe(1);
    const thinking = (r.messages[1] as any).content[0].thinking as string;
    expect(thinking).toContain('[Completed step debug logs folded:');
  });

  test('近期 thinking 不动（近期 = 最后一条 user 之后）', () => {
    const msgs = [user('1'), assistantThinking('y'.repeat(2000)), user('2'), assistantThinking('z'.repeat(2000))];
    const r = foldDistantThinkingBlocks(msgs, { keepRecentTurns: 1 });
    // 倒数第一条 user 之后的 thinking 受保护；之前的（上一回合的）可被折叠
    expect(r.foldedCount).toBe(1);
    expect((r.messages[3] as any).content[0].thinking).toBe('z'.repeat(2000));
  });

  test('短 thinking 不折（≤ maxThinkingChars）', () => {
    const msgs = [user('1'), assistantThinking('short'), user('2')];
    const r = foldDistantThinkingBlocks(msgs, { keepRecentTurns: 1 });
    expect(r.foldedCount).toBe(0);
  });

  test('已折过的不重复折', () => {
    const msgs = [
      user('1'),
      assistantThinking('[Completed step debug logs folded: 1 entry / 3 lines]'),
      user('2'),
    ];
    const r = foldDistantThinkingBlocks(msgs, { keepRecentTurns: 1 });
    expect(r.foldedCount).toBe(0);
  });
});

describe('keepRecentTurnsForPressure（L3 降级阶梯）', () => {
  test('70% ⇒ 2；85% ⇒ 1；95% ⇒ 0', () => {
    expect(keepRecentTurnsForPressure(0.7)).toBe(2);
    expect(keepRecentTurnsForPressure(0.84)).toBe(2);
    expect(keepRecentTurnsForPressure(0.85)).toBe(1);
    expect(keepRecentTurnsForPressure(0.94)).toBe(1);
    expect(keepRecentTurnsForPressure(0.95)).toBe(0);
  });

  test('⭐ 降级到 0 ⇒ 连当前回合的巨量输出也会被裁（pi-web-ui 缺的就是这一级）', () => {
    const msgs = [user('1'), hugeToolResult(50), user('2'), hugeToolResult(50, 'c2')];
    const r = trimDistantToolOutputs(msgs, { keepRecentTurns: 0 });
    expect(r.trimmedCount).toBe(2);
  });
});

describe('estimateMessageTokens', () => {
  test('按 chars/4 粗估，且至少为 1', () => {
    expect(estimateMessageTokens({ role: 'user', content: 'x'.repeat(400) })).toBe(100);
    expect(estimateMessageTokens({ role: 'user', content: '' })).toBe(1);
    expect(estimateMessageTokens(null)).toBe(0);
  });

  test('默认参数与 pi-web-ui 对齐', () => {
    expect(DEFAULT_TRIM_OPTIONS.keepRecentTurns).toBe(2);
    expect(DEFAULT_TRIM_OPTIONS.minLines).toBe(20);
    expect(DEFAULT_TRIM_OPTIONS.headLines).toBe(3);
    expect(DEFAULT_TRIM_OPTIONS.tailLines).toBe(3);
  });
});
