import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore, combineReducers, createSlice, PayloadAction } from '@reduxjs/toolkit';
import taskQueueReducer, {
  startTask,
  completeTask,
  failTask,
  removeTask,
  clearCompletedTasks,
  enqueueTask,
  processNextTask,
  taskQueueMiddleware,
} from './taskQueue.slice';
import type { TaskItem, TaskQueueState } from './taskQueue.slice';
// TYPE-ONLY import — the real services/settings pulls in
// @tauri-apps/plugin-store which is unavailable in jsdom test env.
// We only need the AppSettings shape for the stub reducer.
import type { AppSettings } from '../../services/settings';

// Simple employee reducer stub so state.employee.items exists
function employeeReducer(state = { items: [] as any[] }) {
  return state;
}

// Settings reducer stub so getMaxParallel() can read state.settings.settings
// (P0 parallel follow-up: processNextTask reads taskExecution.maxParallel
//  from the settings slice). Tests that want to override maxParallel
//  can pass `settingsOverrides` to createTestStore.
function createSettingsReducerStub(initial: Partial<AppSettings> = {}) {
  const initialState: { settings: AppSettings | null } = {
    settings: {
      schemaVersion: 1,
      language: 'zh-CN',
      theme: 'system',
      accentColor: '#6366f1',
      shortcuts: { voiceInput: '', screenshot: '', toggleOverlay: '', quickChat: '' },
      memory: { shortTermEnabled: true, shortTermThreshold: 20, longTermEnabled: false },
      audio: { inputDevice: 'default', outputDevice: 'default' },
      serverRuntime: {
        port: 18790,
        hostname: '127.0.0.1',
        heartbeatIntervalMs: 3000,
        reconnectMaxDelayMs: 30000,
      },
      agents: {},
      pipelines: [],
      permissions: { allowPlugins: [], denyPlugins: [] },
      taskExecution: { maxParallel: 3, timeoutSecs: 600 },
      autoEvolve: false,
      learningMode: 'disabled',
      ...initial,
    },
  };
  const slice = createSlice({
    name: 'settings',
    initialState,
    reducers: {
      setMaxParallel(state, action: PayloadAction<number>) {
        if (state.settings) {
          state.settings.taskExecution = {
            ...(state.settings.taskExecution ?? { maxParallel: 3, timeoutSecs: 600 }),
            maxParallel: action.payload,
          };
        }
      },
    },
  });
  return { reducer: slice.reducer, actions: slice.actions };
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock('../../services/piRuntimeManager', () => ({
  agentRuntime: {
    getAdapter: vi.fn().mockReturnValue({ execute: vi.fn() }),
    subscribe: vi.fn().mockReturnValue(() => {}),
    execute: vi.fn().mockResolvedValue({
      taskId: 'test',
      success: true,
      data: { message: 'Mocked adapter result' },
    }),
  },
}));

// Break the transitive import chain that would otherwise load the real
// `store/index.ts` from inside the test (and fail because the real
// store pulls in Tauri plugins). taskQueue.slice imports
// `services/adapters/pi` (for buildEmployeeSystemPrompt) and
// `services/skillRegistry` (for getAllSkillToolDefinitions), which in
// turn import `agentRouter` → `store`. We don't need any of that
// machinery for the unit tests here — stub it out.
vi.mock('../../services/adapters/employeeAdapter', () => ({
  buildEmployeeSystemPrompt: vi.fn().mockReturnValue('mock-system-prompt'),
  // 2026-08-21: taskQueue 直接 import employeeAdapter（不再走
  // agentRuntime.getAdapter('pi') —— 那里恒返回 undefined）。
  employeeAdapter: { execute: vi.fn() },
}));
vi.mock('../../services/skillRegistry', () => ({
  getAllSkillToolDefinitions: vi.fn().mockReturnValue([]),
}));

vi.mock('./ceoChat.slice', () => ({
  // Default is the ceoChatReducer — needed by store/index.ts.
  default: (state = {}) => state,
  addCeoMessage: vi.fn((content: string) => ({
    type: 'ceoChat/addCeoMessage',
    payload: {
      id: `mock-ceo-${Date.now()}`,
      role: 'ceo' as const,
      content,
      createdAt: new Date().toISOString(),
    },
  })),
}));

// 2026-08-21: 应用市场注册路径会 invoke('path_exists') 探测安装目录。
// jsdom 里没有 Tauri，真实 invoke 会走 web-mode HTTP 并挂慢测试，统一 mock。
vi.mock('../../services/tauri', () => ({
  invoke: vi.fn(),
}));

// 2026-08-22: 注册钩子的元数据补全走 projectMeta（@tauri-apps/api/core 的
// read_project_meta / write_project_meta）+ manifestSniffer（plugin-fs 的
// readTextFile）。importOriginal 保留其余导出，避免影响传递依赖。
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-fs')>()),
  readTextFile: vi.fn().mockRejectedValue(new Error('no fs in test')),
}));

