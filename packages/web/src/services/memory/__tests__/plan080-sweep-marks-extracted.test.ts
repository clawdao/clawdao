/**
 * services/memory/__tests__/plan080-sweep-marks-extracted.test.ts —— v1.0.34 / plan 080
 *
 * 「sweep 成功提取后必须记账」。
 *
 * 旧实现从不更新 `lastExtractedAt`（注释声称 App.tsx 会补 —— **实测是假的**，
 * 那里只有一句 `void markSessionExtracted;`）⇒ 每个 tick 把所有 idle 会话
 * **重复提取一遍** ⇒ 真机 LLM 白烧 + 控制台 ENOENT ×744 的一半。
 *
 * ⇒ 判据：成功一单调一次 `onExtracted(sessionId)`；**失败不记账**（下一轮重试）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockOnSessionEnd } = vi.hoisted(() => ({ mockOnSessionEnd: vi.fn() }));

vi.mock('../sessionHooks', () => ({ onSessionEnd: mockOnSessionEnd }));
vi.mock('../consolidator', () => ({ runDailyConsolidation: vi.fn() }));
vi.mock('../retention', () => ({ evictExpired: vi.fn() }));
vi.mock('../dreaming/orchestrator', () => ({ runDreaming: vi.fn() }));

import { handleEvent } from '../cronBridge';
import type { Session } from '../../../store/sessionSlice';

const HOUR = 60 * 60 * 1000;

function makeSession(id: string): Session {
  return {
    id,
    title: `会话 ${id}`,
    agentIds: ['ceo'],
    messages: [{ role: 'user', content: '你好', timestamp: new Date(Date.now() - 2 * HOUR).toISOString() }],
    createdAt: new Date(Date.now() - 3 * HOUR).toISOString(),
    updatedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
  } as unknown as Session;
}

const SWEEP_EVENT = {
  type: 'memory:session-extract-sweep' as const,
  timestamp: new Date().toISOString(),
};

describe('plan080 / sweep 记账', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockOnSessionEnd.mockResolvedValue(undefined);
  });

  it('成功提取一单 ⇒ 调一次 onExtracted(sessionId)', async () => {
    const onExtracted = vi.fn();

    await handleEvent(SWEEP_EVENT, () => [makeSession('s1')], () => ({}), onExtracted);

    expect(mockOnSessionEnd).toHaveBeenCalledTimes(1);
    expect(onExtracted).toHaveBeenCalledTimes(1);
    expect(onExtracted).toHaveBeenCalledWith('s1');
  });

  it('提取抛错 ⇒ **不**记账（保持原样，下一轮重试）', async () => {
    mockOnSessionEnd.mockRejectedValue(new Error('boom'));
    const onExtracted = vi.fn();

    await handleEvent(SWEEP_EVENT, () => [makeSession('s1')], () => ({}), onExtracted);

    expect(onExtracted).not.toHaveBeenCalled();
  });

  it('已是最新（lastExtractedAt 晚于最后一条消息）⇒ 直接跳过、不调 LLM', async () => {
    const session = makeSession('s1');
    (session as unknown as { lastExtractedAt: string }).lastExtractedAt = new Date().toISOString();
    const onExtracted = vi.fn();

    await handleEvent(SWEEP_EVENT, () => [session], () => ({}), onExtracted);

    expect(mockOnSessionEnd).not.toHaveBeenCalled();
    expect(onExtracted).not.toHaveBeenCalled();
  });

  it('不传 onExtracted 也不炸（两参数的旧调用点/测试仍然绿）', async () => {
    await expect(
      handleEvent(SWEEP_EVENT, () => [makeSession('s1')], () => ({})),
    ).resolves.toBeUndefined();
    expect(mockOnSessionEnd).toHaveBeenCalledTimes(1);
  });

  it('onExtracted 自己抛错不会打断 sweep（只是记一条 warn）', async () => {
    const onExtracted = vi.fn(() => {
      throw new Error('dispatch failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      handleEvent(SWEEP_EVENT, () => [makeSession('s1')], () => ({}), onExtracted),
    ).resolves.toBeUndefined();

    expect(onExtracted).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
