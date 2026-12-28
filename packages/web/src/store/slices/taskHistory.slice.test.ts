import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

// Mock piRuntimeManager to break circular dep chain:
// taskHistory.slice → taskQueue.slice → piRuntimeManager → store/index
vi.mock('../../services/piRuntimeManager', () => ({
  agentRuntime: {
    getAdapter: vi.fn(),
    subscribe: vi.fn(),
    execute: vi.fn(),
  },
}));

import taskHistoryReducer, {
  addHistoryItem,
  removeHistoryItem,
  clearHistory,
  setSearchQuery,
  setFilterType,
  nextPage,
  prevPage,
  goToPage,
  setHistoryItems,
  taskItemToHistoryItem,
  taskHistoryMiddleware,
  selectTaskHistoryItems,
  selectFilteredHistoryItems,
  selectPaginatedHistoryItems,
  selectHistoryCountByType,
} from './taskHistory.slice';
import type { HistoryItem, TaskHistoryState } from './taskHistory.slice';
import type { TaskItem } from './taskQueue.slice';

// ---------------------------------------------------------------------------
// Action type constants (mirror taskQueue.slice actions to avoid circular import)
// ---------------------------------------------------------------------------
const COMPLETE_TASK = 'taskQueue/completeTask';
const FAIL_TASK = 'taskQueue/failTask';
const CANCEL_TASK = 'taskQueue/cancelTask';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mockHistoryItem = (overrides: Partial<HistoryItem> = {}): HistoryItem => ({
  id: 'hist-1',
  taskId: 'task-1',
  taskType: 'asr',
  status: 'done',
  input: {},
  output: { result: 'success' },
  metadata: {},
  duration: 1000,
  createdAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
  ...overrides,
});

const mockTask = (overrides: Partial<TaskItem> = {}): TaskItem => ({
  id: 'task-1',
  taskType: 'asr',
  content: 'ASR test',
  assignerId: 'tool',
  assigneeId: 'tool',
  priority: 'normal',
  status: 'pending',
  dependsOn: [],
  executionLogs: [],
  params: { language: 'zh' },
  createdAt: new Date('2026-01-01').toISOString(),
  startedAt: new Date('2026-01-01T00:00:01').toISOString(),
  completedAt: new Date('2026-01-01T00:00:05').toISOString(),
  ...overrides,
});

