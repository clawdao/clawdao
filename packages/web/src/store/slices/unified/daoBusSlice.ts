// unified/daoBusSlice.ts - Unified ClawDao Bus slice
//
// Renamed from airiBusSlice (2026-06-06)
// Manages both module bus state and agent bus state.
//
// Merged from:
// - store/slices/airiBusSlice.ts (deprecated)
// - features/deprecated.ts (deprecated)

import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '@/services/tauri';
import type { ModuleBusState, ModuleBusEvent } from '@clawdao/shared-types';

// Module types (from original slices version)
export interface BusModule {
  name: string;
  identity: Record<string, unknown>;
  possibleEvents: string[];
  announcedAt: string;
}

// Agent types (from original features version)
export interface BusAgent {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'busy';
  capabilities?: string[];
}

export interface BusMessage {
  id: string;
  from: string;
  to: string;
  content: string;
  timestamp: string;
}

export interface BusEvent {
  id: string;
  type: string;
  data: unknown;
  timestamp: string;
}

export type BusConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';


/**
 * @deprecated v1.0.25 — 模块总线已删除 (27-service-separation-plan.md §11)。
 * 此 slice 保留仅为避免破坏引用它的模块（agentRouter / piRuntimeManager 等），
 * 但底层的 WebSocket 连接 (ws://127.0.0.1:18790/ws) 已被移除，事件不再触发。
 * 后续重构中应逐步替换为 event-driver 或直接状态管理。
 * 参考: live-studio 的 ws-bus.ts (独立项目)
 */

// Unified state (legacy — see deprecation note above)
export interface DaoBusState {
  // Module bus state
  connection: ModuleBusState | null;
  modules: BusModule[];
  recentEvents: ModuleBusEvent[];
  maxEvents: number;

  // Agent bus state
  status: BusConnectionStatus;
  agents: BusAgent[];
  messages: BusMessage[];
  events: BusEvent[];

  // Shared state
  loading: boolean;
  error: string | null;
}

const initialState: DaoBusState = {
  // Module bus
  connection: null,
  modules: [],
  recentEvents: [],
  maxEvents: 100,

  // Agent bus
  status: 'disconnected',
  agents: [],
  messages: [],
  events: [],

  // Shared
  loading: false,
  error: null,
};

// Async thunks - Module bus
export const fetchBusStatus = createAsyncThunk('daoBus/fetchStatus', async () => {
  return await invoke<ModuleBusState>('get_module_bus_status');
});

export const fetchRegisteredModules = createAsyncThunk(
  'daoBus/fetchModules',
  async () => {
    return await invoke<BusModule[]>('get_registered_modules');
  }
);

export const sendBusEvent = createAsyncThunk(
  'daoBus/sendEvent',
  async ({ eventType, data }: { eventType: string; data: Record<string, unknown> }) => {
    await invoke('send_module_event', { eventType, data });
  }
);

export const registerConsumer = createAsyncThunk(
  'daoBus/registerConsumer',
  async ({
    event,
    mode,
    group,
  }: {
    event: string;
    mode: 'consumer' | 'consumer-group';
    group?: string;
  }) => {
    await invoke('register_module_consumer', { event, mode, group });
  }
);

