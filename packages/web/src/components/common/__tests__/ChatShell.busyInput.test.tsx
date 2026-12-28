// @vitest-environment jsdom
/**
 * ChatShell.busyInput.test.tsx — v1.0.27-pi bug 022 regression.
 *
 * The previous ChatInput disabled the textarea while a turn was in flight
 * (line 335: `disabled={isProcessing || disabled}`) and treated the
 * right-hand button as a permanent STOP. That defeated the SDK's
 * `streamingBehavior: 'followUp'` queue — the user had to wait for the
 * current turn to finish before they could start drafting their next
 * thought, even though the host (useCeoChat / chatWithCharacter) was
 * already wired to detect the busy state and queue.
 *
 * The new contract:
 *   - The textarea is **always** editable (external `disabled` still
 *     wins, but `isProcessing` no longer locks it).
 *   - The right-hand button morphs:
 *       isProcessing + !hasContent → STOP  (red)
 *       isProcessing + hasContent  → SEND (accent, queues followUp)
 *       !isProcessing + hasContent → SEND (accent, normal)
 *       !isProcessing + !hasContent → disabled
 *   - Enter on a non-empty textarea always calls onSubmit, even when
 *     isProcessing. The host decides whether to call the gateway with
 *     `streamingBehavior: 'followUp'`.
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ChatInput } from '../ChatShell';

describe('ChatInput — v1.0.27-pi bug 022 keep-editable-while-processing', () => {
  let onSubmit: ReturnType<typeof vi.fn>;
  let onStop: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    onSubmit = vi.fn();
    onStop = vi.fn();
  });

  // Each test renders a fresh ChatInput. `cleanup()` ensures the
  // previous render's DOM is gone before the next test queries it;
  // without this, getByRole('button', { name: '发送' }) can return
  // stale buttons from an earlier render.
  afterEach(() => {
    cleanup();
  });

  it('keeps the textarea editable when isProcessing is true', () => {
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
  });

  it('shows the stop icon when isProcessing and the input is empty', () => {
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    const btn = screen.getByRole('button', { name: '停止' });
    expect(btn).not.toBeNull();
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the send icon when isProcessing and the input has text', () => {
    render(
      <ChatInput
        value="正在排队"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    // When hasContent, the button morphs from STOP → SEND even while
    // the previous turn is still in flight. The host (useCeoChat.send)
    // detects the busy session and retries with `streamingBehavior:
    // 'followUp'`, so the SDK queues the new message instead of 500'ing.
    const btn = screen.getByRole('button', { name: '发送' });
    expect(btn).not.toBeNull();
  });

  it('clicking the morphed send button while isProcessing still calls onSubmit (host decides queueing)', () => {
    render(
      <ChatInput
        value="再追加一句"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onStop).not.toHaveBeenCalled();
  });

  it('Enter on a non-empty textarea while isProcessing calls onSubmit (no longer blocked)', () => {
    render(
      <ChatInput
        value="再问一句"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Shift+Enter inserts a newline (no submit)', () => {
    const onChange = vi.fn();
    render(
      <ChatInput
        value=""
        onChange={onChange}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), {
      key: 'Enter',
      shiftKey: true,
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter on an empty textarea while isProcessing does NOT submit (nothing to queue)', () => {
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('clicking the stop button while isProcessing and input is empty fires onStop', () => {
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('disables the send button when !isProcessing and the input is empty', () => {
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing={false}
      />,
    );
    const btn = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('keeps the send button enabled when !isProcessing and the input has text', () => {
    render(
      <ChatInput
        value="hello"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={onStop}
        isProcessing={false}
      />,
    );
    const btn = screen.getByRole('button', { name: '发送' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });
});