function createStoreWithMiddleware(preloadedItems: TaskItem[] = []) {
  return configureStore({
    reducer: {
      taskHistory: taskHistoryReducer,
      taskQueue: (state = { items: preloadedItems, isProcessing: false }, _action: any) => state,
    },
    middleware: (gdm) => gdm().concat(taskHistoryMiddleware),
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('taskHistory slice reducers', () => {
  const initialState: TaskHistoryState = {
    items: [],
    loading: false,
    error: null,
    searchQuery: '',
    filterType: 'all',
    page: 0,
    pageSize: 50,
  };

  it('addHistoryItem: adds item to beginning of list', () => {
    const item = mockHistoryItem();
    const state = taskHistoryReducer(initialState, addHistoryItem(item));
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('hist-1');
  });

  it('removeHistoryItem: removes item by id', () => {
    const item1 = mockHistoryItem({ id: 'h-1' });
    const item2 = mockHistoryItem({ id: 'h-2' });
    const state = taskHistoryReducer(
      { ...initialState, items: [item1, item2] },
      removeHistoryItem('h-1'),
    );
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('h-2');
  });

  it('clearHistory: removes all items', () => {
    const items = [mockHistoryItem({ id: 'h-1' }), mockHistoryItem({ id: 'h-2' })];
    const state = taskHistoryReducer({ ...initialState, items }, clearHistory());
    expect(state.items).toHaveLength(0);
  });

  it('setHistoryItems: replaces all items', () => {
    const newItems = [mockHistoryItem({ id: 'h-3' })];
    const state = taskHistoryReducer(
      { ...initialState, items: [mockHistoryItem({ id: 'h-1' })] },
      setHistoryItems(newItems),
    );
    expect(state.items).toHaveLength(1);
    expect(state.items[0].id).toBe('h-3');
    expect(state.loading).toBe(false);
  });

  it('setSearchQuery: updates query and resets page', () => {
    const state = taskHistoryReducer(
      { ...initialState, page: 3 },
      setSearchQuery('test'),
    );
    expect(state.searchQuery).toBe('test');
    expect(state.page).toBe(0);
  });

  it('setFilterType: updates filter and resets page', () => {
    const state = taskHistoryReducer(
      { ...initialState, page: 2 },
      setFilterType('tts'),
    );
    expect(state.filterType).toBe('tts');
    expect(state.page).toBe(0);
  });

  it('nextPage: increments page', () => {
    const state = taskHistoryReducer({ ...initialState, page: 1 }, nextPage());
    expect(state.page).toBe(2);
  });

  it('prevPage: decrements page, floor 0', () => {
    const state = taskHistoryReducer({ ...initialState, page: 1 }, prevPage());
    expect(state.page).toBe(0);
  });

  it('prevPage: does not go below 0', () => {
    const state = taskHistoryReducer({ ...initialState, page: 0 }, prevPage());
    expect(state.page).toBe(0);
  });

  it('goToPage: sets page with floor 0', () => {
    const state = taskHistoryReducer(initialState, goToPage(5));
    expect(state.page).toBe(5);
  });
});

describe('taskItemToHistoryItem', () => {
  it('converts a completed TaskItem to HistoryItem', () => {
    const task = mockTask({
      status: 'done',
      result: '{"text":"hello"}',
    });

    const history = taskItemToHistoryItem(task, 'done', { result: '{"text":"hello"}' });

    expect(history.taskId).toBe('task-1');
    expect(history.taskType).toBe('asr');
    expect(history.status).toBe('done');
    expect(history.input).toEqual({ language: 'zh' });
    expect(history.output).toEqual({ result: '{"text":"hello"}' });
    expect(history.duration).toBeGreaterThan(0);
    expect(history.metadata.content).toBe('ASR test');
  });

  it('handles missing startedAt by using Date.now()', () => {
    const task = mockTask({ startedAt: undefined });
    const history = taskItemToHistoryItem(task, 'done');
    expect(history.duration).toBeGreaterThanOrEqual(0);
  });

  it('preserves error message for failed tasks', () => {
    const task = mockTask({ status: 'failed', error: 'Something broke' });
    const history = taskItemToHistoryItem(task, 'failed', undefined, 'Something broke');
    expect(history.status).toBe('failed');
    expect(history.error).toBe('Something broke');
  });
});

describe('selectors', () => {
  const items: HistoryItem[] = [
    mockHistoryItem({ id: 'h-1', taskType: 'asr', taskId: 't-asr-1' }),
    mockHistoryItem({ id: 'h-2', taskType: 'tts', taskId: 't-tts-1', input: { text: 'hello' } }),
    mockHistoryItem({ id: 'h-3', taskType: 'asr', taskId: 't-asr-2', output: { text: 'world' } }),
  ];

  function getState(overrides: Partial<TaskHistoryState> = {}) {
    return {
      taskHistory: {
        items,
        loading: false,
        error: null,
        searchQuery: '',
        filterType: 'all' as const,
        page: 0,
        pageSize: 50,
        ...overrides,
      },
    };
  }

  it('selectTaskHistoryItems returns all items', () => {
    const result = selectTaskHistoryItems(getState());
    expect(result).toHaveLength(3);
  });

  it('selectFilteredHistoryItems filters by type', () => {
    const result = selectFilteredHistoryItems(getState({ filterType: 'asr' }));
    expect(result).toHaveLength(2);
    expect(result.every((i) => i.taskType === 'asr')).toBe(true);
  });

  it('selectFilteredHistoryItems searches by query', () => {
    const result = selectFilteredHistoryItems(getState({ searchQuery: 'hello' }));
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('h-2');
  });

  it('selectFilteredHistoryItems searches output content', () => {
    const result = selectFilteredHistoryItems(getState({ searchQuery: 'world' }));
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('h-3');
  });

  it('selectPaginatedHistoryItems returns first page', () => {
    const result = selectPaginatedHistoryItems(getState({ page: 0, pageSize: 2 }));
    expect(result.items).toHaveLength(2);
    expect(result.totalPages).toBe(2);
  });

  it('selectPaginatedHistoryItems returns second page', () => {
    const result = selectPaginatedHistoryItems(getState({ page: 1, pageSize: 2 }));
    expect(result.items).toHaveLength(1);
    expect(result.totalPages).toBe(2);
  });

  it('selectHistoryCountByType returns counts', () => {
    const result = selectHistoryCountByType(getState());
    expect(result.all).toBe(3);
    expect(result.asr).toBe(2);
    expect(result.tts).toBe(1);
  });
});

describe('taskHistoryMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('records history when a completeTask action is dispatched for a taskType task', () => {
    const task = mockTask({ id: 'complete-1', taskType: 'asr', status: 'running' });
    const store = createStoreWithMiddleware([task]);

    // Dispatch a plain action matching completeTask pattern
    store.dispatch({ type: COMPLETE_TASK, payload: { taskId: 'complete-1', result: 'done' } });

    const state = store.getState().taskHistory;
    expect(state.items).toHaveLength(1);
    expect(state.items[0].taskId).toBe('complete-1');
    expect(state.items[0].status).toBe('done');
  });

  it('records history when a failTask action is dispatched for a taskType task', () => {
    const task = mockTask({ id: 'fail-1', taskType: 'tts', status: 'running' });
    const store = createStoreWithMiddleware([task]);

    store.dispatch({ type: FAIL_TASK, payload: { taskId: 'fail-1', error: 'error occurred' } });

    const state = store.getState().taskHistory;
    expect(state.items).toHaveLength(1);
    expect(state.items[0].taskId).toBe('fail-1');
    expect(state.items[0].status).toBe('failed');
    expect(state.items[0].error).toBe('error occurred');
  });

  it('records history when a cancelTask action is dispatched for a taskType task', () => {
    const task = mockTask({ id: 'cancel-1', taskType: 'publish', status: 'running' });
    const store = createStoreWithMiddleware([task]);

    store.dispatch({ type: CANCEL_TASK, payload: { taskId: 'cancel-1', reason: '用户取消' } });

    const state = store.getState().taskHistory;
    expect(state.items).toHaveLength(1);
    expect(state.items[0].taskId).toBe('cancel-1');
    expect(state.items[0].status).toBe('cancelled');
  });

  it('skips recording for tasks without taskType', () => {
    const task = mockTask({ id: 'no-type-1', taskType: undefined, status: 'running' });
    const store = createStoreWithMiddleware([task]);

    store.dispatch({ type: COMPLETE_TASK, payload: { taskId: 'no-type-1', result: 'done' } });

    const state = store.getState().taskHistory;
    expect(state.items).toHaveLength(0);
  });

  it('skips recording when task not found in taskQueue', () => {
    const store = createStoreWithMiddleware([]);

    store.dispatch({ type: COMPLETE_TASK, payload: { taskId: 'nonexistent', result: 'done' } });

    const state = store.getState().taskHistory;
    expect(state.items).toHaveLength(0);
  });
});