vi.mock('../sessionSlice', () => ({
  // Default export is the sessionReducer. The store/index.ts pulls this
  // in transitively, so we have to provide a no-op default. The named
  // exports below are the ones the taskQueue code actually uses.
  default: (state = {}) => state,
  createSession: vi.fn(() => ({
    type: 'session/create/fulfilled',
    payload: { id: 'mock-session-id' },
  })),
  addMessage: vi.fn(() => ({
    type: 'session/addMessage',
    payload: undefined,
  })),
  persistMessage: vi.fn(() => ({
    type: 'session/persistMessage',
    payload: undefined,
  })),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const baseTask: Omit<TaskItem, 'id' | 'createdAt' | 'status'> = {
  content: 'Test task',
  assignerId: 'ceo',
  assigneeId: 'agent-1',
  priority: 'normal',
  dependsOn: [],
  executionLogs: [],
};

function createTaskItem(id: string, overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id,
    content: 'Test task',
    assignerId: 'ceo',
    assigneeId: 'agent-1',
    priority: 'normal',
    status: 'pending',
    dependsOn: [],
    executionLogs: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function createTestStore(
  preloadedTaskQueue?: Partial<TaskQueueState>,
  settingsOverrides: Partial<AppSettings> = {},
  withEmployee: boolean = true,
  employeeIds: string[] = ['agent-1'],
) {
  const settings = createSettingsReducerStub(settingsOverrides);
  return configureStore({
    reducer: { taskQueue: taskQueueReducer, employee: employeeReducer, settings: settings.reducer },
    preloadedState: {
      taskQueue: {
        items: [],
        isProcessing: false,
        ...preloadedTaskQueue,
      },
      employee: withEmployee
        ? {
            items: employeeIds.map((id) => ({
              id,
              name: `Mock Agent ${id}`,
              agentId: id,
            })),
          }
        : { items: [] },
      // No settings preloaded — the stub's initialState (default
      // maxParallel=3) is used. Tests that want a different value
      // dispatch settings.actions.setMaxParallel() before the assertion.
    },
  });
}

function createStoreWithMiddleware(
  preloadedTaskQueue?: Partial<TaskQueueState>,
  settingsOverrides: Partial<AppSettings> = {},
) {
  const settings = createSettingsReducerStub(settingsOverrides);
  return configureStore({
    reducer: { taskQueue: taskQueueReducer, employee: employeeReducer, settings: settings.reducer },
    preloadedState: {
      taskQueue: {
        items: [],
        isProcessing: false,
        ...preloadedTaskQueue,
      },
      employee: {
        items: [
          {
            id: 'agent-1',
            name: 'Mock Agent',
            agentId: 'agent-1',
          },
        ],
      },
    },
    middleware: (gdm) => gdm().concat(taskQueueMiddleware),
  });
}

// ---------------------------------------------------------------------------
// Resolve mock helpers (use after vi.mock is hoisted)
// ---------------------------------------------------------------------------

async function getMockAgentRuntime() {
  const mod = await import('../../services/piRuntimeManager');
  return vi.mocked(mod.agentRuntime.execute);
}

/**
 * Drain a processNextTask dispatch and wait for the launched helpers
 * to settle. The new parallel `processNextTask` is a fire-and-forget
 * drain loop — `await store.dispatch(processNextTask())` returns
 * before the helper async work completes. Tests need to spin until
 * the expected terminal status is reached.
 */
async function drainAndWait(
  dispatch: any,
  items: TaskItem[],
  predicate: (items: TaskItem[]) => boolean,
  timeoutMs = 2000,
): Promise<TaskItem[]> {
  await dispatch(processNextTask());
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 10));
    if (predicate(items)) break;
  }
  return items;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('taskQueueSlice reducers', () => {
  const initialState: TaskQueueState = { items: [], isProcessing: false };

  it('startTask: sets task to running and sets isProcessing', () => {
    const task = createTaskItem('t-1');
    const state = taskQueueReducer(
      { ...initialState, items: [task] },
      startTask('t-1'),
    );
    expect(state.items[0].status).toBe('running');
    expect(state.items[0].startedAt).toBeDefined();
    expect(state.isProcessing).toBe(true);
  });

  it('startTask: ignores non-pending task', () => {
    const task = createTaskItem('t-1', { status: 'done' });
    const state = taskQueueReducer(
      { ...initialState, items: [task] },
      startTask('t-1'),
    );
    expect(state.items[0].status).toBe('done');
  });

  it('completeTask: sets task to done and clears isProcessing when no running tasks remain', () => {
    const task = createTaskItem('t-1', { status: 'running' });
    const state = taskQueueReducer(
      { ...initialState, items: [task], isProcessing: true },
      completeTask({ taskId: 't-1', result: 'All good' }),
    );
    expect(state.items[0].status).toBe('done');
    expect(state.items[0].result).toBe('All good');
    expect(state.items[0].completedAt).toBeDefined();
    expect(state.isProcessing).toBe(false);
  });

  it('failTask: sets task to failed', () => {
    const task = createTaskItem('t-1', { status: 'running' });
    const state = taskQueueReducer(
      { ...initialState, items: [task], isProcessing: true },
      failTask({ taskId: 't-1', error: 'Something broke' }),
    );
    expect(state.items[0].status).toBe('failed');
    expect(state.items[0].error).toBe('Something broke');
    expect(state.items[0].completedAt).toBeDefined();
    expect(state.isProcessing).toBe(false);
  });

  it('failTask: cascades failure to pending dependent tasks', () => {
    const task1 = createTaskItem('t-1', { status: 'running' });
    const task2 = createTaskItem('t-2', { dependsOn: ['t-1'] });
    const task3 = createTaskItem('t-3', { dependsOn: ['t-2'], status: 'running' });

    const state = taskQueueReducer(
      { ...initialState, items: [task1, task2, task3], isProcessing: true },
      failTask({ taskId: 't-1', error: 'Root failure' }),
    );

    // task1 is failed
    expect(state.items[0].status).toBe('failed');
    expect(state.items[0].error).toBe('Root failure');

    // task2 (pending, depends on t-1) is cascaded to failed
    expect(state.items[1].status).toBe('failed');
    expect(state.items[1].error).toContain('Cancelled due to dependency failure');
    expect(state.items[1].cancelledDueTo).toBe('t-1');

    // task3 (running, depends on t-2) — not cascaded (not pending)
    expect(state.items[2].status).toBe('running');
  });

  it('removeTask: removes task by id', () => {
    const task1 = createTaskItem('t-1');
    const task2 = createTaskItem('t-2');
    const state = taskQueueReducer(
      { ...initialState, items: [task1, task2] },
      removeTask('t-1'),
    );
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('t-2');
  });

  it('clearCompletedTasks: removes done and failed tasks', () => {
    const items: TaskItem[] = [
      createTaskItem('t-1', { status: 'done' }),
      createTaskItem('t-2', { status: 'failed' }),
      createTaskItem('t-3', { status: 'running' }),
      createTaskItem('t-4', { status: 'pending' }),
    ];
    const state = taskQueueReducer(
      { ...initialState, items },
      clearCompletedTasks(),
    );
    expect(state.items).toHaveLength(2);
    expect(state.items.map((t) => t.id).sort()).toEqual(['t-3', 't-4']);
  });

  it('enqueueTask.fulfilled: appends item to list', () => {
    const item = createTaskItem('t-1');
    const action = { type: enqueueTask.fulfilled.type, payload: item };
    const state = taskQueueReducer(initialState, action);
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('t-1');
  });
});

describe('processNextTask thunk', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('executes a ready task via agentRuntime and completes it', async () => {
    const execute = await getMockAgentRuntime();
    const store = createTestStore({
      items: [createTaskItem('t-1')],
      isProcessing: false,
    });

    await store.dispatch(processNextTask());

    const state = store.getState().taskQueue;
    expect(state.items[0].status).toBe('done');
    expect(state.items[0].result).toBeDefined();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('agent-1', expect.objectContaining({ id: 't-1' }));
  });

  it('skips execution when runningCount >= maxParallel (P0 parallel follow-up)', async () => {
    const execute = await getMockAgentRuntime();
    // 3 pending tasks but the runningCount is already at maxParallel
    // (1 here, set by pre-seeding a 'running' task).
    const store = createTestStore({
      items: [
        createTaskItem('t-running', { status: 'running' }),
        createTaskItem('t-pending-1'),
        createTaskItem('t-pending-2'),
      ],
      isProcessing: true,
    });
    // Force maxParallel to 1 so a single running task fills the gate.
    store.dispatch({ type: 'settings/setMaxParallel', payload: 1 });

    await store.dispatch(processNextTask());

    // The new gate uses runningCount < maxParallel, NOT isProcessing.
    // With 1 running and maxParallel=1, no new task should launch.
    expect(execute).not.toHaveBeenCalled();
    expect(store.getState().taskQueue.items.find((t) => t.id === 't-pending-1')!.status).toBe('pending');
    expect(store.getState().taskQueue.items.find((t) => t.id === 't-pending-2')!.status).toBe('pending');
  });

  it('launches up to maxParallel ready tasks in a single drain call', async () => {
    const execute = await getMockAgentRuntime();
    // 5 pending tasks across 3 distinct employees, maxParallel=2 —
    // drain should launch 2 (one per available employee) and leave 3
    // pending. Per-employee concurrency means 2 tasks for the same
    // employee would not both run — that's tested separately below.
    const store = createTestStore(
      {
        items: [
          createTaskItem('t-1', { assigneeId: 'agent-a' }),
          createTaskItem('t-2', { assigneeId: 'agent-b' }),
          createTaskItem('t-3', { assigneeId: 'agent-c' }),
          createTaskItem('t-4', { assigneeId: 'agent-a' }),
          createTaskItem('t-5', { assigneeId: 'agent-b' }),
        ],
        isProcessing: false,
      },
      {},
      true,
      ['agent-a', 'agent-b', 'agent-c'],
    );
    store.dispatch({ type: 'settings/setMaxParallel', payload: 2 });

    // Snapshot execute.mock.calls.length BEFORE the dispatch (the call
    // happens synchronously inside the helper — we just need to count
    // how many tasks were LAUNCHED, not whether they've completed).
    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());

    // The drain loop should have LAUNCHED 2 tasks (one for agent-a,
    // one for agent-b). agent-c's task also qualifies but maxParallel=2
    // caps total concurrency. The second agent-a task waits because the
    // first agent-a task is now running.
    await new Promise((r) => setTimeout(r, 30));
    const items = store.getState().taskQueue.items;
    const launched = items.filter((t) => t.status !== 'pending').length;
    const untouched = items.filter((t) => t.status === 'pending').length;
    expect(launched).toBe(2);
    expect(untouched).toBe(3);
    // The execute mock was called for the 2 launched tasks.
    expect(execute.mock.calls.length - callsBefore).toBe(2);
  });

  it('respects maxParallel=1 (legacy strict-serial behavior)', async () => {
    const execute = await getMockAgentRuntime();
    const store = createTestStore({
      items: [
        createTaskItem('t-1'),
        createTaskItem('t-2'),
        createTaskItem('t-3'),
      ],
      isProcessing: false,
    });
    store.dispatch({ type: 'settings/setMaxParallel', payload: 1 });

    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 30));

    // Only the first task should have been launched; the rest stay pending.
    const items = store.getState().taskQueue.items;
    expect(items[0].status).not.toBe('pending');
    expect(items[1].status).toBe('pending');
    expect(items[2].status).toBe('pending');
    expect(execute.mock.calls.length - callsBefore).toBe(1);
  });

  it('only runs one task per employee even when maxParallel is high', async () => {
    const execute = await getMockAgentRuntime();
    // 3 tasks all for agent-a + maxParallel=5. Only one task for
    // agent-a should launch (per-employee concurrency); the others
    // stay pending because agent-a is busy.
    const store = createTestStore(
      {
        items: [
          createTaskItem('t-1', { assigneeId: 'agent-a' }),
          createTaskItem('t-2', { assigneeId: 'agent-a' }),
          createTaskItem('t-3', { assigneeId: 'agent-a' }),
        ],
        isProcessing: false,
      },
      {},
      true,
      ['agent-a'],
    );
    store.dispatch({ type: 'settings/setMaxParallel', payload: 5 });

    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 30));

    const items = store.getState().taskQueue.items;
    const launched = items.filter((t) => t.status !== 'pending');
    const pending = items.filter((t) => t.status === 'pending');
    expect(launched.length).toBe(1);
    expect(pending.length).toBe(2);
    // Only the first execute call should have fired.
    expect(execute.mock.calls.length - callsBefore).toBe(1);
  });

  it('parallel mix: each employee gets one task at most', async () => {
    const execute = await getMockAgentRuntime();
    // 6 tasks across 3 employees (2 each). With maxParallel=5,
    // exactly 3 should launch (one per employee).
    const store = createTestStore(
      {
        items: [
          createTaskItem('t-1', { assigneeId: 'agent-a' }),
          createTaskItem('t-2', { assigneeId: 'agent-b' }),
          createTaskItem('t-3', { assigneeId: 'agent-c' }),
          createTaskItem('t-4', { assigneeId: 'agent-a' }),
          createTaskItem('t-5', { assigneeId: 'agent-b' }),
          createTaskItem('t-6', { assigneeId: 'agent-c' }),
        ],
        isProcessing: false,
      },
      {},
      true,
      ['agent-a', 'agent-b', 'agent-c'],
    );
    store.dispatch({ type: 'settings/setMaxParallel', payload: 5 });

    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 30));

    const items = store.getState().taskQueue.items;
    const launched = items.filter((t) => t.status !== 'pending');
    const pending = items.filter((t) => t.status === 'pending');
    expect(launched.length).toBe(3);
    expect(pending.length).toBe(3);
    expect(execute.mock.calls.length - callsBefore).toBe(3);
  });

  it('caps maxParallel at 16 even if the user sets a higher value (fork-bomb guard)', async () => {
    const execute = await getMockAgentRuntime();
    // 2 tasks for 2 different employees — both should run regardless of cap.
    const store = createTestStore(
      {
        items: [
          createTaskItem('t-1', { assigneeId: 'agent-a' }),
          createTaskItem('t-2', { assigneeId: 'agent-b' }),
        ],
      },
      {},
      true,
      ['agent-a', 'agent-b'],
    );
    store.dispatch({ type: 'settings/setMaxParallel', payload: 999 });

    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 30));

    // The cap is 16; both tasks are under the cap, so both should run.
    const items = store.getState().taskQueue.items;
    expect(items.every((t) => t.status !== 'pending')).toBe(true);
    expect(execute.mock.calls.length - callsBefore).toBe(2);
  });

  it('falls back to default maxParallel=3 when settings is null', async () => {
    const execute = await getMockAgentRuntime();
    // 5 tasks across 5 distinct employees, no settings — default is 3,
    // so 3 should launch.
    const store = configureStore({
      reducer: { taskQueue: taskQueueReducer, employee: employeeReducer },
      preloadedState: {
        taskQueue: {
          items: [
            createTaskItem('t-1', { assigneeId: 'agent-a' }),
            createTaskItem('t-2', { assigneeId: 'agent-b' }),
            createTaskItem('t-3', { assigneeId: 'agent-c' }),
            createTaskItem('t-4', { assigneeId: 'agent-d' }),
            createTaskItem('t-5', { assigneeId: 'agent-e' }),
          ],
          isProcessing: false,
        },
        employee: {
          items: [
            { id: 'agent-a', name: 'Mock A', agentId: 'agent-a' },
            { id: 'agent-b', name: 'Mock B', agentId: 'agent-b' },
            { id: 'agent-c', name: 'Mock C', agentId: 'agent-c' },
            { id: 'agent-d', name: 'Mock D', agentId: 'agent-d' },
            { id: 'agent-e', name: 'Mock E', agentId: 'agent-e' },
          ],
        },
        // No settings slice — getMaxParallel falls back to 3.
      } as any,
    });

    const callsBefore = execute.mock.calls.length;
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 30));

    const launched = store.getState().taskQueue.items.filter((t) => t.status !== 'pending').length;
    expect(launched).toBe(3);
    expect(execute.mock.calls.length - callsBefore).toBe(3);
  });

  it('does nothing when no pending task exists', async () => {
    const execute = await getMockAgentRuntime();
    const store = createTestStore({ isProcessing: false });

    await store.dispatch(processNextTask());

    expect(execute).not.toHaveBeenCalled();
  });

  it('skips task with unmet dependency', async () => {
    const execute = await getMockAgentRuntime();
    const store = createTestStore({
      items: [
        createTaskItem('t-1', { status: 'pending' }),
        createTaskItem('t-2', { dependsOn: ['t-1'] }),
      ],
      isProcessing: false,
    });

    await store.dispatch(processNextTask());

    // Only t-1 should be processed (no dependencies)
    expect(execute).toHaveBeenCalledTimes(1);
    const state = store.getState().taskQueue;
    expect(state.items[0].status).toBe('done');
    expect(state.items[1].status).toBe('pending');
  });

  it('executes task whose dependency is already done', async () => {
    const execute = await getMockAgentRuntime();
    const store = createTestStore({
      items: [
        createTaskItem('t-1', { status: 'done' }),
        createTaskItem('t-2', { dependsOn: ['t-1'] }),
      ],
      isProcessing: false,
    });

    await store.dispatch(processNextTask());

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('agent-1', expect.objectContaining({ id: 't-2' }));
    const state = store.getState().taskQueue;
    expect(state.items[1].status).toBe('done');
  });

  it('handles adapter returning success:false (adapter not found)', async () => {
    const execute = await getMockAgentRuntime();
    execute.mockResolvedValue({
      taskId: 't-1',
      success: false,
      error: 'Unknown agent type: unknown-agent',
    });
    // Build a custom store with the unknown-agent employee preloaded,
    // so the helper reaches the agentRuntime.execute() mock.
    const settings = createSettingsReducerStub();
    const store = configureStore({
      reducer: {
        taskQueue: taskQueueReducer,
        employee: employeeReducer,
        settings: settings.reducer,
      },
      preloadedState: {
        taskQueue: {
          items: [createTaskItem('t-1', { assigneeId: 'unknown-agent' })],
          isProcessing: false,
        },
        employee: {
          items: [{ id: 'unknown-agent', name: 'Unknown', agentId: 'unknown-agent' }],
        },
      },
    });

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const finalState = store.getState().taskQueue;
    expect(finalState.items[0].status).toBe('failed');
    expect(finalState.items[0].error).toBe('Unknown agent type: unknown-agent');
  });

  it('handles adapter throwing an error', async () => {
    const execute = await getMockAgentRuntime();
    execute.mockRejectedValue(new Error('Adapter crashed'));
    const store = createTestStore({
      items: [createTaskItem('t-1')],
      isProcessing: false,
    });

    await store.dispatch(processNextTask());

    const state = store.getState().taskQueue;
    expect(state.items[0].status).toBe('failed');
    expect(state.items[0].error).toBe('Adapter crashed');
  });

  // 2026-08-21 regression — 应用市场安装任务的真实事故路径：
  // 员工无 agentId 绑定（useDirectLlm），旧代码走
  // agentRuntime.getAdapter('pi')（恒 undefined）→ 裸 chat() 兜底
  // （baseUrl '' 必然失败）→ catch 不回填 errorMsg → 用户看到
  // "Unknown execution error"。修复后必须走 employeeAdapter 并透出真实错误。
  function createDirectLlmStore(taskId: string) {
    const settings = createSettingsReducerStub();
    return configureStore({
      reducer: {
        taskQueue: taskQueueReducer,
        employee: employeeReducer,
        settings: settings.reducer,
      },
      preloadedState: {
        taskQueue: {
          items: [createTaskItem(taskId, { assigneeId: 'luna' })],
          isProcessing: false,
        },
        employee: {
          // 无 agentId，只有直配 LLM 模型 → useDirectLlm 路径
          items: [{ id: 'luna', name: 'Luna', modelProvider: 'deepseek', modelName: 'deepseek-chat' }],
        },
      },
    });
  }

  async function getMockEmployeeAdapterExecute() {
    const mod = await import('../../services/adapters/employeeAdapter');
    return vi.mocked(mod.employeeAdapter.execute);
  }

  it('routes direct-LLM employee tasks through employeeAdapter and surfaces its real error', async () => {
    const employeeExecute = await getMockEmployeeAdapterExecute();
    employeeExecute.mockResolvedValue({
      taskId: 't-1',
      success: false,
      error: 'Failed to create session: gateway unreachable',
    });
    const store = createDirectLlmStore('t-1');

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const finalState = store.getState().taskQueue;
    expect(employeeExecute).toHaveBeenCalledTimes(1);
    expect(finalState.items[0].status).toBe('failed');
    // 关键断言：真实错误必须透传，绝不再是 "Unknown execution error"
    expect(finalState.items[0].error).toBe('Failed to create session: gateway unreachable');
  });

  it('routes direct-LLM employee tasks through employeeAdapter and completes on success', async () => {
    const employeeExecute = await getMockEmployeeAdapterExecute();
    employeeExecute.mockResolvedValue({
      taskId: 't-1',
      success: true,
      data: { text: '安装完成' },
    });
    const store = createDirectLlmStore('t-1');

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const finalState = store.getState().taskQueue;
    expect(employeeExecute).toHaveBeenCalledTimes(1);
    expect(employeeExecute).toHaveBeenCalledWith(
      'pi-task-luna',
      expect.objectContaining({
        id: 't-1',
        payload: expect.objectContaining({ employeeId: 'luna', content: 'Test task' }),
      }),
    );
    expect(finalState.items[0].status).toBe('done');
    expect(finalState.items[0].result).toBe('安装完成');
  });

  // 2026-08-21 — 应用市场安装成功后必须确定性注册到「应用」列表
  // （等价于手动「导入 → 使用现有文件夹」），不再依赖 LLM 自觉。
  async function createMarketplaceStore(targetDir: string) {
    const projectReducer = (await import('./project.slice')).default;
    const settings = createSettingsReducerStub();
    return configureStore({
      reducer: {
        taskQueue: taskQueueReducer,
        employee: employeeReducer,
        settings: settings.reducer,
        project: projectReducer,
      },
      preloadedState: {
        taskQueue: {
          items: [
            createTaskItem('t-1', {
              params: {
                marketplace: {
                  uuid: 'u-1',
                  name: '数据分析助手',
                  url: 'https://github.com/clawdao/clawdao-live-studio',
                  priceType: 'free',
                  targetDir,
                },
              },
            }),
          ],
          isProcessing: false,
        },
        employee: {
          items: [{ id: 'agent-1', name: 'Mock Agent', agentId: 'agent-1' }],
        },
      },
    });
  }

  async function getMockInvoke() {
    const mod = await import('../../services/tauri');
    return vi.mocked(mod.invoke);
  }

  // beforeEach 只清调用记录、不清实现 —— 前面的 "handles adapter throwing
  // an error" 会把 execute 实现留成 reject，这里每个用例显式重置为成功。
  async function stubExecuteSuccess() {
    const execute = await getMockAgentRuntime();
    execute.mockResolvedValue({ taskId: 't-1', success: true, data: { text: 'ok' } });
  }

  it('registers marketplace project into the project library after successful install', async () => {
    await stubExecuteSuccess();
    const invokeMock = await getMockInvoke();
    invokeMock.mockResolvedValue(true as never); // path_exists → true
    const store = await createMarketplaceStore('/tmp/projects/数据分析助手');

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    expect(store.getState().taskQueue.items[0].status).toBe('done');
    const projects = (store.getState() as any).project.projects;
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('数据分析助手');
    expect(projects[0].path).toBe('/tmp/projects/数据分析助手');
    expect(projects[0].sourceType).toBe('git');
    expect(projects[0].sourceUrl).toBe('https://github.com/clawdao/clawdao-live-studio');
  });

  it('falls back to the repo-name directory when the LLM cloned elsewhere', async () => {
    await stubExecuteSuccess();
    const invokeMock = await getMockInvoke();
    // targetDir 不存在（LLM 实际 clone 到了仓库名目录），repo 目录存在
    invokeMock.mockImplementation(((_cmd: string, args?: { path?: string }) =>
      Promise.resolve(args?.path?.endsWith('/clawdao-live-studio') ?? false)) as never);
    const store = await createMarketplaceStore('/tmp/projects/_');

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const projects = (store.getState() as any).project.projects;
    expect(projects).toHaveLength(1);
    expect(projects[0].path).toBe('/tmp/projects/clawdao-live-studio');
  });

  it('does not register when no install directory can be found', async () => {
    await stubExecuteSuccess();
    const invokeMock = await getMockInvoke();
    invokeMock.mockResolvedValue(false as never);
    const store = await createMarketplaceStore('/tmp/projects/_');

    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    // 任务本身仍是 done（注册失败不翻转任务状态），但没有项目被注册
    expect(store.getState().taskQueue.items[0].status).toBe('done');
    expect((store.getState() as any).project.projects).toHaveLength(0);
  });

  it('enriches registration metadata from manifests and README fallback', async () => {
    await stubExecuteSuccess();
    const invokeMock = await getMockInvoke();
    invokeMock.mockResolvedValue(true as never); // path_exists → true

    // project.json 不存在；package.json 有 version/keywords/author 但无 description；
    // description 由 README 第一段兜底（blockquote 简介，`>` 空行截断警告段）。
    // ⭐ plan 076 W1：源码现在走**集中抽象** ⇒ 这一层就是源码真正调用的那层。
    //   ⭐ `path_exists` 与 `read_project_meta` 现在落在**同一个** mock 上 ⇒
    //   实现必须**同时**覆盖两个命令（以前它们在两层 mock 上，互不干扰）。
    const core = await import('@/services/tauri');
    const coreInvoke = vi.mocked(core.invoke);
    coreInvoke.mockImplementation(((cmd: string) =>
      Promise.resolve(
        cmd === 'read_project_meta' ? null : cmd === 'path_exists' ? true : undefined,
      )) as never);
    const fs = await import('@tauri-apps/plugin-fs');
    vi.mocked(fs.readTextFile).mockImplementation(((path: string) => {
      if (path.endsWith('/package.json')) {
        return Promise.resolve(JSON.stringify({
          version: '0.0.1',
          author: 'clawdao',
          keywords: ['live', 'video'],
        }));
      }
      if (path.endsWith('/README.md')) {
        return Promise.resolve(
          '# clawdao-live-studio\n\n' +
            '> 数字员工实时直播平台 — B2 舞台 + C3 录播。\n' +
            '>\n' +
            '> ⚠️ 开发测试中，暂不推荐生产使用。\n',
        );
      }
      return Promise.reject(new Error('not found'));
    }) as never);

    const store = await createMarketplaceStore('/tmp/projects/数据分析助手');
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const projects = (store.getState() as any).project.projects;
    expect(projects).toHaveLength(1);
    expect(projects[0].description).toBe('数字员工实时直播平台 — B2 舞台 + C3 录播。');
    expect(projects[0].version).toBe('0.0.1');
    expect(projects[0].tags).toEqual(['live', 'video']);
    expect(projects[0].author).toBe('clawdao');

    // 缺 project.json → 写回一份，卡片不再显示「元数据不可用」
    expect(coreInvoke).toHaveBeenCalledWith(
      'write_project_meta',
      expect.objectContaining({ projectRoot: '/tmp/projects/数据分析助手' }),
    );
  });

  it('prefers existing .clawdao/project.json metadata over sniffed values', async () => {
    await stubExecuteSuccess();
    const invokeMock = await getMockInvoke();
    invokeMock.mockResolvedValue(true as never);

    const core = await import('@/services/tauri');
    const coreInvoke = vi.mocked(core.invoke);
    coreInvoke.mockImplementation(((cmd: string) =>
      Promise.resolve(
        cmd === 'path_exists'
          ? true
          : cmd === 'read_project_meta'
          ? {
              schemaVersion: 1,
              description: '作者填写的描述',
              tags: ['official'],
              author: '原作者',
              version: '1.0.0',
              kind: 'app',
              sourceManifests: [],
              generatedAt: 'x',
              generatorVersion: 'x',
            }
          : undefined,
      )) as never);
    const fs = await import('@tauri-apps/plugin-fs');
    vi.mocked(fs.readTextFile).mockImplementation(((path: string) =>
      path.endsWith('/package.json')
        ? Promise.resolve(JSON.stringify({ version: '2.3.4', description: 'pkg 描述' }))
        : Promise.reject(new Error('not found'))) as never);

    const store = await createMarketplaceStore('/tmp/projects/数据分析助手');
    await store.dispatch(processNextTask());
    await new Promise((r) => setTimeout(r, 50));

    const projects = (store.getState() as any).project.projects;
    expect(projects[0].description).toBe('作者填写的描述');
    expect(projects[0].tags).toEqual(['official']);
    expect(projects[0].author).toBe('原作者');
    // version 例外：manifest（package.json 2.3.4）优先于 project.json 的默认值
    expect(projects[0].version).toBe('2.3.4');
    // project.json 已存在 → 不写回
    expect(coreInvoke).not.toHaveBeenCalledWith('write_project_meta', expect.anything());
  });
});