// Async thunks - Agent bus
export const connectBus = createAsyncThunk(
  'daoBus/connect',
  async (_, { rejectWithValue }) => {
    try {
      await invoke<void>('airi_bus_connect', {});
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const disconnectBus = createAsyncThunk(
  'daoBus/disconnect',
  async (_, { rejectWithValue }) => {
    try {
      await invoke<void>('airi_bus_disconnect', {});
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const fetchBusAgents = createAsyncThunk(
  'daoBus/fetchAgents',
  async (_, { rejectWithValue }) => {
    try {
      const response = await invoke<BusAgent[]>('airi_bus_list_agents', {});
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

export const sendBusMessage = createAsyncThunk(
  'daoBus/sendMessage',
  async (input: { to: string; content: string }, { rejectWithValue }) => {
    try {
      const response = await invoke<BusMessage>('airi_bus_send_message', { input });
      return response;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return rejectWithValue(message);
    }
  }
);

// Slice
export const daoBusSlice = createSlice({
  name: 'daoBus',
  initialState,
  reducers: {
    // Module bus reducers
    busConnected: (state, action: PayloadAction<ModuleBusState>) => {
      state.connection = action.payload;
      // Mirror connection.connected into the high-level status so they
      // don't drift out of sync — previously this was unconditionally
      // 'connected', which masked failed reconnects in the UI (the badge
      // still showed "已断开" because the component reads
      // connection.connected, but any code reading `state.status` saw a
      // misleading "connected").
      state.status = action.payload.connected ? 'connected' : 'disconnected';
    },
    busDisconnected: (state) => {
      if (state.connection) {
        state.connection.connected = false;
        state.connection.announced = false;
      }
      state.modules = [];
      state.status = 'disconnected';
    },
    moduleAnnounced: (state, action: PayloadAction<BusModule>) => {
      const existing = state.modules.find((m) => m.name === action.payload.name);
      if (existing) {
        Object.assign(existing, action.payload);
      } else {
        state.modules.push(action.payload);
      }
    },
    moduleDeAnnounced: (state, action: PayloadAction<string>) => {
      state.modules = state.modules.filter((m) => m.name !== action.payload);
    },
    eventReceived: (state, action: PayloadAction<ModuleBusEvent>) => {
      state.recentEvents.unshift(action.payload);
      if (state.recentEvents.length > state.maxEvents) {
        state.recentEvents = state.recentEvents.slice(0, state.maxEvents);
      }
    },
    clearEvents: (state) => {
      state.recentEvents = [];
    },

    // Agent bus reducers
    setConnectionStatus: (state, action: PayloadAction<BusConnectionStatus>) => {
      state.status = action.payload;
    },
    setAgents: (state, action: PayloadAction<BusAgent[]>) => {
      state.agents = action.payload;
    },
    addMessage: (state, action: PayloadAction<BusMessage>) => {
      state.messages.unshift(action.payload);
      if (state.messages.length > 100) {
        state.messages.pop();
      }
    },
    addEvent: (state, action: PayloadAction<BusEvent>) => {
      state.events.unshift(action.payload);
      if (state.events.length > 100) {
        state.events.pop();
      }
    },
    updateAgentStatus: (state, action: PayloadAction<{ agentId: string; status: BusAgent['status'] }>) => {
      const agent = state.agents.find(a => a.id === action.payload.agentId);
      if (agent) {
        agent.status = action.payload.status;
      }
    },
    clearMessages: (state) => {
      state.messages = [];
    },
    clearAgentEvents: (state) => {
      state.events = [];
    },

    // Shared reducers
    setMaxEvents: (state, action: PayloadAction<number>) => {
      state.maxEvents = action.payload;
      if (state.recentEvents.length > state.maxEvents) {
        state.recentEvents = state.recentEvents.slice(0, state.maxEvents);
      }
    },
  },
  extraReducers: (builder) => {
    // Module bus
    builder
      .addCase(fetchBusStatus.fulfilled, (state, action) => {
        state.connection = action.payload;
      })
      .addCase(fetchBusStatus.rejected, (state, action) => {
        state.error = action.error.message || 'Failed to fetch bus status';
      })
      .addCase(fetchRegisteredModules.fulfilled, (state, action) => {
        state.modules = action.payload;
      })
      .addCase(fetchRegisteredModules.rejected, (state, action) => {
        state.error = action.error.message || 'Failed to fetch modules';
      });

    // Agent bus
    builder
      .addCase(connectBus.pending, (state) => {
        state.loading = true;
        state.status = 'connecting';
        state.error = null;
      })
      .addCase(connectBus.fulfilled, (state) => {
        state.loading = false;
        state.status = 'connected';
      })
      .addCase(connectBus.rejected, (state, action) => {
        state.loading = false;
        state.status = 'error';
        state.error = action.payload as string;
      })
      .addCase(disconnectBus.fulfilled, (state) => {
        state.status = 'disconnected';
        state.agents = [];
      })
      .addCase(fetchBusAgents.fulfilled, (state, action) => {
        state.agents = action.payload;
      })
      .addCase(sendBusMessage.fulfilled, (state, action) => {
        state.messages.unshift(action.payload);
      });
  },
});

export const {
  busConnected,
  busDisconnected,
  moduleAnnounced,
  moduleDeAnnounced,
  eventReceived,
  clearEvents,
  setConnectionStatus,
  setAgents,
  addMessage,
  addEvent,
  updateAgentStatus,
  clearMessages,
  clearAgentEvents,
  setMaxEvents,
} = daoBusSlice.actions;

// Selectors
export const selectBusStatus = (state: {daoBus: DaoBusState}) => state.daoBus.status;
export const selectBusModules = (state: {daoBus: DaoBusState}) => state.daoBus.modules;
export const selectBusAgents = (state: {daoBus: DaoBusState}) => state.daoBus.agents;
export const selectBusMessages = (state: {daoBus: DaoBusState}) => state.daoBus.messages;
export const selectBusEvents = (state: {daoBus: DaoBusState}) => state.daoBus.events;
export const selectOnlineAgents = (state: {daoBus: DaoBusState}) =>
  state.daoBus.agents.filter(a => a.status === 'online');

export default daoBusSlice.reducer;