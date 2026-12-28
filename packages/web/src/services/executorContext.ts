/**
 * 面板执行上下文共享存储
 *
 * 各面板在执行耗时任务时需要存储非序列化上下文（如音频文件数据、模型引用等），
 * 供对应的 TaskExecutor 在执行时读取。
 *
 * @module services/executorContext
 */

/**
 * ASR 执行上下文
 */
export interface AsrContext {
  audioFile: Uint8Array;
  audioFileName: string;
  selectedEntryId: string;
  language: string;
  instancePort?: number;
}

/**
 * TTS 执行上下文
 */
export interface TtsContext {
  text: string;
  voiceId: string;
  speed: number;
  modelKey: string;
  params: Record<string, unknown>;
}

/**
 * VideoGen 执行上下文
 */
export interface VideoGenContext {
  params: Record<string, unknown>;
}

class ExecutorContextStore {
  private asrMap = new Map<string, AsrContext>();
  private ttsMap = new Map<string, TtsContext>();
  private videoGenMap = new Map<string, VideoGenContext>();

  setAsr(taskId: string, ctx: AsrContext): void { this.asrMap.set(taskId, ctx); }
  getAsr(taskId: string): AsrContext | undefined { return this.asrMap.get(taskId); }
  deleteAsr(taskId: string): void { this.asrMap.delete(taskId); }

  setTts(taskId: string, ctx: TtsContext): void { this.ttsMap.set(taskId, ctx); }
  getTts(taskId: string): TtsContext | undefined { return this.ttsMap.get(taskId); }
  deleteTts(taskId: string): void { this.ttsMap.delete(taskId); }

  setVideoGen(taskId: string, ctx: VideoGenContext): void { this.videoGenMap.set(taskId, ctx); }
  getVideoGen(taskId: string): VideoGenContext | undefined { return this.videoGenMap.get(taskId); }
  deleteVideoGen(taskId: string): void { this.videoGenMap.delete(taskId); }
}

export const executorContext = new ExecutorContextStore();
