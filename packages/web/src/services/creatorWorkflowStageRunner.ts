import { videoPipeline } from './videoPipeline';
import {
  commitAsrOutput,
  commitTtsOutput,
  commitVideoGenOutput,
  commitAutoEditOutput,
  commitPublishOutput,
} from './aigcWorkflowExecutions';
import { creatorWorkflowRunStore, type CreatorWorkflowStageOutput } from './creatorWorkflowRunStore';
import { runAutoEditExecution } from './autoEditExecutor';
import { runAsrExecution } from './asrExecutor';
import { runTtsExecution } from './ttsExecutor';
import { runPublishExecution } from './publishExecutor';
import { runVideoGenExecution } from './videoGenExecutor';
import { loadModels } from './llm';
import { inspectMediaUrl, ingestMediaUrl } from './mediaIngest';
import { mediaAssetLibrary } from './mediaAssetLibrary';
import type { CreatorWorkflowSkillRun, CreatorWorkflowSkillStage } from './creatorWorkflowSkill';

export interface CreatorWorkflowStageRunResult {
  stageKey: CreatorWorkflowSkillStage['key'];
  output: Omit<CreatorWorkflowStageOutput, 'updatedAt'>;
  /**标记需要用户操作（包含 checkpoint） */
  needsUserAction?: boolean;
  /** 标记当前阶段是 checkpoint */
  checkpoint?: boolean;
  message?: string;
}

/**
 * 检查 stageKey 是否在 checkpoints 列表中
 */
function isCheckpointStage(
  stageKey: CreatorWorkflowSkillStage['key'],
  checkpoints?: CreatorWorkflowSkillStage['key'][],
): boolean {
  if (!checkpoints || checkpoints.length === 0) return false;
  return checkpoints.includes(stageKey);
}

/**
 * 生成 checkpoint 暂停消息
 */
function getCheckpointMessage(stageKey: CreatorWorkflowSkillStage['key']): string {
  const messages: Partial<Record<CreatorWorkflowSkillStage['key'], string>> = {
    asr: 'ASR 转写已完成，请在确认转写结果后再继续。',
    tts: '语音合成已完成，请在确认音频后再继续。',
    videoGen: '视频生成已完成，请在确认数字人口播视频后再继续。',
    autoEdit: '自动剪辑已完成，请在确认标题、封面和标签后再继续。',
    publish: '发布配置已就绪，请在确认发布平台和账号后再继续。',
  };
  return messages[stageKey] || `阶段 [${stageKey}] 已完成，请确认结果后再继续。`;
}

