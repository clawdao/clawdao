import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
import type { StageEntity, StageMode } from '@clawdao/shared-types';

export interface StageEntityState {
  stage: StageEntity | null;
  loading: boolean;
  error: string | null;
}

const initialState: StageEntityState = {
  stage: null,
  loading: false,
  error: null,
};

export const fetchStage = createAsyncThunk(
  'stageEntity/fetchStage',
  async (_, { rejectWithValue }) => {
    try {
      return await invoke<StageEntity>('stage_get');
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch stage');
    }
  }
);

export const updateStage = createAsyncThunk(
  'stageEntity/updateStage',
  async (
    params: {
      stageMode?: StageMode;
      activeSceneId?: string;
      employeeIds?: string[];
      employeePositions?: Record<string, { x: number; y: number; scale: number }>;
    },
    { rejectWithValue }
  ) => {
    try {
      return await invoke<StageEntity>('stage_update', { ...params });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update stage');
    }
  }
);

export const setStageMode = createAsyncThunk(
  'stageEntity/setStageMode',
  async (
    params: { mode: StageMode; activeSceneId?: string },
    { rejectWithValue }
  ) => {
    try {
      return await invoke<StageEntity>('stage_set_mode', {
        mode: params.mode,
        activeSceneId: params.activeSceneId ?? null,
      });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to set stage mode');
    }
  }
);

const stageEntitySlice = createSlice({
  name: 'stageEntity',
  initialState,
  reducers: {
    clearStage: (state) => {
      state.stage = null;
    },
  },
  extraReducers: (builder) => {
    builder
      // fetchStage
      .addCase(fetchStage.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchStage.fulfilled, (state, action) => {
        state.loading = false;
        state.stage = action.payload;
      })
      .addCase(fetchStage.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      // updateStage
      .addCase(updateStage.fulfilled, (state, action) => {
        state.stage = action.payload;
      })
      // setStageMode
      .addCase(setStageMode.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(setStageMode.fulfilled, (state, action) => {
        state.loading = false;
        state.stage = action.payload;
      })
      .addCase(setStageMode.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      });
  },
});

export const { clearStage } = stageEntitySlice.actions;

// Selectors
export const selectStage = (state: RootState) => state.stageEntity.stage;
export const selectStageMode = (state: RootState) => state.stageEntity.stage?.stageMode ?? 'chat';
export const selectStageLoading = (state: RootState) => state.stageEntity.loading;
export const selectActiveSceneIdFromStage = (state: RootState) =>
  state.stageEntity.stage?.activeSceneId ?? null;

export default stageEntitySlice.reducer;
