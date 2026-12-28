import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
import type { AgentPreset, CreateAgentPresetInput } from '@clawdao/shared-types';
import { agentPresets as builtInPresets } from '../../features/agent-manager/data/employeeTemplates';

export interface AgentPresetState {
  items: AgentPreset[];
  loading: boolean;
  error: string | null;
  source: 'remote' | 'local';
}

const initialState: AgentPresetState = {
  items: [],
  loading: false,
  error: null,
  source: 'local',
};

const PERSIST_KEY = 'clawdao.agentPresets.v1';

/**
 * localStorage 载荷。v1 是裸数组，v2 包了一层 `seedVersion`。
 *
 * 加这个版本戳的原因：读取逻辑是 `persisted ?? builtInPresets`，缓存一旦
 * 写入就再也不看种子 —— 种子改了名字，老用户永远看不到。2026-06-13 把
 * `default` 从「小秋」改名成「夏至」，就是被这条路径吃掉的（2026-09-10
 * 排查时用户机器上仍然是「小秋」）。
 */
interface PersistedPresets {
  seedVersion: number;
  items: AgentPreset[];
}

/**
 * `presetSeeds` 里内置模板的 name / description / 默认值发生变更时 +1。
 * 不改这里的代价只有一个：老用户的缓存继续显示旧名字。
 *
 * 2026-09-10 — 码哥→编码经理，网探→网络探索，数析→数据分析。
 */
const PRESET_SEED_VERSION = 2;

function readPersistedPresets(): PersistedPresets | null {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    // v1 遗留：裸数组、没有版本戳 → 按 0 处理，下次读取时同步一次种子。
    if (Array.isArray(parsed)) return { seedVersion: 0, items: parsed as AgentPreset[] };
    if (!parsed || typeof parsed !== 'object') return null;
    const { seedVersion, items } = parsed as Partial<PersistedPresets>;
    if (!Array.isArray(items)) return null;
    return { seedVersion: Number(seedVersion) || 0, items };
  } catch {
    return null;
  }
}

function writePersistedPresets(items: AgentPreset[]): void {
  try {
    localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({ seedVersion: PRESET_SEED_VERSION, items } satisfies PersistedPresets),
    );
  } catch {
    // ignore quota or unavailable storage
  }
}

/**
 * 种子版本落后时，用种子里的内置模板覆盖缓存中的同 id 条目；用户自建的
 * 预设（id 不在种子里）原样保留。
 *
 * 代价：用户对**内置**模板做过的「编辑」会随版本升级被种子覆盖掉。内置
 * 模板跟着版本走是这里想要的语义；真要保留用户改动，得给内置项再加一个
 * 「已编辑」标记，等真有人抱怨再说。
 */
function syncBuiltInPresets(persisted: PersistedPresets): AgentPreset[] {
  if (persisted.seedVersion >= PRESET_SEED_VERSION) return persisted.items;
  const seedIds = new Set(builtInPresets.map((p) => p.id));
  return [...builtInPresets, ...persisted.items.filter((p) => !seedIds.has(p.id))];
}

