import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { ModelPackage, ModelInstance } from '../services/aigc';
import { scanModels, startModel, stopModel, getModelStatus, getModelLogs, listInstances } from '../services/aigc';
import type { PinoLogLine } from '@clawdao/shared-utils';

export interface AigcState {
  packages: ModelPackage[];
  instances: ModelInstance[];
  logs: Record<string, PinoLogLine[]>;
  loading: boolean;
  error: string | null;
  activeFunction: 'tts' | 'voiceClone' | 'asr' | 'videoGen' | 'voiceLibrary' | 'talkingHead' | 'pipeline' | 'distribution' | 'autoEdit' | 'assetLibrary' | 'taskCenter' | null;
}

const initialState: AigcState = {
  packages: [],
  instances: [],
  logs: {},
  loading: false,
  error: null,
  activeFunction: 'asr' as AigcState['activeFunction'], // ponytail: 工具中心默认落在「语音识别」
};

export const fetchModelPackages = createAsyncThunk('aigc/fetchPackages', async () => {
  return await scanModels();
});

export const launchModel = createAsyncThunk(
  'aigc/launchModel',
  async (pkg: ModelPackage) => {
    return await startModel(pkg);
  }
);

export const killModel = createAsyncThunk(
  'aigc/killModel',
  async (id: string) => {
    await stopModel(id);
    return id;
  }
);

export const refreshModelStatus = createAsyncThunk(
  'aigc/refreshStatus',
  async (id: string) => {
    return await getModelStatus(id);
  }
);

export const fetchModelLogs = createAsyncThunk(
  'aigc/fetchLogs',
  async ({ id, lines }: { id: string; lines?: number }) => {
    return { id, logs: await getModelLogs(id, lines || 100) };
  }
);

/**
 * Sync ALL running model instances from the Rust backend into Redux.
 * Called on app startup to recover running-model state lost on reload.
 */
export const syncAllInstances = createAsyncThunk(
  'aigc/syncAllInstances',
  async () => {
    return await listInstances();
  }
);

export const aigcSlice = createSlice({
  name: 'aigc',
  initialState,
  reducers: {
    setActiveFunction: (
      state,
      action: PayloadAction<AigcState['activeFunction']>
    ) => {
      state.activeFunction = action.payload;
    },
    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchModelPackages.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchModelPackages.fulfilled, (state, action) => {
        state.loading = false;
        state.packages = action.payload;
      })
      .addCase(fetchModelPackages.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to scan models';
      })
      .addCase(launchModel.fulfilled, (state, action) => {
        const idx = state.instances.findIndex((i) => i.id === action.payload.id);
        if (idx >= 0) {
          state.instances[idx] = action.payload;
        } else {
          state.instances.push(action.payload);
        }
      })
      .addCase(launchModel.rejected, (state, action) => {
        // ⭐ v1.0.37 / plan 151 —— 启动失败**要说人话**。
        //   修复前 `launchModel` 的失败被整个吞掉 ⇒ 用户只看到「未运行」，
        //   不知道是「python 不在了」「模型没装」还是别的（用户 2026-11-26 的困惑）。
        state.error = action.error.message || '本地语音服务启动失败';
      })
      .addCase(killModel.fulfilled, (state, action) => {
        const inst = state.instances.find((i) => i.id === action.payload);
        if (inst) {
          inst.status = 'stopped';
          inst.pid = undefined;
        }
      })
      .addCase(refreshModelStatus.fulfilled, (state, action) => {
        const id = action.meta.arg;
        if (action.payload) {
          const idx = state.instances.findIndex((i) => i.id === action.payload!.id);
          if (idx >= 0) {
            state.instances[idx] = action.payload;
          } else {
            // Backend has an instance we don't know about (e.g. app restart)
            state.instances.push(action.payload);
          }
        } else {
          // Backend returned null — instance no longer exists, remove stale entry
          state.instances = state.instances.filter((i) => i.id !== id);
        }
      })
      .addCase(fetchModelLogs.fulfilled, (state, action) => {
        state.logs[action.payload.id] = action.payload.logs;
      })
      .addCase(syncAllInstances.fulfilled, (state, action) => {
        // Replace all instances with current backend truth.
        // This discovers running models that survived an app reload.
        state.instances = action.payload;
      });
  },
});

export const { setActiveFunction, clearError } = aigcSlice.actions;
export default aigcSlice.reducer;
