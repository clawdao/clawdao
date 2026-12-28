/**
 * v1.0.26 — securitySlice 测试（plan 32 Stage A A-4）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import reducer, {
  addCustomRule,
  hydrate,
  hydrateSecurity,
  removeCustomRule,
  resetToDefaults,
  selectSecurityMode,
  setMode,
  setSecretMaskEnabled,
  updateCustomRule,
  type SecurityState,
} from './securitySlice';
import type { SecurityRule } from '@clawdao/shared-types';

const RULE: SecurityRule = {
  id: 'r1',
  target: 'command',
  pattern: 'rm -rf',
  decision: 'prompt',
  justification: '批量删除',
  enabled: true,
};

function freshState(): SecurityState {
  return { mode: 'review', customRules: [], secretMaskEnabled: true };
}

beforeEach(() => {
  localStorage.clear();
});

describe('securitySlice reducers', () => {
  it('默认 review 档', () => {
    expect(selectSecurityMode({ security: freshState() })).toBe('review');
    expect(selectSecurityMode({})).toBe('review');
  });

  it('setMode 切换并持久化', () => {
    const state = reducer(freshState(), setMode('restricted'));
    expect(state.mode).toBe('restricted');
    expect(hydrateSecurity()?.mode).toBe('restricted');
  });

  it('customRules 增删改', () => {
    let state = reducer(freshState(), addCustomRule(RULE));
    expect(state.customRules).toHaveLength(1);
    state = reducer(state, updateCustomRule({ ...RULE, enabled: false }));
    expect(state.customRules[0].enabled).toBe(false);
    state = reducer(state, removeCustomRule('r1'));
    expect(state.customRules).toHaveLength(0);
  });

  it('resetToDefaults 回到 review 并清空规则', () => {
    let state = reducer(freshState(), setMode('trusted'));
    state = reducer(state, addCustomRule(RULE));
    state = reducer(state, setSecretMaskEnabled(false));
    state = reducer(state, resetToDefaults());
    expect(state).toEqual(freshState());
  });

  it('hydrateSecurity 容错：坏 JSON / 非法 mode 回退 review', () => {
    localStorage.setItem('clawdao_security_config_v1', 'not-json');
    expect(hydrateSecurity()).toBeNull();
    localStorage.setItem(
      'clawdao_security_config_v1',
      JSON.stringify({ mode: 'bogus', customRules: 'x', secretMaskEnabled: false }),
    );
    const hydrated = hydrateSecurity();
    expect(hydrated?.mode).toBe('review');
    expect(hydrated?.customRules).toEqual([]);
    expect(hydrated?.secretMaskEnabled).toBe(false);
  });

  it('hydrate action 整体替换', () => {
    const state = reducer(
      freshState(),
      hydrate({ mode: 'trusted', customRules: [RULE], secretMaskEnabled: false }),
    );
    expect(state.mode).toBe('trusted');
    expect(state.customRules).toHaveLength(1);
  });
});
