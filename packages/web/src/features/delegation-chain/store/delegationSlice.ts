import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../../services/tauri';
import type { DelegationChain, QueuedTask, TaskEvent, CreateDelegationChainInput, UpdateDelegationChainInput, CreateQueuedTaskInput } from '../types';

export interface DelegationChainState {
  chains: DelegationChain[];
  tasks: QueuedTask[];
  events: TaskEvent[];
  loading: boolean;
  error: string | null;
}

const initialState: DelegationChainState = {
  chains: [],
  tasks: [],
  events: [],
  loading: false,
  error: null,
};

export const fetchDelegationChains = createAsyncThunk(
  'delegationChain/fetchAll',
  async (_, { rejectWithValue }) => {
    try {
      const response = await invoke<DelegationChain[]>('delegation_chain_list', {});
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const createDelegationChain = createAsyncThunk(
  'delegationChain/create',
  async (input: CreateDelegationChainInput, { rejectWithValue }) => {
    try {
      const response = await invoke<DelegationChain>('delegation_chain_create', { input });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const updateDelegationChain = createAsyncThunk(
  'delegationChain/update',
  async ({ id, updates }: UpdateDelegationChainInput, { rejectWithValue }) => {
    try {
      const response = await invoke<DelegationChain>('delegation_chain_update', { id, updates });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const deleteDelegationChain = createAsyncThunk(
  'delegationChain/delete',
  async (id: string, { rejectWithValue }) => {
    try {
      await invoke<void>('delegation_chain_delete', { id });
      return id;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const startDelegationChain = createAsyncThunk(
  'delegationChain/start',
  async (id: string, { rejectWithValue }) => {
    try {
      const response = await invoke<DelegationChain>('delegation_chain_start', { id });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const stopDelegationChain = createAsyncThunk(
  'delegationChain/stop',
  async (id: string, { rejectWithValue }) => {
    try {
      const response = await invoke<DelegationChain>('delegation_chain_stop', { id });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const fetchQueuedTasks = createAsyncThunk(
  'delegationChain/fetchTasks',
  async (_, { rejectWithValue }) => {
    try {
      const response = await invoke<QueuedTask[]>('task_queue_list', {});
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const createQueuedTask = createAsyncThunk(
  'delegationChain/createTask',
  async (input: CreateQueuedTaskInput, { rejectWithValue }) => {
    try {
      const response = await invoke<QueuedTask>('task_queue_create', { input });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

const delegationChainSlice = createSlice({
  name: 'delegationChain',
  initialState,
  reducers: {
    setDelegationChains: (state, action: PayloadAction<DelegationChain[]>) => {
      state.chains = action.payload;
    },
    setQueuedTasks: (state, action: PayloadAction<QueuedTask[]>) => {
      state.tasks = action.payload;
    },
    addTaskEvent: (state, action: PayloadAction<TaskEvent>) => {
      state.events.unshift(action.payload);
      if (state.events.length > 100) {
        state.events.pop();
      }
    },
    updateTaskProgress: (state, action: PayloadAction<{ chainId: string; progress: number }>) => {
      const chain = state.chains.find(c => c.id === action.payload.chainId);
      if (chain) {
        chain.progress = action.payload.progress;
      }
    },
    updateChainStatus: (state, action: PayloadAction<{ chainId: string; status: DelegationChain['status'] }>) => {
      const chain = state.chains.find(c => c.id === action.payload.chainId);
      if (chain) {
        chain.status = action.payload.status;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchDelegationChains.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchDelegationChains.fulfilled, (state, action) => {
        state.loading = false;
        state.chains = action.payload;
      })
      .addCase(fetchDelegationChains.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      .addCase(createDelegationChain.fulfilled, (state, action) => {
        state.chains.push(action.payload);
      })
      .addCase(updateDelegationChain.fulfilled, (state, action) => {
        const index = state.chains.findIndex(c => c.id === action.payload.id);
        if (index !== -1) {
          state.chains[index] = action.payload;
        }
      })
      .addCase(deleteDelegationChain.fulfilled, (state, action) => {
        state.chains = state.chains.filter(c => c.id !== action.payload);
      })
      .addCase(startDelegationChain.fulfilled, (state, action) => {
        const index = state.chains.findIndex(c => c.id === action.payload.id);
        if (index !== -1) {
          state.chains[index] = action.payload;
        }
      })
      .addCase(stopDelegationChain.fulfilled, (state, action) => {
        const index = state.chains.findIndex(c => c.id === action.payload.id);
        if (index !== -1) {
          state.chains[index] = action.payload;
        }
      })
      .addCase(fetchQueuedTasks.fulfilled, (state, action) => {
        state.tasks = action.payload;
      })
      .addCase(createQueuedTask.fulfilled, (state, action) => {
        state.tasks.push(action.payload);
      });
  },
});

export const {
  setDelegationChains,
  setQueuedTasks,
  addTaskEvent,
  updateTaskProgress,
  updateChainStatus,
} = delegationChainSlice.actions;

export const selectAllChains = (state: { delegationChain: DelegationChainState }) =>
  state.delegationChain.chains;

export const selectChainById = (state: { delegationChain: DelegationChainState }, id: string) =>
  state.delegationChain.chains.find(c => c.id === id);

export const selectAllTasks = (state: { delegationChain: DelegationChainState }) =>
  state.delegationChain.tasks;

export const selectTaskById = (state: { delegationChain: DelegationChainState }, id: string) =>
  state.delegationChain.tasks.find(t => t.id === id);

export const selectTasksByStatus = (state: { delegationChain: DelegationChainState }, status: QueuedTask['status']) =>
  state.delegationChain.tasks.filter(t => t.status === status);

export const selectRecentEvents = (state: { delegationChain: DelegationChainState }) =>
  state.delegationChain.events.slice(0, 50);

export default delegationChainSlice.reducer;
