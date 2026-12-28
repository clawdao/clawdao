/**
 * 浏览器环境下的任务执行器（BrowserExecutor）。
 *
 * 直接将 runXxxExecution() 包装为异步执行，使用 setTimeout(0) 避免阻塞 UI。
 * 适用于开发/测试，以及在浏览器中预览执行流程。
 *
 * 对于真正需要 GPU/模型的耗时任务，browser executor 返回 mock 结果。
 * 生产环境建议使用 TauriExecutor 或远程 API executor。
 *
 * @module executors/browserExecutor
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { detectRuntime } from '../platform';

// ---------------------------------------------------------------------------
// 浏览器环境下的执行函数包装
// ---------------------------------------------------------------------------

/**
 * 浏览器环境下运行 ASR 任务。
 * 实际项目中应调用 runAsrExecution 或返回 mock 结果。
 */
async function runBrowserAsr(
  _params: Record<string, unknown> | undefined,
  onProgress: (progress: number, statusMsg?: string) => void,
): Promise<TaskResult> {
  onProgress(20, '模拟 ASR 识别中...');
  await new Promise((r) => setTimeout(r, 1500));
  onProgress(60, '处理中...');
  await new Promise((r) => setTimeout(r, 1000));
  onProgress(100, '完成');
  return {
    success: true,
    data: { text: '浏览器模式模拟 ASR 结果', segments: [] },
  };
}

/**
 * 浏览器环境下运行 TTS 任务。
 */
async function runBrowserTts(
  _params: Record<string, unknown> | undefined,
  onProgress: (progress: number, statusMsg?: string) => void,
): Promise<TaskResult> {
  onProgress(30, '模拟 TTS 合成中...');
  await new Promise((r) => setTimeout(r, 2000));
  onProgress(100, '完成');
  return {
    success: true,
    data: { audioPath: '', text: '模拟合成文本' },
  };
}

/**
 * 浏览器环境下运行视频生成任务。
 */
async function runBrowserVideoGen(
  _params: Record<string, unknown> | undefined,
  onProgress: (progress: number, statusMsg?: string) => void,
): Promise<TaskResult> {
  onProgress(10, '模拟视频生成中...');
  await new Promise((r) => setTimeout(r, 3000));
  onProgress(100, '完成');
  return {
    success: true,
    data: { videoPath: '' },
  };
}

/** 通用浏览器任务执行器 */
async function runGenericBrowserTask(
  _params: Record<string, unknown> | undefined,
  onProgress: (progress: number, statusMsg?: string) => void,
): Promise<TaskResult> {
  onProgress(50, '模拟执行中...');
  await new Promise((r) => setTimeout(r, 1000));
  onProgress(100, '完成');
  return {
    success: true,
    data: { message: 'Browser mode — mocked execution' },
  };
}

// ---------------------------------------------------------------------------
// Browser Executor
// ---------------------------------------------------------------------------

export const browserExecutor: TaskExecutor = {
  name: 'browser',

  isSupported() {
    // 浏览器环境总是可用（Tauri 环境下也可以通过此 executor 测试 UI 流程）
    return true;
  },

  async execute(task: TaskItem, onProgress) {
    const { taskType, params } = task;

    onProgress(10, '开始执行（浏览器模式）');

    // 按 taskType 路由到对应的执行函数
    let result: TaskResult;
    try {
      switch (taskType) {
        case 'asr':
          result = await runBrowserAsr(params, onProgress);
          break;
        case 'tts':
          result = await runBrowserTts(params, onProgress);
          break;
        case 'videoGen':
          result = await runBrowserVideoGen(params, onProgress);
          break;
        default:
          result = await runGenericBrowserTask(params, onProgress);
      }
    } catch (err: any) {
      result = { success: false, error: err.message || String(err) };
    }

    onProgress(result.success ? 100 : 0, result.success ? '完成' : '失败');
    return result;
  },
};
