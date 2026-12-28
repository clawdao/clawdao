/**
 * Publish 任务执行器
 *
 * @module executors/publishExecutor.task
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';

export const publishTaskExecutor: TaskExecutor = {
  name: 'publish-task-executor',

  isSupported() {
    return true;
  },

  async execute(task: TaskItem, _onProgress) {
    // Publish 当前使用 Rust backend 执行，通过 tauriExecutor 提交
    return {
      success: false,
      error: 'Publish execution should be handled by tauriExecutor via Rust backend',
    };
  },
};
