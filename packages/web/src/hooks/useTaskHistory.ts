/**
 * useTaskHistory — 任务历史记录 React hook
 *
 * 面板按 taskType 获取历史记录。
 * 支持分页、搜索、按 type 筛选。
 *
 * @module hooks/useTaskHistory
 */

import { useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import type { HistoryTaskType } from '../store/slices/taskHistory.slice';
import {
  selectFilteredHistoryItems,
  selectPaginatedHistoryItems,
  selectHistoryCountByType,
  setSearchQuery,
  setFilterType,
  setHistoryItems,
  addHistoryItem,
  removeHistoryItem,
  clearHistory,
  nextPage,
  prevPage,
  goToPage,
} from '../store/slices/taskHistory.slice';
import type { HistoryItem } from '../store/slices/taskHistory.slice';

export interface TaskHistoryResult {
  /** 分页后的历史记录 */
  items: HistoryItem[];
  /** 总页数 */
  totalPages: number;
  /** 各类型统计 */
  counts: Record<string, number>;
  /** 设置搜索关键字 */
  search: (query: string) => void;
  /** 按 type 筛选 */
  filterByType: (type: HistoryTaskType | 'all') => void;
  /** 删除一条记录 */
  remove: (id: string) => void;
  /** 清空所有 */
  clear: () => void;
  /** 手动设置全部记录 */
  setItems: (items: HistoryItem[]) => void;
  /** 手动添加一条 */
  addItem: (item: HistoryItem) => void;
  /** 翻页 */
  nextPage: () => void;
  prevPage: () => void;
  goToPage: (page: number) => void;
}

/**
 * 获取历史记录。
 * 若不传 type，返回所有类型的历史记录。
 */
export function useTaskHistory(type?: HistoryTaskType | 'all'): TaskHistoryResult {
  const dispatch = useDispatch<AppDispatch>();
  const { items, totalPages } = useSelector(selectPaginatedHistoryItems);
  const counts = useSelector(selectHistoryCountByType);

  return {
    items,
    totalPages,
    counts,
    search: useCallback((query: string) => dispatch(setSearchQuery(query)), [dispatch]),
    filterByType: useCallback((t: HistoryTaskType | 'all') => dispatch(setFilterType(t)), [dispatch]),
    remove: useCallback((id: string) => dispatch(removeHistoryItem(id)), [dispatch]),
    clear: useCallback(() => dispatch(clearHistory()), [dispatch]),
    setItems: useCallback((items: HistoryItem[]) => dispatch(setHistoryItems(items)), [dispatch]),
    addItem: useCallback((item: HistoryItem) => dispatch(addHistoryItem(item)), [dispatch]),
    nextPage: useCallback(() => dispatch(nextPage()), [dispatch]),
    prevPage: useCallback(() => dispatch(prevPage()), [dispatch]),
    goToPage: useCallback((page: number) => dispatch(goToPage(page)), [dispatch]),
  };
}
