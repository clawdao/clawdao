import { modelRunner } from './modelRunner';
import { callVideoModel, callRemoteVideoModel, callHailuoVideoModel, callVolcengineVideoModel, proxyHttpGet, type VideoModelType } from './talkingHead';
import { store } from '../store';

export type VideoQualityMode = 'draft' | 'normal' | 'high';

/**
 * 形象来源类型
 * - image: 上传的图片（传统模式）
 * - video: 录制的视频（视频形象模式，MuseTalk/Wav2Lip 支持）
 */
export type AvatarSourceType = 'image' | 'video';

export interface VideoGenExecutionInput {
  avatarPath: string;
  audioPath: string;
  videoModelId: string;
  qualityMode: VideoQualityMode;
  modelType: VideoModelType;
  remoteMode?: boolean;
  modelParamValues?: Record<string, string>;
  /** 形象来源类型，影响模型调用参数 */
  avatarSourceType?: AvatarSourceType;
  /** 取消 Promise — 当其 reject 时，生成过程立即终止（用于停止按钮） */
  cancelPromise?: Promise<never>;
  onProgress?: (progress: number, status?: string) => void;
  /** Text prompt for cloud video gen models (e.g., MiniMax-hailuo) — used instead of audio for text-to-video APIs */
  prompt?: string;
}

export interface VideoGenExecutionResult {
  videoUrl: string;
  /** 如果使用视频形象，记录参考视频信息 */
  videoReferenceInfo?: {
    sourcePath: string;
    duration: number;
  };
}

// ── Bridge progress polling ──

interface BridgeProgress {
  progress: number | null;
  status: string;
  updated_at?: number;
}

/**
 * Poll the bridge's /progress endpoint for real-time progress.
 * Uses the Tauri Rust HTTP proxy (proxyHttpGet) to bypass browser CORS,
 * since the local model bridge runs on a dynamic port without CORS headers.
 * Returns null on transient errors (network hiccup, model not started).
 */
async function pollBridgeProgress(baseUrl: string, clientTaskId: string): Promise<BridgeProgress | null> {
  const url = `${baseUrl.replace(/\/$/, '')}/progress?id=${clientTaskId}`;
  const res = await proxyHttpGet<BridgeProgress>(url);
  if (res.ok && res.data) {
    return res.data;
  }
  return null;
}

// ── Execution ──

