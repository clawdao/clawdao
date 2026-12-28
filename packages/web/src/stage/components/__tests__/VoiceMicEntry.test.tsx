/**
 * VoiceMicEntry.test.tsx —— **麦克风唯一入口**的量具（2026-12-25 用户实测后收敛）。
 *
 * ## 为什么有这个测试
 *
 * 用户截图批注：「与下面的话筒按钮不是一条线，是不是分叉了？两个按钮的设计，不太好」。
 * 收敛后 CEO 页只剩 **一个 🎙 + 模式开关**。这条链路此前**没有任何测试** ——
 * 而它现在决定「点麦克风会发生什么」：
 *
 * | 守卫 | 行为 | 断了会怎样 |
 * |---|---|---|
 * | M1 | 模式开关两个档位都在，且 aria-pressed 与 mode 一致 | 用户看不到自己处于哪个模式 |
 * | M2 | 对话模式 idle ⇒ 点 🎙 进语音回合（`onStart`） | 主路径没了：说不了话 |
 * | M3 | 听写模式 idle ⇒ 点 🎙 走听写（`stt.startListening` / `stopListening`） | 听写能力被收敛改坏 |
 * | M4 | 点档位触发 `onModeChange` | 开关点了没反应 |
 * | M5 | 聆听中**不画**麦克风也不画阶段控件（录音条接管） | 两处各画一份聆听 UI |
 * | M6 | thinking / speaking ⇒ 渲染阶段控件，**与模式无关** | 播报中点不到「打断」，或等待期入口卡死 |
 * | M7 | 忙碌时模式开关禁用 | 「说到一半换模式」这种没有定义的状态 |
 * | M8 | CEO 回合进行中 ⇒ 对话麦克风禁用 | 回合进行中又开一个语音回合 |
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { VoiceMicEntry, type VoiceMicMode } from '../VoiceMicEntry';
import type { ChatInputActionsStt } from '../../../components/common/ChatInputActions';
import type { VoiceTurnPhase } from '../../../hooks/useVoiceTurn';

function makeStt(overrides: Partial<ChatInputActionsStt> = {}): ChatInputActionsStt {
  return {
    isListening: false,
    isProcessing: false,
    startListening: vi.fn(),
    stopListening: vi.fn(),
    ...overrides,
  };
}

function renderEntry(
  overrides: Partial<React.ComponentProps<typeof VoiceMicEntry>> = {},
): { stt: ChatInputActionsStt; onStart: ReturnType<typeof vi.fn>; onModeChange: ReturnType<typeof vi.fn> } {
  const stt = overrides.stt ?? makeStt();
  const onStart = vi.fn();
  const onModeChange = vi.fn();
  render(
    <VoiceMicEntry
      mode={'dialog' as VoiceMicMode}
      onModeChange={onModeChange}
      stt={stt}
      phase={'idle' as VoiceTurnPhase}
      onStart={onStart}
      onFinish={vi.fn()}
      onCancel={vi.fn()}
      onInterrupt={vi.fn()}
      {...overrides}
    />,
  );
  return { stt, onStart, onModeChange };
}

describe('VoiceMicEntry —— 模式开关', () => {
  it('M1 ⭐ 两个档位都在，aria-pressed 与 mode 一致', () => {
    renderEntry({ mode: 'dialog' });

    expect(screen.getByTestId('voice-mode-dictation')).toHaveTextContent('听写');
    expect(screen.getByTestId('voice-mode-dialog')).toHaveTextContent('对话');
    expect(screen.getByTestId('voice-mode-dialog').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('voice-mode-dictation').getAttribute('aria-pressed')).toBe('false');
  });

  it('M4 ⭐ 点档位触发 onModeChange', () => {
    const { onModeChange } = renderEntry({ mode: 'dialog' });

    fireEvent.click(screen.getByTestId('voice-mode-dictation'));
    expect(onModeChange).toHaveBeenCalledWith('dictation');

    fireEvent.click(screen.getByTestId('voice-mode-dialog'));
    expect(onModeChange).toHaveBeenCalledWith('dialog');
  });

  it('M7 ⭐ 忙碌时（聆听中 / 收尾中 / 回合进行中）模式开关禁用', () => {
    const cases: Array<Partial<React.ComponentProps<typeof VoiceMicEntry>>> = [
      { stt: makeStt({ isListening: true }) },
      { stt: makeStt({ isProcessing: true }) },
      { phase: 'thinking' },
      { phase: 'speaking' },
      { phase: 'listening' },
    ];
    for (const overrides of cases) {
      const { unmount } = render(
        <VoiceMicEntry
          mode="dialog"
          onModeChange={vi.fn()}
          stt={overrides.stt ?? makeStt()}
          phase={overrides.phase ?? 'idle'}
          onStart={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
          onInterrupt={vi.fn()}
        />,
      );
      expect((screen.getByTestId('voice-mode-dialog') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByTestId('voice-mode-dictation') as HTMLButtonElement).disabled).toBe(true);
      unmount();
    }
  });
});

describe('VoiceMicEntry —— 麦克风行为', () => {
  it('M2 ⭐ 对话模式 idle ⇒ 点 🎙 进语音回合（onStart），不是听写', () => {
    const { stt, onStart } = renderEntry({ mode: 'dialog' });

    const mic = screen.getByLabelText('语音对话');
    fireEvent.click(mic);

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(stt.startListening).not.toHaveBeenCalled();
  });

  it('M3 ⭐ 听写模式 idle ⇒ 点 🎙 走听写（start / stop），不碰语音回合', () => {
    const { stt, onStart } = renderEntry({ mode: 'dictation' });

    fireEvent.click(screen.getByLabelText('开启语音'));
    expect(stt.startListening).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();

    // 聆听中再点一次 ⇒ 停止听写。
    const stt2 = makeStt({ isListening: true });
    const { unmount } = render(
      <VoiceMicEntry
        mode="dictation"
        onModeChange={vi.fn()}
        stt={stt2}
        phase="idle"
        onStart={vi.fn()}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
        onInterrupt={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText('关闭语音'));
    expect(stt2.stopListening).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('M5 ⭐ 聆听中 ⇒ 不画麦克风也不画阶段控件（录音条接管）', () => {
    renderEntry({ phase: 'listening', stt: makeStt({ isListening: true }) });

    expect(screen.queryByLabelText('语音对话')).toBeNull();
    expect(screen.queryByTestId('voice-turn-listening')).toBeNull();
    // 模式开关仍在（禁用），用户看得到自己在哪个模式。
    expect(screen.getByTestId('voice-mic-entry')).toBeTruthy();
  });

  it('M6 ⭐ thinking / speaking ⇒ 渲染阶段控件，且**与模式无关**', () => {
    for (const mode of ['dialog', 'dictation'] as VoiceMicMode[]) {
      const { unmount } = render(
        <VoiceMicEntry
          mode={mode}
          onModeChange={vi.fn()}
          stt={makeStt()}
          phase="thinking"
          onStart={vi.fn()}
          onFinish={vi.fn()}
          onCancel={vi.fn()}
          onInterrupt={vi.fn()}
        />,
      );
      expect(screen.getByTestId('voice-turn-thinking')).toHaveTextContent('取消等待');
      unmount();
    }

    const { unmount } = render(
      <VoiceMicEntry
        mode="dictation"
        onModeChange={vi.fn()}
        stt={makeStt()}
        phase="speaking"
        onStart={vi.fn()}
        onFinish={vi.fn()}
        onCancel={vi.fn()}
        onInterrupt={vi.fn()}
      />,
    );
    expect(screen.getByTestId('voice-turn-barge-in')).toHaveTextContent('打断并说话');
    unmount();
  });

  it('M8 ⭐ CEO 回合进行中（disabled）⇒ 对话麦克风禁用', () => {
    const { onStart } = renderEntry({ mode: 'dialog', disabled: true });

    const mic = screen.getByLabelText('语音对话') as HTMLButtonElement;
    expect(mic.disabled).toBe(true);
    fireEvent.click(mic);
    expect(onStart).not.toHaveBeenCalled();
  });
});