describe('taskQueueMiddleware', () => {
  it('dispatches processNextTask when enqueueTask.fulfilled is received', async () => {
    // Ensure the mock is properly set up for this test
    const execute = await getMockAgentRuntime();
    execute.mockResolvedValue({
      taskId: 'test',
      success: true,
      data: { message: 'Mocked adapter result' },
    });

    const store = createStoreWithMiddleware();

    const action = enqueueTask.fulfilled(
      createTaskItem('t-1'),
      'req-1',
      baseTask as any,
    );
    store.dispatch(action);

    // Wait for the async thunk to complete
    await new Promise((resolve) => setTimeout(resolve, 0));

    const state = store.getState().taskQueue;
    // The task should have been processed (mock resolves with success)
    expect(state.items).toHaveLength(1);
    expect(state.items[0].status).toBe('done');
  });

  it('dispatches processNextTask when a running task completes', async () => {
    const execute = await getMockAgentRuntime();
    execute.mockResolvedValue({
      taskId: 't-2',
      success: true,
      data: { message: 'Second task done' },
    });

    const store = createStoreWithMiddleware({
      items: [
        createTaskItem('t-1', { status: 'done' }),
        createTaskItem('t-2', { dependsOn: ['t-1'] }),
      ],
      isProcessing: false,
    });

    // Mark t-2 as running, then complete it
    store.dispatch(startTask('t-2'));
    store.dispatch(completeTask({ taskId: 't-2', result: 'Done' }));

    await new Promise((resolve) => setTimeout(resolve, 0));

    // Middleware should trigger processNextTask, but there's nothing ready
    const state = store.getState().taskQueue;
    expect(state.isProcessing).toBe(false);
  });

  it('does not dispatch processNextTask on unrelated actions', () => {
    const store = createStoreWithMiddleware();
    const dispatchSpy = vi.spyOn(store, 'dispatch');

    store.dispatch({ type: 'some/other/action' });

    // processNextTask pending should not have been dispatched
    const calls = dispatchSpy.mock.calls.filter(
      ([arg]: any) => arg?.type?.startsWith('taskQueue/processNext'),
    );
    expect(calls).toHaveLength(0);
  });
});

