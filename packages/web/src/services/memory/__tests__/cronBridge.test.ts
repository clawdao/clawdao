/**
 * services/memory/__tests__/cronBridge.test.ts — v1.0.28 Dreaming U2 集成
 * + v1.0.38 / plan 166 W2-6（空间 L4 AI 整理的 tick 分发）。
 *
 * 只覆盖本阶段新增的分发路径：memory:dreaming-tick → dreaming orchestrator、
 * space:ai-organize-tick → 空间 AI 整理（频率门在 sidecar `space_ai_due`）。
 * 既有三个 case（consolidate / evict / sweep）由各自模块的测试锁定。
 */

import { describe, it, expect, vi } from 'vitest';

const { mockRunDreaming } = vi.hoisted(() => ({ mockRunDreaming: vi.fn(async () => null) }));
// ⭐ v1.0.38 / plan 166 §4.29（S3）—— 定时整理改走**后台派工**（maybeDispatchSpaceAiOrganize）
const { mockMaybeDispatchSpaceAi } = vi.hoisted(() => ({
  mockMaybeDispatchSpaceAi: vi.fn(async () => ({ ran: false, reason: 'within-window' })),
}));
// ⭐ v1.0.38 / plan 166 W2-3 —— L2 轻量分类（默认关；服务端判「开着且有候选」）
const { mockMaybeRunClassify } = vi.hoisted(() => ({
  mockMaybeRunClassify: vi.fn(async () => ({ ran: false, reason: 'disabled' })),
}));

vi.mock('../dreaming/orchestrator', () => ({ runDreaming: mockRunDreaming }));
vi.mock('../consolidator', () => ({ runDailyConsolidation: vi.fn() }));
vi.mock('../retention', () => ({ evictExpired: vi.fn() }));
vi.mock('../sessionHooks', () => ({ onSessionEnd: vi.fn() }));
// ⭐ 动态 import 的目标模块（`../space/spaceAiDispatch`，相对 cronBridge）
vi.mock('../../space/spaceAiDispatch', () => ({
  maybeDispatchSpaceAiOrganize: mockMaybeDispatchSpaceAi,
}));
vi.mock('../../space/spaceAiClassify', () => ({
  maybeRunSpaceAiClassify: mockMaybeRunClassify,
}));

import { handleEvent } from '../cronBridge';
import type { DreamingDeps } from '../dreaming/orchestrator';

describe('cronBridge — memory:dreaming-tick 分发', () => {
  it('tick 事件调起 orchestrator，透传 LLM 凭证解析器，dream_runs 落行由 orchestrator 负责', async () => {
    mockRunDreaming.mockClear();
    const creds = { provider: 'openai', model: 'gpt-test' };
    await handleEvent(
      { type: 'memory:dreaming-tick', timestamp: new Date().toISOString() },
      () => [],
      () => creds,
    );
    expect(mockRunDreaming).toHaveBeenCalledTimes(1);
    const deps = mockRunDreaming.mock.calls[0][0] as DreamingDeps;
    expect(deps.resolveLlm?.()).toEqual(creds);
  });

  it('无凭证回调时 resolveLlm 解析为 null', async () => {
    mockRunDreaming.mockClear();
    await handleEvent(
      { type: 'memory:dreaming-tick', timestamp: new Date().toISOString() },
      () => [],
    );
    const deps = mockRunDreaming.mock.calls[0][0] as DreamingDeps;
    expect(deps.resolveLlm?.()).toBeNull();
  });
});

describe('cronBridge — space:ai-organize-tick 分发（plan 166 W2-6 / §4.29 S3）', () => {
  it('⭐ tick 真的调起空间整理（后台派工路径），L2 分类先跑', async () => {
    mockMaybeDispatchSpaceAi.mockClear();
    mockMaybeRunClassify.mockClear();
    const creds = { provider: 'openai', model: 'gpt-test' };
    await handleEvent(
      { type: 'space:ai-organize-tick', timestamp: new Date().toISOString() },
      () => [],
      () => creds,
    );
    expect(mockMaybeRunClassify).toHaveBeenCalledTimes(1);
    expect(mockMaybeDispatchSpaceAi).toHaveBeenCalledTimes(1);
  });

  it('⭐ L2 分类先于派工（让派工用上刚写的缓存摘要）', async () => {
    mockMaybeDispatchSpaceAi.mockClear();
    mockMaybeRunClassify.mockClear();
    const order: string[] = [];
    mockMaybeRunClassify.mockImplementationOnce(async () => {
      order.push('l2');
      return { ran: false, reason: 'disabled' };
    });
    mockMaybeDispatchSpaceAi.mockImplementationOnce(async () => {
      order.push('dispatch');
      return { ran: false, reason: 'within-window' };
    });
    await handleEvent(
      { type: 'space:ai-organize-tick', timestamp: new Date().toISOString() },
      () => [],
      () => ({ provider: 'openai' }),
    );
    expect(order).toEqual(['l2', 'dispatch']);
  });

  it('⭐ 别的 tick 不会误触发空间整理 / 分类', async () => {
    mockMaybeDispatchSpaceAi.mockClear();
    mockMaybeRunClassify.mockClear();
    await handleEvent(
      { type: 'memory:dreaming-tick', timestamp: new Date().toISOString() },
      () => [],
      () => ({ provider: 'openai' }),
    );
    expect(mockMaybeDispatchSpaceAi).not.toHaveBeenCalled();
    expect(mockMaybeRunClassify).not.toHaveBeenCalled();
  });
});
