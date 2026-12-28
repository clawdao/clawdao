import type { PlatformId } from './distribution/types';
import type { VideoPipelineSegment } from './videoPipeline';
export { runAsrExecution as runModelAsrExecution } from './asrExecutor';
export { runTtsExecution as runModelTtsExecution } from './ttsExecutor';
export { runVideoGenExecution as runModelVideoGenExecution } from './videoGenExecutor';
export { runPublishExecution as runModelPublishExecution } from './publishExecutor';
export { runAutoEditExecution as runModelAutoEditExecution } from './autoEditExecutor';

export interface AsrExecutionInput {
  audioPath?: string;
  audioUrl?: string;
  language?: string;
  modelId?: string;
}

export interface AsrExecutionOutput {
  text: string;
  segments?: VideoPipelineSegment[];
}

export interface TtsExecutionInput {
  text: string;
  voiceId?: string;
  modelId?: string;
}

export interface TtsExecutionOutput {
  audioPath: string;
  voiceEntryId?: string;
}

export interface VideoGenExecutionInput {
  avatarPath?: string;
  audioPath: string;
  modelId?: string;
}

export interface VideoGenExecutionOutput {
  videoPath: string;
}

export interface AutoEditExecutionInput {
  videoPath: string;
  transcript?: string;
  skillDescription?: string;
}

export interface AutoEditExecutionOutput {
  title: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  videoPath?: string;
}

export interface PublishExecutionInput {
  videoPath: string;
  title: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  platforms: PlatformId[];
}

export interface PublishExecutionOutput {
  postUrls?: string[];
}

export interface AigcStageExecutors {
  runAsr(input: AsrExecutionInput): Promise<AsrExecutionOutput>;
  runTts(input: TtsExecutionInput): Promise<TtsExecutionOutput>;
  runVideoGen(input: VideoGenExecutionInput): Promise<VideoGenExecutionOutput>;
  runAutoEdit(input: AutoEditExecutionInput): Promise<AutoEditExecutionOutput>;
  runPublish(input: PublishExecutionInput): Promise<PublishExecutionOutput>;
}

/**
 * Placeholder contract for the future real background executors.
 * Current Creator Workflow runner intentionally does not call these yet; each
 * implementation should be extracted from the corresponding React panel first.
 */
export const aigcStageExecutorContract: Partial<AigcStageExecutors> = {};
