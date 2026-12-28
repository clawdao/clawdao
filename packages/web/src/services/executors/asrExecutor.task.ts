/**
 * ASR 任务执行器 — 包装 runAsrExecution
 *
 * 注册到 TaskExecutorRegistry 供统一任务调度使用。
 *
 * @module executors/asrExecutor.task
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { executorContext } from '../executorContext';
import { runAsrExecution } from '../asrExecutor';

export const asrTaskExecutor: TaskExecutor = {
  name: 'asr-task-executor',

  isSupported() {
    return true; // ASR 执行在 JS 层，Tauri/Browser 均支持
  },

  async execute(task: TaskItem, onProgress) {
    const context = executorContext.getAsr(task.id);
    if (!context) {
      return { success: false, error: 'ASR execution context not found. Ensure executorContext.setAsr() is called before dispatching.' };
    }

    onProgress(10, '准备语音识别...');

    try {
      const result = await runAsrExecution({
        selectedEntry: { id: context.selectedEntryId } as any,
        audioFile: context.audioFile,
        audioFileName: context.audioFileName,
        language: context.language,
        instancePort: context.instancePort,
      });

      onProgress(100, '识别完成');

      // 清理上下文
      executorContext.deleteAsr(task.id);

      return {
        success: true,
        data: {
          text: result.text,
          segments: result.segments ?? [],
        },
      };
    } catch (err: any) {
      onProgress(0, err.message || '识别失败');
      executorContext.deleteAsr(task.id);
      return {
        success: false,
        error: err.message || 'ASR execution failed',
      };
    }
  },
};
