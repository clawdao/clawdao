import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { ClawDaoSettings } from '../services/settings';
import { loadSettings, saveSettings, defaultSettings } from '../services/settings';
import type { CharacterCard } from '../services/character';

export interface SettingsState {
  settings: ClawDaoSettings | null;
  loading: boolean;
  error: string | null;
  activeTab: 'server_connection' | 'pipelines' | 'permissions' | 'telemetry' | 'voice' | 'model' | 'publish_account' | 'mcp' | 'account' | 'data' | 'memory' | 'scene' | 'knowledge_base' | 'capabilities' | 'service_monitor' | 'packages' | 'task_execution' | 'update' | 'appearance' | 'embedded_runtime' | 'security' | 'feedback' | 'runtimes' | 'templates' | 'keyboard';
}

const initialState: SettingsState = {
  settings: null,
  loading: false,
  error: null,
  activeTab: 'service_monitor',
};

export const fetchSettings = createAsyncThunk('settings/fetch', async () => {
  return await loadSettings();
});

export const persistSettings = createAsyncThunk(
  'settings/persist',
  async (settings: ClawDaoSettings) => {
    await saveSettings(settings);
    return settings;
  }
);

export const settingsSlice = createSlice({
  name: 'settings',
  initialState,
  reducers: {
    setActiveTab: (
      state,
      action: PayloadAction<SettingsState['activeTab']>
    ) => {
      state.activeTab = action.payload;
    },
    updateSettings: (state, action: PayloadAction<Partial<ClawDaoSettings>>) => {
      state.settings = { ...(state.settings || defaultSettings), ...action.payload };
    },
    updateServerRuntime: (
      state,
      action: PayloadAction<Partial<ClawDaoSettings['serverRuntime']>>
    ) => {
      if (state.settings) {
        state.settings.serverRuntime = {
          ...state.settings.serverRuntime,
          ...action.payload,
        };
      }
    },
    updateAgentConfig: (
      state,
      action: PayloadAction<{ agentId: string; config: Partial<ClawDaoSettings['agents'][string]> }>
    ) => {
      if (state.settings) {
        state.settings.agents[action.payload.agentId] = {
          ...state.settings.agents[action.payload.agentId],
          ...action.payload.config,
        };
      }
    },
    setPipelines: (state, action: PayloadAction<ClawDaoSettings['pipelines']>) => {
      if (state.settings) {
        state.settings.pipelines = action.payload;
      }
    },
    // Plan 28 Stage 7 — wire useTheme into the settings slice so the
    // user's choice persists across reloads via the same code path as
    // the rest of `AppSettings` (Tauri Store). The hook flips the
    // `<html>` class synchronously; this only mirrors the choice.
    setTheme: (state, action: PayloadAction<ClawDaoSettings['theme']>) => {
      if (!state.settings) return;
      state.settings.theme = action.payload;
    },
    // v1.0.27 — accent color (主题色). Persisted into AppSettings so the
    // store + the Tauri-local file agree. The CSS variable application
    // is reactive (see useAccentColor — store subscription), no polling.
    setAccentColor: (state, action: PayloadAction<string>) => {
      if (!state.settings) return;
      state.settings.accentColor = action.payload;
    },
    // v1.0.27 — embedded runtime switches (Bun / Python). Decoupled from
    // agent-server availability: the toggle is always reachable, the
    // server is just queried for status metadata.
    setEmbeddedRuntime: (
      state,
      action: PayloadAction<{ name: 'bun' | 'python'; enabled: boolean }>,
    ) => {
      if (!state.settings) return;
      const current = state.settings.embeddedRuntimes ?? { bun: true, python: true };
      state.settings.embeddedRuntimes = {
        ...current,
        [action.payload.name]: action.payload.enabled,
      };
    },
    clearError: (state) => {
      state.error = null;
    },
    // ── Deprecated: character management moved to employee.slice (v2) ──
    // These reducers are kept for backward compatibility but should not be used.
    // All character CRUD now flows through employee.slice (createEmployee/updateEmployee/deleteEmployee).
    updateCharacter: (
      state,
      action: PayloadAction<CharacterCard>
    ) => {
      if (!state.settings) return;
      const chars = state.settings.characters || [];
      const idx = chars.findIndex((c) => c.id === action.payload.id);
      if (idx >= 0) {
        chars[idx] = { ...action.payload, updatedAt: new Date().toISOString() };
        state.settings.characters = [...chars];
      }
    },
    addCharacter: (
      state,
      action: PayloadAction<CharacterCard>
    ) => {
      if (!state.settings) return;
      state.settings.characters = [...(state.settings.characters || []), action.payload];
    },
    removeCharacter: (
      state,
      action: PayloadAction<string>
    ) => {
      if (!state.settings) return;
      state.settings.characters = (state.settings.characters || []).filter((c) => c.id !== action.payload);
    },
    setActiveCharacter: (
      state,
      action: PayloadAction<string>
    ) => {
      if (state.settings) {
        state.settings.activeCharacterId = action.payload;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchSettings.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchSettings.fulfilled, (state, action) => {
        state.loading = false;
        state.settings = action.payload;
      })
      .addCase(fetchSettings.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to load settings';
      })
      .addCase(persistSettings.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(persistSettings.fulfilled, (state) => {
        state.loading = false;
        // ⭐ v1.0.37 / plan 150：**不再**用落盘快照回写 redux。
        //
        // 原因：落盘的 payload 常常是 **render 期的旧快照**
        // （`{...settings, x: y}` 这种展开写法的通病）⇒ 回写等于把用户在
        // 别的页面刚改的东西**在内存里也一起回滚** ⇒ 比「磁盘陈旧」更严重。
        //
        // ⇒ redux 是唯一真值；落盘只负责**写出去**，不负责改回来。
        //   需要改 redux 的地方一律走 `updateSettings`（它同时触发自动落盘）。
      })
      .addCase(persistSettings.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to save settings';
      });
  },
});

export const {
  setActiveTab,
  updateSettings,
  updateServerRuntime,
  updateAgentConfig,
  setPipelines,
  setTheme,
  setAccentColor,
  setEmbeddedRuntime,
  clearError,
  updateCharacter,
  addCharacter,
  removeCharacter,
  setActiveCharacter,
} = settingsSlice.actions;

export default settingsSlice.reducer;
