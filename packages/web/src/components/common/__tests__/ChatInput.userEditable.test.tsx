// @vitest-environment jsdom
/**
 * ChatInput.userEditable.test.tsx — v1.0.29-pi regression.
 *
 * User reported (2026-09-01):
 *   "文字是语音输入的，居然无法手动删除，请检查处理"
 *
 * The user's flow:
 *   1. Wake word triggers the Stage STT pipeline (useStageVoiceChat),
 *      which writes the recognised text into the chat input via
 *      ceo-chat.tsx's transcript effect.
 *   2. The user looks at the input, sees the STT-injected text, and
 *      tries to delete a character.
 *   3. Nothing happens. From the user's POV, the textarea is dead.
 *
 * We need to verify, contractually, that the ChatInput textarea is
 * always editable when the host component does NOT pass the
 * `disabled` prop — and conversely that when the host DOES pass
 * `disabled`, we still emit the right change events. The previous
 * test file (busyInput.test.tsx) covers the isProcessing case; this
 * file covers the rest of the realistic STT-pipeline state space.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ChatInput } from '../ChatShell';

const noop = () => {};

afterEach(() => cleanup());

describe('ChatInput — v1.0.29-pi always-editable regression', () => {
  it('the textarea is enabled when no `disabled` prop is passed (default state)', () => {
    render(
      <ChatInput
        value="我 重启了模前现在看看怎么样"
        onChange={noop}
        onSubmit={noop}
        isProcessing={false}
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
    expect(textarea.readOnly).toBe(false);
    expect(textarea.value).toBe('我 重启了模前现在看看怎么样');
  });

  it('user keystrokes ARE dispatched as onChange (delete works on STT-injected text)', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <ChatInput
        value="我 重启了模前现在看看怎么样"
        onChange={onChange}
        onSubmit={noop}
        isProcessing={false}
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;

    // Simulate the user pressing Backspace at the end of the string.
    // We pick a known prefix and assert the textarea was editable to
    // the point of receiving a synthetic change event.
    fireEvent.change(textarea, {
      target: { value: '我 重启了模前现在看看怎么' },
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith('我 重启了模前现在看看怎么');

    // The host would then call setInput(...) to the new value; verify
    // the controlled value re-renders correctly.
    rerender(
      <ChatInput
        value="我 重启了模前现在看看怎么"
        onChange={onChange}
        onSubmit={noop}
        isProcessing={false}
      />,
    );
    expect((screen.getByLabelText('message') as HTMLTextAreaElement).value)
      .toBe('我 重启了模前现在看看怎么');
  });

  it('stays enabled while isProcessing is true (bug 022 contract)', () => {
    // Re-asserts the existing busyInput contract, here in the
    // STT-aftermath scenario: the LLM is still producing its reply
    // (`isProcessing` true) but the textarea MUST remain editable
    // so the user can queue a follow-up or edit the STT leftover.
    render(
      <ChatInput
        value="我 重启了模前"
        onChange={noop}
        onSubmit={noop}
        isProcessing
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
  });

  it('respects an external `disabled` prop when one is passed (parent control wins)', () => {
    render(
      <ChatInput
        value="text"
        onChange={noop}
        onSubmit={noop}
        isProcessing={false}
        disabled
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
  });
});
