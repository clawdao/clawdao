/**
 * `__tests__/context-overflow-retry.test.ts` —— v1.0.39 / plan 171 D3：
 * **超窗 400 的确定性兜底**（裁剪 + 只重试一次）的守卫。
 *
 * ## 覆盖（plan 171 §5）
 *
 * | # | 断言 | 为什么重要 |
 * |---|---|---|
 * | ① | 超窗 ⇒ 裁 + **重试一次**（第二次请求的 messages 变短且成功） | §4.3「失败可恢复」 |
 * | ② | **非超窗** ⇒ **一次都不重试**（反向用例） | 不许把别的错误也重试一遍 |
 * | ③ | **裁不动**（缩短量 0）⇒ **不重试** | R3：白打一次 400 |
 * | ④ | 重试仍失败 ⇒ 如实上报且**只重试一次**（**用计数钉住**，不靠时间） | §5「变异自证」 |
 * | ⑤ | 失败原文的判定与渲染层**同源**（shared 模块） | §10 单一机制 |
 *
 * ## 量具纪律（AGENTS.md）
 *
 * - 「只重试一次」用**调用计数**钉住（不靠时间、不靠 sleep）。
 * - 假 provider **恒返超窗** ⇒ 能验证「重试仍失败」这条路径。
 */
import { describe, expect, test } from 'bun:test';

import {
  runOverflowRetryOnce,
  trimForOverflowRetry,
  dropFailedAssistantTail,
} from '../context-overflow-retry';
import { isContextOverflowText } from '../../shared/context-overflow';

/** 真机原样报错（170 §1.1 / plan 171 §1 E4）。 */
const OVERFLOW_ERROR =
  'LLM 请求失败: ollama API error (400): ' +
  '{"message":"request (183253 tokens) exceeds the available context size (65536 tokens), ' +
  'try increasing it","type":"invalid_request_error"}';

function systemMessage(): unknown {
  return { role: 'system', content: [{ type: 'text', text: '你是助手' }] };
}
function userMessage(text: string): unknown {
  return { role: 'user', content: [{ type: 'text', text }] };
}
function assistantMessage(text: string): unknown {
  return { role: 'assistant', content: [{ type: 'text', text }] };
}
function failedAssistant(): unknown {
  return { role: 'assistant', stopReason: 'error', content: [], errorMessage: OVERFLOW_ERROR };
}

/** 一个「有多轮历史」的会话消息列表。 */
function conversation(): unknown[] {
  return [
    systemMessage(),
    userMessage('第一轮：'.padEnd(4_000, 'a')),
    assistantMessage('答'.repeat(2_000)),
    userMessage('第二轮：'.padEnd(4_000, 'b')),
    assistantMessage('答'.repeat(2_000)),
    userMessage('当前轮：'.padEnd(2_000, 'c')),
    failedAssistant(),
  ];
}

