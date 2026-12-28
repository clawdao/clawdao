/**
 * `__tests__/context-estimate-tools.test.ts` —— v1.0.39 / plan 171 D2：
 * **估算必须把 tools 算进去**的守卫。
 *
 * ## 覆盖（plan 171 §5）
 *
 * | # | 断言 | 为什么重要 |
 * |---|---|---|
 * | ① | `estimateMessagesTotalTokens(messages, tools)` **严格大于**不含 tools 的值 | provider 按 `prompt + tools` 判超窗 |
 * | ② | `estimateSdkContextTokens(messages, tools)` 的 `effectiveTokens` **严格大于** `tokens` | 同上（SDK 口径那一项保持不变） |
 * | ③ | tools 为空 ⇒ 与今天**逐字一致**（零回归） | 两条口径都要覆盖，不许只改一条 |
 * | ④ | `pickContextForHeadroom` 把 tools 算进 headroom | 裁剪点选得对不对 |
 *
 * ## 量具纪律（AGENTS.md）
 *
 * 「tools 为空 ⇒ 逐字一致」这条**不许写死历史值** ⇒ 用
 * `estimateMessagesTotalTokens(messages)`（**不带** tools 的调用）与
 * `estimateMessagesTotalTokens(messages, undefined)` 对比 —— 即「今天怎么调，
 * 今天还是怎么调」。
 */
import { describe, expect, test } from 'bun:test';

import {
  estimateMessagesTotalTokens,
  estimateToolsTokens,
  CHARS_PER_TOKEN,
} from '../context-trim';
import {
  estimateSdkContextTokens,
  computeOutputHeadroom,
  computeEffectiveHeadroom,
  pickContextForHeadroom,
  MIN_OUTPUT_BUDGET_TOKENS,
} from '../sdk-context-budget';

/** 一组像样的工具 schema（模拟 provider 真正收到的那份）。 */
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read',
      description: 'Read a file from disk. '.repeat(20),
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, limit: { type: 'number' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bash',
      description: 'Run a shell command. '.repeat(20),
      parameters: { type: 'object', properties: { cmd: { type: 'string' } } },
    },
  },
];

function userMessage(text: string): unknown {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function assistantMessage(text: string): unknown {
  return { role: 'assistant', content: [{ type: 'text', text }] };
}

describe('plan 171 D2 — 估算含 tools', () => {
  test('① `estimateMessagesTotalTokens` 带 tools ⇒ 严格大于不带 tools', () => {
    const messages = [userMessage('hello'), assistantMessage('hi')];
    const withoutTools = estimateMessagesTotalTokens(messages);
    const withTools = estimateMessagesTotalTokens(messages, TOOLS);
    expect(withTools).toBeGreaterThan(withoutTools);
    // ⭐ 差值就是 tools 的估算（口径自洽）。
    expect(withTools - withoutTools).toBe(estimateToolsTokens(TOOLS));
    expect(estimateToolsTokens(TOOLS)).toBeGreaterThan(0);
  });

  test('①b tools 为空 / 缺省 ⇒ 与今天**逐字一致**（零回归）', () => {
    const messages = [userMessage('hello'), assistantMessage('hi')];
    const today = estimateMessagesTotalTokens(messages);
    expect(estimateMessagesTotalTokens(messages, undefined)).toBe(today);
    expect(estimateMessagesTotalTokens(messages, [])).toBe(today);
    expect(estimateMessagesTotalTokens(messages, null)).toBe(today);
    expect(estimateToolsTokens(undefined)).toBe(0);
    expect(estimateToolsTokens([])).toBe(0);
  });

  test('①c `estimateToolsTokens` 的口径 = chars / CHARS_PER_TOKEN', () => {
    const chars = JSON.stringify(TOOLS).length;
    expect(estimateToolsTokens(TOOLS)).toBe(Math.ceil(chars / CHARS_PER_TOKEN));
  });

  test('② `estimateSdkContextTokens` 的 `effectiveTokens` 严格大于 `tokens`', () => {
    const messages = [userMessage('hello'), assistantMessage('hi')];
    const withoutTools = estimateSdkContextTokens(messages);
    const withTools = estimateSdkContextTokens(messages, TOOLS);
    // ⚠️ SDK 口径那一项**不变**（它逐字复刻 SDK ⇒ 不许被 tools 污染）。
    expect(withTools.tokens).toBe(withoutTools.tokens);
    expect(withTools.toolsTokens).toBeGreaterThan(0);
    expect(withTools.effectiveTokens).toBeGreaterThan(withTools.tokens);
    expect(withTools.effectiveTokens).toBe(withTools.tokens + withTools.toolsTokens);
  });

  test('②b SDK 口径的 tools 为空 ⇒ 与今天**逐字一致**', () => {
    const messages = [userMessage('hello'), assistantMessage('hi')];
    const today = estimateSdkContextTokens(messages);
    const empty = estimateSdkContextTokens(messages, []);
    expect(empty.tokens).toBe(today.tokens);
    expect(empty.toolsTokens).toBe(0);
    expect(empty.effectiveTokens).toBe(today.tokens);
    // ⭐ 两个 headroom 口径此时也逐字一致。
    expect(computeEffectiveHeadroom(128_000, empty)).toBe(computeOutputHeadroom(128_000, today));
  });

  test('③ `pickContextForHeadroom` 把 tools 算进 headroom（⇒ 裁得更狠）', () => {
    const messages = [
      userMessage('第一轮：'.padEnd(4_000, 'a')),
      assistantMessage('答'.repeat(2_000)),
      userMessage('第二轮：'.padEnd(4_000, 'b')),
      assistantMessage('答'.repeat(2_000)),
      userMessage('当前轮'),
    ];
    const window = 4_000;
    const withoutTools = pickContextForHeadroom(messages, window, MIN_OUTPUT_BUDGET_TOKENS);
    const withTools = pickContextForHeadroom(messages, window, MIN_OUTPUT_BUDGET_TOKENS, TOOLS);
    // 同样的窗口，带 tools ⇒ 可用空间更少 ⇒ 裁掉的回合更多（或至少水位更低）。
    expect(withTools.estimate.effectiveTokens).toBeGreaterThan(
      withoutTools.estimate.effectiveTokens,
    );
  });

  test('③b `pickContextForHeadroom` 的 tools 为空 ⇒ 与今天逐字一致', () => {
    const messages = [userMessage('第一轮'), assistantMessage('答'), userMessage('当前轮')];
    const today = pickContextForHeadroom(messages, 128_000, MIN_OUTPUT_BUDGET_TOKENS);
    const empty = pickContextForHeadroom(messages, 128_000, MIN_OUTPUT_BUDGET_TOKENS, []);
    expect(empty.messages).toEqual(today.messages);
    expect(empty.headroom).toBe(today.headroom);
    expect(empty.estimate.tokens).toBe(today.estimate.tokens);
  });
});
