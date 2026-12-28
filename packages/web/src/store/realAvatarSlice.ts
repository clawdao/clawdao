import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { RealAvatarModel } from '../services/character';
import {
  listRealAvatarModels,
  saveRealAvatarModel,
  deleteRealAvatarModel,
  checkRealAvatarPrerequisites,
  type RealAvatarPrerequisites,
} from '../services/realAvatarService';

export interface RealAvatarState {
  models: RealAvatarModel[];
  selectedModelId: string | null;
  prerequisites: RealAvatarPrerequisites | null;
  serviceStatus: 'unknown' | 'checking' | 'ready' | 'not_ready' | 'error';
  trainingTask: {
    modelId: string | null;
    progress: number;
    status: 'idle' | 'training' | 'success' | 'fail';
    error: string | null;
  };
  synthesisTask: {
    taskCode: string | null;
    progress: number;
    status: 'idle' | 'synthesizing' | 'success' | 'fail';
    videoUrl: string | null;
    error: string | null;
  };
  loading: boolean;
  error: string | null;
}

const initialState: RealAvatarState = {
  models: [],
  selectedModelId: null,
  prerequisites: null,
  serviceStatus: 'unknown',
  trainingTask: {
    modelId: null,
    progress: 0,
    status: 'idle',
    error: null,
  },
  synthesisTask: {
    taskCode: null,
    progress: 0,
    status: 'idle',
    videoUrl: null,
    error: null,
  },
  loading: false,
  error: null,
};

export const fetchRealAvatarModels = createAsyncThunk(
  'realAvatar/fetchModels',
  async () => {
    return await listRealAvatarModels();
  }
);

export const persistRealAvatarModel = createAsyncThunk(
  'realAvatar/persistModel',
  async (model: RealAvatarModel) => {
    await saveRealAvatarModel(model);
    return model;
  }
);

export const removeRealAvatarModel = createAsyncThunk(
  'realAvatar/removeModel',
  async (modelId: string) => {
    await deleteRealAvatarModel(modelId);
    return modelId;
  }
);

export const fetchPrerequisites = createAsyncThunk(
  'realAvatar/fetchPrerequisites',
  async () => {
    return await checkRealAvatarPrerequisites();
  }
);

export const realAvatarSlice = createSlice({
  name: 'realAvatar',
  initialState,
  reducers: {
    setSelectedModel: (state, action: PayloadAction<string | null>) => {
      state.selectedModelId = action.payload;
    },
    setServiceStatus: (
      state,
      action: PayloadAction<RealAvatarState['serviceStatus']>
    ) => {
      state.serviceStatus = action.payload;
    },
    startTraining: (state, action: PayloadAction<string>) => {
      state.trainingTask = {
        modelId: action.payload,
        progress: 0,
        status: 'training',
        error: null,
      };
    },
    updateTrainingProgress: (state, action: PayloadAction<number>) => {
      state.trainingTask.progress = action.payload;
    },
    finishTraining: (state, action: PayloadAction<{ success: boolean; error?: string }>) => {
      state.trainingTask.status = action.payload.success ? 'success' : 'fail';
      state.trainingTask.error = action.payload.error || null;
    },
    resetTraining: (state) => {
      state.trainingTask = initialState.trainingTask;
    },
    startSynthesis: (state, action: PayloadAction<string>) => {
      state.synthesisTask = {
        taskCode: action.payload,
        progress: 0,
        status: 'synthesizing',
        videoUrl: null,
        error: null,
      };
    },
    updateSynthesisProgress: (state, action: PayloadAction<number>) => {
      state.synthesisTask.progress = action.payload;
    },
    finishSynthesis: (state, action: PayloadAction<{ success: boolean; videoUrl?: string; error?: string }>) => {
      state.synthesisTask.status = action.payload.success ? 'success' : 'fail';
      state.synthesisTask.videoUrl = action.payload.videoUrl || null;
      state.synthesisTask.error = action.payload.error || null;
    },
    resetSynthesis: (state) => {
      state.synthesisTask = initialState.synthesisTask;
    },
    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchRealAvatarModels.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchRealAvatarModels.fulfilled, (state, action) => {
        state.loading = false;
        state.models = action.payload;
      })
      .addCase(fetchRealAvatarModels.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to load models';
      })
      .addCase(persistRealAvatarModel.fulfilled, (state, action) => {
        const idx = state.models.findIndex((m) => m.id === action.payload.id);
        if (idx >= 0) {
          state.models[idx] = action.payload;
        } else {
          state.models.push(action.payload);
        }
      })
      .addCase(removeRealAvatarModel.fulfilled, (state, action) => {
        state.models = state.models.filter((m) => m.id !== action.payload);
        if (state.selectedModelId === action.payload) {
          state.selectedModelId = null;
        }
      })
      .addCase(fetchPrerequisites.pending, (state) => {
        state.serviceStatus = 'checking';
      })
      .addCase(fetchPrerequisites.fulfilled, (state, action) => {
        state.prerequisites = action.payload;
        state.serviceStatus = action.payload.allReady ? 'ready' : 'not_ready';
      })
      .addCase(fetchPrerequisites.rejected, (state, action) => {
        state.serviceStatus = 'error';
        state.error = action.error.message || 'Failed to check prerequisites';
      });
  },
});

export const {
  setSelectedModel,
  setServiceStatus,
  startTraining,
  updateTrainingProgress,
  finishTraining,
  resetTraining,
  startSynthesis,
  updateSynthesisProgress,
  finishSynthesis,
  resetSynthesis,
  clearError,
} = realAvatarSlice.actions;

export default realAvatarSlice.reducer;
