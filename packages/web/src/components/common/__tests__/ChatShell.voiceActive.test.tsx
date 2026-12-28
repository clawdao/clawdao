// @vitest-environment jsdom
/**
 * components/common/__tests__/ChatShell.voiceActive.test.tsx — v1.0.33-fix
 *
 * 语音输入进行中（`voiceActive`）时，ChatInput 的契约：
 *   - textarea **只读** —— 识别文字是「已有文字 + 识别增量」拼出来的，
 *     允许同时手敲会让增量重复一遍（见 hooks/useVoiceDraft.ts 的说明）。
 *   - Enter **不发送**、发送按钮 **禁用** —— 此刻识别文字还挂在显示值上，
 *     宿主侧的真实值未必已经包含它，发出去会漏字。
 *   - 渲染一条「正在聆听」提示条 —— 输入框里有内容时 placeholder 看不见。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ChatInput } from '../ChatShell';

describe('ChatInput — voiceActive（语音输入进行中）', () => {
  afterEach(() => {
    cleanup();
  });

  it('textarea 只读', () => {
    render(
      <ChatInput
        value="正在识别的文字"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        isProcessing={false}
        voiceActive
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.readOnly).toBe(true);
    expect(textarea.disabled).toBe(false);
  });

  it('Enter 不触发提交', () => {
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="正在识别的文字"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        isProcessing={false}
        voiceActive
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('发送按钮禁用', () => {
    render(
      <ChatInput
        value="正在识别的文字"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        isProcessing={false}
        voiceActive
      />,
    );
    const btn = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('渲染「正在聆听」提示条', () => {
    render(
      <ChatInput
        value="正在识别的文字"
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        isProcessing={false}
        voiceActive
      />,
    );
    expect(screen.getByTestId('chat-input-voice-active')).not.toBeNull();
    expect(screen.getByText(/正在聆听/)).not.toBeNull();
  });

  it('非语音状态：textarea 可编辑、Enter 可发送、无提示条', () => {
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="手敲的文字"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        isProcessing={false}
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.readOnly).toBe(false);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('chat-input-voice-active')).toBeNull();
  });
});
