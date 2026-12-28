import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type {
  MarketRegistryIndex,
  MarketAgentEntry,
} from '../services/marketplace';
import {
  fetchMarketIndex,
  searchMarketAgents,
  getMarketCache,
  saveMarketCache,
  getInstalledMarketAgents,
  addInstalledMarketAgent,
  removeInstalledMarketAgent,
} from '../services/marketplace';

export interface MarketplaceState {
  index: MarketRegistryIndex | null;
  entries: MarketAgentEntry[];
  installed: string[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
  selectedTag: string | null;
  registryUrl: string;
}

const cache = getMarketCache();
const initialState: MarketplaceState = {
  index: cache?.index || null,
  entries: cache?.index?.agents || [],
  installed: getInstalledMarketAgents(),
  loading: false,
  error: null,
  searchQuery: '',
  selectedTag: null,
  registryUrl: cache?.registryUrl || '',
};

export const loadMarketIndex = createAsyncThunk(
  'marketplace/loadIndex',
  async (registryUrl: string | undefined, { rejectWithValue }) => {
    try {
      const index = await fetchMarketIndex(registryUrl);
      saveMarketCache({
        registryUrl: registryUrl || '',
        index,
        fetchedAt: new Date().toISOString(),
      });
      return { index, registryUrl: registryUrl || '' };
    } catch (e) {
      return rejectWithValue(e instanceof Error ? e.message : 'Failed to load market index');
    }
  }
);

export const marketplaceSlice = createSlice({
  name: 'marketplace',
  initialState,
  reducers: {
    setSearchQuery: (state, action: PayloadAction<string>) => {
      state.searchQuery = action.payload;
      if (state.index) {
        const result = searchMarketAgents(state.index, action.payload, state.selectedTag || undefined);
        state.entries = result.entries;
      }
    },
    setSelectedTag: (state, action: PayloadAction<string | null>) => {
      state.selectedTag = action.payload;
      if (state.index) {
        const result = searchMarketAgents(
          state.index,
          state.searchQuery,
          action.payload || undefined
        );
        state.entries = result.entries;
      }
    },
    installAgent: (state, action: PayloadAction<string>) => {
      addInstalledMarketAgent(action.payload);
      if (!state.installed.includes(action.payload)) {
        state.installed.push(action.payload);
      }
    },
    uninstallAgent: (state, action: PayloadAction<string>) => {
      removeInstalledMarketAgent(action.payload);
      state.installed = state.installed.filter((id) => id !== action.payload);
    },
    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadMarketIndex.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadMarketIndex.fulfilled, (state, action) => {
        state.loading = false;
        state.index = action.payload.index;
        state.registryUrl = action.payload.registryUrl;
        state.entries = action.payload.index.agents;
        state.searchQuery = '';
        state.selectedTag = null;
      })
      .addCase(loadMarketIndex.rejected, (state, action) => {
        state.loading = false;
        state.error = (action.payload as string) || 'Failed to load marketplace';
      });
  },
});

export const {
  setSearchQuery,
  setSelectedTag,
  installAgent,
  uninstallAgent,
  clearError,
} = marketplaceSlice.actions;
export default marketplaceSlice.reducer;
