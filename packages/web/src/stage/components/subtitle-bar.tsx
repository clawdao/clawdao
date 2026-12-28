import React, { useEffect, useState, useRef } from 'react';
import { useAppSelector } from '../../store/hooks';
import { selectSubtitles } from '../../store/slices/stage.slice';

export const SubtitleBar: React.FC = () => {
  const subtitles = useAppSelector(selectSubtitles);
  const [visible, setVisible] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSubtitle = subtitles.length > 0 ? subtitles[subtitles.length - 1] : null;

  useEffect(() => {
    if (latestSubtitle) {
      setVisible(true);

      // Clear existing timer
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }

      // Auto-hide after 5 seconds
      hideTimerRef.current = setTimeout(() => {
        setVisible(false);
      }, 5000);
    }

    return () => {
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
      }
    };
  }, [latestSubtitle]);

  if (!latestSubtitle || !visible) {
    return null;
  }

  return (
    <div className="max-w-lg mx-auto bg-black/70 backdrop-blur-sm rounded-lg px-4 py-3 transition-opacity duration-300">
      {/* Speaker name */}
      <div className="text-xs text-claude-accent mb-1 font-medium">
        {latestSubtitle.employeeName}
      </div>
      {/* Subtitle text */}
      <div className="text-sm text-white leading-relaxed">
        {latestSubtitle.text}
      </div>
    </div>
  );
};
