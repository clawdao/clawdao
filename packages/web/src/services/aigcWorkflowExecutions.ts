import { videoPipeline } from './videoPipeline';
import { creatorWorkflowRunStore } from './creatorWorkflowRunStore';
import type { PlatformId, DistributionResult } from './distribution/types';

export interface AsrExecutionOutput {
  text: string;
  segments?: Array<{ start: number; end: number; text: string }>;
}

export interface TtsExecutionOutput {
  script?: string;
  audioPath?: string;
  voiceEntryId?: string;
  name?: string;
}

export interface VideoGenExecutionOutput {
  videoPath?: string;
  audioPath?: string;
  /** 视频形象模式时，参考视频信息 */
  videoReferenceInfo?: {
    sourcePath: string;
    duration: number;
  };
}

export interface AutoEditExecutionOutput {
  title?: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  videoPath?: string;
  aspectRatio?: string;
  subtitleStyle?: string;
  durationTarget?: string;
  bgmStyle?: string;
  bgmPath?: string;
}

export interface PublishExecutionOutput {
  platforms?: PlatformId[];
  postUrls?: string[];
  rawResults?: DistributionResult[];
}

async function updateCurrentRun(stageKey: string, output: Record<string, unknown>): Promise<void> {
  const runId = videoPipeline.getState().workflowRunId;
  if (!runId) return;
  await creatorWorkflowRunStore.updateOutput(runId, stageKey, output);
}

export async function commitAsrOutput(output: AsrExecutionOutput): Promise<void> {
  videoPipeline.update({
    transcript: {
      text: output.text,
      segments: output.segments,
      source: 'asr',
    },
    script: {
      text: output.text,
      source: 'asr',
    },
  });

  await updateCurrentRun('asr', {
    text: output.text,
    transcript: {
      text: output.text,
      segments: output.segments,
    },
  });
}

export async function commitTtsOutput(output: TtsExecutionOutput): Promise<void> {
  videoPipeline.update({
    script: output.script ? { text: output.script, source: 'user' } : undefined,
    audio: output.audioPath || output.voiceEntryId
      ? {
          path: output.audioPath,
          voiceEntryId: output.voiceEntryId,
          name: output.name,
          source: 'tts',
        }
      : undefined,
  });

  await updateCurrentRun('tts', {
    script: output.script,
    text: output.script,
    audioPath: output.audioPath,
  });
}

export async function commitVideoGenOutput(output: VideoGenExecutionOutput): Promise<void> {
  videoPipeline.update({
    autoEdit: output.videoPath ? { videoPath: output.videoPath } : undefined,
    audio: output.audioPath ? { path: output.audioPath, source: 'tts' } : undefined,
  });

  await updateCurrentRun('videoGen', {
    videoPath: output.videoPath,
    audioPath: output.audioPath,
    raw: output.videoReferenceInfo ? { videoReferenceInfo: output.videoReferenceInfo } : undefined,
  });
}

export async function commitAutoEditOutput(output: AutoEditExecutionOutput): Promise<void> {
  videoPipeline.update({
    autoEdit: {
      title: output.title,
      description: output.description,
      tags: output.tags,
      coverPath: output.coverPath,
      videoPath: output.videoPath,
    },
  });

  await updateCurrentRun('autoEdit', {
    title: output.title,
    description: output.description,
    tags: output.tags,
    coverPath: output.coverPath,
    videoPath: output.videoPath,
    raw: {
      aspectRatio: output.aspectRatio,
      subtitleStyle: output.subtitleStyle,
      durationTarget: output.durationTarget,
      bgmStyle: output.bgmStyle,
      bgmPath: output.bgmPath,
    },
  });
}

export async function commitPublishOutput(output: PublishExecutionOutput): Promise<void> {
  videoPipeline.update({
    publish: {
      platforms: output.platforms,
    },
  });

  await updateCurrentRun('publish', {
    platforms: output.platforms,
    postUrls: output.postUrls,
    raw: output.rawResults ? { results: output.rawResults } : undefined,
  });
}