export async function executeCreatorWorkflowStage(
  run: CreatorWorkflowSkillRun,
  stageKey: CreatorWorkflowSkillStage['key'],
): Promise<CreatorWorkflowStageRunResult> {
  await videoPipeline.hydrate();
  const handoff = videoPipeline.getState();
  const description = run.input.skillDescription;

  // 获取 checkpoints 配置（来自 run.stages 中标记的 checkpoint）
  const checkpointKeys = run.stages
    .filter((stage) => stage.checkpoint)
    .map((stage) => stage.key);

  /**
   * 如果当前 stage 是 checkpoint，包装返回结果
   */
  function wrapCheckpoint(result: CreatorWorkflowStageRunResult): CreatorWorkflowStageRunResult {
    if (isCheckpointStage(stageKey, checkpointKeys)) {
      return {
        ...result,
        needsUserAction: true,
        checkpoint: true,
        message: result.message || getCheckpointMessage(stageKey),
      };
    }
    return result;
  }

  if (stageKey === 'asr') {
    if (handoff.transcript?.text) {
      await commitAsrOutput({ text: handoff.transcript.text, segments: handoff.transcript.segments });
      return wrapCheckpoint({ stageKey, output: { text: handoff.transcript.text, transcript: handoff.transcript } });
    }

    try {
      const inspected = await inspectMediaUrl(run.input.referenceUrl);
      if (inspected.subtitles?.length || inspected.subtitleText) {
        const text = inspected.subtitleText || inspected.subtitles?.map((segment) => segment.text).join('\n') || '';
        await commitAsrOutput({ text, segments: inspected.subtitles });
        return wrapCheckpoint({ stageKey, output: { text, transcript: { text, segments: inspected.subtitles }, raw: { subtitleFirst: true, platform: inspected.platform, title: inspected.title } } });
      }

      const models = await loadModels();
      const sttEntry = models.entries.find((entry) => entry.id === models.activeModelIds.stt)
        || models.entries.find((entry) => entry.type === 'stt' && entry.enabled);
      if (sttEntry && run.input.referenceUrl) {
        const media = await ingestMediaUrl(run.input.referenceUrl);
        const result = await runAsrExecution({
          selectedEntry: sttEntry,
          audioFile: media.data,
          audioFileName: media.fileName,
          language: 'auto',
        });
        await commitAsrOutput(result);
        return wrapCheckpoint({ stageKey, output: { text: result.text, transcript: result } });
      }
    } catch (error) {
      console.warn('[CreatorWorkflow] Real ASR execution failed, falling back:', error);
    }

    const fallbackText = `参考素材：${run.input.referenceUrl}\n制作要求：${description}`;
    await commitAsrOutput({ text: fallbackText });
    return {
      stageKey,
      output: { text: fallbackText, transcript: { text: fallbackText }, raw: { fallback: true } },
      needsUserAction: true,
      message: '未检测到可用转写结果，已用 URL 与需求生成占位脚本，请进入语音识别阶段补充真实转写。',
    };
  }

  if (stageKey === 'tts') {
    const script = handoff.script?.text || handoff.transcript?.text || description;
    if (!handoff.audio?.path) {
      try {
        const models = await loadModels();
        const ttsEntry = models.entries.find((entry) => entry.id === models.activeModelIds.tts)
          || models.entries.find((entry) => entry.type === 'tts' && entry.enabled);
        if (ttsEntry?.baseUrl && ttsEntry.category !== 'local') {
          const result = await runTtsExecution({
            baseUrl: ttsEntry.baseUrl,
            mode: 'synthesize',
            text: script,
          });
          await commitTtsOutput({ script, audioPath: result.audioUrl, name: 'Creator Workflow TTS' });
          return wrapCheckpoint({ stageKey, output: { script, text: script, audioPath: result.audioUrl } });
        }
      } catch (error) {
        console.warn('[CreatorWorkflow] Real TTS execution failed, falling back:', error);
      }
    }

    await commitTtsOutput({ script, audioPath: handoff.audio?.path, voiceEntryId: handoff.audio?.voiceEntryId, name: handoff.audio?.name });
    return {
      stageKey,
      output: { script, text: script, audioPath: handoff.audio?.path, raw: { needsAudioGeneration: !handoff.audio?.path } },
      needsUserAction: !handoff.audio?.path,
      message: handoff.audio?.path ? undefined : '已准备文案，请进入语音合成阶段生成真实音频。',
    };
  }

  if (stageKey === 'videoGen') {
    const videoPath = handoff.autoEdit?.videoPath;
    if (!videoPath && handoff.audio?.path) {
      try {
        const models = await loadModels();
        const visionEntry = models.entries.find((entry) => entry.id === models.activeModelIds.vision)
          || models.entries.find((entry) => entry.type === 'vision' && entry.enabled);
        const avatarAssets = await mediaAssetLibrary.list('avatarImage');
        const avatarPath = handoff.avatar?.path || avatarAssets[0]?.path;
        if (visionEntry?.id && avatarPath) {
          const result = await runVideoGenExecution({
            avatarPath,
            audioPath: handoff.audio.path,
            videoModelId: visionEntry.id,
            qualityMode: 'normal',
            modelType: 'musetalk',
          });
          await commitVideoGenOutput({ videoPath: result.videoUrl, audioPath: handoff.audio.path });
          return wrapCheckpoint({ stageKey, output: { videoPath: result.videoUrl, audioPath: handoff.audio.path } });
        }
      } catch (error) {
        console.warn('[CreatorWorkflow] Real VideoGen execution failed, falling back:', error);
      }
    }

    await commitVideoGenOutput({ videoPath, audioPath: handoff.audio?.path });
    return {
      stageKey,
      output: { videoPath, audioPath: handoff.audio?.path, raw: { needsVideoGeneration: !videoPath } },
      needsUserAction: !videoPath,
      message: videoPath ? undefined : '已准备音频/文案，请进入视频生成阶段生成真实视频。',
    };
  }

  if (stageKey === 'autoEdit') {
    const output = await runAutoEditExecution({
      sourcePath: handoff.autoEdit?.videoPath,
      skillDescription: description,
      draftMode: 'short',
      subtitleFormat: 'both',
      language: 'zh-CN',
      maxChars: 18,
      enabledItems: ['title', 'subtitle', 'description', 'tags', 'cover'],
      currentTitle: handoff.autoEdit?.title,
      currentDescription: handoff.autoEdit?.description,
      currentTags: handoff.autoEdit?.tags?.join(', '),
      coverPath: handoff.autoEdit?.coverPath,
      aspectRatio: handoff.oneClickOptions?.aspectRatio,
      subtitleStyle: handoff.oneClickOptions?.subtitleStyle,
      durationTarget: handoff.oneClickOptions?.durationTarget,
      bgmStyle: handoff.oneClickOptions?.bgmStyle,
      bgmPath: handoff.oneClickOptions?.bgmPath,
    });
    await commitAutoEditOutput({
      title: output.title,
      description: output.description,
      tags: output.tags,
      coverPath: output.coverPath,
      videoPath: output.videoPath,
    });
    return wrapCheckpoint({
      stageKey,
      output: {
        // AutoEditExecutionOutput.transcript is a raw string, but
        // CreatorWorkflowStageOutput.transcript expects { text, segments? }.
        // Normalize into the object form; the other autoEdit-only fields
        // (aspectRatio / subtitleStyle / durationTarget / bgmStyle /
        // bgmPath / bgmMixConfig) live under `raw` because the stage
        // output schema doesn't model them at the top level.
        transcript: typeof output.transcript === 'string' && output.transcript
          ? { text: output.transcript }
          : undefined,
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
          bgmMixConfig: output.bgmMixConfig,
        },
      },
    });
  }

  const platforms = handoff.publish?.platforms || run.input.platforms;
  const autoEdit = handoff.autoEdit;
  if (autoEdit?.videoPath && autoEdit.title && platforms.length > 0) {
    try {
      const result = await runPublishExecution({
        request: {
          videoPath: autoEdit.videoPath,
          platforms,
          metadata: {
            title: autoEdit.title,
            description: autoEdit.description,
            tags: autoEdit.tags,
            extra: autoEdit.coverPath ? { coverPath: autoEdit.coverPath } : undefined,
          },
        },
      });
      await commitPublishOutput({ platforms: result.platforms, postUrls: result.postUrls, rawResults: result.rawResults });
      return wrapCheckpoint({ stageKey, output: { platforms: result.platforms, postUrls: result.postUrls, raw: { results: result.rawResults } } });
    } catch (error) {
      console.warn('[CreatorWorkflow] Real publish execution failed, falling back:', error);
    }
  }

  await commitPublishOutput({ platforms });
  return {
    stageKey,
    output: { platforms, raw: { readyToPublish: true } },
    needsUserAction: true,
    message: '已准备发布平台，请进入自动发布阶段确认标题、封面和账号后发布。',
  };
}

export async function executeAndPersistCreatorWorkflowStage(
  run: CreatorWorkflowSkillRun,
  stageKey: CreatorWorkflowSkillStage['key'],
): Promise<CreatorWorkflowStageRunResult> {
  const result = await executeCreatorWorkflowStage(run, stageKey);
  await creatorWorkflowRunStore.updateOutput(run.id, stageKey, {
    ...result.output,
    raw: {
      ...(result.output.raw ?? {}),
      needsUserAction: result.needsUserAction,
      message: result.message,
    },
  });
  return result;
}
