/**
 * VoiceTurnButton.test.tsx —— 语音回合**唯一入口**的量具
 *
 * ⭐⭐⭐ 为什么这个文件存在：这个组件此前**零测试** ⇒ 「四阶段各能点什么」
 * 与「播报失败看得见」都只是代码里的注释，没有任何东西钉住它们。
 * 组件是纯展示（不碰 store / 不起会话）⇒ 这里能把**用户真实走的那条链路**钉死。
 *
 * ── 这个文件守什么 ────────────────────────────────────────────────────
 *   B1 idle      ⇒ 显示「语音对话」，点它触发 onStart。
 *   B2 listening ⇒ 「完成并发送」/「取消」分别触发 onFinish / onCancel。
 *   B3 thinking  ⇒ 显示「CEO 正在处理…」+「取消等待」（⭐ 入口必须可恢复）。
 *   B4 speaking  ⇒ 「打断」触发 onInterrupt。
 *   B5 听写中（isDictating）⇒ 入口按钮禁用（两个入口共用一个麦克风）。
 *   B6 ⭐ 播报失败 ⇒ 错误行可见（带原因），且带 role=status（读屏可感知）。
 *   B7 ⭐ 没有失败 ⇒ **不渲染**错误行（不留一个空的红色占位）。
 *   B8 ⭐ 失败提示与阶段无关 —— idle 阶段也要显示（失败发生在上一回合）。
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { VoiceTurnButton, VoiceTurnError } from '../VoiceTurnButton';
import type { VoiceTurnPhase } from '../../../hooks/useVoiceTurn';

function renderButton(overrides: Partial<React.ComponentProps<typeof VoiceTurnButton>> = {}) {
  const handlers = {
    onStart: vi.fn(),
    onFinish: vi.fn(),
    onCancel: vi.fn(),
    onInterrupt: vi.fn(),
  };
  const view = render(
    <VoiceTurnButton phase="idle" {...handlers} {...overrides} />,
  );
  return { ...view, ...handlers };
}

describe('VoiceTurnButton —— 四阶段', () => {
  it('B1 ⭐ idle ⇒ 显示「语音对话」，点击触发 onStart', () => {
    const { onStart } = renderButton({ phase: 'idle' });

    const start = screen.getByTestId('voice-turn-start');
    expect(start).toHaveTextContent('语音对话');

    fireEvent.click(start);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('B2 ⭐ listening ⇒ 「完成并发送」/「取消」各触发各的回调', () => {
    const { onFinish, onCancel, onStart } = renderButton({ phase: 'listening' });

    expect(screen.queryByTestId('voice-turn-start')).toBeNull();
    fireEvent.click(screen.getByText('完成并发送'));
    expect(onFinish).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('取消'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('B3 ⭐ thinking ⇒ 显示提示 + 「取消等待」（入口必须可恢复）', () => {
    const { onInterrupt } = renderButton({ phase: 'thinking' });

    expect(screen.getByTestId('voice-turn-thinking')).toHaveTextContent('CEO 正在处理…');
    // ⭐ 修复前 thinking 阶段**不渲染任何按钮** ⇒ 回复里没有正文增量时入口不可恢复
    fireEvent.click(screen.getByText('取消等待'));
    expect(onInterrupt).toHaveBeenCalledTimes(1);
  });

  it('B4 ⭐ speaking ⇒ 「打断」触发 onInterrupt', () => {
    const { onInterrupt } = renderButton({ phase: 'speaking' });

    fireEvent.click(screen.getByText('打断'));
    expect(onInterrupt).toHaveBeenCalledTimes(1);
  });

  it('B4b ⭐ speaking ⇒ 「打断并说话」触发 onStart（一步 barge-in）', () => {
    // ⭐ 真实取证（2026-12-25）：播报期间入口曾整段回到 idle ⇒ 既看不见「正在播报…」
    //   也点不到打断。修复后 speaking 会一直保持到队列播完 ⇒ 这里必须提供
    //   「一步接话」的入口（`start()` 本身就会先打断再聆听）。
    const { onStart, onInterrupt } = renderButton({ phase: 'speaking' });

    const bargeIn = screen.getByTestId('voice-turn-barge-in');
    expect(bargeIn).toHaveTextContent('打断并说话');

    fireEvent.click(bargeIn);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onInterrupt).not.toHaveBeenCalled();
  });

  it('B5 ⭐ 输入框正在听写 ⇒ 入口按钮禁用（两个入口共用一个麦克风）', () => {
    const { onStart } = renderButton({ phase: 'idle', isDictating: true });

    const start = screen.getByTestId('voice-turn-start') as HTMLButtonElement;
    expect(start.disabled).toBe(true);

    fireEvent.click(start);
    expect(onStart).not.toHaveBeenCalled();
  });

  it('B5b ⭐ CEO 回合进行中（disabled）⇒ 入口按钮同样禁用', () => {
    const { onStart } = renderButton({ phase: 'idle', disabled: true });

    const start = screen.getByTestId('voice-turn-start') as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(onStart).not.toHaveBeenCalled();
  });
});

describe('VoiceTurnError —— 播报失败看得见（独立组件，宿主渲染在输入框上方）', () => {
  const message = '语音播报失败：凭据过期。回复内容已显示在会话里。';

  it('B6 ⭐ 有失败原因 ⇒ 错误行可见且带 role=status', () => {
    render(<VoiceTurnError message={message} />);

    const error = screen.getByTestId('voice-turn-error');
    expect(error).toHaveTextContent('凭据过期');
    expect(error).toHaveTextContent('回复内容已显示在会话里');
    expect(error.getAttribute('role')).toBe('status');
  });

  it('B7 ⭐ 没有失败原因（null / 缺省）⇒ **不渲染**错误行', () => {
    const { unmount } = render(<VoiceTurnError message={null} />);
    expect(screen.queryByTestId('voice-turn-error')).toBeNull();
    unmount();

    render(<VoiceTurnError message={undefined} />);
    expect(screen.queryByTestId('voice-turn-error')).toBeNull();
  });

  it('B8 ⭐ 按钮自身**不再**渲染错误行（单一机制：只有 VoiceTurnError 这一份）', () => {
    // ⭐ 2026-12-25 收敛后入口搬进了输入框动作条（shrink-0），长文案会把整行撑爆
    //   ⇒ 错误行由宿主渲染在输入框上方；按钮若还自带一份就会两处各画一份。
    for (const phase of ['idle', 'listening', 'thinking', 'speaking'] as VoiceTurnPhase[]) {
      const { unmount } = renderButton({ phase });
      expect(screen.queryByTestId('voice-turn-error')).toBeNull();
      unmount();
    }
  });
});
