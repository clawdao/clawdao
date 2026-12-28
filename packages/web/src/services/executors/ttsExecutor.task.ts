/**
 * TTS 任务执行器 — 包装 runTtsExecution
 *
 * @module executors/ttsExecutor.task
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { executorContext } from '../executorContext';
import { runTtsExecution } from '../ttsExecutor';

export const ttsTaskExecutor: TaskExecutor = {
  name: 'tts-task-executor',

  isSupported() {
    return true;
  },

  async execute(task: TaskItem, onProgress) {
    const context = executorContext.getTts(task.id);
    if (!context) {
      return { success: false, error: 'TTS execution context not found' };
    }

    onProgress(10, '准备语音合成...');

    try {
      // runTtsExecution is async and returns the result
      const result = await runTtsExecution(context.params as unknown as Parameters<typeof runTtsExecution>[0]);

      onProgress(100, '合成完成');
      executorContext.deleteTts(task.id);

      return {
        success: true,
        data: result as unknown as Record<string, unknown>,
      };
    } catch (err: any) {
      onProgress(0, err.message || '合成失败');
      executorContext.deleteTts(task.id);
      return {
        success: false,
        error: err.message || 'TTS execution failed',
      };
    }
  },
};
