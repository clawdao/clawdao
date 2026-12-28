/**
 * v1.0.26 — plan 30 §8.2 测试场景 4：Goal + Plan 集成。
 *
 * create_goal 带 planSteps → Redux 同时存在 goal + plan →
 * continuation 提示词包含 plan 进度。
 */
import { describe, expect, it, vi } from 'vitest';
import { createGoalTools } from '../mcp-tools';
import { GoalSteering } from '../GoalSteering';
import { GoalContinuation, type EngineStatusChange } from '../GoalContinuation';
import type { GoalService } from '../GoalService';
import type { SessionGoal } from '../types';
import { store } from '../../../store';
import { selectCurrentPlan } from '../../../store/slices/planSlice';

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    sessionId: 's-integration',
    goalId: 'g-1',
    objective: '整理项目文档结构',
    status: 'active',
    tokenBudget: 5000,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeService(goal: SessionGoal | null) {
  return {
    createGoal: vi.fn().mockResolvedValue(goal),
    getGoal: vi.fn().mockResolvedValue(goal),
    hasDeferral: vi.fn().mockResolvedValue(false),
  } as unknown as GoalService;
}

describe('Goal + Plan integration (plan 30 §8.2 scenario 4)', () => {
  it('plan steps land in planSlice via bridge', async () => {
    const goal = makeGoal();
    const planSteps = [
      { step: '分析现有结构', status: 'in_progress' as const },
      { step: '抽取公共代码', status: 'pending' as const },
    ];
    const { emitPlanUpdated } = await import('../../plan/planBridge');
    emitPlanUpdated(goal.sessionId, { plan: planSteps });
    const current = selectCurrentPlan(store.getState(), goal.sessionId);
    expect(current?.plan).toHaveLength(2);
    expect(current?.plan[0].status).toBe('in_progress');
  });

  it('continuation prompt includes plan progress snapshot', async () => {
    const goal = makeGoal();
    const sendSystemMessage = vi
      .fn<(s: string, t: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    const listeners: Array<(c: EngineStatusChange) => void> = [];
    const service = makeService(goal);
    const continuation = new GoalContinuation(service, sendSystemMessage, (l) => {
      listeners.push(l);
      return () => undefined;
    });
    continuation.start();
    for (const l of listeners) {
      l({ sessionId: goal.sessionId, previous: 'streaming', current: 'idle' });
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(sendSystemMessage).toHaveBeenCalledTimes(1);
    const text = sendSystemMessage.mock.calls[0][1];
    expect(text).toContain('Plan progress:');
    expect(text).toContain('分析现有结构');
    expect(text).toContain('Completed: 0');
    expect(text).toContain('Current: "分析现有结构"');
    continuation.stop();
  });

  it('create_goal tool validates plan_steps with update_plan rules', async () => {
    const service = {
      createGoal: vi.fn().mockResolvedValue(makeGoal()),
      getGoal: vi.fn(),
      updateGoal: vi.fn(),
    } as unknown as GoalService & { createGoal: ReturnType<typeof vi.fn> };
    const tools = createGoalTools(service);
    const createTool = tools.find((t) => t.definition.name === 'create_goal')!;
    // ⭐ fix-32 W1：多个 in_progress **不再**被拒（归一化取代硬拒）⇒
    // 真正的「坏计划」是**硬错误**那类（空 step / 非法 status / 空数组）。
    const bad = await createTool.handler({
      name: 'create_goal',
      arguments: {
        objective: 'x',
        plan_steps: [{ step: 'a', status: 'done' }],
      },
      sessionId: 's-x',
    });
    expect(bad.ok).toBe(false);
    expect(service.createGoal).not.toHaveBeenCalled();
    const good = await createTool.handler({
      name: 'create_goal',
      arguments: {
        objective: 'x',
        plan_steps: [{ step: 'a', status: 'in_progress' }],
      },
      sessionId: 's-x',
    });
    expect(good.ok).toBe(true);
    expect(service.createGoal).toHaveBeenCalledWith('s-x', 'x', undefined, [
      { step: 'a', status: 'in_progress' },
    ]);
  });

  it('⭐ fix-32 W1：多个 in_progress 的 plan_steps 被**归一化**（不是拒绝）', async () => {
    const service = {
      createGoal: vi.fn().mockResolvedValue(makeGoal()),
      getGoal: vi.fn(),
      updateGoal: vi.fn(),
    } as unknown as GoalService & { createGoal: ReturnType<typeof vi.fn> };
    const tools = createGoalTools(service);
    const createTool = tools.find((t) => t.definition.name === 'create_goal')!;
    const r = await createTool.handler({
      name: 'create_goal',
      arguments: {
        objective: 'x',
        plan_steps: [
          { step: 'a', status: 'in_progress' },
          { step: 'b', status: 'in_progress' },
        ],
      },
      sessionId: 's-x',
    });
    expect(r.ok).toBe(true);
    expect(service.createGoal).toHaveBeenCalledWith('s-x', 'x', undefined, [
      { step: 'a', status: 'in_progress' },
      { step: 'b', status: 'pending' },
    ]);
  });

  it('steering without plan shows empty-plan copy', () => {
    const prompt = GoalSteering.continuationPrompt(makeGoal(), null);
    expect(prompt).toContain('No plan has been created yet.');
  });
});
