/**
 * v1.0.26 — StagePanel 薄壳（ADR-028）。
 *
 * 唯一舞台入口（v1.0.27 后 VRM/Live2D 已删）。职责仅限：
 *   1. 连接 live-studio（B2 舞台 + C3 录播由它承载）
 *   2. 上传参考照片、推送 TTS 音频 PCM
 *   3. 把返回的视频帧绘制到 <canvas>
 *
 * liveact-server 对接 / lipSync / 录制合成都归 clawdao-live-studio；
 * 不可达时显示引导页（§B2 既定行为，不回退 VRM）。
 *
 * ⭐ plan 197 A4 —— 它是全双工舞台口型（live 模式）的**唯一渲染实现**：
 *   宿主在 `spotlight-area.tsx`（之前它是孤立组件，全仓无渲染点）。
 *   全双工下行 PCM 经 `omniStageBridge` 的流进来，这里只负责推给 live-studio
 *   并把返回帧画到 canvas。
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  stageInfo,
  stageSetAvatar,
  stagePushAudio,
  stageReset,
  pcmInt16ToBase64,
  getLiveStudioBaseUrl,
  DEFAULT_LIVE_STUDIO_URL,
  type StageInfo,
  type StageVideoChunk,
} from '../../services/livestudio/livestudioClient';
import { ArrowPathIcon, PhotoIcon, ExclamationTriangleIcon } from '@heroicons/react/24/solid';
import { invoke } from '../../services/tauri';

interface StagePanelProps {
  sessionId: string;
  /**
   * Stream of PCM chunks from the calling audio pipeline.
   * The StagePanel does not own audio capture — the SessionPanel feeds it.
   * viseme 由 live-studio 服务端 lipSync 计算（attach_viseme 默认开）。
   */
  audioStream?: ReadableStream<{ pcm: Int16Array }> | null;
  /**
   * 音频流的采样率。全双工下行是 24 kHz（plan 197 A4），默认沿用
   * live-studio 契约的 16 kHz。
   */
  sampleRate?: number;
  /**
   * 员工形象照片（本地绝对路径）。挂载后自动作为 live-studio avatar 上传一次
   * ——全双工舞台上用户不该先去点「上传照片」才能看到口型。
   */
  autoAvatarPath?: string | null;
  /** 推送音频失败（live-studio 途中掉线等）：宿主据此**显式降级**，不许静默。 */
  onPushError?: (message: string) => void;
}

/** 本地路径 → 图片 MIME（live-studio 的 `stage/avatar` 需要）。 */
function mimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/jpeg';
}

