/**
 * 统一历史记录 Redux Slice（taskHistory.slice）
 *
 * 所有面板的任务完成/失败/取消后，自动通过 Middleware 记录到 taskHistory。
 * 支持按 taskType 筛选、按关键词搜索、分页加载。
 *
 * @module store/slices/taskHistory
 */

import { createSlice, createSelector, PayloadAction, type Middleware } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import {
  completeTask,
  failTask,
  cancelTask,
} from './taskQueue.slice';
import type { TaskItem } from './taskQueue.slice';

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

export type HistoryTaskType = 'asr' | 'tts' | 'videoGen' | 'autoEdit' | 'publish' | 'generic';

export interface HistoryItem {
  /** 历史记录唯一 ID */
  id: string;
  /** 关联的任务 ID */
  taskId: string;
  /** 任务类型 */
  taskType: HistoryTaskType;
  /** 最终状态 */
  status: 'done' | 'failed' | 'cancelled';
  /** 任务输入参数 */
  input: Record<string, unknown>;
  /** 任务输出结果 */
  output: Record<string, unknown>;
  /** 错误信息（仅失败时） */
  error?: string;
  /** 类型特定的元数据（半结构化，保留各面板的差异字段） */
  metadata: Record<string, unknown>;
  /** 执行耗时（毫秒） */
  duration: number;
  /** 创建时间 */
  createdAt: string;
  /** 完成时间 */
  completedAt: string;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface TaskHistoryState {
  items: HistoryItem[];
  loading: boolean;
  error: string | null;
  searchQuery: string;
  /** 当前筛选的 taskType */
  filterType: HistoryTaskType | 'all';
  /** 当前页码（0-based） */
  page: number;
  /** 每页数量 */
  pageSize: number;
}

const initialState: TaskHistoryState = {
  items: [],
  loading: false,
  error: null,
  searchQuery: '',
  filterType: 'all',
  page: 0,
  pageSize: 50,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * 从 TaskItem 构建 HistoryItem。
 * 在任务完成/失败/取消时由 middleware 调用。
 */
export function taskItemToHistoryItem(
  task: TaskItem,
  status: HistoryItem['status'],
  output?: Record<string, unknown>,
  error?: string,
): HistoryItem {
  const startedAt = task.startedAt ? new Date(task.startedAt).getTime() : Date.now();
  const completedAt = task.completedAt ? new Date(task.completedAt).getTime() : Date.now();
  const duration = completedAt - startedAt;

  return {
    id: `hist-${task.id}-${Date.now()}`,
    taskId: task.id,
    taskType: (task.taskType as HistoryTaskType) ?? 'generic',
    status,
    input: (task.params as Record<string, unknown>) ?? {},
    output: output ?? {},
    error,
    metadata: {
      content: task.content,
      assignerId: task.assignerId,
      assigneeId: task.assigneeId,
      priority: task.priority,
    },
    duration: Math.max(duration, 0),
    createdAt: task.createdAt,
    completedAt: new Date(completedAt).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Slice
// ---------------------------------------------------------------------------

const taskHistorySlice = createSlice({
  name: 'taskHistory',
  initialState,
  reducers: {
    /** 批量设置历史记录（用于从持久化存储加载） */
    setHistoryItems: (state, action: PayloadAction<HistoryItem[]>) => {
      state.items = action.payload;
      state.loading = false;
    },

    /** 添加一条历史记录 */
    addHistoryItem: (state, action: PayloadAction<HistoryItem>) => {
      state.items.unshift(action.payload);
    },

    /** 删除一条历史记录 */
    removeHistoryItem: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter((i) => i.id !== action.payload);
    },

    /** 清空所有历史记录 */
    clearHistory: (state) => {
      state.items = [];
    },

    /** 设置搜索关键字 */
    setSearchQuery: (state, action: PayloadAction<string>) => {
      state.searchQuery = action.payload;
      state.page = 0; // 搜索时重置页码
    },

    /** 设置 type 筛选 */
    setFilterType: (state, action: PayloadAction<HistoryTaskType | 'all'>) => {
      state.filterType = action.payload;
      state.page = 0;
    },

    /** 设置加载状态 */
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.loading = action.payload;
    },

    /** 下一页 */
    nextPage: (state) => {
      state.page += 1;
    },

    /** 上一页 */
    prevPage: (state) => {
      state.page = Math.max(0, state.page - 1);
    },

    /** 跳转到指定页 */
    goToPage: (state, action: PayloadAction<number>) => {
      state.page = Math.max(0, action.payload);
    },
  },
});

export const {
  setHistoryItems,
  addHistoryItem,
  removeHistoryItem,
  clearHistory,
  setSearchQuery,
  setFilterType,
  setLoading,
  nextPage,
  prevPage,
  goToPage,
} = taskHistorySlice.actions;

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

const selectTaskHistoryState = (state: RootState) => state.taskHistory as TaskHistoryState | undefined;

export const selectTaskHistoryItems = createSelector(
  [selectTaskHistoryState],
  (historyState) => historyState?.items ?? [],
);

/** 按 filterType 筛选后的历史记录 */
export const selectFilteredHistoryItems = createSelector(
  [selectTaskHistoryItems, selectTaskHistoryState],
  (items, historyState) => {
    if (!historyState) return [];
    const { filterType, searchQuery } = historyState;

    let filtered = items;
    if (filterType !== 'all') {
      filtered = filtered.filter((i) => i.taskType === filterType);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (i) =>
          i.taskId.toLowerCase().includes(q) ||
          JSON.stringify(i.input).toLowerCase().includes(q) ||
          JSON.stringify(i.output).toLowerCase().includes(q) ||
          i.error?.toLowerCase().includes(q),
      );
    }
    return filtered;
  },
);

/** 分页后的历史记录 */
export const selectPaginatedHistoryItems = createSelector(
  [selectFilteredHistoryItems, selectTaskHistoryState],
  (items, historyState) => {
    if (!historyState) return { items: [], totalPages: 0 };
    const { page, pageSize } = historyState;
    const start = page * pageSize;
    const paged = items.slice(start, start + pageSize);
    return {
      items: paged,
      totalPages: Math.max(1, Math.ceil(items.length / pageSize)),
    };
  },
);

/** 按 taskType 分组的历史记录数量 */
export const selectHistoryCountByType = createSelector(
  [selectTaskHistoryItems],
  (items) => {
    const counts: Record<string, number> = { all: items.length };
    for (const item of items) {
      counts[item.taskType] = (counts[item.taskType] ?? 0) + 1;
    }
    return counts;
  },
);

// ---------------------------------------------------------------------------
// Middleware: 自动记录历史
// ---------------------------------------------------------------------------

/**
 * taskHistoryMiddleware — 监听 taskQueue 的 completeTask / failTask / cancelTask，
 * 自动从 taskQueue 中查找对应任务并创建 HistoryItem。
 */
export const taskHistoryMiddleware: Middleware<unknown, RootState> = (store) => (next) => (action) => {
  const result = next(action);

  // 任务完成
  if (completeTask.match(action)) {
    const { taskId, result: resultStr } = action.payload;
    const state = store.getState();
    const task = state.taskQueue?.items?.find((t: any) => t.id === taskId);
    if (task && task.taskType) {
      const history = taskItemToHistoryItem(task, 'done', { result: resultStr });
      store.dispatch(addHistoryItem(history));
    }
  }

  // 任务失败
  if (failTask.match(action)) {
    const { taskId, error } = action.payload;
    const state = store.getState();
    const task = state.taskQueue?.items?.find((t: any) => t.id === taskId);
    if (task && task.taskType) {
      const history = taskItemToHistoryItem(task, 'failed', undefined, error);
      store.dispatch(addHistoryItem(history));
    }
  }

  // 任务取消
  if (cancelTask.match(action)) {
    const { taskId, reason } = action.payload;
    const state = store.getState();
    const task = state.taskQueue?.items?.find((t: any) => t.id === taskId);
    if (task && task.taskType) {
      const history = taskItemToHistoryItem(task, 'cancelled', undefined, reason || '用户取消');
      store.dispatch(addHistoryItem(history));
    }
  }

  return result;
};

export default taskHistorySlice.reducer;
