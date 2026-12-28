/**
 * fix37-employee-llm-default.test.ts —— 派工闸门的**行为级**守卫。
 *
 * ⭐ v1.0.33 / fix-37 —— 事故：CEO 派工给一个「默认配置」的员工
 *   （员工设置里「LLM 引擎 = 跟随 CEO」「模型 = 跟随引擎默认」）
 *   ⇒ 任务被判成「未配置 LLM 模型」直接失败。
 *
 * ── 为什么要有这一层（纯函数守卫不够）─────────────────────────────────
 *   `services/llm/__tests__/employeeLlm.test.ts` 只证明**解析器**的行为；
 *   而事故发生在**闸门**上（闸门决定任务到底跑不跑）。
 *   ⇒ 这里守的是「默认配置的员工具备派工后，任务**真的执行了**」。
 *
 *   ⚠️ 量具边界：这里断言的是**渲染层**（闸门 + 载荷），
 *   **不**证明 sidecar 真的跑在那个模型上（那要真机取证）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore, createSlice, PayloadAction } from '@reduxjs/toolkit';
import taskQueueReducer, { processNextTask, type TaskItem } from '../taskQueue.slice';
import type { AppSettings } from '../../../services/settings';

// ---------------------------------------------------------------------------
// Mocks（与 taskQueue.slice.test.ts 同构 —— 那条链路会拉起 Tauri 插件）
// ---------------------------------------------------------------------------

vi.mock('../../../services/piRuntimeManager', () => ({
  agentRuntime: {
    getAdapter: vi.fn().mockReturnValue(undefined),
    subscribe: vi.fn().mockReturnValue(() => {}),
    execute: vi.fn().mockResolvedValue({ taskId: 'test', success: true, data: { message: 'ok' } }),
  },
}));

vi.mock('../../../services/adapters/employeeAdapter', () => ({
  buildEmployeeSystemPrompt: vi.fn().mockReturnValue('mock-system-prompt'),
  employeeAdapter: { execute: vi.fn() },
}));

vi.mock('../../../services/skillRegistry', () => ({
  getAllSkillToolDefinitions: vi.fn().mockReturnValue([]),
}));

vi.mock('../ceoChat.slice', () => ({
  default: (state = {}) => state,
  addCeoMessage: vi.fn((content: string) => ({
    type: 'ceoChat/addCeoMessage',
    payload: { id: `mock-ceo-${Date.now()}`, role: 'ceo' as const, content, createdAt: new Date().toISOString() },
  })),
}));

vi.mock('../../sessionSlice', () => ({
  default: (state = {}) => state,
  createSession: vi.fn(() => ({
    type: 'session/create/fulfilled',
    payload: { id: 'mock-session-id' },
  })),
  addMessage: vi.fn(() => ({ type: 'session/addMessage', payload: undefined })),
  persistMessage: vi.fn(() => ({ type: 'session/persistMessage', payload: undefined })),
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../services/imReplyService', () => ({
  send: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function employeeReducer(state = { items: [] as any[] }) {
  return state;
}

function modelReducerStub(initial: any) {
  const slice = createSlice({
    name: 'model',
    initialState: initial,
    reducers: {
      noop(state, _action: PayloadAction) {
        return state;
      },
    },
  });
  return slice.reducer;
}

function createSettingsReducerStub() {
  const initialState: { settings: AppSettings | null } = {
    settings: {
      schemaVersion: 1,
      language: 'zh-CN',
      theme: 'system',
      accentColor: '#636d6f',
      shortcuts: { voiceInput: '', screenshot: '', toggleOverlay: '', quickChat: '' },
      memory: { shortTermEnabled: true, shortTermThreshold: 20, longTermEnabled: false },
      audio: { inputDevice: 'default', outputDevice: 'default' },
      serverRuntime: { port: 18790, hostname: '127.0.0.1', heartbeatIntervalMs: 3000, reconnectMaxDelayMs: 30000 },
      agents: {},
      pipelines: [],
      permissions: { allowPlugins: [], denyPlugins: [] },
      taskExecution: { maxParallel: 3, timeoutSecs: 600 },
      autoEvolve: false,
      learningMode: 'disabled',
    } as unknown as AppSettings,
  };
  const slice = createSlice({
    name: 'settings',
    initialState,
    reducers: {
      setMaxParallel(state) {
        return state;
      },
    },
  });
  return slice.reducer;
}

const LLM_ENTRY = {
  id: 'api-llm-minimax-cn-1',
  name: 'MiniMax (CN)',
  providerId: 'minimax-cn',
  type: 'llm',
  category: 'api',
  enabled: true,
  models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
  defaultModel: 'MiniMax-M3',
  // ⭐ v1.0.36 —— 派工路要把这两个兜底字段透传到 sidecar（Path 2 合成）。
  api: 'anthropic-messages',
  baseUrl: 'https://api.minimaxi.com/anthropic',
};

function modelState(entries: any[], activeLlm: string | null = null, loaded = true) {
  return {
    entries,
    activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
    activeModelByCapability: {},
    validationStatus: {},
    loaded,
  };
}

function createTaskItem(id: string, overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id,
    content: '整理课程简介',
    assignerId: 'ceo',
    assigneeId: 'emp-default',
    priority: 'normal',
    status: 'pending',
    dependsOn: [],
    executionLogs: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  } as TaskItem;
}

function createStore(opts: {
  employee: any;
  model: any;
  task?: TaskItem;
}) {
  return configureStore({
    reducer: {
      taskQueue: taskQueueReducer,
      employee: employeeReducer,
      settings: createSettingsReducerStub(),
      model: modelReducerStub(opts.model),
    },
    preloadedState: {
      taskQueue: {
        items: [opts.task ?? createTaskItem('t-1')],
        isProcessing: false,
      } as any,
      employee: { items: [opts.employee] },
      model: opts.model,
    } as any,
  });
}

async function mockEmployeeAdapterExecute() {
  const mod = await import('../../../services/adapters/employeeAdapter');
  return vi.mocked(mod.employeeAdapter.execute);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 守卫
// ---------------------------------------------------------------------------

describe('fix-37: 派工闸门 —— 「跟随」不是「未配置」', () => {
  it('① 默认配置的员工（两个模型字段都空 = 跟随 CEO）⇒ 任务照常执行', async () => {
    const execute = await mockEmployeeAdapterExecute();
    execute.mockResolvedValue({ taskId: 't-1', success: true, data: { text: '干完了' } });

    const store = createStore({
      // ⭐ 事故现场：员工设置里两个下拉都是默认 ⇒ 落库后两个字段都是空。
      employee: { id: 'emp-default', name: '视频策划', role: 'member' },
      model: modelState([LLM_ENTRY], LLM_ENTRY.id),
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const state = store.getState().taskQueue;
    // ⭐ 核心断言：**不是**「未配置 LLM 模型」的失败。
    expect(state.items[0].status).not.toBe('failed');
    expect(state.items[0].error ?? '').not.toContain('未配置 LLM 模型');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('② 默认配置的员工 ⇒ 执行载荷里带上解析出来的模型 pin', async () => {
    const execute = await mockEmployeeAdapterExecute();
    execute.mockResolvedValue({ taskId: 't-1', success: true, data: { text: '干完了' } });

    const store = createStore({
      employee: { id: 'emp-default', name: '视频策划', role: 'member' },
      model: modelState([LLM_ENTRY], LLM_ENTRY.id),
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const payload = (execute.mock.calls[0]?.[1] as any)?.payload;
    expect(payload?.modelProvider).toBe('minimax-cn');
    expect(payload?.modelName).toBe('MiniMax-M3');
    // ⭐ v1.0.36 —— 断点守卫：binding 里的协议/端点必须随 payload 下发，
    //   否则 sidecar 的 resolvePinnedModel 合成兜底（Path 2）永远不可用。
    expect(payload?.modelApi).toBe('anthropic-messages');
    expect(payload?.modelBaseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  it('③ 员工选了引擎、模型留空（跟随引擎默认）⇒ 同样照常执行', async () => {
    const execute = await mockEmployeeAdapterExecute();
    execute.mockResolvedValue({ taskId: 't-1', success: true, data: { text: '干完了' } });

    const store = createStore({
      employee: {
        id: 'emp-default',
        name: '视频策划',
        role: 'member',
        modelProvider: LLM_ENTRY.id, // 引擎选了，模型留空
      },
      model: modelState([LLM_ENTRY], LLM_ENTRY.id),
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const state = store.getState().taskQueue;
    expect(state.items[0].status).not.toBe('failed');
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('④ 系统里一个可用 LLM 都没有 ⇒ 失败，但提示指向「设置 → 模型」', async () => {
    const execute = await mockEmployeeAdapterExecute();

    const store = createStore({
      employee: { id: 'emp-default', name: '视频策划', role: 'member' },
      model: modelState([], null, true), // 目录已加载完毕，但空的
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const state = store.getState().taskQueue;
    expect(state.items[0].status).toBe('failed');
    // 不能再把人引向「员工设置 → 模型」—— 那里本来就有「跟随 CEO」。
    expect(state.items[0].error ?? '').not.toContain('员工设置');
    expect(state.items[0].error ?? '').toContain('没有可用的 LLM 模型');
    expect(execute).not.toHaveBeenCalled();
  });

  it('⑤ 模型目录还没加载完 ⇒ 不误杀任务（交给 sidecar 决定）', async () => {
    const execute = await mockEmployeeAdapterExecute();
    execute.mockResolvedValue({ taskId: 't-1', success: true, data: { text: '干完了' } });

    const store = createStore({
      employee: { id: 'emp-default', name: '视频策划', role: 'member' },
      model: modelState([], null, false), // 还没加载完
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const state = store.getState().taskQueue;
    expect(state.items[0].status).not.toBe('failed');
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
