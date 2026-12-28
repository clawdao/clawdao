import { localStore } from './store';
import type { PlatformId } from './distribution/types';
import type { CreatorWorkflowSkillRun } from './creatorWorkflowSkill';
import type { VideoPipelineState, VideoPipelineSegment } from './videoPipeline';

export interface CreatorWorkflowStageOutput {
  text?: string;
  transcript?: {
    text: string;
    segments?: VideoPipelineSegment[];
  };
  script?: string;
  audioPath?: string;
  videoPath?: string;
  title?: string;
  description?: string;
  tags?: string[];
  coverPath?: string;
  platforms?: PlatformId[];
  postUrls?: string[];
  raw?: Record<string, unknown>;
  updatedAt: string;
}

export interface CreatorWorkflowRunRecord {
  run: CreatorWorkflowSkillRun;
  outputs: Record<string, CreatorWorkflowStageOutput>;
  updatedAt: string;
}

const STORE_KEY = 'creator_workflow_runs_v1';

async function loadAll(): Promise<CreatorWorkflowRunRecord[]> {
  return (await localStore.getItem<CreatorWorkflowRunRecord[]>(STORE_KEY)) ?? [];
}

async function persistAll(records: CreatorWorkflowRunRecord[]): Promise<void> {
  await localStore.setItem(STORE_KEY, records.slice(0, 20));
}

export function outputFromTaskResult(stageKey: string, result: Record<string, unknown> | undefined): Omit<CreatorWorkflowStageOutput, 'updatedAt'> | null {
  if (!result) return null;

  if (stageKey === 'asr') {
    const text = String(result.text || result.transcript || result.result || '');
    return text ? { text, transcript: { text } } : { raw: result };
  }
  if (stageKey === 'tts') {
    const audioPath = String(result.audioPath || result.filePath || result.audioUrl || '');
    const script = String(result.script || result.text || '');
    return { script: script || undefined, text: script || undefined, audioPath: audioPath || undefined, raw: result };
  }
  if (stageKey === 'videoGen') {
    const videoPath = String(result.videoPath || result.videoUrl || result.outputPath || '');
    const audioPath = String(result.audioPath || '');
    return { videoPath: videoPath || undefined, audioPath: audioPath || undefined, raw: result };
  }
  if (stageKey === 'autoEdit') {
    const tags = Array.isArray(result.tags) ? result.tags.map(String) : undefined;
    return {
      title: typeof result.title === 'string' ? result.title : undefined,
      description: typeof result.description === 'string' ? result.description : undefined,
      tags,
      coverPath: typeof result.coverPath === 'string' ? result.coverPath : undefined,
      videoPath: typeof result.videoPath === 'string' ? result.videoPath : undefined,
      raw: result,
    };
  }
  if (stageKey === 'publish') {
    const platforms = Array.isArray(result.platforms) ? result.platforms as PlatformId[] : undefined;
    const postUrls = Array.isArray(result.postUrls) ? result.postUrls.map(String) : undefined;
    return { platforms, postUrls, raw: result };
  }

  return { raw: result };
}

export const creatorWorkflowRunStore = {
  async list(): Promise<CreatorWorkflowRunRecord[]> {
    return loadAll();
  },

  async saveRun(run: CreatorWorkflowSkillRun): Promise<void> {
    const records = await loadAll();
    const existing = records.find((record) => record.run.id === run.id);
    const next: CreatorWorkflowRunRecord = existing
      ? { ...existing, run, updatedAt: new Date().toISOString() }
      : { run, outputs: {}, updatedAt: new Date().toISOString() };
    await persistAll([next, ...records.filter((record) => record.run.id !== run.id)]);
  },

  async updateOutput(
    runId: string,
    stageKey: string,
    output: Omit<CreatorWorkflowStageOutput, 'updatedAt'>,
  ): Promise<CreatorWorkflowRunRecord | null> {
    const records = await loadAll();
    const idx = records.findIndex((record) => record.run.id === runId);
    if (idx === -1) return null;

    const nextOutput: CreatorWorkflowStageOutput = {
      ...records[idx].outputs[stageKey],
      ...output,
      updatedAt: new Date().toISOString(),
    };
    const nextRecord: CreatorWorkflowRunRecord = {
      ...records[idx],
      outputs: {
        ...records[idx].outputs,
        [stageKey]: nextOutput,
      },
      updatedAt: new Date().toISOString(),
    };
    const nextRecords = [...records];
    nextRecords[idx] = nextRecord;
    await persistAll(nextRecords);
    return nextRecord;
  },

  async replaceStageTask(
    runId: string,
    stageKey: string,
    taskId: string,
  ): Promise<CreatorWorkflowRunRecord | null> {
    const records = await loadAll();
    const idx = records.findIndex((record) => record.run.id === runId);
    if (idx === -1) return null;

    const current = records[idx];
    const stages = current.run.stages.map((stage) => (
      stage.key === stageKey ? { ...stage, taskId } : stage
    ));
    const taskIds = Array.from(new Set([...current.run.taskIds, taskId]));
    const nextRecord: CreatorWorkflowRunRecord = {
      ...current,
      run: {
        ...current.run,
        stages,
        taskIds,
      },
      outputs: {
        ...current.outputs,
        [stageKey]: {
          ...current.outputs[stageKey],
          raw: {
            ...(current.outputs[stageKey]?.raw ?? {}),
            retryTaskId: taskId,
          },
          updatedAt: new Date().toISOString(),
        },
      },
      updatedAt: new Date().toISOString(),
    };
    const nextRecords = [...records];
    nextRecords[idx] = nextRecord;
    await persistAll(nextRecords);
    return nextRecord;
  },
};

export function inferOutputsFromHandoff(handoff: VideoPipelineState): Record<string, Omit<CreatorWorkflowStageOutput, 'updatedAt'>> {
  const outputs: Record<string, Omit<CreatorWorkflowStageOutput, 'updatedAt'>> = {};
  if (handoff.transcript) {
    outputs.asr = {
      transcript: {
        text: handoff.transcript.text,
        segments: handoff.transcript.segments,
      },
      text: handoff.transcript.text,
    };
  }
  if (handoff.script?.text) {
    outputs.tts = {
      script: handoff.script.text,
      text: handoff.script.text,
      audioPath: handoff.audio?.path,
    };
  }
  if (handoff.audio?.path || handoff.autoEdit?.videoPath) {
    outputs.videoGen = {
      audioPath: handoff.audio?.path,
      videoPath: handoff.autoEdit?.videoPath,
    };
  }
  if (handoff.autoEdit) {
    outputs.autoEdit = {
      title: handoff.autoEdit.title,
      description: handoff.autoEdit.description,
      tags: handoff.autoEdit.tags,
      coverPath: handoff.autoEdit.coverPath,
      videoPath: handoff.autoEdit.videoPath,
    };
  }
  if (handoff.publish) {
    outputs.publish = {
      platforms: handoff.publish.platforms,
    };
  }
  return outputs;
}
