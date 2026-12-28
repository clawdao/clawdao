import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { AgentInstance, AgentStatus } from '@clawdao/shared-types';

export interface AgentRuntimeState {
  instances: AgentInstance[];
  loading: Record<string, boolean>;
  errors: Record<string, string | null>;
}

const initialState: AgentRuntimeState = {
  instances: [],
  loading: {},
  errors: {},
};

export const agentRuntimeSlice = createSlice({
  name: 'agentRuntime',
  initialState,
  reducers: {
    setInstanceLoading: (state, action: PayloadAction<{ agentId: string; loading: boolean }>) => {
      state.loading[action.payload.agentId] = action.payload.loading;
      if (action.payload.loading) {
        state.errors[action.payload.agentId] = null;
      }
    },
    setInstanceError: (state, action: PayloadAction<{ agentId: string; error: string }>) => {
      state.errors[action.payload.agentId] = action.payload.error;
      state.loading[action.payload.agentId] = false;
    },
    addOrUpdateInstance: (state, action: PayloadAction<AgentInstance>) => {
      // Clone to avoid shared reference with adapter cache.
      // Adapters mutate their internal instances directly (e.g. instance.status = 'stopped'),
      // which would trigger Immer "readonly property" errors if Redux holds the same reference.
      const instance = { ...action.payload };
      const idx = state.instances.findIndex((i) => i.id === instance.id);
      if (idx >= 0) {
        state.instances[idx] = instance;
      } else {
        state.instances.push(instance);
      }
      state.loading[instance.id] = false;
      state.errors[instance.id] = null;
    },
    removeInstance: (state, action: PayloadAction<string>) => {
      state.instances = state.instances.filter((i) => i.id !== action.payload);
      delete state.loading[action.payload];
      delete state.errors[action.payload];
    },
    updateAgentStatus: (
      state,
      action: PayloadAction<{ agentId: string; status: AgentStatus }>
    ) => {
      const instance = state.instances.find((i) => i.id === action.payload.agentId);
      if (instance) {
        instance.status = action.payload.status;
      }
    },
    clearRuntimeError: (state, action: PayloadAction<string>) => {
      state.errors[action.payload] = null;
    },
  },
});

export const {
  setInstanceLoading,
  setInstanceError,
  addOrUpdateInstance,
  removeInstance,
  updateAgentStatus,
  clearRuntimeError,
} = agentRuntimeSlice.actions;
export default agentRuntimeSlice.reducer;
