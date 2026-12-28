import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { AgentConfig } from '@clawdao/shared-types';
import { loadRegistry } from '../services/registryLoader';

export interface AgentHubState {
  registry: AgentConfig[];
  installed: string[];
  loading: boolean;
  error: string | null;
  selectedAgentId: string | null;
}

const initialState: AgentHubState = {
  registry: [],
  installed: [],
  loading: false,
  error: null,
  selectedAgentId: null,
};

export const loadAgentRegistry = createAsyncThunk('agentHub/loadRegistry', async () => {
  return await loadRegistry();
});

export const detectAgent = createAsyncThunk(
  'agentHub/detect',
  async (agentId: string, { getState }) => {
    const state = getState() as { agentHub: AgentHubState };
    const agent = state.agentHub.registry.find((a) => a.id === agentId);
    if (!agent) throw new Error('Agent not found in registry');

    // In production, this would call the adapter's detect() method
    // For now, simulate detection
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { agentId, detected: Math.random() > 0.3 };
  }
);

export const agentHubSlice = createSlice({
  name: 'agentHub',
  initialState,
  reducers: {
    addToHub: (state, action: PayloadAction<string>) => {
      if (!state.installed.includes(action.payload)) {
        state.installed.push(action.payload);
      }
    },
    removeFromHub: (state, action: PayloadAction<string>) => {
      state.installed = state.installed.filter((id) => id !== action.payload);
    },
    selectAgent: (state, action: PayloadAction<string | null>) => {
      state.selectedAgentId = action.payload;
    },
    clearError: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(loadAgentRegistry.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(loadAgentRegistry.fulfilled, (state, action) => {
        state.loading = false;
        state.registry = action.payload;
      })
      .addCase(loadAgentRegistry.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Failed to load registry';
      })
      .addCase(detectAgent.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(detectAgent.fulfilled, (state, action) => {
        state.loading = false;
        if (action.payload.detected && !state.installed.includes(action.payload.agentId)) {
          state.installed.push(action.payload.agentId);
        }
      })
      .addCase(detectAgent.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error.message || 'Detection failed';
      });
  },
});

export const { addToHub, removeFromHub, selectAgent, clearError } = agentHubSlice.actions;
export default agentHubSlice.reducer;
