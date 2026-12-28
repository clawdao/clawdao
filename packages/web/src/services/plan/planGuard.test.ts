import { describe, expect, it } from 'vitest';
import {
  getGuardToolCallCount,
  recordToolCall,
  resetPlan,
  takeTurnSteering,
} from './planGuard';
import { buildPlanUseRules, planProgressPrompt } from './planSteering';

const plan = {
  plan: [
    { step: '分析结构', status: 'in_progress' },
    { step: '写代码', status: 'pending' },
  ],
};

describe('planGuard — no-plan-run guardrail (Plan 044 W2)', () => {
  it('returns null before the >=3 threshold (no noise)', () => {
    const sid = 'guard-before-threshold';
    recordToolCall(sid);
    recordToolCall(sid);
    expect(getGuardToolCallCount(sid)).toBe(2);
    expect(takeTurnSteering(sid, null)).toBeNull();
  });

  it('injects a one-shot reminder at >=3 tool calls with no plan', () => {
    const sid = 'guard-nudge';
    for (let i = 0; i < 3; i += 1) recordToolCall(sid);
    const nudge = takeTurnSteering(sid, null);
    expect(nudge).not.toBeNull();
    expect(nudge).toContain('请先 update_plan');
    expect(nudge).toContain(buildPlanUseRules());
  });

  it('is idempotent within one episode', () => {
    const sid = 'guard-idempotent';
    for (let i = 0; i < 3; i += 1) recordToolCall(sid);
    expect(takeTurnSteering(sid, null)).not.toBeNull();
    for (let i = 0; i < 3; i += 1) recordToolCall(sid);
    expect(takeTurnSteering(sid, null)).toBeNull();
  });

  it('anchors plan progress instead when a snapshot exists and resets counters', () => {
    const sid = 'guard-plan-exists';
    for (let i = 0; i < 6; i += 1) recordToolCall(sid);
    expect(takeTurnSteering(sid, plan)).toBe(planProgressPrompt(plan));
    expect(getGuardToolCallCount(sid)).toBe(0);
  });

  it('resetPlan lets a later no-plan episode be nudged again', () => {
    const sid = 'guard-reset';
    for (let i = 0; i < 3; i += 1) recordToolCall(sid);
    expect(takeTurnSteering(sid, null)).not.toBeNull();
    resetPlan(sid);
    expect(takeTurnSteering(sid, null)).toBeNull();
    for (let i = 0; i < 3; i += 1) recordToolCall(sid);
    expect(takeTurnSteering(sid, null)).not.toBeNull();
  });
});
