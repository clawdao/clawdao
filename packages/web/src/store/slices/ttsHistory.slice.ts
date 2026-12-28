import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '@/services/tauri';

export interface TtsHistoryItem {
  id: string;
  text: string;
  mode: 'synthesize' | 'clone';
  modelName: string;
  speaker?: string;
  speed: number;
  seed?: number;
  crossLingual: boolean;
  filePath?: string;
  fileSize: number;
  duration: number;
  sampleRate: number;
  format: string;
  status: 'success' | 'failed' | 'cancelled';
  error?: string;
  tags?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

interface TtsHistoryState {
  items: TtsHistoryItem[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
}

const initialState: TtsHistoryState = {
  items: [],
  loading: false,
  error: null,
  searchQuery: '',
};

export const fetchTtsHistory = createAsyncThunk(
  'ttsHistory/fetch',
  async ({ limit = 200, offset = 0 }: { limit?: number; offset?: number }) => {
    const rows = await invoke<TtsHistoryItem[]>('db_list_tts_history', { limit, offset });
    return rows;
  }
);

export const saveTtsHistory = createAsyncThunk(
  'ttsHistory/save',
  async (item: TtsHistoryItem) => {
    await invoke('db_save_tts_history', { record: item });
    return item;
  }
);

export const updateTtsHistory = createAsyncThunk(
  'ttsHistory/update',
  async (item: TtsHistoryItem) => {
    await invoke('db_update_tts_history', { record: item });
    return item;
  }
);

export const deleteTtsHistory = createAsyncThunk(
  'ttsHistory/delete',
  async (id: string) => {
    await invoke('db_delete_tts_history', { id });
    return id;
  }
);

export const searchTtsHistory = createAsyncThunk(
  'ttsHistory/search',
  async (query: string) => {
    const rows = await invoke<TtsHistoryItem[]>('db_search_tts_history', { query });
    return rows;
  }
);

const ttsHistorySlice = createSlice({
  name: 'ttsHistory',
  initialState,
  reducers: {
    setSearchQuery: (state, action: PayloadAction<string>) => {
      state.searchQuery = action.payload;
    },
    addTtsHistoryItem: (state, action: PayloadAction<TtsHistoryItem>) => {
      state.items.unshift(action.payload);
    },
    updateTtsHistoryItem: (state, action: PayloadAction<TtsHistoryItem>) => {
      const idx = state.items.findIndex((i) => i.id === action.payload.id);
      if (idx >= 0) {
        state.items[idx] = action.payload;
      }
    },
    removeTtsHistoryItem: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter((i) => i.id !== action.payload);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchTtsHistory.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTtsHistory.fulfilled, (state, action) => {
        state.loading = false;
        state.items = action.payload;
      })
      .addCase(fetchTtsHistory.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || '加载失败';
      })
      .addCase(saveTtsHistory.fulfilled, (state, action) => {
        const idx = state.items.findIndex((i) => i.id === action.payload.id);
        if (idx >= 0) {
          state.items[idx] = action.payload;
        } else {
          state.items.unshift(action.payload);
        }
      })
      .addCase(updateTtsHistory.fulfilled, (state, action) => {
        const idx = state.items.findIndex((i) => i.id === action.payload.id);
        if (idx >= 0) {
          state.items[idx] = action.payload;
        }
      })
      .addCase(deleteTtsHistory.fulfilled, (state, action) => {
        state.items = state.items.filter((i) => i.id !== action.payload);
      })
      .addCase(searchTtsHistory.fulfilled, (state, action) => {
        state.items = action.payload;
      });
  },
});

export const {
  setSearchQuery,
  addTtsHistoryItem,
  updateTtsHistoryItem,
  removeTtsHistoryItem,
} = ttsHistorySlice.actions;

export default ttsHistorySlice.reducer;
