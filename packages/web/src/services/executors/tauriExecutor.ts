/**
 * Tauri 环境下的任务执行器。
 *
 * 提交任务到 Rust 后端 sidecar，通过轮询 task_get 获取进度。
 * 当 detectRuntime() 返回 'tauri' 时自动启用。
 *
 * @module executors/tauriExecutor
 */

import { submitTask, getTask, cancelTask, type LocalAiTask } from '../task';
import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { detectRuntime } from '../platform';

/**
 * 将 plan 中的 taskType 映射为 Rust 后端识别的 TaskBizType。
 */
function mapTaskType(taskType: string): string {
  const mapping: Record<string, string> = {
    asr: 'asr',
    tts: 'soundTts',
    videoGen: 'videoGen',
    autoEdit: 'autoEdit',
    publish: 'publish',
  };
  return mapping[taskType] ?? taskType;
}

/**
 * Tauri 环境下的任务执行器。
 * 通过 invoke('task_submit') 提交任务并通过轮询 task_get 跟踪进度。
 */
export const tauriExecutor: TaskExecutor = {
  name: 'tauri',

  isSupported() {
    return detectRuntime() === 'tauri';
  },

  async execute(task: TaskItem, onProgress) {
    // 1. 构建 LocalAiTask（Rust 后端任务模型）
    const localTask: LocalAiTask = {
      id: task.id,
      bizType: mapTaskType(task.taskType ?? 'generic') as any,
      modelKey: String(task.params?.modelKey ?? task.taskType ?? 'generic'),
      status: 'pending',
      param: (task.params as Record<string, unknown>) ?? {},
      progress: 0,
      statusMsg: '排队中...',
      startTime: new Date().toISOString(),
    };

    // 2. 提交到 Rust backend
    onProgress(0, '排队中...');
    const remoteId = await submitTask(localTask);

    // 3. 轮询进度
    return new Promise<TaskResult>((resolve) => {
      let polling = true;

      const poll = async () => {
        if (!polling) return;

        try {
          const remote = await getTask(task.id);
          if (!remote) {
            resolve({ success: false, error: 'Task not found in backend' });
            return;
          }

          onProgress(remote.progress, remote.statusMsg);

          if (remote.status === 'success') {
            resolve({
              success: true,
              data: (remote.result as Record<string, unknown>) ?? {},
            });
          } else if (remote.status === 'fail') {
            resolve({
              success: false,
              error: remote.statusMsg || 'Task failed',
              data: remote.result,
            });
          } else if (remote.status === 'cancelled') {
            resolve({
              success: false,
              error: remote.statusMsg || 'Task cancelled',
            });
          } else {
            setTimeout(poll, 1000);
          }
        } catch (err: any) {
          resolve({
            success: false,
            error: err?.message || 'Failed to poll task status',
          });
        }
      };

      poll();

      // 提供取消 polling 的能力（给 cancel 方法用）
      (task as any).__cancelPolling = () => {
        polling = false;
      };
    });
  },

  async cancel(taskId: string) {
    await cancelTask(taskId);
  },
};
