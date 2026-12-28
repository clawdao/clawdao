import { describe, expect, it, vi } from 'vitest';
import { GoalContinuation, type EngineStatusChange } from '../GoalContinuation';
import type { GoalService } from '../GoalService';
import type { SessionGoal } from '../types';

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    sessionId: 's-1',
    goalId: 'g-1',
    objective: 'obj',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeHarness(goal: SessionGoal | null, deferred = false) {
  const sendSystemMessage = vi
    .fn<(s: string, t: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const listeners: Array<(c: EngineStatusChange) => void> = [];
  const service = {
    getGoal: vi.fn().mockResolvedValue(goal),
    hasDeferral: vi.fn().mockResolvedValue(deferred),
  } as unknown as GoalService;
  const continuation = new GoalContinuation(service, sendSystemMessage, (listener) => {
    listeners.push(listener);
    return () => listeners.splice(listeners.indexOf(listener), 1);
  });
  continuation.start();
  const emit = async (change: EngineStatusChange) => {
    for (const l of listeners) l(change);
    // 等 onSessionIdle 的 microtask 链跑完
    await new Promise((r) => setTimeout(r, 0));
  };
  const emitIdle = (sessionId: string) =>
    emit({ sessionId, previous: 'streaming', current: 'idle' });
  return { sendSystemMessage, service, emit, emitIdle, continuation };
}

describe('GoalContinuation', () => {
  it('sends continuation steering when active goal exists', async () => {
    const { sendSystemMessage, emitIdle } = makeHarness(makeGoal());
    await emitIdle('s-1');
    expect(sendSystemMessage).toHaveBeenCalledTimes(1);
    const [sessionId, text] = sendSystemMessage.mock.calls[0];
    expect(sessionId).toBe('s-1');
    expect(text).toContain('Continue working toward the active goal.');
  });

  it('does nothing when no goal exists', async () => {
    const { sendSystemMessage, emitIdle } = makeHarness(null);
    await emitIdle('s-1');
    expect(sendSystemMessage).not.toHaveBeenCalled();
  });

  it('does nothing for non-active goal', async () => {
    const { sendSystemMessage, emitIdle } = makeHarness(makeGoal({ status: 'complete' }));
    await emitIdle('s-1');
    expect(sendSystemMessage).not.toHaveBeenCalled();
  });

  it('respects deferral', async () => {
    const { sendSystemMessage, emitIdle } = makeHarness(makeGoal(), true);
    await emitIdle('s-1');
    expect(sendSystemMessage).not.toHaveBeenCalled();
  });

  it('appends budget warning at >= 80% usage', async () => {
    const goal = makeGoal({ tokenBudget: 1000, tokensUsed: 850 });
    const { sendSystemMessage, emitIdle } = makeHarness(goal);
    await emitIdle('s-1');
    const text = sendSystemMessage.mock.calls[0][1];
    expect(text).toContain('Goal budget warning.');
  });

  it('no budget warning below 80%', async () => {
    const goal = makeGoal({ tokenBudget: 1000, tokensUsed: 100 });
    const { sendSystemMessage, emitIdle } = makeHarness(goal);
    await emitIdle('s-1');
    const text = sendSystemMessage.mock.calls[0][1];
    expect(text).not.toContain('Goal budget warning.');
  });

  it('stops reacting after stop()', async () => {
    const { sendSystemMessage, emitIdle, continuation } = makeHarness(makeGoal());
    continuation.stop();
    await emitIdle('s-1');
    expect(sendSystemMessage).not.toHaveBeenCalled();
  });

  it('ignores non-idle status changes', async () => {
    const { sendSystemMessage, emit } = makeHarness(makeGoal());
    await emit({ sessionId: 's-1', previous: 'idle', current: 'streaming' });
    expect(sendSystemMessage).not.toHaveBeenCalled();
  });
});
