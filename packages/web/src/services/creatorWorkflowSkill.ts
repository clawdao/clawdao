import type { PlatformId } from './distribution/types';
import type { OneClickVideoOptions } from './oneClickVideoPresets';
import { videoPipeline } from './videoPipeline';
import { creatorWorkflowRunStore } from './creatorWorkflowRunStore';
import {
  enqueueAsrTask,
  enqueueTtsTask,
  enqueueVideoGenTask,
  enqueueAutoEditTask,
  enqueuePublishTask,
} from './aigcTaskExecutor';

export interface CreatorWorkflowSkillInput {
  referenceUrl: string;
  skillDescription: string;
  platforms: PlatformId[];
  voiceId?: string;
  avatarAssetId?: string;
  publishNow?: boolean;
  options?: OneClickVideoOptions;
}

export interface CreatorWorkflowSkillStage {
  key: 'asr' | 'tts' | 'videoGen' | 'autoEdit' | 'publish';
  label: string;
  taskId: string;
  /** 是否在执行完成后暂停等待用户确认 */
  checkpoint?: boolean;
}

export interface CreatorWorkflowSkillRun {
  id: string;
  input: CreatorWorkflowSkillInput;
  taskIds: string[];
  stages: CreatorWorkflowSkillStage[];
  createdAt: string;
}

export async function startCreatorWorkflowSkill(input: CreatorWorkflowSkillInput): Promise<CreatorWorkflowSkillRun> {
  console.log('[creatorWorkflowSkill] Starting workflow with input:', JSON.stringify(input, null, 2));
  const runId = `creator-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const taskIds: string[] = [];
  const stages: CreatorWorkflowSkillStage[] = [];

  try {
    videoPipeline.update({
      source: { type: 'url', url: input.referenceUrl, name: input.referenceUrl },
      publish: { platforms: input.platforms },
      script: { text: input.skillDescription, source: 'skill' },
      oneClickOptions: input.options,
      workflowRunId: runId,
    });

    const asrTaskId = await enqueueAsrTask({ runId, referenceUrl: input.referenceUrl, skillDescription: input.skillDescription });
    console.log('[creatorWorkflowSkill] ASR task created:', asrTaskId);
    taskIds.push(asrTaskId);
    stages.push({ key: 'asr', label: '语音识别 / 内容提取', taskId: asrTaskId });

    const ttsTaskId = await enqueueTtsTask({ runId, voiceId: input.voiceId, skillDescription: input.skillDescription });
    console.log('[creatorWorkflowSkill] TTS task created:', ttsTaskId);
    taskIds.push(ttsTaskId);
    stages.push({ key: 'tts', label: '语音合成', taskId: ttsTaskId });

    const videoTaskId = await enqueueVideoGenTask({ runId, avatarAssetId: input.avatarAssetId });
    console.log('[creatorWorkflowSkill] VideoGen task created:', videoTaskId);
    taskIds.push(videoTaskId);
    stages.push({ key: 'videoGen', label: '视频生成', taskId: videoTaskId });

    const editTaskId = await enqueueAutoEditTask({ runId, skillDescription: input.skillDescription });
    console.log('[creatorWorkflowSkill] AutoEdit task created:', editTaskId);
    taskIds.push(editTaskId);
    stages.push({ key: 'autoEdit', label: '自动剪辑', taskId: editTaskId });

    if (input.publishNow) {
      const publishTaskId = await enqueuePublishTask({ runId, platforms: input.platforms });
      console.log('[creatorWorkflowSkill] Publish task created:', publishTaskId);
      taskIds.push(publishTaskId);
      stages.push({ key: 'publish', label: '自动发布', taskId: publishTaskId });
    }

    const run = {
      id: runId,
      input,
      taskIds,
      stages,
      createdAt: new Date().toISOString(),
    };
    await creatorWorkflowRunStore.saveRun(run);
    console.log('[creatorWorkflowSkill] Workflow run saved successfully:', runId);
    return run;
  } catch (err) {
    console.error('[creatorWorkflowSkill] Error creating workflow:', err);
    throw err;
  }
}
