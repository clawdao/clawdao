/**
 * RealAvatarPreview
 * Preview component for testing real avatar lip sync.
 */

import React, { useState, useCallback } from 'react';
import { synthesizeRealAvatarVideo } from '../../services/realAvatarService';

interface RealAvatarPreviewProps {
  modelId: string;
  sourceType: 'photo' | 'video';
  previewUrl: string;
}

export const RealAvatarPreview: React.FC<RealAvatarPreviewProps> = ({
  modelId,
  sourceType,
  previewUrl,
}) => {
  const [testText, setTestText] = useState('你好，这是我的数字分身。');
  const [synthesizing, setSynthesizing] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSynthesize = useCallback(async () => {
    if (!testText.trim()) return;
    setSynthesizing(true);
    setError(null);

    try {
      // TODO: Generate TTS audio first, then pass to synthesize
      const result = await synthesizeRealAvatarVideo({
        modelId,
        audioFilePath: '', // Placeholder - needs TTS integration
        text: testText,
      });

      if (result.status === 'success' && result.videoUrl) {
        setVideoUrl(result.videoUrl);
      } else {
        throw new Error(result.message || '合成失败');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSynthesizing(false);
    }
  }, [modelId, testText]);

  return (
    <div className="space-y-3">
      {/* Preview image / placeholder */}
      <div className="aspect-[4/3] rounded-lg overflow-hidden bg-claude-surfaceInset relative">
        {videoUrl ? (
          <video
            src={videoUrl}
            controls
            autoPlay
            loop
            className="w-full h-full object-cover"
          />
        ) : sourceType === 'photo' ? (
          <img
            src={previewUrl}
            alt="Preview"
            className="w-full h-full object-cover"
          />
        ) : (
          <video
            src={previewUrl}
            controls
            className="w-full h-full object-cover"
          />
        )}

        {/* Overlay when synthesizing */}
        {synthesizing && (
          <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
            <div className="text-center text-white">
              <div className="animate-spin inline-block w-6 h-6 border-2 border-white border-t-transparent rounded-full mb-2" />
              <p className="text-sm">合成预览视频中...</p>
            </div>
          </div>
        )}
      </div>

      {/* Test text input */}
      <div className="space-y-2">
        <label className="block text-xs text-claude-textSecondary">
          输入测试文本，生成口型同步预览
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            value={testText}
            onChange={(e) => setTestText(e.target.value)}
            placeholder="输入要测试的文本..."
            className="flex-1 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
          />
          <button
            onClick={handleSynthesize}
            disabled={synthesizing || !testText.trim()}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
          >
            {synthesizing ? '合成中...' : '生成预览'}
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="p-3 rounded-lg bg-red-500/10 text-red-400 text-sm">
          ⚠️ {error}
        </div>
      )}

      {/* Note */}
      <p className="text-xs text-claude-textSecondary">
        💡 预览功能需要 Duix 服务运行中，且模型训练完成后才能使用
      </p>
    </div>
  );
};
