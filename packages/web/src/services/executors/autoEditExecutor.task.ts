/**
 * AutoEdit 任务执行器
 *
 * 委托给 autoEditExecutor.runAutoEditExecution 执行真正的自动剪辑逻辑。
 *
 * @module executors/autoEditExecutor.task
 */

import type { TaskExecutor, TaskResult } from '../taskExecutorRegistry';
import type { TaskItem } from '../../store/slices/taskQueue.slice';
import { runAutoEditExecution } from '../autoEditExecutor';

export const autoEditTaskExecutor: TaskExecutor = {
  name: 'autoEdit-task-executor',

  isSupported() {
    return true;
  },

  async execute(task: TaskItem, onProgress): Promise<TaskResult> {
    const params = (task.params ?? {}) as Record<string, unknown>;

    try {
      // Report initial progress
      onProgress(10, '开始自动剪辑...');

      const output = await runAutoEditExecution({
        sourcePath: params.sourcePath as string | undefined,
        draftMode: (params.draftMode ?? 'short') as 'short' | 'standard' | 'platform',
        subtitleFormat: (params.subtitleFormat ?? 'both') as 'burn' | 'srt' | 'both',
        language: (params.language ?? 'zh-CN') as string,
        maxChars: (params.maxChars ?? 18) as number,
        currentTitle: params.currentTitle as string | undefined,
        currentDescription: params.currentDescription as string | undefined,
        currentTags: params.currentTags as string | undefined,
        coverPath: params.coverPath as string | undefined,
      }, {
        onProgress: (progress, message) => {
          onProgress(progress, message);
        },
      });

      onProgress(100, '自动剪辑完成');

      return {
        success: true,
        data: {
          title: output.title,
          description: output.description,
          tags: output.tags,
          coverPath: output.coverPath,
          videoPath: output.videoPath,
          subtitles: output.subtitles,
          transcript: output.transcript,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '自动剪辑失败';
      return {
        success: false,
        error: msg,
      };
    }
  },
};
