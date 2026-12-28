import { submitTask, type LocalAiTask, type TaskBizType } from './task';

export interface EnqueueAigcTaskInput {
  bizType: TaskBizType;
  modelKey: string;
  param: Record<string, unknown>;
  statusMsg?: string;
}

function createTask(input: EnqueueAigcTaskInput): LocalAiTask {
  const now = new Date().toISOString();
  return {
    id: `${input.bizType}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    bizType: input.bizType,
    modelKey: input.modelKey,
    status: 'pending',
    param: input.param,
    progress: 0,
    statusMsg: input.statusMsg,
    startTime: now,
  };
}

export async function enqueueAigcTask(input: EnqueueAigcTaskInput): Promise<string> {
  const task = createTask(input);
  return submitTask(task);
}

export function enqueueAsrTask(param: Record<string, unknown>, modelKey = 'asr'): Promise<string> {
  return enqueueAigcTask({ bizType: 'asr', modelKey, param, statusMsg: '语音识别排队中' });
}

export function enqueueTtsTask(param: Record<string, unknown>, modelKey = 'tts'): Promise<string> {
  return enqueueAigcTask({ bizType: 'soundTts', modelKey, param, statusMsg: '语音合成排队中' });
}

export function enqueueVideoGenTask(param: Record<string, unknown>, modelKey = 'videoGen'): Promise<string> {
  return enqueueAigcTask({ bizType: 'videoGen', modelKey, param, statusMsg: '视频生成排队中' });
}

export function enqueueAutoEditTask(param: Record<string, unknown>, modelKey = 'autoEdit'): Promise<string> {
  return enqueueAigcTask({ bizType: 'autoEdit', modelKey, param, statusMsg: '自动剪辑排队中' });
}

export function enqueuePublishTask(param: Record<string, unknown>, modelKey = 'publish'): Promise<string> {
  return enqueueAigcTask({ bizType: 'publish', modelKey, param, statusMsg: '自动发布排队中' });
}
