import { createSlice, createAsyncThunk, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import { voiceLibrary, type VoiceEntry, type VoiceEntrySource } from '../../services/voiceLibrary';

// ── Async Thunks ──

export const fetchVoiceEntries = createAsyncThunk(
  'voiceLibrary/fetchAll',
  async () => voiceLibrary.list()
);

export const fetchVoiceEntriesBySource = createAsyncThunk(
  'voiceLibrary/fetchBySource',
  async (source: VoiceEntrySource) => voiceLibrary.listBySource(source)
);

export const searchVoiceEntries = createAsyncThunk(
  'voiceLibrary/search',
  async (query: string) => voiceLibrary.search(query)
);

export const saveVoiceEntry = createAsyncThunk(
  'voiceLibrary/save',
  async (record: VoiceEntry) => {
    await voiceLibrary.save(record);
    return record;
  }
);

export const updateVoiceEntry = createAsyncThunk(
  'voiceLibrary/update',
  async (record: VoiceEntry) => {
    await voiceLibrary.update(record);
    return record;
  }
);

export const deleteVoiceEntry = createAsyncThunk(
  'voiceLibrary/delete',
  async (id: string) => {
    await voiceLibrary.remove(id);
    return id;
  }
);

// ── State ──

export interface VoiceLibraryState {
  entries: VoiceEntry[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
  sourceFilter: VoiceEntrySource | null;
}

const initialState: VoiceLibraryState = {
  entries: [],
  loading: false,
  error: null,
  searchQuery: '',
  sourceFilter: null,
};

// ── Slice ──

const voiceLibrarySlice = createSlice({
  name: 'voiceLibrary',
  initialState,
  reducers: {
    setSearchQuery(state, action: PayloadAction<string>) {
      state.searchQuery = action.payload;
    },
    setSourceFilter(state, action: PayloadAction<VoiceEntrySource | null>) {
      state.sourceFilter = action.payload;
    },
    clearError(state) {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    // Fetch all
    builder.addCase(fetchVoiceEntries.pending, (state) => {
      state.loading = true;
      state.error = null;
    });
    builder.addCase(fetchVoiceEntries.fulfilled, (state, action) => {
      state.loading = false;
      state.entries = action.payload;
    });
    builder.addCase(fetchVoiceEntries.rejected, (state, action) => {
      state.loading = false;
      state.error = action.error.message ?? 'Failed to load voice entries';
    });

    // Fetch by source
    builder.addCase(fetchVoiceEntriesBySource.pending, (state) => {
      state.loading = true;
      state.error = null;
    });
    builder.addCase(fetchVoiceEntriesBySource.fulfilled, (state, action) => {
      state.loading = false;
      state.entries = action.payload;
    });
    builder.addCase(fetchVoiceEntriesBySource.rejected, (state, action) => {
      state.loading = false;
      state.error = action.error.message ?? 'Failed to load voice entries';
    });

    // Search
    builder.addCase(searchVoiceEntries.pending, (state) => {
      state.loading = true;
      state.error = null;
    });
    builder.addCase(searchVoiceEntries.fulfilled, (state, action) => {
      state.loading = false;
      state.entries = action.payload;
    });
    builder.addCase(searchVoiceEntries.rejected, (state, action) => {
      state.loading = false;
      state.error = action.error.message ?? 'Search failed';
    });

    // Save
    builder.addCase(saveVoiceEntry.fulfilled, (state, action) => {
      const idx = state.entries.findIndex((e) => e.id === action.payload.id);
      if (idx >= 0) {
        state.entries[idx] = action.payload;
      } else {
        state.entries.unshift(action.payload);
      }
    });
    builder.addCase(saveVoiceEntry.rejected, (state, action) => {
      state.error = action.error.message ?? 'Failed to save voice entry';
    });

    // Update
    builder.addCase(updateVoiceEntry.fulfilled, (state, action) => {
      const idx = state.entries.findIndex((e) => e.id === action.payload.id);
      if (idx >= 0) {
        state.entries[idx] = action.payload;
      }
    });
    builder.addCase(updateVoiceEntry.rejected, (state, action) => {
      state.error = action.error.message ?? 'Failed to update voice entry';
    });

    // Delete
    builder.addCase(deleteVoiceEntry.fulfilled, (state, action) => {
      state.entries = state.entries.filter((e) => e.id !== action.payload);
    });
    builder.addCase(deleteVoiceEntry.rejected, (state, action) => {
      state.error = action.error.message ?? 'Failed to delete voice entry';
    });
  },
});

export const { setSearchQuery, setSourceFilter, clearError } = voiceLibrarySlice.actions;

// ── Selectors ──

export const selectVoiceEntries = (state: RootState) => state.voiceLibrary.entries;
export const selectVoiceLibraryLoading = (state: RootState) => state.voiceLibrary.loading;
export const selectVoiceLibraryError = (state: RootState) => state.voiceLibrary.error;
export const selectSearchQuery = (state: RootState) => state.voiceLibrary.searchQuery;
export const selectSourceFilter = (state: RootState) => state.voiceLibrary.sourceFilter;

/** Memoized: filter entries by current search query and source filter. */
export const selectFilteredVoiceEntries = (state: RootState) => {
  const { entries, searchQuery, sourceFilter } = state.voiceLibrary;
  let filtered: VoiceEntry[] = entries;

  if (sourceFilter) {
    filtered = filtered.filter((e: VoiceEntry) => e.source === sourceFilter);
  }

  if (searchQuery.trim()) {
    const q = searchQuery.toLowerCase();
    filtered = filtered.filter(
      (e: VoiceEntry) =>
        e.name.toLowerCase().includes(q) ||
        (e.tags && e.tags.toLowerCase().includes(q)) ||
        (e.notes && e.notes.toLowerCase().includes(q)) ||
        (e.associatedText && e.associatedText.toLowerCase().includes(q))
    );
  }

  return filtered;
};

export default voiceLibrarySlice.reducer;
