import { describe, expect, it } from 'vitest';
import {
  PLAN_MIN_EXPECTED_TOOL_CALLS,
  buildPlanSummary,
  buildPlanUseRules,
  needsPlanReminder,
  planProgressPrompt,
} from './planSteering';
import { GoalSteering } from '../goal/GoalSteering';

const plan = {
  plan: [
    { step: '分析结构', status: 'in_progress' },
    { step: '写代码', status: 'pending' },
  ],
};

describe('buildPlanSummary', () => {
  it('renders N/M + current step + checkbox list', () => {
    const out = buildPlanSummary(plan);
    expect(out).toContain('Total steps: 2, Completed: 0, Current: "分析结构"');
    expect(out).toContain('[→] 分析结构');
    expect(out).toContain('[ ] 写代码');
  });

  it('renders completed markers', () => {
    const done = buildPlanSummary({
      plan: [
        { step: 'A', status: 'completed' },
        { step: 'B', status: 'in_progress' },
      ],
    });
    expect(done).toContain('[✓] A');
    expect(done).toContain('[→] B');
  });

  it('handles missing plan', () => {
    expect(buildPlanSummary(null)).toBe('No plan has been created yet.');
  });
});

describe('planProgressPrompt / GoalSteering shared usage (D-2)', () => {
  it('GoalSteering.continuationPrompt embeds the shared planProgressPrompt text', () => {
    const goal = {
      id: 'g1',
      objective: '整理项目',
      tokenBudget: 5000,
      tokensUsed: 10,
    } as never;
    const continuation = GoalSteering.continuationPrompt(goal, plan);
    expect(continuation).toContain(planProgressPrompt(plan));
    expect(continuation).toContain('Update it with the update_plan tool when making progress.');
    expect(continuation).toContain('Total steps: 2, Completed: 0');
  });

  it('buildPlanSummary lives in services/plan and GoalSteering re-exports it', async () => {
    // Same implementation object — a copy would have diverged.
    const { buildPlanSummary: fromGoal } = await import('../goal/GoalSteering');
    expect(fromGoal(plan)).toBe(buildPlanSummary(plan));
  });
});

describe('buildPlanUseRules (R1)', () => {
  it('encodes the >2 threshold and one-in_progress discipline', () => {
    const rules = buildPlanUseRules();
    expect(rules).toContain(`${PLAN_MIN_EXPECTED_TOOL_CALLS} 次及以上工具调用`);
    expect(rules).toContain('>2');
    expect(rules).toContain('update_plan');
    expect(rules).toContain('至多一个步骤为 in_progress');
    expect(rules).toContain('completed');
  });
});

describe('needsPlanReminder', () => {
  it('triggers at >=3 tool calls with no plan', () => {
    expect(needsPlanReminder(null, 2)).toBe(false);
    expect(needsPlanReminder(null, 3)).toBe(true);
    expect(needsPlanReminder(plan, 10)).toBe(false);
  });
});
