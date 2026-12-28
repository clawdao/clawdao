/**
 * presetLibrarySlice.ts — v1.0.34 收敛后只承载组织模板（Template）
 *
 * 历史：原 slice 同时管 AgentPreset（preset 库）和 Template（组织模板）。
 * v1.0.34 把 AgentPreset 数据迁到 agentPreset.slice，Template 留在此处
 * 继续供 OrgManagerPanel 使用。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../../services/tauri';
import type { Template, CreateTemplateInput, UpdateTemplateInput } from '../types';

export interface PresetLibraryState {
  templates: Template[];
  loading: boolean;
  error: string | null;
}

const initialState: PresetLibraryState = {
  templates: [],
  loading: false,
  error: null,
};

export const fetchTemplates = createAsyncThunk(
  'presetLibrary/fetchTemplates',
  async (_, { rejectWithValue }) => {
    try {
      const response = await invoke<Template[]>('template_list', {});
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  },
);

export const createTemplate = createAsyncThunk(
  'presetLibrary/createTemplate',
  async (input: CreateTemplateInput, { rejectWithValue }) => {
    try {
      const response = await invoke<Template>('template_create', { input });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  },
);

export const updateTemplate = createAsyncThunk(
  'presetLibrary/updateTemplate',
  async ({ id, updates }: UpdateTemplateInput, { rejectWithValue }) => {
    try {
      const response = await invoke<Template>('template_update', { id, updates });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  },
);

export const deleteTemplate = createAsyncThunk(
  'presetLibrary/deleteTemplate',
  async (id: string, { rejectWithValue }) => {
    try {
      await invoke<void>('template_delete', { id });
      return id;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  },
);

const presetLibrarySlice = createSlice({
  name: 'presetLibrary',
  initialState,
  reducers: {
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.loading = action.payload;
    },
    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTemplates.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTemplates.fulfilled, (state, action) => {
        state.loading = false;
        state.templates = action.payload;
      })
      .addCase(fetchTemplates.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      .addCase(createTemplate.fulfilled, (state, action) => {
        state.templates.push(action.payload);
      })
      .addCase(updateTemplate.fulfilled, (state, action) => {
        const index = state.templates.findIndex((t) => t.id === action.payload.id);
        if (index !== -1) {
          state.templates[index] = action.payload;
        }
      })
      .addCase(deleteTemplate.fulfilled, (state, action) => {
        state.templates = state.templates.filter((t) => t.id !== action.payload);
      });
  },
});

export const { setLoading, setError } = presetLibrarySlice.actions;

export const selectAllTemplates = (state: { presetLibrary: PresetLibraryState }) =>
  state.presetLibrary.templates;

export const selectTemplateById = (state: { presetLibrary: PresetLibraryState }, id: string) =>
  state.presetLibrary.templates.find((t) => t.id === id);

export default presetLibrarySlice.reducer;
