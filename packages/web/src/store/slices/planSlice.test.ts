import { describe, expect, it } from 'vitest';
import reducer, {
  addPlanUpdate,
  clearSessionPlans,
  selectCurrentPlan,
  selectPlanHistory,
  type PlanSliceState,
} from './planSlice';
import type { UpdatePlanArgs } from '@clawdao/shared-types';

function makePlan(n: number): UpdatePlanArgs {
  return {
    plan: [
      { step: `step-${n}`, status: 'in_progress' },
      { step: 'done-step', status: 'completed' },
    ],
  };
}

describe('planSlice', () => {
  it('addPlanUpdate appends history and sets current', () => {
    let state: PlanSliceState = { history: {}, current: {} };
    state = reducer(state, addPlanUpdate({ sessionId: 's-1', plan: makePlan(1) }));
    state = reducer(state, addPlanUpdate({ sessionId: 's-1', plan: makePlan(2) }));

    expect(state.history['s-1']).toHaveLength(2);
    expect(state.current['s-1']?.plan[0].step).toBe('step-2');
  });

  it('tracks sessions independently', () => {
    let state: PlanSliceState = { history: {}, current: {} };
    state = reducer(state, addPlanUpdate({ sessionId: 's-1', plan: makePlan(1) }));
    state = reducer(state, addPlanUpdate({ sessionId: 's-2', plan: makePlan(9) }));

    expect(selectCurrentPlan({ plan: state }, 's-1')?.plan[0].step).toBe('step-1');
    expect(selectCurrentPlan({ plan: state }, 's-2')?.plan[0].step).toBe('step-9');
  });

  it('clearSessionPlans removes both history and current', () => {
    let state: PlanSliceState = { history: {}, current: {} };
    state = reducer(state, addPlanUpdate({ sessionId: 's-1', plan: makePlan(1) }));
    state = reducer(state, clearSessionPlans('s-1'));

    expect(selectCurrentPlan({ plan: state }, 's-1')).toBeNull();
    expect(selectPlanHistory({ plan: state }, 's-1')).toEqual([]);
  });

  it('selectors tolerate missing plan key (loose RootState)', () => {
    expect(selectCurrentPlan({}, 's-1')).toBeNull();
    expect(selectPlanHistory({}, 's-1')).toEqual([]);
  });
});
