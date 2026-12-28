import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
import type { Scene } from '@clawdao/shared-types';

export interface CreateSceneInput {
  name?: string;
  background?: string;
  lighting?: string;
  sceneGallery?: Record<string, unknown>;
  activeSceneItemId?: string;
}

export interface UpdateSceneInput {
  id: string;
  name?: string;
  background?: string;
  lighting?: string;
  sceneGallery?: Record<string, unknown>;
  activeSceneItemId?: string;
}

export interface SceneState {
  items: Scene[];
  loading: boolean;
  error: string | null;
  activeSceneId: string | null;
}

const initialState: SceneState = {
  items: [],
  loading: false,
  error: null,
  activeSceneId: null,
};

export const fetchScenes = createAsyncThunk(
  'scene/fetchScenes',
  async (_, { rejectWithValue }) => {
    try {
      return await invoke<Scene[]>('scene_list');
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch scenes');
    }
  }
);

export const fetchScene = createAsyncThunk(
  'scene/fetchScene',
  async (id: string, { rejectWithValue }) => {
    try {
      return await invoke<Scene>('scene_get', { id });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch scene');
    }
  }
);

export const createScene = createAsyncThunk(
  'scene/createScene',
  async (input: CreateSceneInput, { rejectWithValue }) => {
    try {
      return await invoke<Scene>('scene_create', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to create scene');
    }
  }
);

export const updateScene = createAsyncThunk(
  'scene/updateScene',
  async (input: UpdateSceneInput, { rejectWithValue }) => {
    try {
      return await invoke<Scene>('scene_update', { input });
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update scene');
    }
  }
);

export const deleteScene = createAsyncThunk(
  'scene/deleteScene',
  async (id: string, { rejectWithValue }) => {
    try {
      await invoke<void>('scene_delete', { id });
      return id;
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to delete scene');
    }
  }
);

const sceneSlice = createSlice({
  name: 'scene',
  initialState,
  reducers: {
    setActiveScene: (state, action: PayloadAction<string | null>) => {
      state.activeSceneId = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      // fetchScenes
      .addCase(fetchScenes.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchScenes.fulfilled, (state, action) => {
        state.loading = false;
        state.items = action.payload;
        if (!state.activeSceneId && action.payload.length > 0) {
          state.activeSceneId = action.payload[0].id;
        }
      })
      .addCase(fetchScenes.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      // fetchScene
      .addCase(fetchScene.fulfilled, (state, action) => {
        const idx = state.items.findIndex((s) => s.id === action.payload.id);
        if (idx !== -1) {
          state.items[idx] = action.payload;
        } else {
          state.items.push(action.payload);
        }
        if (!state.activeSceneId) {
          state.activeSceneId = action.payload.id;
        }
      })
      // createScene
      .addCase(createScene.fulfilled, (state, action) => {
        state.items.push(action.payload);
      })
      // updateScene
      .addCase(updateScene.fulfilled, (state, action) => {
        const idx = state.items.findIndex((s) => s.id === action.payload.id);
        if (idx !== -1) {
          state.items[idx] = action.payload;
        }
      })
      // deleteScene
      .addCase(deleteScene.fulfilled, (state, action) => {
        state.items = state.items.filter((s) => s.id !== action.payload);
        if (state.activeSceneId === action.payload) {
          state.activeSceneId = null;
        }
      });
  },
});

export const { setActiveScene } = sceneSlice.actions;

// Selectors
export const selectScenes = (state: RootState) => state.scene.items;
export const selectSceneLoading = (state: RootState) => state.scene.loading;
export const selectActiveSceneId = (state: RootState) => state.scene.activeSceneId;
export const selectActiveScene = (state: RootState) => {
  const id = state.scene.activeSceneId;
  return id ? state.scene.items.find((s) => s.id === id) : undefined;
};
export const selectSceneById = (id: string) => (state: RootState) =>
  state.scene.items.find((s) => s.id === id);

export default sceneSlice.reducer;
