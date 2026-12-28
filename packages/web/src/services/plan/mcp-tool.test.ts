import { describe, expect, it } from 'vitest';
import {
  handleUpdatePlan,
  updatePlanToolDefinition,
  validatePlanArgs,
} from './mcp-tool';

// handleUpdatePlan 会触达全局 store —— 用真实 Redux store 做集成式验证
//（planBridge 是模块级单例，测试里直接观察 store 状态）。
import { store } from '../../store';
import { selectCurrentPlan } from '../../store/slices/planSlice';

describe('validatePlanArgs', () => {
  it('accepts a valid plan and trims step text', () => {
    const result = validatePlanArgs({
      plan: [
        { step: '  first  ', status: 'in_progress' },
        { step: 'second', status: 'pending' },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.args.plan[0].step).toBe('first');
    }
  });

  it('rejects empty plan array', () => {
    const result = validatePlanArgs({ plan: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('at least one item');
  });

  it('⭐ fix-32 W1: normalizes more than one in_progress instead of rejecting', () => {
    // 硬拒 ⇒ 计划快照不落地 ⇒ 弹窗永远 0/7（2026-10-25 实测）。
    // 现在：保留第一个 in_progress，其余降级为 pending。
    const result = validatePlanArgs({
      plan: [
        { step: 'a', status: 'in_progress' },
        { step: 'b', status: 'in_progress' },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.args.plan.map((p) => p.status)).toEqual(['in_progress', 'pending']);
    }
  });

  it('rejects invalid status', () => {
    const result = validatePlanArgs({ plan: [{ step: 'a', status: 'done' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('pending, in_progress, completed');
  });

  it('rejects empty step text', () => {
    const result = validatePlanArgs({ plan: [{ step: '   ', status: 'pending' }] });
    expect(result.ok).toBe(false);
  });

  it('rejects non-string explanation', () => {
    const result = validatePlanArgs({
      explanation: 42,
      plan: [{ step: 'a', status: 'pending' }],
    });
    expect(result.ok).toBe(false);
  });
});

describe('handleUpdatePlan', () => {
  it('writes the plan into the Redux store', async () => {
    const result = await handleUpdatePlan({
      name: 'update_plan',
      arguments: { plan: [{ step: 'write tests', status: 'in_progress' }] },
      sessionId: 's-test-handle',
    });
    expect(result.ok).toBe(true);
    const current = selectCurrentPlan(store.getState(), 's-test-handle');
    expect(current?.plan[0].step).toBe('write tests');
  });

  it('returns error without touching the store on invalid input', async () => {
    const result = await handleUpdatePlan({
      name: 'update_plan',
      arguments: { plan: [] },
      sessionId: 's-test-invalid',
    });
    expect(result.ok).toBe(false);
    expect(selectCurrentPlan(store.getState(), 's-test-invalid')).toBeNull();
  });
});

describe('updatePlanToolDefinition', () => {
  it('matches the §5.1 tool spec shape', () => {
    expect(updatePlanToolDefinition.name).toBe('update_plan');
    expect(updatePlanToolDefinition.parameters.required).toEqual(['plan']);
    const statusEnum =
      updatePlanToolDefinition.parameters.properties.plan.items.properties.status.enum;
    expect(statusEnum).toEqual(['pending', 'in_progress', 'completed']);
  });
});
