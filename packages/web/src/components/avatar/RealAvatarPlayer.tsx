/**
 * RealAvatarPlayer
 * Video player component for synthesized real avatar videos.
 */

import React, { useRef, useEffect, useState } from 'react';

interface RealAvatarPlayerProps {
  videoUrl: string | null;
  autoPlay?: boolean;
  loop?: boolean;
  onEnded?: () => void;
  onError?: () => void;
  className?: string;
}

export const RealAvatarPlayer: React.FC<RealAvatarPlayerProps> = ({
  videoUrl,
  autoPlay = true,
  loop = true,
  onEnded,
  onError,
  className = '',
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (videoUrl && videoRef.current) {
      setLoading(true);
      setError(null);
      videoRef.current.load();
    }
  }, [videoUrl]);

  const handleLoadedData = () => {
    setLoading(false);
    if (autoPlay && videoRef.current) {
      videoRef.current.play().catch(() => {
        // Autoplay blocked, user can click to play
      });
    }
  };

  const handleError = () => {
    setLoading(false);
    setError('视频加载失败');
    onError?.();
  };

  if (!videoUrl) {
    return (
      <div
        className={`flex items-center justify-center bg-claude-surfaceInset rounded-lg ${className}`}
        style={{ minHeight: 200 }}
      >
        <div className="text-center text-claude-textSecondary">
          <div className="text-3xl mb-2">👤</div>
          <p className="text-sm">等待合成...</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative ${className}`}>
      <video
        ref={videoRef}
        src={videoUrl}
        autoPlay={autoPlay}
        loop={loop}
        playsInline
        muted={false}
        onLoadedData={handleLoadedData}
        onEnded={onEnded}
        onError={handleError}
        className="w-full h-full object-contain rounded-lg"
      />

      {/* Loading overlay */}
      {loading && (
        <div className="absolute inset-0 bg-black/30 flex items-center justify-center rounded-lg">
          <div className="text-center text-white">
            <div className="animate-spin inline-block w-6 h-6 border-2 border-white border-t-transparent rounded-full mb-2" />
            <p className="text-xs">加载中...</p>
          </div>
        </div>
      )}

      {/* Error overlay */}
      {error && (
        <div className="absolute inset-0 bg-black/50 flex items-center justify-center rounded-lg">
          <div className="text-center text-white">
            <p className="text-sm">⚠️ {error}</p>
          </div>
        </div>
      )}
    </div>
  );
};

export default RealAvatarPlayer;