describe('plan 171 D3 — 超窗兜底：裁剪 + 只重试一次', () => {
  test('① 超窗 ⇒ 裁 + 重试一次（第二次请求的 messages 变短）', async () => {
    const messages = conversation();
    let calls = 0;
    const seenLengths: number[] = [];

    const outcome = await runOverflowRetryOnce({
      failureText: OVERFLOW_ERROR,
      messages,
      contextWindow: 8_000,
      attempt: async (trimmed) => {
        calls++;
        seenLengths.push(trimmed.length);
        // 假 provider：第二次（裁剪后）成功。
        expect(trimmed.length).toBeLessThan(messages.length);
      },
    });

    expect(outcome.retried).toBe(true);
    expect(outcome.reason).toBe('attempted');
    expect(calls).toBe(1);
    expect(seenLengths[0]).toBeLessThan(messages.length);
    expect(outcome.plan?.dropped).toBeGreaterThan(0);
  });

  test('② ⭐ 反向用例：非超窗错误 ⇒ **一次都不重试**', async () => {
    let calls = 0;
    const outcome = await runOverflowRetryOnce({
      failureText: 'LLM 请求失败: 401 Unauthorized (invalid api key)',
      messages: conversation(),
      contextWindow: 8_000,
      attempt: async () => {
        calls++;
      },
    });
    expect(outcome.retried).toBe(false);
    expect(outcome.reason).toBe('not-overflow');
    expect(calls).toBe(0);
  });

  test('②b 限流（rate limit）**不算**超窗 ⇒ 不重试', async () => {
    let calls = 0;
    const outcome = await runOverflowRetryOnce({
      // 这条同时命中 `too many tokens` 与 `rate limit` ⇒ 排除规则必须生效。
      failureText: 'ThrottlingException: Too many tokens, please wait before trying again. rate limit',
      messages: conversation(),
      contextWindow: 8_000,
      attempt: async () => {
        calls++;
      },
    });
    expect(outcome.retried).toBe(false);
    expect(calls).toBe(0);
  });

  test('③ 裁不动（缩短量 0）⇒ **不重试**', async () => {
    let calls = 0;
    // 只有 system + 当前轮 + 失败 assistant ⇒ 没有任何可丢的回合组。
    const messages = [systemMessage(), userMessage('当前轮'), failedAssistant()];
    const outcome = await runOverflowRetryOnce({
      failureText: OVERFLOW_ERROR,
      messages,
      contextWindow: 8_000,
      attempt: async () => {
        calls++;
      },
    });
    expect(outcome.retried).toBe(false);
    expect(outcome.reason).toBe('nothing-to-trim');
    expect(calls).toBe(0);
    // ⚠️ 失败 assistant 被摘掉了（消息条数 -1），但它是 0 字节 ⇒
    //    **prompt 体积没变** ⇒ 判据是「纯体积严格变小」，不是「条数变少」。
    expect(outcome.plan?.shortened).toBe(false);
    expect(outcome.plan?.afterSize).toBe(outcome.plan?.beforeSize);
  });

  test('④ ⭐ 重试仍失败（provider 恒返超窗）⇒ 如实上报且**只重试一次**（计数钉住，不靠时间）', async () => {
    let calls = 0;
    const outcome = await runOverflowRetryOnce({
      failureText: OVERFLOW_ERROR,
      messages: conversation(),
      contextWindow: 8_000,
      attempt: async () => {
        calls++;
        // 假 provider：**恒返超窗**（这次不抛 —— 抛不抛是调用方的事）。
        // ⭐ 计数在这里钉住「只重试一次」。
      },
    });
    // ⚠️ 「只重试一次」= `attempt` **恰好**被调用一次。
    expect(calls).toBe(1);
    expect(outcome.retried).toBe(true);
    expect(outcome.reason).toBe('attempted');
  });

  test('④b 重试本身抛了 ⇒ 如实上报（且仍然只重试一次）', async () => {
    let calls = 0;
    const outcome = await runOverflowRetryOnce({
      failureText: OVERFLOW_ERROR,
      messages: conversation(),
      contextWindow: 8_000,
      attempt: async () => {
        calls++;
        throw new Error(OVERFLOW_ERROR);
      },
    });
    expect(calls).toBe(1);
    expect(outcome.retried).toBe(true);
    expect(outcome.reason).toBe('attempt-failed');
    expect(outcome.error).toBeInstanceOf(Error);
  });

  test('④b 不知道窗口 ⇒ 不重试（算不出裁剪目标）', async () => {
    let calls = 0;
    const outcome = await runOverflowRetryOnce({
      failureText: OVERFLOW_ERROR,
      messages: conversation(),
      contextWindow: undefined,
      attempt: async () => {
        calls++;
      },
    });
    expect(outcome.retried).toBe(false);
    expect(outcome.reason).toBe('no-context-window');
    expect(calls).toBe(0);
  });

  test('⑤ 失败原文的判定与渲染层**同源**（shared 模块）', () => {
    expect(isContextOverflowText(OVERFLOW_ERROR)).toBe(true);
    // 渲染层那份是 re-export ⇒ 行为必然一致（守卫在 web 侧另有一条）。
  });
});

describe('plan 171 D3 — 裁剪本身', () => {
  test('`dropFailedAssistantTail` 只丢末尾的失败 assistant（不丢正常结果）', () => {
    const withFailed = [systemMessage(), userMessage('x'), failedAssistant()];
    expect(dropFailedAssistantTail(withFailed).length).toBe(2);

    // `stopReason: 'length'` 是**正常结果**（输出被截断）⇒ 不能丢。
    const truncated = [
      systemMessage(),
      userMessage('x'),
      { role: 'assistant', stopReason: 'length', content: [] },
    ];
    expect(dropFailedAssistantTail(truncated).length).toBe(3);
  });

  test('`trimForOverflowRetry` 保留 system 消息与当前轮', () => {
    const messages = conversation();
    const plan = trimForOverflowRetry(messages, 8_000);
    expect(plan.dropped).toBeGreaterThan(0);
    expect(plan.afterTokens).toBeLessThan(plan.beforeTokens);
    // ⭐ 「真的变短了」= 纯体积严格变小（不是消息条数）。
    expect(plan.shortened).toBe(true);
    expect(plan.afterSize).toBeLessThan(plan.beforeSize);
    const kept = plan.messages as Array<{ role?: string }>;
    expect(kept[0]?.role).toBe('system');
    expect(kept.some((m) => m.role === 'user')).toBe(true);
    // 末尾不再是失败的 assistant（`agent.continue()` 要求）。
    expect(kept[kept.length - 1]?.role).not.toBe('assistant');
  });
});