function generateId(prefix = 'preset'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function presetFromInput(input: CreateAgentPresetInput): AgentPreset {
  const ts = nowIso();
  return {
    id: generateId(),
    name: input.name,
    identifier: input.identifier,
    description: input.description,
    category: input.category,
    icon: input.icon,
    color: input.color,
    roleTitle: input.roleTitle,
    roleGoal: input.roleGoal,
    roleBackstory: input.roleBackstory,
    defaultRoleTitle: input.defaultRoleTitle ?? input.roleTitle,
    defaultRoleGoal: input.defaultRoleGoal ?? input.roleGoal,
    defaultRoleBackstory: input.defaultRoleBackstory ?? input.roleBackstory,
    skills: input.skills,
    tools: input.tools,
    mcpServers: input.mcpServers,
    defaultSkills: input.defaultSkills ?? input.skills,
    defaultTools: input.defaultTools ?? input.tools,
    defaultCapabilities: input.defaultCapabilities,
    systemPrompt: input.systemPrompt,
    defaultSystemPrompt: input.defaultSystemPrompt ?? input.systemPrompt,
    personality: input.personality,
    identityMode: input.identityMode,
    memoryMode: input.memoryMode,
    temperature: input.temperature,
    maxTokens: input.maxTokens,
    defaultMaxConcurrentTasks: input.defaultMaxConcurrentTasks,
    defaultCanDelegate: input.defaultCanDelegate,
    defaultCanEscalate: input.defaultCanEscalate,
    isBuiltIn: input.isBuiltIn ?? false,
    type: input.type ?? 'custom',
    createdAt: ts,
    updatedAt: ts,
  };
}

export const fetchAgentPresets = createAsyncThunk<
  { items: AgentPreset[]; source: 'remote' | 'local' },
  void,
  { rejectValue: string }
>('agentPreset/fetchAgentPresets', async (_, { rejectWithValue }) => {
  try {
    const remote = await invoke<AgentPreset[]>('agent_preset_list', {});
    if (Array.isArray(remote) && remote.length > 0) {
      writePersistedPresets(remote);
      return { items: remote, source: 'remote' };
    }
  } catch {
    // backend not ready — fall back below
  }

  const persisted = readPersistedPresets();
  if (!persisted) {
    writePersistedPresets(builtInPresets);
    return { items: builtInPresets, source: 'local' };
  }

  const localItems = syncBuiltInPresets(persisted);
  // 只在真的同步过时回写，避免每次启动都写一遍 localStorage。
  if (persisted.seedVersion < PRESET_SEED_VERSION) writePersistedPresets(localItems);
  if (!localItems.length) {
    return rejectWithValue('No agent presets available');
  }
  return { items: localItems, source: 'local' };
});

export const createAgentPreset = createAsyncThunk<
  AgentPreset,
  CreateAgentPresetInput,
  { state: RootState; rejectValue: string }
>('agentPreset/createAgentPreset', async (input, { getState }) => {
  try {
    const remote = await invoke<AgentPreset>('agent_preset_create', { input });
    return remote;
  } catch {
    const created = presetFromInput(input);
    const items = [...getState().agentPreset.items, created];
    writePersistedPresets(items);
    return created;
  }
});

export const updateAgentPreset = createAsyncThunk<
  AgentPreset,
  { id: string; updates: Partial<AgentPreset> },
  { state: RootState; rejectValue: string }
>('agentPreset/updateAgentPreset', async ({ id, updates }, { getState, rejectWithValue }) => {
  try {
    const remote = await invoke<AgentPreset>('agent_preset_update', { id, updates });
    return remote;
  } catch {
    const existing = getState().agentPreset.items.find((p: AgentPreset) => p.id === id);
    if (!existing) return rejectWithValue('Preset not found');
    const next: AgentPreset = { ...existing, ...updates, updatedAt: nowIso() };
    const items = getState().agentPreset.items.map((p: AgentPreset) => (p.id === id ? next : p));
    writePersistedPresets(items);
    return next;
  }
});

export const deleteAgentPreset = createAsyncThunk<
  string,
  string,
  { state: RootState; rejectValue: string }
>('agentPreset/deleteAgentPreset', async (id, { getState, rejectWithValue }) => {
  const existing = getState().agentPreset.items.find((p: AgentPreset) => p.id === id);
  if (existing?.isBuiltIn) {
    return rejectWithValue('Built-in presets cannot be deleted');
  }
  try {
    await invoke<void>('agent_preset_delete', { id });
  } catch {
    // ignore; fall back to local mutation
  }
  const items = getState().agentPreset.items.filter((p: AgentPreset) => p.id !== id);
  writePersistedPresets(items);
  return id;
});

const agentPresetSlice = createSlice({
  name: 'agentPreset',
  initialState,
  reducers: {
    setAgentPresets: (state, action: PayloadAction<AgentPreset[]>) => {
      state.items = action.payload;
    },
    resetToBuiltIn: (state) => {
      state.items = builtInPresets;
      state.source = 'local';
      writePersistedPresets(builtInPresets);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchAgentPresets.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchAgentPresets.fulfilled, (state, action) => {
        state.loading = false;
        state.items = action.payload.items;
        state.source = action.payload.source;
      })
      .addCase(fetchAgentPresets.rejected, (state, action) => {
        state.loading = false;
        state.error = (action.payload as string) || 'Failed to fetch agent presets';
      })
      .addCase(createAgentPreset.fulfilled, (state, action) => {
        state.items.push(action.payload);
      })
      .addCase(createAgentPreset.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to create agent preset';
      })
      .addCase(updateAgentPreset.fulfilled, (state, action) => {
        const index = state.items.findIndex((item) => item.id === action.payload.id);
        if (index !== -1) state.items[index] = action.payload;
      })
      .addCase(updateAgentPreset.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to update agent preset';
      })
      .addCase(deleteAgentPreset.fulfilled, (state, action) => {
        state.items = state.items.filter((item) => item.id !== action.payload);
      })
      .addCase(deleteAgentPreset.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to delete agent preset';
      });
  },
});

export const { setAgentPresets, resetToBuiltIn } = agentPresetSlice.actions;

export const selectAllAgentPresets = (state: RootState): AgentPreset[] => state.agentPreset.items;
export const selectAgentPresetSource = (state: RootState) => state.agentPreset.source;
export const selectAgentPresetById = (state: RootState, id: string) =>
  state.agentPreset.items.find((item: AgentPreset) => item.id === id);
export const selectAgentPresetsByCategory = (state: RootState, category: string) =>
  state.agentPreset.items.filter((item: AgentPreset) => item.category === category);

export default agentPresetSlice.reducer;
