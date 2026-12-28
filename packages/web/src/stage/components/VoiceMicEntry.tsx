/**
 * stage/components/VoiceMicEntry.tsx —— **麦克风的唯一入口**（CEO 页）。
 *
 * ## 为什么有这个组件（2026-12-25 用户实测反馈）
 *
 * 用户截图批注：「与下面的话筒按钮不是一条线，是不是分叉了？两个按钮的设计，不太好」。
 *
 * 修复前 CEO 页有**两个**跟麦克风有关的按钮，且**不在同一行**：
 *   - 输入框动作条里的 🎙 = **听写**（语音写进输入框草稿，发送权在用户，不朗读回复）；
 *   - 输入框上方独立一行的「语音对话」 = **语音回合**（说完自动发送 + 朗读 CEO 回复）。
 *
 * ⇒ 现在收敛成 **一个 🎙 + 紧邻的模式开关**（听写 / 对话，默认「对话」），
 *   并且**放进输入框动作条那一行**（宿主通过 `ChatInputActions.micSlot` 注入）。
 *
 * ## 三种状态各由谁渲染（避免两处各画一份）
 *
 * | 状态 | 谁渲染 | 说明 |
 * |---|---|---|
 * | 聆听中（`phase === 'listening'` / `stt.isListening`） | **录音条**（`ChatInput` 的 `voiceRecording`） | 两种模式共用；✓/✕ 的语义由宿主按模式接线 |
 * | `thinking` / `speaking` | `<VoiceTurnButton>` | 与模式无关：播报中必须能打断 |
 * | idle | 本组件的 🎙 | 对话 ⇒ 进语音回合；听写 ⇒ 原来的听写行为 |
 *
 * ⭐ 模式开关在「聆听中 / 识别收尾中 / 语音回合进行中」时禁用 ——
 *   避免「说到一半换模式」这种没有定义的状态。
 */

import React from 'react';
import { VoiceMicButton, type ChatInputActionsStt } from '../../components/common/ChatInputActions';
import { VoiceTurnButton } from './VoiceTurnButton';
import type { VoiceTurnPhase } from '../../hooks/useVoiceTurn';
// ⭐ plan 197 §27 —— 两段式回合结束确认（停顿阈值 + 续说确认窗口）的唯一真相源。
export {
  VOICE_DIALOG_SILENCE_MS,
  VOICE_DIALOG_CONFIRM_MS,
} from '../../services/voice/turn-end-detector';

/** 麦克风的两种模式。 */
export type VoiceMicMode = 'dialog' | 'dictation';

/** 组件属性。 */
export interface VoiceMicEntryProps {
  /** 当前模式（默认由宿主给 `dialog`）。 */
  readonly mode: VoiceMicMode;
  /** 切换模式（忙碌时开关本身是禁用的）。 */
  readonly onModeChange: (mode: VoiceMicMode) => void;
  /** 听写状态源（`useSTT()` 的返回值）。 */
  readonly stt: ChatInputActionsStt;
  /** 语音回合阶段。 */
  readonly phase: VoiceTurnPhase;
  /** 开始说话（对话模式）。 */
  readonly onStart: () => void;
  /** 说完了：停止聆听并自动发送。 */
  readonly onFinish: () => void;
  /** 取消本次聆听（不发送）。 */
  readonly onCancel: () => void;
  /** 打断播报 / 取消等待。 */
  readonly onInterrupt: () => void;
  /** CEO 回合进行中（不允许开新回合）。 */
  readonly disabled?: boolean;
  /** ⭐ 端侧 MiniCPM-o 4.5 全双工会话是否正在进行。 */
  readonly omniActive?: boolean;
  /** 全双工就绪（决定麦克风提示文案）。 */
  readonly omniAvailable?: boolean;
  /** 结束全双工会话。 */
  readonly onOmniStop?: () => void;
}

const SEGMENT_BASE =
  'px-1.5 py-0.5 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * 麦克风入口（模式开关 + 一个 🎙）。
 *
 * @param props 属性。
 * @returns 元素。
 */
export function VoiceMicEntry({
  mode,
  onModeChange,
  stt,
  phase,
  onStart,
  onFinish,
  onCancel,
  onInterrupt,
  disabled = false,
  omniActive = false,
  omniAvailable = false,
  onOmniStop,
}: VoiceMicEntryProps): React.ReactElement {
  // 忙碌时不能换模式：聆听中 / 识别收尾中 / 语音回合还没回到 idle / 全双工进行中。
  const busy = omniActive || stt.isListening || stt.isProcessing || phase !== 'idle';

  let mic: React.ReactElement | null;
  if (omniActive) {
    mic = (
      <button
        type="button"
        onClick={onOmniStop}
        data-testid="voice-omni-stop"
        className="px-2 py-1 rounded-full bg-claude-accent text-white text-[11px] hover:opacity-90"
        title="结束端侧全双工语音对话"
      >
        全双工 · 结束
      </button>
    );
  } else if (phase === 'thinking' || phase === 'speaking') {
    // ⭐ 与模式无关：等待期要能「取消等待」，播报期要能「打断 / 打断并说话」。
    mic = (
      <VoiceTurnButton
        phase={phase}
        onStart={onStart}
        onFinish={onFinish}
        onCancel={onCancel}
        onInterrupt={onInterrupt}
        // 这一支只可能是 thinking / speaking（listening 已被上一支接走）⇒ 此刻若在聆听，
        // 那一定是**听写**（两个入口共用一个麦克风）。
        isDictating={stt.isListening}
        disabled={disabled}
      />
    );
  } else if (phase === 'listening') {
    // 录音条接管（见文件头表格）—— 这里什么都不画，避免两处各画一份聆听 UI。
    mic = null;
  } else if (mode === 'dialog') {
    mic = (
      <VoiceMicButton
        onClick={onStart}
        active={false}
        busy={stt.isProcessing}
        disabled={disabled || stt.isListening}
        title={
          omniAvailable
            ? '端侧 MiniCPM-o 4.5 全双工语音：直接说话、开口即可打断'
            : '语音对话：说完自动发送，并朗读 CEO 的回复'
        }
        ariaLabel="语音对话"
      />
    );
  } else {
    mic = <VoiceMicButton stt={stt} />;
  }

  return (
    <div className="flex items-center gap-1" data-testid="voice-mic-entry">
      <div
        role="group"
        aria-label="语音模式"
        className="flex items-center rounded-full border border-claude-border/60 p-0.5 text-[11px]"
      >
        <button
          type="button"
          data-testid="voice-mode-dictation"
          aria-pressed={mode === 'dictation'}
          disabled={busy}
          onClick={() => onModeChange('dictation')}
          className={`${SEGMENT_BASE} ${
            mode === 'dictation'
              ? 'bg-claude-accent text-white'
              : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
          }`}
          title="听写：语音写进输入框，你自己按发送"
        >
          听写
        </button>
        <button
          type="button"
          data-testid="voice-mode-dialog"
          aria-pressed={mode === 'dialog'}
          disabled={busy}
          onClick={() => onModeChange('dialog')}
          className={`${SEGMENT_BASE} ${
            mode === 'dialog'
              ? 'bg-claude-accent text-white'
              : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
          }`}
          title="对话：说完自动发送，并朗读 CEO 的回复"
        >
          对话
        </button>
      </div>
      {mic}
    </div>
  );
}

export default VoiceMicEntry;