export async function runVideoGenExecution(input: VideoGenExecutionInput): Promise<VideoGenExecutionResult> {
  const {
    avatarPath,
    audioPath,
    videoModelId,
    qualityMode,
    modelType,
    remoteMode,
    modelParamValues,
    avatarSourceType = 'image',
    onProgress,
  } = input;

  // ── Capability-based dispatch: cloud video-gen APIs ──
  // Check the entry's capabilities BEFORE the local-model lifecycle (modelRunner).
  // Cloud video-gen models are text/image-to-video APIs — no local model to start.
  // IMPORTANT: also check entry.category !== 'local' — local models can also declare
  // video-generation capability (via functionsToCapabilities mapping videoGen/lipSync),
  // and they should NOT be routed to a cloud API.
  //
  // Plan 13 — provider-aware routing. The same `video-generation` capability is
  // declared by both Hailuo (https://api.minimax.chat/v1) and Volcengine Ark
  // (https://ark.cn-beijing.volces.com/api/v3). We pick the dispatcher by baseUrl
  // hostname, so adding a new cloud video-gen provider means (a) appending the
  // entry in llm/catalog.ts with `video-generation` capability and (b) writing a
  // `callXxxVideoModel` mirror in talkingHead.ts. No executor change needed.
  const entry = store.getState().model.entries.find((e) => e.id === videoModelId);
  if (entry?.capabilities?.includes('video-generation') && entry.category !== 'local') {
    const baseUrl = entry.baseUrl ?? '';
    if (baseUrl.includes('volces.com') || baseUrl.includes('ark.cn-beijing')) {
      // Volcengine Ark — Doubao Seedance series
      onProgress?.(5, 'submitting-volcengine');
      const url = await callVolcengineVideoModel(
        entry,
        input.prompt ?? '',
        avatarPath,
        modelParamValues ?? {},
      );
      onProgress?.(100, 'done');
      return { videoUrl: url.videoUrl };
    }
    // Default: MiniMax Hailuo (existing behavior preserved)
    const url = await callHailuoVideoModel(
      entry,
      input.prompt ?? '',
      avatarPath,
      modelParamValues ?? {},
    );
    return { videoUrl: url.videoUrl };
  }

  // ── 从 0 开始，逐步推进到模型就绪 ──
  onProgress?.(0, 'starting');
  let modelStatus = modelRunner.status(videoModelId) as { status: string; port: number };

  if (!modelRunner.findModel('videoGen')) {
    onProgress?.(3, 'starting');
    modelRunner.syncFromStore();
    await new Promise((resolve) => setTimeout(resolve, 100));
    modelStatus = modelRunner.status(videoModelId) as { status: string; port: number };
  }

  if (modelStatus.status !== 'running' && modelStatus.status !== 'ready') {
    onProgress?.(5, 'starting');
    await modelRunner.start(videoModelId);
    modelStatus = modelRunner.status(videoModelId) as { status: string; port: number };
  }

  if (modelStatus.status === 'activating') {
    onProgress?.(10, 'activating');
    let attempts = 0;
    while (modelStatus.status === 'activating' && attempts < 60) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      modelStatus = modelRunner.status(videoModelId) as { status: string; port: number };
      attempts += 1;
    }
    if (modelStatus.status !== 'ready' && modelStatus.status !== 'running') {
      throw new Error('模型服务启动失败，请检查模型日志');
    }
  }

  // ── 模型就绪后立即启动桥接进度轮询，不再设人工进度值 ──
  const baseUrl = `http://127.0.0.1:${modelStatus.port}`;
  const clientTaskId = `fe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // CPU 模式（草稿/普通）下推理极慢，需要更长的停滞超时
  const STALE_TIMEOUT_MS = qualityMode === 'draft' ? 300_000  // 5min for Wav2Lip (CPU)
                         : qualityMode === 'normal' ? 300_000  // 5min for MuseTalk (CPU)
                         : 120_000;                             // 2min for GPU
  const POLL_INTERVAL_MS = 2_000;  // poll every 2s

  let lastProgressTs = 0;      // timestamp of the last progress > 0 received
  let pollingActive = false;
  let rejectStale: ((err: Error) => void) | null = null;

  // Promise that rejects if progress stops updating for too long.
  // Raced against the model call via Promise.race.
  const stalePromise = new Promise<never>((_, reject) => {
    rejectStale = reject;
  });

  const doPoll = async () => {
    if (!pollingActive) return;

    // Stale-progress timeout: only applies after we've received at least one
    // real progress update (progress > 0).  If the bridge hasn't started yet
    // (progress == null), we keep waiting.
    if (lastProgressTs > 0 && Date.now() - lastProgressTs > STALE_TIMEOUT_MS) {
      pollingActive = false;
      const secs = Math.round((Date.now() - lastProgressTs) / 1000);
      const err = new Error(`进度停滞：已 ${secs}s 无进度更新，请检查模型服务状态`);
      rejectStale?.(err);
      return;
    }

    const bp = await pollBridgeProgress(baseUrl, clientTaskId);
    if (bp) {
      if (bp.status === 'done' || bp.status === 'encoding') {
        // Bridge finished — stop polling; the model call will return shortly
        pollingActive = false;
        return;
      }
      // Progress is 0 (starting) or >0 (generating frames).
      // Treat ANY numeric progress (including 0) as an activity signal so the
      // stale-progress timeout can work.  Non-null progress means the bridge
      // has started processing this task.
      if (bp.progress != null) {
        lastProgressTs = Date.now();
        onProgress?.(bp.progress, 'generating');
      }
    }

    if (pollingActive) {
      setTimeout(doPoll, POLL_INTERVAL_MS);
    }
  };

  // Start polling (runs concurrently with the HTTP model call)
  pollingActive = true;
  setTimeout(doPoll, 0);

  try {
    const isVideoAvatar = avatarSourceType === 'video';

    // Race the model call against the stale-progress timeout and cancel
    const racePromises: Promise<any>[] = [stalePromise];
    if (input.cancelPromise) racePromises.push(input.cancelPromise);

    const result = remoteMode
      ? await Promise.race([
          callRemoteVideoModel(
            'http://127.0.0.1:0',
            avatarPath,
            audioPath,
            qualityMode === 'draft' ? 'standard' : 'high',
          ),
          ...racePromises,
        ])
      : await Promise.race([
          callVideoModel(
            modelType,
            avatarPath,
            audioPath,
            qualityMode,
            baseUrl,
            modelParamValues && Object.keys(modelParamValues).length > 0 ? modelParamValues : undefined,
            isVideoAvatar,
            clientTaskId,
          ),
          ...racePromises,
        ]);

    pollingActive = false;
    onProgress?.(100, 'done');
    return {
      videoUrl: result.videoUrl,
      videoReferenceInfo: isVideoAvatar ? {
        sourcePath: avatarPath,
        duration: result.duration ?? 0,
      } : undefined,
    };
  } catch (err) {
    pollingActive = false;
    rejectStale = null; // prevent double-reject
    throw err;
  }
}
