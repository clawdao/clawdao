/**
 * v1.0.26 — Security Redux Slice（plan 32 §4 / Stage A A-2）。
 *
 * 镜像全局安全配置：mode + customRules + secretMaskEnabled。
 * 持久化跟随 settings 体系（localStorage 镜像，与 providerSlice 同模式：
 * reducer 内同步写 storage，App 启动时 hydrate）。
 *
 * @module store/slices/securitySlice
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { SecurityMode, SecurityRule } from '@clawdao/shared-types';

export interface SecurityState {
  mode: SecurityMode;
  customRules: SecurityRule[];
  secretMaskEnabled: boolean;
}

const STORAGE_KEY = 'clawdao_security_config_v1';

const DEFAULT_STATE: SecurityState = {
  // 默认 Review（plan 32 §4.2：日常使用推荐档）
  mode: 'review',
  customRules: [],
  secretMaskEnabled: true,
};

function persist(state: SecurityState): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mode: state.mode,
        customRules: state.customRules,
        secretMaskEnabled: state.secretMaskEnabled,
      }),
    );
  } catch {
    // storage 不可用时静默降级（内存态仍生效）
  }
}

/** 从 localStorage 恢复（initialState 惰性读取，与 ceoChat buildInitialState 同模式）。 */
export function hydrateSecurity(): SecurityState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SecurityState>;
    return {
      mode:
        parsed.mode === 'trusted' || parsed.mode === 'restricted'
          ? parsed.mode
          : 'review',
      customRules: Array.isArray(parsed.customRules) ? parsed.customRules : [],
      secretMaskEnabled: parsed.secretMaskEnabled !== false,
    };
  } catch {
    return null;
  }
}

const initialState: SecurityState = hydrateSecurity() ?? DEFAULT_STATE;

const securitySlice = createSlice({
  name: 'security',
  initialState,
  reducers: {
    setMode(state, action: PayloadAction<SecurityMode>) {
      state.mode = action.payload;
      persist(state);
    },
    setSecretMaskEnabled(state, action: PayloadAction<boolean>) {
      state.secretMaskEnabled = action.payload;
      persist(state);
    },
    addCustomRule(state, action: PayloadAction<SecurityRule>) {
      state.customRules.push(action.payload);
      persist(state);
    },
    updateCustomRule(state, action: PayloadAction<SecurityRule>) {
      const idx = state.customRules.findIndex((r) => r.id === action.payload.id);
      if (idx >= 0) {
        state.customRules[idx] = action.payload;
        persist(state);
      }
    },
    removeCustomRule(state, action: PayloadAction<string>) {
      state.customRules = state.customRules.filter((r) => r.id !== action.payload);
      persist(state);
    },
    /** 恢复默认：清空自定义规则，回到 review 档 */
    resetToDefaults(state) {
      state.mode = 'review';
      state.customRules = [];
      state.secretMaskEnabled = true;
      persist(state);
    },
    /** hydrate 用：整体替换 */
    hydrate(state, action: PayloadAction<SecurityState>) {
      state.mode = action.payload.mode;
      state.customRules = action.payload.customRules;
      state.secretMaskEnabled = action.payload.secretMaskEnabled;
    },
  },
});

export const {
  setMode,
  setSecretMaskEnabled,
  addCustomRule,
  updateCustomRule,
  removeCustomRule,
  resetToDefaults,
  hydrate,
} = securitySlice.actions;

export const selectSecurityMode = (state: { security?: SecurityState }): SecurityMode =>
  state.security?.mode ?? 'review';

export default securitySlice.reducer;
