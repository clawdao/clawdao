/**
 * plan 101 —— 前端回写 assistant 的**合法形状** + **副本去重**。
 *
 * 真机会话 `e192dd87-…` 里 `2bbae61b` 是 SDK 那条 `9380424e` 的副本：
 * `content` 是字符串、没有 `usage`、没有 `stopReason` ⇒ 会话一旦有过
 * compaction，SDK 的 `getContextUsage()` 就会 `calculateContextTokens(undefined)`
 * ⇒ 手动压缩永久 500（详见 `../context-usage.ts` 文件头）。
 */

import { describe, expect, test } from 'bun:test';

import {
  assistantTextOf,
  isDuplicateAssistantAppend,
  toAppendableSessionMessage,
} from '../append-message-shape';

const TS = '2026-11-07T05:59:37.740Z';

describe('toAppendableSessionMessage —— assistant 必须是合法 AssistantMessage', () => {
  test('⭐ 不再写「纯字符串 + 无 usage」的裸消息', () => {
    const msg = toAppendableSessionMessage({
      role: 'agent',
      content: '两条都改了，成片已重出。',
      timestamp: TS,
    });

    expect(msg.role).toBe('assistant');
    // content 必须是 block 数组（SDK 的 estimateMessageTokens 会逐块读取）。
    expect(msg.content).toEqual([{ type: 'text', text: '两条都改了，成片已重出。' }]);
    // usage 必须是对象；totalTokens = 0 ⇒ SDK 会判为「无效 usage」并忽略。
    expect(msg.usage).toMatchObject({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    });
    expect(msg.stopReason).toBe('stop');
    expect(msg.timestamp).toBe(Date.parse(TS));
  });

  test('user / system 保持字符串 content（SDK 类型允许）', () => {
    const user = toAppendableSessionMessage({ role: 'user', content: '你好', timestamp: TS });
    expect(user).toEqual({ role: 'user', content: '你好', timestamp: Date.parse(TS) });
    const sys = toAppendableSessionMessage({ role: 'system', content: '规则', timestamp: TS });
    expect(sys).toEqual({ role: 'system', content: '规则', timestamp: Date.parse(TS) });
    expect('usage' in user).toBe(false);
  });

  test('非法 timestamp ⇒ 退回 Date.now()', () => {
    const before = Date.now();
    const msg = toAppendableSessionMessage({ role: 'agent', content: 'x', timestamp: 'not-a-date' });
    expect(typeof msg.timestamp).toBe('number');
    expect(msg.timestamp as number).toBeGreaterThanOrEqual(before);
  });
});

describe('assistantTextOf', () => {
  test('字符串 / text blocks / 非 assistant 形状', () => {
    expect(assistantTextOf({ role: 'assistant', content: 'abc' })).toBe('abc');
    expect(
      assistantTextOf({
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '内部推理' },
          { type: 'text', text: '甲乙' },
          { type: 'text', text: '丙' },
        ],
      }),
    ).toBe('甲乙丙');
    expect(assistantTextOf(null)).toBe('');
    expect(assistantTextOf({ role: 'user', content: 'x' })).toBe('x');
  });
});

describe('isDuplicateAssistantAppend —— 不再复制 SDK 已写的那条', () => {
  const message = { role: 'agent' as const, content: '两条都改了，成片已重出。', timestamp: TS };

  test('⭐ 分支末端是同文 assistant ⇒ 判为副本（真机 2bbae61b 的场景）', () => {
    const lastEntry = {
      type: 'message',
      id: '9380424e',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: '两条都改了，成片已重出。' },
        ],
        usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0, totalTokens: 6 },
        stopReason: 'stop',
      },
    };
    expect(isDuplicateAssistantAppend(lastEntry, message)).toBe(true);
  });

  test('正文不同 / 末端不是 assistant / 自己不是 agent ⇒ 不判副本', () => {
    const base = {
      type: 'message',
      message: { role: 'assistant', content: [{ type: 'text', text: '另一段话' }] },
    };
    expect(isDuplicateAssistantAppend(base, message)).toBe(false);
    expect(
      isDuplicateAssistantAppend(
        { type: 'message', message: { role: 'user', content: '两条都改了，成片已重出。' } },
        message,
      ),
    ).toBe(false);
    expect(isDuplicateAssistantAppend(base, { ...message, role: 'user' })).toBe(false);
    expect(isDuplicateAssistantAppend(undefined, message)).toBe(false);
  });
});
