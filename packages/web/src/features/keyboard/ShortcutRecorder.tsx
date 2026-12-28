/**
 * features/keyboard/ShortcutRecorder.tsx —— 改键用的「按键捕获」控件
 * （v1.0.37 / plan 157）
 *
 * ## 交互
 *
 * 1. 点一下 ⇒ 进入「录制」态（按钮获得焦点）；
 * 2. 下一个 `keydown` 被捕获 ⇒ 归一化成规范格式 ⇒ 回调 `onChange`；
 * 3. 按 `Esc` ⇒ 取消录制（不改动原值）。
 *
 * ⭐ 录制时 `preventDefault` 掉所有键 ⇒ 不会顺手触发别的快捷键
 *   （比如按 ⌘N 时新建了一个会话）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { comboFromEvent, formatCombo, isSupportedCombo } from './combo';

interface ShortcutRecorderProps {
  /** 当前绑定（规范格式的组合键字符串） */
  value: string;
  /** 改键回调（收到规范格式的组合键） */
  onChange: (combo: string) => void;
  /** 禁用 */
  disabled?: boolean;
  /** 无障碍标签 */
  ariaLabel?: string;
}

export const ShortcutRecorder: React.FC<ShortcutRecorderProps> = ({
  value,
  onChange,
  disabled = false,
  ariaLabel = '快捷键',
}) => {
  const [recording, setRecording] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (recording) buttonRef.current?.focus();
  }, [recording]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (!recording) return;
      event.preventDefault();
      event.stopPropagation();

      if (event.key === 'Escape') {
        setRecording(false);
        return;
      }

      const combo = comboFromEvent(event.nativeEvent);
      if (!combo || !isSupportedCombo(combo)) return;

      setRecording(false);
      onChange(combo);
    },
    [recording, onChange],
  );

  const display = recording ? '按下组合键…' : formatCombo(value) || '未设置';

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid="shortcut-recorder"
      data-recording={recording ? 'true' : 'false'}
      onClick={() => setRecording((current) => !current)}
      onKeyDown={handleKeyDown}
      onBlur={() => setRecording(false)}
      className={`min-w-[104px] px-3 py-1.5 rounded-lg border text-sm font-medium transition-colors ${
        disabled
          ? 'border-claude-border text-claude-textTertiary cursor-default'
          : recording
            ? 'border-claude-accent text-claude-accent bg-claude-accent/10'
            : 'border-claude-border text-claude-text hover:border-claude-accent/50 hover:bg-claude-surfaceInset'
      }`}
    >
      {display}
    </button>
  );
};

export default ShortcutRecorder;
