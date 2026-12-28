/**
 * LlmHandler unit tests.
 *
 * Tests cover:
 * - Successful LLM call with reply
 * - No provider configured → graceful error message
 * - processUserInput throws → caught and returned as error reply
 * - LLM returns <<tasks>> → tasks propagated to result
 * - LLM returns <<switch>> → command propagated to result
 *
 * All LLM API calls are mocked at the ceo-chat-service and modelResolver level.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntentResult } from '../../../../orgs/director-core';
import type { HandlerContext } from '../../intent-classifier';

// ---------------------------------------------------------------------------
// Mocks — hoisted before imports
// ---------------------------------------------------------------------------

const mockResolveModelConfig = vi.hoisted(() =>
  vi.fn(() => ({
    entry: {
      id: 'test-entry',
      name: 'TestProvider',
      type: 'llm' as const,
      category: 'api' as const,
      models: ['test-model'],
      defaultModel: 'test-model',
      enabled: true,
    },
    model: 'test-model',
    category: 'api' as const,
  })),
);

const mockToProviderConfig = vi.hoisted(() =>
  vi.fn(() => ({
    id: 'test-provider',
    name: 'TestProvider',
    category: 'llm' as const,
    models: ['test-model'],
    defaultModel: 'test-model',
    enabled: true,
  })),
);

const mockProcessUserInput = vi.hoisted(() =>
  vi.fn(() =>
    Promise.resolve({
      reply: '这是 LLM 的回复。',
    } as any),
  ),
);

const mockBuildCeoSystemPrompt = vi.hoisted(() => vi.fn(() => 'mock system prompt'));

vi.mock('../../../../services/llm/resolver', () => ({
  resolveModelConfig: mockResolveModelConfig,
}));

vi.mock('../../../../services/llm/catalog', () => ({
  toProviderConfig: mockToProviderConfig,
}));

vi.mock('../../ceo-chat-service', () => ({
  processUserInput: mockProcessUserInput,
  buildCeoSystemPrompt: mockBuildCeoSystemPrompt,
}));

// ---------------------------------------------------------------------------
// Subject under test (imported after mocks)
// ---------------------------------------------------------------------------

import { LlmHandler } from '../llm-handler';
import { GATEWAY_BUBBLE_COPY, resolveGatewayFailure } from '../../../../services/llm/llmSetupPrompt';
import type { Employee } from '@clawdao/shared-types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const mockEmployees: Employee[] = [
  {
    id: 'emp-1',
    orgId: 'org-1',
    name: '大壮',
    role: 'member',
    description: '前端开发',

    status: 'ready',
    avatarType: 'none',
    capabilities: [],
    knowledgeBaseIds: [],
    channels: [],
    createdAt: '2024-01-01',
    updatedAt: '2024-01-01',
  },
];

const llmIntent: IntentResult = {
  intentType: 'LLM_FALLBACK',
  params: { text: '你好' },
  confidence: 0.9,
};

const baseContext: HandlerContext = {
  text: '你好',
  employees: mockEmployees,
  ceo: null,
  modelState: { entries: [], activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {}, validationStatus: {} },
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('LlmHandler', () => {
  const handler = new LlmHandler();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return LLM reply when provider and model are resolved', async () => {
    const result = await handler.handle(llmIntent, baseContext);

    expect(result.type).toBe('LLM_FALLBACK');
    expect(result.reply).toBe('这是 LLM 的回复。');
    expect(result.llmCalled).toBe(true);
    expect(mockProcessUserInput).toHaveBeenCalledTimes(1);
    expect(mockBuildCeoSystemPrompt).toHaveBeenCalledTimes(1);
  });

  // 2026-10-11：断言从「逐字文案」改成**行为** ——
  // 写死整句的那种断言，改文案就得改测试，而测试并不能保证用户不被误导。
  it('no provider ⇒ 引导，但**已登录用户不得被引导去登录**', async () => {
    mockResolveModelConfig.mockReturnValueOnce(null as any);

    const loggedIn = await handler.handle(llmIntent, { ...baseContext, loggedIn: true });
    expect({ type: loggedIn.type, llmCalled: loggedIn.llmCalled }).toEqual({
      type: 'LLM_FALLBACK', llmCalled: false,
    });
    expect(mockProcessUserInput).not.toHaveBeenCalled();

    // 真的一条条目都没有 ⇒ 该说「去配模型」；已登录就**不许**再提登录
    expect({ mentionsLogin: loggedIn.reply.includes('登录') }).toEqual({ mentionsLogin: false });
    expect({ saysConfigureModel: /模型/.test(loggedIn.reply) }).toEqual({ saysConfigureModel: true });

    // 反向对照：真的没登录 ⇒ 必须提登录
    mockResolveModelConfig.mockReturnValueOnce(null as any);
    const loggedOut = await handler.handle(llmIntent, { ...baseContext, loggedIn: false });
    expect({ mentionsLogin: loggedOut.reply.includes('登录') }).toEqual({ mentionsLogin: true });
  });

  it('should replace a raw "No API key" gateway error with a guided bubble', async () => {
    const rawError = 'Gateway error: 500 Internal Server Error — No API key found for openai-codex.';
    mockProcessUserInput.mockRejectedValueOnce(new Error(rawError));

    const result = await handler.handle(llmIntent, baseContext);

    // ⚠️ Δ90：这里**曾经**断言一个手写的期望串
    //   `❌ 尚未配置可用的大模型，已为你打开配置引导。`
    //   而那句文案在 Δ65 已被**废弃**（`gatewayBubbleCopyCoverage.test.ts`
    //   就是守「精确字符串不得再出现」的守卫）⇒ 这条测试从那时起就是红的。
    //   而**客户端测试从不在任何 CI 里跑**（`release.yml` 没有 test job，
    //   `build` 链路也不调 `test` —— 只有 `tsc` 进了 build），
    //   所以这个破口一直没被发现，直到 Δ90 第一次跑全量 316 个文件。
    //
    //   改法不是「把期望串抄成新的那句」—— 那是把 Δ68 的教训再犯一次：
    //   **只会匹配字面量的断言，挡不住同义的另一种说法**，
    //   下次改文案它又会红一次。正确做法是**从单一来源推导**：
    //   handler 走的就是 `resolveGatewayFailure` → `GATEWAY_BUBBLE_COPY[reason]`，
    //   断言必须挂在**同一条机制**上。
    const { isGuided, reason } = resolveGatewayFailure(rawError);
    expect(isGuided, '前置：这条报错应当被判为「可引导」——否则下面验的不是引导路径').toBe(true);
    expect(reason, '前置：可引导就必须给出 reason，否则 handler 只能落回兜底文案').toBeTruthy();

    expect(result.reply).toBe(GATEWAY_BUBBLE_COPY[reason],
      'handler 没用单一来源里登记的那句文案 —— 它要么自己抄了一份，要么落进了兜底');
    expect(result.reply).not.toContain('No API key');
    expect(result.llmCalled).toBe(false);
  });

  it('should catch and return errors from processUserInput', async () => {
    mockProcessUserInput.mockRejectedValueOnce(new Error('API timeout'));

    const result = await handler.handle(llmIntent, baseContext);

    expect(result.reply).toContain('处理失败');
    expect(result.reply).toContain('API timeout');
    expect(result.llmCalled).toBe(false);
  });

  it('⭐⭐ v1.0.33 / fix-39：LLM 返回 <<tasks>> 时**不得**再产出可执行任务', async () => {
    // ⚠️⚠️ 这条用例的**方向被 fix-39 反转了**。
    //
    // 旧版（2026-10-28 之前）：「LLM 返回 <<tasks>> ⇒ tasks 被透传出去」
    //   ⇒ 那正是「CEO 派工的前端链路」⇒ 它与 sidecar 的 `dispatch_to_employee`
    //     并存 ⇒ 同一个任务被做两遍（真机：同一目标被派 12 次）。
    //
    // ⇒ 现在：CEO 派工**只有** sidecar 原生工具一条 ⇒ 前端**不产出**任何任务。
    //   （模型若仍吐出旧标签，`stripRetiredDispatchTags()` 会无条件剥掉它，
    //     且剥除次数会被记进 `[ceo-turn]` 日志的 `retiredTags=`。）
    const tasks = [
      { id: 'task-1', description: '研究市场数据', status: 'pending' as const },
      { id: 'task-2', description: '撰写分析报告', status: 'pending' as const },
    ];
    mockProcessUserInput.mockResolvedValueOnce({
      reply: '好的，已安排任务。',
      tasks,
    });

    const result = await handler.handle(llmIntent, baseContext);

    // ⭐ 不得产出可执行任务
    expect((result as { tasks?: unknown }).tasks).toBeUndefined();
    expect(result.reply).toBe('好的，已安排任务。');
  });

  it('should propagate switch command when LLM returns <<switch>>', async () => {
    mockProcessUserInput.mockResolvedValueOnce({
      reply: '已切换到大壮。',
      command: { employeeId: 'emp-1' },
    });

    const result = await handler.handle(llmIntent, baseContext);

    expect(result.command).toEqual({ employeeId: 'emp-1' });
    expect(result.reply).toBe('已切换到大壮。');
  });

  // v1.0.27-pi bug 022 — when the user clicks 停止, the FE's
  // `abortController.abort()` tears down the in-flight fetch and
  // the browser throws a typed abort error. The handler MUST
  // re-throw so useCeoChat's wasAborted detection can paint
  // "⏹ 已停止" instead of leaking a raw "处理失败: Fetch is aborted"
  // reply that the user sees as the LLM's response.
  describe('v1.0.27-pi bug 022 — cancel propagation', () => {
    it('re-throws DOMException-shaped AbortError (name === "AbortError")', async () => {
      const abortErr = Object.assign(new Error('This operation was aborted'), {
        name: 'AbortError',
      });
      mockProcessUserInput.mockRejectedValueOnce(abortErr);

      await expect(handler.handle(llmIntent, baseContext)).rejects.toMatchObject({
        name: 'AbortError',
      });
    });

    it('re-throws Chrome-style "TypeError: Fetch is aborted"', async () => {
      const abortErr = Object.assign(new Error('Fetch is aborted'), {
        name: 'TypeError',
      });
      mockProcessUserInput.mockRejectedValueOnce(abortErr);

      await expect(handler.handle(llmIntent, baseContext)).rejects.toMatchObject({
        name: 'TypeError',
        message: expect.stringContaining('Fetch is aborted'),
      });
    });

    it('re-throws Chrome-style "TypeError: Failed to fetch"', async () => {
      const abortErr = Object.assign(new Error('Failed to fetch'), {
        name: 'TypeError',
      });
      mockProcessUserInput.mockRejectedValueOnce(abortErr);

      await expect(handler.handle(llmIntent, baseContext)).rejects.toMatchObject({
        name: 'TypeError',
      });
    });

    it('re-throws wrapped error with cause.name === "AbortError"', async () => {
      const inner = Object.assign(new Error('inner'), { name: 'AbortError' });
      const outer = new Error('outer wrapper');
      (outer as any).cause = inner;
      mockProcessUserInput.mockRejectedValueOnce(outer);

      await expect(handler.handle(llmIntent, baseContext)).rejects.toBe(outer);
    });

    it('still wraps genuine errors as "处理失败" (not aborts)', async () => {
      mockProcessUserInput.mockRejectedValueOnce(new Error('real API error'));

      const result = await handler.handle(llmIntent, baseContext);

      expect(result.reply).toBe('处理失败: real API error');
      expect(result.llmCalled).toBe(false);
    });
  });
});
