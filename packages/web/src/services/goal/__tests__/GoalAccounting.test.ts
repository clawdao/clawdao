import { describe, expect, it, vi } from 'vitest';
import { accountGoalTurnUsage } from '../GoalAccounting';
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

function makeService(goal: SessionGoal | null) {
  return {
    getGoal: vi.fn().mockResolvedValue(goal),
    accountUsage: vi.fn().mockResolvedValue({
      goal: goal ? { ...goal, tokensUsed: 120, timeUsedSeconds: 3 } : null,
      statusChanged: false,
    }),
  } as unknown as GoalService & {
    getGoal: ReturnType<typeof vi.fn>;
    accountUsage: ReturnType<typeof vi.fn>;
  };
}

describe('accountGoalTurnUsage', () => {
  it('accounts tokens and duration for active goal', async () => {
    const service = makeService(makeGoal());
    const outcome = await accountGoalTurnUsage('s-1', { totalTokens: 120 }, 3000, service);
    expect(outcome).not.toBeNull();
    expect(service.accountUsage).toHaveBeenCalledWith('s-1', 120, 3);
  });

  it('rounds fractional tokens and duration', async () => {
    const service = makeService(makeGoal());
    await accountGoalTurnUsage('s-1', { totalTokens: 120.6 }, 2500, service);
    expect(service.accountUsage).toHaveBeenCalledWith('s-1', 121, 3);
  });

  it('no-ops when there is no goal', async () => {
    const service = makeService(null);
    const outcome = await accountGoalTurnUsage('s-1', { totalTokens: 120 }, 3000, service);
    expect(outcome).toBeNull();
    expect(service.accountUsage).not.toHaveBeenCalled();
  });

  it('no-ops for non-active goal', async () => {
    const service = makeService(makeGoal({ status: 'paused' }));
    const outcome = await accountGoalTurnUsage('s-1', { totalTokens: 120 }, 3000, service);
    expect(outcome).toBeNull();
    expect(service.accountUsage).not.toHaveBeenCalled();
  });

  it('treats missing usage as 0 tokens', async () => {
    const service = makeService(makeGoal());
    await accountGoalTurnUsage('s-1', undefined, 1500, service);
    expect(service.accountUsage).toHaveBeenCalledWith('s-1', 0, 2);
  });

  it('swallows errors and returns null', async () => {
    const service = makeService(makeGoal());
    service.accountUsage.mockRejectedValueOnce(new Error('db gone'));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const outcome = await accountGoalTurnUsage('s-1', { totalTokens: 1 }, 0, service);
    expect(outcome).toBeNull();
    warnSpy.mockRestore();
  });
});
