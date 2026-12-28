/**
 * stage/components/VoiceTurnButton.tsx —— 语音回合的**唯一入口**。
 *
 * ## 为什么是独立组件
 *
 * `ceo-chat.tsx` 已经 1432 行（远超 800 行硬阈值）⇒ 语音回合的 UI 全部放在这里，
 * 宿主只接几行线。
 *
 * ## 四个阶段各能做什么
 *
 * | phase      | 用户看到         | 可点            |
 * |------------|------------------|-----------------|
 * | idle       | 「语音对话」     | 开始说话        |
 * | listening  | 「正在聆听…」    | 完成并发送 / 取消 |
 * | thinking   | 「CEO 正在处理…」| 取消等待（入口必须可恢复） |
 * | speaking   | 「正在播报…」    | 打断 / 打断并说话（一步 barge-in） |
 *
 * ⭐ `speaking` 阶段的「打断」是显式的：`useSTT` 听到 `avatar:speak` 会立刻停止
 * 聆听（防回声）⇒ 播报期间麦克风是关的，自动打断在当前架构下做不到。
 *
 * ## ⭐ 播报失败要看得见
 *
 * `speechError` 来自 `useVoiceTurn`：播报失败原本是**完全静默**的（只有
 * `console.warn`）—— 用户说了话、CEO 也回了话，却听不到声音也不知道为什么。
 * 这里把它显示出来（回复正文仍在会话里，用户至少知道该去看文字）。
 */

import React from 'react';
import type { VoiceTurnPhase } from '../../hooks/useVoiceTurn';

/** 组件属性。 */
export interface VoiceTurnButtonProps {
  /** 当前阶段。 */
  readonly phase: VoiceTurnPhase;
  /** 开始说话（正在播报时会先打断播报）。 */
  readonly onStart: () => void;
  /** 说完了：停止聆听并自动发送。 */
  readonly onFinish: () => void;
  /** 取消本次聆听（不发送）。 */
  readonly onCancel: () => void;
  /** 打断播报。 */
  readonly onInterrupt: () => void;
  /** 输入框正在听写（两个入口共用一个麦克风 ⇒ 互斥）。 */
  readonly isDictating?: boolean;
  /** CEO 回合进行中（不允许开新回合）。 */
  readonly disabled?: boolean;
}

/**
 * 播报失败提示行（**唯一一份**）。
 *
 * ⭐ 为什么从按钮里拆出来：语音入口收敛成「一个 🎙 + 模式开关」后，按钮搬进了
 * 输入框动作条 —— 那条行是 `shrink-0` 的，塞一句长错误会把整行撑爆。
 * ⇒ 错误行由宿主渲染在输入框上方（与「正在聆听」提示同一条视觉带），
 * 按钮自身不再渲染（避免两处各画一份）。
 */
export interface VoiceTurnErrorProps {
  /** 失败原因文案（`null` / 空 ⇒ 不渲染）。 */
  readonly message: string | null | undefined;
}

export function VoiceTurnError({ message }: VoiceTurnErrorProps): React.ReactElement | null {
  if (!message) return null;
  return (
    <span className="text-xs text-red-500" data-testid="voice-turn-error" role="status">
      {message}
    </span>
  );
}

/**
 * 语音回合按钮。
 *
 * @param props 属性。
 * @returns 元素。
 */
export function VoiceTurnButton({
  phase,
  onStart,
  onFinish,
  onCancel,
  onInterrupt,
  isDictating = false,
  disabled = false,
}: VoiceTurnButtonProps): React.ReactElement {
  let content: React.ReactElement;

  if (phase === 'listening') {
    content = (
      <div className="flex items-center gap-1.5 text-xs" data-testid="voice-turn-listening">
        <span className="text-claude-textSecondary">正在聆听…</span>
        <button
          type="button"
          onClick={onFinish}
          className="px-2 py-1 rounded bg-claude-accent text-white hover:opacity-90"
          title="停止聆听并把识别结果发给 CEO"
        >
          完成并发送
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          title="丢弃本次识别结果"
        >
          取消
        </button>
      </div>
    );
  } else if (phase === 'thinking') {
    content = (
      <div className="flex items-center gap-1.5 text-xs" data-testid="voice-turn-thinking">
        <span className="text-claude-textSecondary">CEO 正在处理…</span>
        {/* ⭐ 入口必须可恢复：修复前 thinking 阶段**不渲染任何按钮**，一旦回复里没有
            正文增量（纯工具 / 报错 / 空回复）phase 就永远卡在这里，用户只能去打字。 */}
        <button
          type="button"
          onClick={onInterrupt}
          className="px-2 py-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          title="放弃等待这次回复，回到可点状态"
        >
          取消等待
        </button>
      </div>
    );
  } else if (phase === 'speaking') {
    content = (
      <div className="flex items-center gap-1.5 text-xs" data-testid="voice-turn-speaking">
        <span className="text-claude-textSecondary">正在播报…</span>
        <button
          type="button"
          onClick={onInterrupt}
          className="px-2 py-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
          title="停止播报"
        >
          打断
        </button>
        {/* ⭐ 一步 barge-in：播报期间麦克风是关的（防回声），所以「打断」只停不录；
            想立刻接话要点这个 —— `start()` 本身就会先打断再聆听。 */}
        <button
          type="button"
          onClick={onStart}
          data-testid="voice-turn-barge-in"
          className="px-2 py-1 rounded bg-claude-accent text-white hover:opacity-90"
          title="打断播报并立刻开始说话"
        >
          打断并说话
        </button>
      </div>
    );
  } else {
    content = (
      <button
        type="button"
        onClick={onStart}
        disabled={disabled || isDictating}
        data-testid="voice-turn-start"
        className="text-xs px-2.5 py-1.5 rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
        title={
          isDictating
            ? '输入框正在听写，先完成或取消听写'
            : '语音对话：说完自动发送，并朗读 CEO 的回复'
        }
      >
        语音对话
      </button>
    );
  }

  return (
    <div className="flex flex-col items-start gap-1" data-testid="voice-turn-root">
      {content}
    </div>
  );
}

export default VoiceTurnButton;
