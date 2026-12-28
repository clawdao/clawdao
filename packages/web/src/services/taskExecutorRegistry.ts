/**
 * 全局任务执行器注册表（TaskExecutorRegistry）
 *
 * 所有耗时任务（ASR/TTS/VideoGen/AutoEdit/Publish/未来任务）通过注册制接入。
 * Executor 按 taskType 注册，taskQueueMiddleware 自动解析并调用。
 *
 * @module taskExecutorRegistry
 */

import type { TaskItem } from '../store/slices/taskQueue.slice';

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

/** 进度回调 — 由 executor 在任务执行过程中周期调用 */
export interface TaskProgressCallback {
  (progress: number, statusMsg?: string): void;
}

/** 任务执行结果 */
export interface TaskResult {
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

/** 任务执行器接口 */
export interface TaskExecutor {
  /** Executor 名称（用于调试和日志） */
  name: string;

  /**
   * 执行任务。
   * @param task   - 完整的 TaskItem（包含 taskType、params 等）
   * @param onProgress - 进度回调，executor 应在执行过程中周期调用
   * @returns 执行结果
   */
  execute(task: TaskItem, onProgress: TaskProgressCallback): Promise<TaskResult>;

  /**
   * 取消正在运行的任务（可选）。
   * 如果 executor 不支持取消，可以不实现此方法。
   */
  cancel?(taskId: string): Promise<void>;

  /** 是否支持当前运行环境 */
  isSupported(): boolean;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

class TaskExecutorRegistryImpl {
  private executors = new Map<string, TaskExecutor>();

  /**
   * 注册一个 taskType 对应的执行器。
   * @param taskType - 任务类型标识，如 'asr' | 'tts' | 'videoGen' | ...
   * @param executor - 实现 TaskExecutor 接口的执行器实例
   */
  register(taskType: string, executor: TaskExecutor): void {
    if (this.executors.has(taskType)) {
      console.warn(`[TaskExecutorRegistry] Overwriting existing executor for taskType="${taskType}"`);
    }
    this.executors.set(taskType, executor);
  }

  /**
   * 根据 taskType 解析对应的执行器。
   * @returns 已注册的 executor，或 null（未注册）
   */
  resolve(taskType: string): TaskExecutor | null {
    return this.executors.get(taskType) ?? null;
  }

  /**
   * 列出所有已注册且在当前环境可用的 taskType。
   */
  getSupportedExecutors(): string[] {
    return Array.from(this.executors.entries())
      .filter(([, executor]) => executor.isSupported())
      .map(([type]) => type);
  }

  /**
   * 执行指定任务。
   * 如果未注册 executor 或 executor 不支持当前环境，则返回失败结果。
   */
  async execute(task: TaskItem, onProgress: TaskProgressCallback): Promise<TaskResult> {
    const taskType = task.taskType ?? 'generic';
    const executor = this.resolve(taskType);

    if (!executor) {
      return {
        success: false,
        error: `No executor registered for taskType="${taskType}"`,
      };
    }

    if (!executor.isSupported()) {
      return {
        success: false,
        error: `Executor "${executor.name}" not supported in current environment`,
      };
    }

    return executor.execute(task, onProgress);
  }

  /** 取消指定任务（委托给对应 executor） */
  async cancelTask(taskId: string, taskType: string): Promise<void> {
    const executor = this.resolve(taskType);
    if (executor?.cancel) {
      await executor.cancel(taskId);
    }
  }

  /** 清空所有注册（主要用于测试） */
  clear(): void {
    this.executors.clear();
  }
}

/** 全局单例 */
export const taskExecutorRegistry = new TaskExecutorRegistryImpl();

export default taskExecutorRegistry;
