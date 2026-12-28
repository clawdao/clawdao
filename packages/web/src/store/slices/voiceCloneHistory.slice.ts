/**
 * voiceCloneHistory — persistent history of voice cloning jobs.
 *
 * v1.0.14 — 多模态生产管线 / 语音克隆 v2。
 * 见 `docs/plans/v1/06-multimodal-pipeline.md` §v1.0.14。
 *
 * Stored in SQLite `voice_clone_history` table (Rust side) and mirrored
 * to this Redux slice for fast UI access.
 */
import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';

export interface VoiceCloneRecord {
  id: string;
  name: string;
  refAudioPath: string;
  outputPath: string;
  language: string;
  /** Quality score at the time of cloning. */
  similarity: number;
  mos: number;
  snr: number;
  recommendation: 'excellent' | 'good' | 'fair' | 'poor';
  createdAt: number;
}

export interface VoiceCloneHistoryState {
  items: VoiceCloneRecord[];
  loading: boolean;
  error: string | null;
}

const initialState: VoiceCloneHistoryState = {
  items: [],
  loading: false,
  error: null,
};

export const loadCloneHistory = createAsyncThunk(
  'voiceCloneHistory/load',
  async () => {
    const items = await invoke<VoiceCloneRecord[]>('voice_clone_history_list');
    return items;
  },
);

export const addCloneRecord = createAsyncThunk(
  'voiceCloneHistory/add',
  async (record: Omit<VoiceCloneRecord, 'id' | 'createdAt'>) => {
    const id = `clone-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const createdAt = Date.now();
    const full: VoiceCloneRecord = { ...record, id, createdAt };
    await invoke('voice_clone_history_add', { record: full });
    return full;
  },
);

export const removeCloneRecord = createAsyncThunk(
  'voiceCloneHistory/remove',
  async (id: string) => {
    await invoke('voice_clone_history_remove', { id });
    return id;
  },
);

const slice = createSlice({
  name: 'voiceCloneHistory',
  initialState,
  reducers: {
    clearError(state) {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadCloneHistory.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadCloneHistory.fulfilled, (state, action: PayloadAction<VoiceCloneRecord[]>) => {
        state.loading = false;
        state.items = action.payload;
      })
      .addCase(loadCloneHistory.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to load clone history';
      })
      .addCase(addCloneRecord.fulfilled, (state, action: PayloadAction<VoiceCloneRecord>) => {
        state.items.unshift(action.payload);
      })
      .addCase(removeCloneRecord.fulfilled, (state, action: PayloadAction<string>) => {
        state.items = state.items.filter((item) => item.id !== action.payload);
      });
  },
});

export const { clearError } = slice.actions;
export default slice.reducer;
