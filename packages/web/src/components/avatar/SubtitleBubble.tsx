import React, { useEffect, useState } from 'react';

interface SubtitleBubbleProps {
  text: string;
  visible: boolean;
  position?: 'top' | 'bottom';
}

/**
 * 字幕气泡 — v0.7.0
 *
 * 当 AI 说话时显示字幕文本，位置可跟随角色。
 */
const SubtitleBubble: React.FC<SubtitleBubbleProps> = ({
  text,
  visible,
  position = 'top',
}) => {
  const [displayText, setDisplayText] = useState('');
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (visible && text) {
      setDisplayText(text);
      setShow(true);
    } else {
      // Delay hiding to let user read the last words
      const timer = setTimeout(() => {
        setShow(false);
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [visible, text]);

  if (!show && !visible) return null;

  return (
    <div
      className={`absolute left-1/2 -translate-x-1/2 max-w-xs w-max px-4 py-2 rounded-2xl 
        bg-white/90 dark:bg-black/80 backdrop-blur-sm 
        shadow-lg border border-white/20 dark:border-white/10
        transition-all duration-300 pointer-events-none z-10
        ${position === 'top' ? 'bottom-full mb-3' : 'top-full mt-3'}
        ${show && visible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'}
      `}
    >
      <p className="text-sm text-claude-text dark:text-white text-center leading-relaxed">
        {displayText}
      </p>
      {/* 小三角 */}
      <div
        className={`absolute left-1/2 -translate-x-1/2 w-2 h-2 
          bg-white/90 dark:bg-black/80 rotate-45
          border-white/20 dark:border-white/10
          ${position === 'top' ? 'top-full -mt-1 border-b border-r' : 'bottom-full -mb-1 border-t border-l'}
        `}
      />
    </div>
  );
};

export default SubtitleBubble;
