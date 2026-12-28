/**
 * VideoGen 任务执行器 — 包装 runVideoGenExecution
 *
 * @module executors/videoGenExecutor.task
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { executorContext } from '../executorContext';
import { runVideoGenExecution } from '../videoGenExecutor';

export const videoGenTaskExecutor: TaskExecutor = {
  name: 'videoGen-task-executor',

  isSupported() {
    return true;
  },

  async execute(task: TaskItem, onProgress) {
    const context = executorContext.getVideoGen(task.id);
    if (!context) {
      return { success: false, error: 'VideoGen execution context not found' };
    }

    onProgress(10, '准备视频生成...');

    try {
      const result = await runVideoGenExecution(context.params as unknown as Parameters<typeof runVideoGenExecution>[0]);

      onProgress(100, '生成完成');
      executorContext.deleteVideoGen(task.id);

      return {
        success: true,
        data: result as unknown as Record<string, unknown>,
      };
    } catch (err: any) {
      onProgress(0, err.message || '生成失败');
      executorContext.deleteVideoGen(task.id);
      return {
        success: false,
        error: err.message || 'VideoGen execution failed',
      };
    }
  },
};
