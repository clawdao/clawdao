// @vitest-environment jsdom
/**
 * components/common/__tests__/VoiceRecordingBar.test.tsx — v1.0.37 / plan 153
 *
 * 守的是**录音条的形态与交互**（用户给的参考图：✕ / 🎙 / 波形 / 计时 / ✓）。
 *
 * 契约：
 *   R1 计时按 `m:ss` 显示；
 *   R2 「✕ 取消」触发 `onCancel`；
 *   R3 「✓ 完成」触发 `onFinish`；
 *   R4 正在做**整段重转写**时 ⇒ ✓ 变转圈且不可点（防止重复触发）；
 *   R5 电平越大 ⇒ 波形越高。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

import { VoiceRecordingBar } from '../VoiceRecordingBar';

function renderBar(props: Partial<React.ComponentProps<typeof VoiceRecordingBar>> = {}) {
  const onCancel = vi.fn();
  const onFinish = vi.fn();
  const utils = render(
    <VoiceRecordingBar
      level={0.5}
      elapsedSec={15}
      onCancel={onCancel}
      onFinish={onFinish}
      {...props}
    />,
  );
  return { ...utils, onCancel, onFinish };
}

describe('VoiceRecordingBar —— 录音条', () => {
  it('R1 ⭐ 计时显示为 m:ss', () => {
    renderBar({ elapsedSec: 15 });
    expect(screen.getByTestId('voice-recording-elapsed').textContent).toBe('0:15');
  });

  it('R1b ⭐ 超过一分钟也正确', () => {
    renderBar({ elapsedSec: 75 });
    expect(screen.getByTestId('voice-recording-elapsed').textContent).toBe('1:15');
  });

  it('R2 ⭐ 点「✕」触发取消', () => {
    const { onCancel } = renderBar();
    fireEvent.click(screen.getByLabelText('取消录音'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('R3 ⭐ 点「✓」触发完成', () => {
    const { onFinish } = renderBar();
    fireEvent.click(screen.getByLabelText('完成录音'));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('R4 ⭐ 正在做最终识别 ⇒ ✓ 不可点（避免重复触发）', () => {
    const { onFinish } = renderBar({ finalizing: true });
    const btn = screen.getByLabelText('正在识别');
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onFinish).not.toHaveBeenCalled();
  });

  it('R5 ⭐ 电平越大 ⇒ 波形越高', () => {
    const { container: low } = renderBar({ level: 0.05 });
    const lowMax = Math.max(
      ...Array.from(low.querySelectorAll('span[style*="height"]')).map((el) =>
        parseFloat((el as HTMLElement).style.height),
      ),
    );
    const { container: high } = renderBar({ level: 1 });
    const highMax = Math.max(
      ...Array.from(high.querySelectorAll('span[style*="height"]')).map((el) =>
        parseFloat((el as HTMLElement).style.height),
      ),
    );
    expect(highMax).toBeGreaterThan(lowMax);
  });
});
