/**
 * components/common/VoiceRecordingBar.tsx —— 录音条（v1.0.37 / plan 153）
 *
 * ⭐ 形态对齐用户提供的参考图（DeepSeek 语音输入）：
 *
 *   `✕`  |  🎙  |  波形 ▁▃▅▇▅▃▁  |  0:15  |  ( ✓ )
 *
 * - **✕**：取消（丢弃本次识别结果）；
 * - **🎙**：录音状态图标；
 * - **波形**：随麦克风电平跳动（`level` 0..1）；
 * - **计时**：本次录音已进行的秒数；
 * - **✓**：完成（停止录音 ⇒ 整段重转写 ⇒ 文字进输入框）。
 *
 * ⭐ 为什么要有「完成」而不是「点麦克风停」：
 *   用户原话「图3 的 SenseVoice 使用方式就很强大，可以实时的，一直说下去，
 *   自动翻译文字并输入到输入框里，**最后点击提交即可**」
 *   ⇒ 录音期间**不发送**，停止后文字落在输入框，由用户自己提交。
 */
import React, { useMemo } from 'react';

export interface VoiceRecordingBarProps {
  /** 当前麦克风电平（0..1）⇒ 驱动波形跳动。 */
  level: number;
  /** 本次录音已进行的秒数 ⇒ 计时读秒。 */
  elapsedSec: number;
  /** 取消（✕）—— 丢弃本次识别结果。 */
  onCancel: () => void;
  /** 完成（✓）—— 停止录音，文字进输入框。 */
  onFinish: () => void;
  /**
   * ⭐ 正在做**整段重转写**（最终识别）⇒ ✓ 变成转圈且不可点。
   *
   * 这一小段时间里识别还在跑 ⇒ 用户不能重复触发。
   */
  finalizing?: boolean;
  /** ⭐ 对话模式的 ✓ 提示文案（默认「完成（文字写入输入框）」）。 */
  finishTitle?: string;
}

/** 波形条数（图 2 那种密集的竖条）。 */
const BAR_COUNT = 15;

/** 波形最大高度（px）。 */
const MAX_BAR_HEIGHT = 26;

function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${mm}:${String(ss).padStart(2, '0')}`;
}

export const VoiceRecordingBar: React.FC<VoiceRecordingBarProps> = ({
  level,
  elapsedSec,
  onCancel,
  onFinish,
  finalizing = false,
  finishTitle = '完成（文字写入输入框）',
}) => {
  // ⭐ 波形高度：基线 + 随电平起伏 + 每根条自己的相位 ⇒ 看起来像真的在跳动。
  const bars = useMemo(() => {
    const amp = Math.max(0, Math.min(1, level));
    return Array.from({ length: BAR_COUNT }, (_, i) => {
      const phase = i * 0.62;
      // 没有声音时给一点点起伏（模拟底噪），有声音时随电平变高。
      const wave = Math.abs(Math.sin(phase + amp * 4.2));
      const ratio = 0.18 + 0.82 * amp * wave + 0.08 * wave;
      return Math.max(3, Math.round(ratio * MAX_BAR_HEIGHT));
    });
  }, [level]);

  return (
    <div
      data-testid="voice-recording-bar"
      className="flex items-center gap-3 px-3 py-2 w-full"
    >
      {/* ✕ 取消 */}
      <button
        type="button"
        onClick={onCancel}
        disabled={finalizing}
        className="w-6 h-6 shrink-0 flex items-center justify-center text-claude-textSecondary hover:text-claude-text disabled:opacity-40"
        title="取消录音"
        aria-label="取消录音"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          className="w-4 h-4"
        >
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>

      {/* 🎙 录音状态 */}
      <span className="shrink-0 text-claude-textSecondary" title="正在录音">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="w-4 h-4"
        >
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="23" />
          <line x1="8" y1="23" x2="16" y2="23" />
        </svg>
      </span>

      {/* 波形 */}
      <div className="flex items-center gap-[2px] h-[26px] shrink-0" aria-hidden="true">
        {bars.map((h, i) => (
          <span
            key={i}
            className="w-[2px] rounded-full bg-claude-textSecondary transition-[height] duration-100"
            style={{ height: `${h}px` }}
          />
        ))}
      </div>

      {/* 计时 */}
      <span
        data-testid="voice-recording-elapsed"
        className="text-xs tabular-nums text-claude-textSecondary shrink-0"
      >
        {formatElapsed(elapsedSec)}
      </span>

      <div className="flex-1" />

      {/* ✓ 完成 */}
      <button
        type="button"
        onClick={onFinish}
        disabled={finalizing}
        className="w-8 h-8 shrink-0 rounded-full flex items-center justify-center bg-claude-surfaceInset border border-claude-border text-claude-text hover:bg-claude-accent/20 disabled:opacity-50"
        title={finalizing ? '正在识别…' : finishTitle}
        aria-label={finalizing ? '正在识别' : '完成录音'}
      >
        {finalizing ? (
          <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4z" fill="currentColor" />
          </svg>
        ) : (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-4 h-4"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        )}
      </button>
    </div>
  );
};

export default VoiceRecordingBar;
