/**
 * stage.slice.rightPanel.test.ts — v1.0.27 v7.9
 *
 * 覆盖 v1.0.27 收尾批 toggleStageOpen bug：
 *   - bug: 之前 toggleStageOpen 写成了 idempotent 永远 force ON
 *     （注释 "Idempotent: always force on"），导致用户点 "舞台↔" /
 *     "右栏↔" 按钮只能展开、无法折叠
 *   - fix: 改回真正双向 toggle，state.isStageOpen = !state.isStageOpen
 *   - fix: isStageOpen 默认 false（用户要求默认折叠）
 */
import { describe, it, expect } from 'vitest';
import stageRuntimeReducer, {
  toggleStageOpen,
  selectIsStageOpen,
  type StageRuntimeState,
} from './stage.slice';
import type { RootState } from '../index';

function makeState(overrides: Partial<StageRuntimeState> = {}): StageRuntimeState {
  return { ...stageRuntimeReducer(undefined, { type: '@@INIT' }), ...overrides };
}

function asRootState(s: StageRuntimeState): RootState {
  return { stageRuntime: s } as unknown as RootState;
}

describe('stage.slice — v7.9 右栏 toggle', () => {
  it('isStageOpen 默认 false（v7.9 用户要求默认折叠）', () => {
    const state = makeState();
    expect(state.isStageOpen).toBe(false);
  });

  it('toggleStageOpen 真正双向 toggle（修 v1.0.27 收尾批 bug）', () => {
    const s0 = makeState({ isStageOpen: false });
    const s1 = stageRuntimeReducer(s0, toggleStageOpen());
    expect(s1.isStageOpen).toBe(true);
    const s2 = stageRuntimeReducer(s1, toggleStageOpen());
    expect(s2.isStageOpen).toBe(false);
    const s3 = stageRuntimeReducer(s2, toggleStageOpen());
    expect(s3.isStageOpen).toBe(true);
  });

  it('selectIsStageOpen selector 返回正确状态', () => {
    const s0 = asRootState(makeState({ isStageOpen: true }));
    expect(selectIsStageOpen(s0)).toBe(true);
    const s1 = asRootState(makeState({ isStageOpen: false }));
    expect(selectIsStageOpen(s1)).toBe(false);
  });

  it('展开右栏时退出全屏（保持布局不挤压）', () => {
    const s0 = makeState({ isStageOpen: false, isExpanded: true });
    const s1 = stageRuntimeReducer(s0, toggleStageOpen());
    expect(s1.isStageOpen).toBe(true);
    expect(s1.isExpanded).toBe(false);
  });

  it('折叠右栏时**不**改变 isExpanded（用户可保留主舞台全屏）', () => {
    const s0 = makeState({ isStageOpen: true, isExpanded: true });
    const s1 = stageRuntimeReducer(s0, toggleStageOpen());
    expect(s1.isStageOpen).toBe(false);
    expect(s1.isExpanded).toBe(true); // 全屏保持
  });
});
