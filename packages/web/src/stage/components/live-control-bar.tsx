import React, { useState, useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectStageMode } from '../../store/slices/stageEntity.slice';
import {
  selectIsLive,
  liveStart,
  liveStop,
} from '../../store/slices/stage.slice';
import { ffmpegConvert } from '../../services/ffmpeg';

export const LiveControlBar: React.FC = () => {
  const dispatch = useAppDispatch();
  const currentStageMode = useAppSelector(selectStageMode);
  const isLive = useAppSelector(selectIsLive);
  const [rtmpUrl, setRtmpUrl] = useState('');
  const [streamKey, setStreamKey] = useState('');
  const [isPushing, setIsPushing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStartLive = useCallback(async () => {
    if (!rtmpUrl.trim()) {
      setError('请输入 RTMP URL');
      return;
    }

    setIsPushing(true);
    setError(null);

    try {
      // The actual RTMP push uses ffmpeg to convert from a capture source
      // to the RTMP destination. For v1, we push the composed scene output.
      const result = await ffmpegConvert({
        inputPath: '', // scene-composer provides the canvas stream
        outputPath: `${rtmpUrl.trim()}/${streamKey.trim()}`,
        videoCodec: 'libx264',
        extraArgs: [
          '-f', 'flv',
          '-preset', 'ultrafast',
          '-b:v', '2500k',
          '-maxrate', '2500k',
          '-bufsize', '5000k',
          '-pix_fmt', 'yuv420p',
          '-g', '60',
        ],
      });

      if (result.success) {
        dispatch(liveStart());
      } else {
        setError(`RTMP 推流失败: ${result.stderr || '未知错误'}`);
      }
    } catch (err: any) {
      setError(`推流异常: ${err?.message || '未知错误'}`);
    } finally {
      setIsPushing(false);
    }
  }, [rtmpUrl, streamKey, dispatch]);

  const handleStopLive = useCallback(() => {
    setIsPushing(false);
    setError(null);
    dispatch(liveStop());
  }, [dispatch]);

  // Only show when stage mode is 'live'
  if (currentStageMode !== 'live') {
    return null;
  }

  return (
    <div className="flex items-center gap-2 px-3 py-1.5 rounded bg-claude-surfaceInset border border-claude-border">
      {/* RTMP URL input */}
      <input
        type="text"
        value={rtmpUrl}
        onChange={(e) => setRtmpUrl(e.target.value)}
        placeholder="RTMP URL"
        disabled={isLive}
        className="w-44 bg-claude-bg border border-claude-border rounded px-2 py-1 text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent disabled:opacity-50"
      />

      {/* Stream key input */}
      <input
        type="text"
        value={streamKey}
        onChange={(e) => setStreamKey(e.target.value)}
        placeholder="Stream Key"
        disabled={isLive}
        className="w-32 bg-claude-bg border border-claude-border rounded px-2 py-1 text-xs text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent disabled:opacity-50"
      />

      {/* Start / Stop button */}
      {isLive ? (
        <button
          onClick={handleStopLive}
          disabled={isPushing}
          className="flex items-center gap-1 px-3 py-1 rounded text-xs font-medium bg-red-600 text-white hover:bg-red-700 transition-colors disabled:opacity-50"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
          停止推流
        </button>
      ) : (
        <button
          onClick={handleStartLive}
          disabled={isPushing}
          className="flex items-center gap-1 px-3 py-1 rounded text-xs font-medium bg-red-600 text-white hover:bg-red-700 transition-colors disabled:opacity-50"
        >
          {isPushing ? (
            <>
              <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
              启动中...
            </>
          ) : (
            '开始直播'
          )}
        </button>
      )}

      {/* Status indicator */}
      {isLive && (
        <span className="flex items-center gap-1 text-xs text-red-500">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
          LIVE
        </span>
      )}

      {/* Error message */}
      {error && (
        <span className="text-xs text-red-400 max-w-[200px] truncate" title={error}>
          {error}
        </span>
      )}
    </div>
  );
};
