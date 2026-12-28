/**
 * BullMQ 扩展计划 — 类型注释
 *
 * 当需要跨设备 / 多用户队列时，可引入 BullMQ（基于 Redis）实现分布式任务队列。
 *
 * ---- 数据结构 ----
 *
 * // 队列定义（每种 bizType 一个队列）
 * interface AiQueue {
 *   name: string;            // 队列名，如 'tts-queue', 'videoGen-queue'
 *   redis: RedisConfig;
 *   options?: {
 *     limiter?: { max: number; duration: number }; // 速率限制
 *     defaultJobOptions?: {
 *       attempts: number;    // 失败重试次数（默认 3）
 *       backoff: { type: 'exponential' | 'fixed'; delay: number }; // 重试间隔
 *       removeOnComplete?: number | boolean; // 完成后保留数
 *       removeOnFail?: number | boolean;
 *     };
 *   };
 * }
 *
 * // 任务（Job）定义
 * interface AiJob<T = Record<string, unknown>> {
 *   id: string;
 *   name: string; // 任务名，如 'tts-job-001'
 *   queueName: string;
 *   data: {
 *     bizType: TaskBizType;
 *     modelKey: string;
 *     param: T;
 *   };
 *   opts?: {
 *     priority?: number;      // 优先级0-1000，0 最高
 *     delay?: number;        // 延迟执行（毫秒）
 *     timeout?: number;      // 超时（毫秒）
 *     jobId?: string;
 *     removeOnComplete?: boolean;
 *     removeOnFail?: number | boolean;
 *   };
 * }
 *
 * // Job 状态机
 * type AiJobStatus = 'waiting' | 'delayed' | 'active' | 'completed' | 'failed' | 'paused';
 *
 * // Worker 定义
 * interface AiWorker {
 *   name: string;
 *   queueName: string;
 *   processor: (job: AiJob) => Promise<unknown>;
 *   concurrency?: number;   // 并发数（默认 1）
 * }
 *
 * // 重试策略
 * interface RetryPolicy {
 *   maxRetries: number; // 最大重试次数
 *   strategy: 'immediate' | 'linear' | 'exponential';
 *   delay?: number; // 基础延迟（毫秒）
 * }
 *
 * // 使用示例
 * // const ttsQueue = new BullQueue('tts-queue', { redis: { host: 'localhost', port: 6379 } });
 * // ttsQueue.add('synthesize', { bizType: 'soundTts', param: { text, voiceId } }, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
 */

import { invoke } from './tauri';

export type TaskBizType =
  | 'realAvatarTrain'
  | 'realAvatarSynthesis'
  | 'soundTts'
  | 'soundClone'
  | 'videoGen'
  | 'asr'
  | 'autoEdit'
  | 'publish';

export type TaskStatus = 'pending' | 'running' | 'success' | 'fail' | 'cancelled';

export interface LocalAiTask {
  id: string;
  bizType: TaskBizType;
  modelKey: string;
  status: TaskStatus;
  param: Record<string, unknown>;
  result?: Record<string, unknown>;
  progress: number;
  statusMsg?: string;
  startTime?: string;
  endTime?: string;
}

export interface TaskFilter {
  modelKey?: string;
  status?: TaskStatus;
}

/**
 * Submit a new task
 */
export async function submitTask(task: LocalAiTask): Promise<string> {
  return invoke<string>('task_submit', { task });
}

/**
 * Cancel a task
 */
export async function cancelTask(id: string): Promise<void> {
  return invoke('task_cancel', { id });
}

/**
 * Get task by ID
 */
export async function getTask(id: string): Promise<LocalAiTask | null> {
  return invoke<LocalAiTask | null>('task_get', { id });
}

/**
 * List tasks with optional filtering
 */
export async function listTasks(filter?: TaskFilter): Promise<LocalAiTask[]> {
  return invoke<LocalAiTask[]>('task_list', { filter: filter || {} });
}

/**
 * Delete a task
 */
export async function deleteTask(id: string): Promise<void> {
  return invoke('task_delete', { id });
}

/**
 * Run a real avatar synthesis task
 */
export async function runRealAvatarSynthesis(
  param: Record<string, unknown>
): Promise<string> {
  return invoke<string>('task_run_real_avatar_synthesis', { param });
}
