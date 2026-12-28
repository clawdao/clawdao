/**
 * useTaskProgress — 任务进度 React hook
 *
 * 面板零成本获取任务进度状态。
 * 使用方式：const { status, progress, error, task } = useTaskProgress(taskId);
 *
 * @module hooks/useTaskProgress
 */

import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { selectTaskById } from '../store/slices/taskQueue.slice';
import type { TaskItem } from '../store/slices/taskQueue.slice';

export interface TaskProgressState {
  /** 任务当前状态 */
  status: TaskItem['status'] | null;
  /** 进度 0-100 */
  progress: number | undefined;
  /** 错误信息 */
  error: string | undefined;
  /** 完整任务对象 */
  task: TaskItem | undefined;
  /** 是否为活动状态（pending / running / queued） */
  isActive: boolean;
  /** 是否已完成 */
  isDone: boolean;
  /** 是否已失败 */
  isFailed: boolean;
}

/**
 * 订阅指定 taskId 的进度状态。
 * 当 taskId 为空时返回空（null）状态。
 */
export function useTaskProgress(taskId: string | undefined | null): TaskProgressState {
  const task = useSelector((state: RootState) =>
    taskId ? selectTaskById(taskId)(state) : undefined,
  );

  if (!task) {
    return {
      status: null,
      progress: undefined,
      error: undefined,
      task: undefined,
      isActive: false,
      isDone: false,
      isFailed: false,
    };
  }

  return {
    status: task.status,
    progress: task.progress,
    error: task.error,
    task,
    isActive: task.status === 'pending' || task.status === 'running' || task.status === 'queued',
    isDone: task.status === 'done',
    isFailed: task.status === 'failed',
  };
}