export const StagePanel: React.FC<StagePanelProps> = ({
  sessionId,
  audioStream,
  sampleRate = 16000,
  autoAvatarPath,
  onPushError,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [info, setInfo] = useState<StageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [avatarId, setAvatarId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const checkHealth = useCallback(async () => {
    setError(null);
    try {
      const i = await stageInfo();
      setInfo(i);
      if (!i.reachable) setError('live-studio 可达，但其上游 liveact-server 不可达');
    } catch (e: any) {
      setInfo(null);
      setError(e?.message ?? String(e));
    }
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  /** base64 照片 → live-studio avatar（手动上传与自动上传共用这一条）。 */
  const uploadAvatarBase64 = useCallback(
    async (base64: string, mimeType: string) => {
      setUploading(true);
      setError(null);
      try {
        const result = await stageSetAvatar(sessionId, base64, mimeType);
        setAvatarId(result.avatar.avatar_id);
        return true;
      } catch (e: any) {
        setError(e?.message ?? String(e));
        return false;
      } finally {
        setUploading(false);
      }
    },
    [sessionId],
  );

  const handleFile = useCallback(
    async (file: File) => {
      try {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
        }
        await uploadAvatarBase64(btoa(bin), file.type || 'image/jpeg');
      } catch (e: any) {
        setError(e?.message ?? String(e));
      }
    },
    [uploadAvatarBase64],
  );

  // ⭐ plan 197 A4 —— 自动把该员工的形象照片传成 live-studio avatar（一张照片一次）。
  const autoUploadedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autoAvatarPath || !info?.reachable) return;
    if (autoUploadedRef.current === autoAvatarPath) return;
    autoUploadedRef.current = autoAvatarPath;
    void (async () => {
      try {
        const base64 = await invoke<string>('read_file_bytes_unrestricted', { path: autoAvatarPath });
        // 自动上传失败不致命：用户仍可手动点「上传照片」。
        await uploadAvatarBase64(base64, mimeFromPath(autoAvatarPath));
      } catch (e) {
        console.warn('[StagePanel] 自动上传形象照片失败:', e);
      }
    })();
  }, [autoAvatarPath, info, uploadAvatarBase64]);

  // Draw a video chunk frame to the canvas.
  const drawFrame = useCallback(async (chunk: StageVideoChunk) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      const bin = atob(chunk.frame_base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: chunk.mime_type });
      const bitmap = await createImageBitmap(blob);
      if (canvas.width !== chunk.width || canvas.height !== chunk.height) {
        canvas.width = chunk.width;
        canvas.height = chunk.height;
      }
      ctx.drawImage(bitmap, 0, 0, chunk.width, chunk.height);
      bitmap.close();
    } catch (e) {
      // Drop frame; do not interrupt the stream.
      console.warn('[StagePanel] drawFrame failed:', e);
    }
  }, []);

  // Audio → live-studio（服务端附加 viseme 并转发 liveact-server）→ 绘制返回帧
  useEffect(() => {
    if (!audioStream || !info?.reachable) return;
    let cancelled = false;
    (async () => {
      const reader = audioStream.getReader();
      while (!cancelled) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        try {
          const chunks = await stagePushAudio(sessionId, pcmInt16ToBase64(value.pcm), sampleRate);
          for (const c of chunks) {
            if (!cancelled) await drawFrame(c);
          }
        } catch (e) {
          console.warn('[StagePanel] push audio failed:', e);
          // ⭐ plan 197 A4 —— 推送失败不再只留一行 console：上报宿主显式降级。
          onPushError?.(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [audioStream, info, sessionId, drawFrame, sampleRate, onPushError]);

  const handleReset = useCallback(async () => {
    try {
      await stageReset(sessionId);
      setAvatarId(null);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, [sessionId]);

  // ── Render ───────────────────────────────────────────────────────
  if (error || !info?.reachable) {
    return (
      <GuidancePanel
        error={error}
        liveStudioUrl={getLiveStudioBaseUrl()}
        liveStudioReachable={!!info}
        onRetry={checkHealth}
      />
    );
  }

  return (
    <div className="relative h-full w-full bg-black flex flex-col">
      <canvas
        ref={canvasRef}
        className="flex-1 w-full h-full object-contain"
        aria-label="LiveAct video output"
      />
      <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none">
        <span className="text-xs px-2 py-0.5 rounded bg-black/50 text-white font-mono">
          live-studio · liveact:{info.liveact?.backend ?? '?'} · {info.liveact?.gpu ? 'GPU' : 'CPU'}
        </span>
        {avatarId && (
          <span className="text-xs px-2 py-0.5 rounded bg-black/50 text-white font-mono">
            avatar:{avatarId.slice(0, 8)}
          </span>
        )}
      </div>
      <div className="absolute bottom-2 left-2 right-2 flex items-center gap-2">
        <label className="cursor-pointer px-3 py-1.5 text-xs rounded-md bg-claude-accent text-white hover:bg-claude-accent/90">
          <PhotoIcon className="w-4 h-4 inline-block mr-1" />
          {uploading ? '上传中…' : '上传照片'}
          <input
            type="file"
            accept="image/jpeg,image/png"
            className="hidden"
            disabled={uploading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
        </label>
        <button
          onClick={handleReset}
          className="px-3 py-1.5 text-xs rounded-md bg-black/50 text-white hover:bg-black/70"
        >
          <ArrowPathIcon className="w-4 h-4 inline-block mr-1" />
          重置
        </button>
      </div>
    </div>
  );
};

interface GuidancePanelProps {
  error: string | null;
  liveStudioUrl: string;
  liveStudioReachable: boolean;
  onRetry: () => void;
}

const GuidancePanel: React.FC<GuidancePanelProps> = ({
  error,
  liveStudioUrl,
  liveStudioReachable,
  onRetry,
}) => {
  return (
    <div className="h-full w-full flex items-center justify-center bg-claude-surfaceInset">
      <div className="max-w-md p-6 rounded-lg bg-claude-surface border border-claude-border text-center">
        <ExclamationTriangleIcon className="w-12 h-12 mx-auto mb-3 text-yellow-400" />
        <h3 className="text-base font-semibold text-claude-text mb-2">
          {liveStudioReachable ? 'liveact-server 未连接' : 'live-studio 未连接'}
        </h3>
        <p className="text-sm text-claude-textSecondary mb-3">
          B2 真实视频舞台与 C3 录播由独立应用{' '}
          <code className="px-1 rounded bg-claude-bg">clawdao-live-studio</code> 承载
          （ADR-028，ClawDao 消费但不拥有）。
        </p>
        <p className="text-xs text-claude-textSecondary mb-4">
          当前地址：<code className="px-1 rounded bg-claude-bg">{liveStudioUrl}</code>
        </p>
        {error && <p className="text-xs text-red-400 mb-3 font-mono break-all">{error}</p>}
        <div className="text-xs text-left bg-claude-bg p-3 rounded mb-4 font-mono space-y-2">
          {!liveStudioReachable ? (
            <>
              <div>cd ~/Documents/projects/Hub/clawdao-live-studio</div>
              <div>bun run dev</div>
            </>
          ) : (
            <>
              <div>cd clawdao-live-studio/infra</div>
              <div>docker compose up -d liveact-server</div>
            </>
          )}
        </div>
        <button
          onClick={onRetry}
          className="px-4 py-2 text-sm rounded-md bg-claude-accent text-white hover:bg-claude-accent/90"
        >
          重试连接
        </button>
      </div>
    </div>
  );
};

export const __test__ = { DEFAULT_LIVE_STUDIO_URL };
