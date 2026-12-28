// @vitest-environment jsdom
/**
 * ChatInputActions.sttStatus.test.tsx — v1.0.29-pi regression.
 *
 * User reported (2026-09-01): "话筒没有响应了"
 * Follow-up (same day): "你得弹窗啊，不能放在这个位置" — the user
 *   explicitly rejected the inline red-line under the mic button
 *   that v1.0.29-pi first shipped. STT errors must surface as a
 *   proper dialog/toast instead.
 *
 * Root cause chain (same as before):
 *   1. `useSTT` defaults to provider `web-speech-api`. Tauri 2's
 *      WebKit webview on macOS doesn't back that API, so
 *      `recognition.start()` either silently no-ops or fires
 *      `onerror('not-allowed' | 'service-not-allowed')`.
 *   2. The previous `useSTT.startWebSpeech` did `throw new Error`
 *      on unsupported — replaced with an early-return that just
 *      sets the error state (cleaner React commit).
 *   3. `ChatInputActions` previously read only `isListening` /
 *      `isProcessing` from the mic props. It now reads `error` and
 *      fires an AntD `message.error` toast on every
 *      `null → string` transition (idempotent across re-renders).
 *
 * This test pins the **toast** contract: the user-visible feedback
 * for a failed mic click is now a top-of-window dialog, not inline
 * text under the input row.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { ChatInputActions, type ChatInputActionsStt } from '../ChatInputActions';

// Mock antd's `message` so we can capture toast calls without
// rendering real DOM. The same shape (`message.useMessage()` +
// `messageApi.error(...)`) is used by the production code, so
// spying on `useMessage` returns a controlled fake api.
const messageError = vi.fn();
vi.mock('antd', () => ({
  message: {
    useMessage: () => [
      {
        error: messageError,
        success: vi.fn(),
        warning: vi.fn(),
        info: vi.fn(),
        loading: vi.fn(),
        open: vi.fn(),
      },
      <div data-testid="antd-message-context" />,
    ],
  },
}));

const baseStt: ChatInputActionsStt = {
  isListening: false,
  isProcessing: false,
  startListening: () => {},
  stopListening: () => {},
};

const renderActions = (stt: ChatInputActionsStt) =>
  render(<ChatInputActions onPickFiles={() => {}} stt={stt} />);

describe('ChatInputActions — v1.0.29-pi mic error toast', () => {
  afterEach(() => {
    cleanup();
    messageError.mockClear();
  });

  it('does not render an inline status line under the toolbar (rejected by user)', () => {
    // The first-pass fix put the error text inline under the mic
    // button. The user pushed back ("弹窗啊，不能放在这个位置"),
    // so this contract is now negative: no `data-testid` for an
    // inline status line should exist at all.
    renderActions({
      ...baseStt,
      error: '当前环境不支持 Web Speech API',
    });
    expect(
      document.querySelector('[data-testid="chat-input-actions-stt-status"]'),
    ).toBeNull();
  });

  it('fires message.error toast when stt.error transitions from null to a value', () => {
    const { rerender } = renderActions(baseStt);
    expect(messageError).not.toHaveBeenCalled();

    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: '浏览器不支持 Web Speech API 语音识别。请切换到本地模型。' }} />);
    expect(messageError).toHaveBeenCalledTimes(1);
    const [arg] = messageError.mock.calls[0]!;
    expect(arg).toMatchObject({
      content: '浏览器不支持 Web Speech API 语音识别。请切换到本地模型。',
    });
    // 5s gives the user enough time to read the remediation
    // instruction (e.g. "切换到本地 FunASR 模型").
    expect(arg.duration).toBe(5);
  });

  it('does not re-fire the toast on re-render with the same error value', () => {
    const err = '麦克风权限被拒绝';
    const { rerender } = renderActions({ ...baseStt, error: err });
    expect(messageError).toHaveBeenCalledTimes(1);

    // Parent re-renders for unrelated reasons (e.g. another message
    // arrived in the chat) — error field is the same string, no
    // duplicate toast should pop up.
    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: err }} />);
    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: err }} />);
    expect(messageError).toHaveBeenCalledTimes(1);
  });

  it('re-fires the toast when a different error appears after the first one clears', () => {
    const { rerender } = renderActions({
      ...baseStt,
      error: '浏览器不支持 Web Speech API 语音识别',
    });
    expect(messageError).toHaveBeenCalledTimes(1);

    // useSTT clears the error (e.g. user fixed the issue).
    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: null }} />);

    // A new error of a different value comes in.
    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: '麦克风权限被拒绝' }} />);
    expect(messageError).toHaveBeenCalledTimes(2);
    const [arg2] = messageError.mock.calls[1]!;
    expect(arg2).toMatchObject({ content: '麦克风权限被拒绝' });
  });

  it('re-fires the toast for the same error string after the user clears the error in between', () => {
    // The lastShownErrorRef gate resets when error goes back to
    // null, so the *next* occurrence of the same string should
    // pop a fresh toast (e.g. user toggled mic permission off and
    // back on again — same error class, but a new attempt).
    const err = '浏览器不支持 Web Speech API 语音识别';
    const { rerender } = renderActions({ ...baseStt, error: err });
    expect(messageError).toHaveBeenCalledTimes(1);

    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: null }} />);
    rerender(<ChatInputActions onPickFiles={() => {}} stt={{ ...baseStt, error: err }} />);
    expect(messageError).toHaveBeenCalledTimes(2);
  });

  it('clicking the mic button while idle invokes startListening', () => {
    const startListening = vi.fn();
    const stopListening = vi.fn();
    renderActions({ ...baseStt, startListening, stopListening });
    fireEvent.click(screenGetMicButton('开启语音'));
    expect(startListening).toHaveBeenCalledTimes(1);
    expect(stopListening).not.toHaveBeenCalled();
  });

  it('clicking the mic button while listening invokes stopListening', () => {
    const startListening = vi.fn();
    const stopListening = vi.fn();
    renderActions({ ...baseStt, isListening: true, startListening, stopListening });
    fireEvent.click(screenGetMicButton('关闭语音'));
    expect(stopListening).toHaveBeenCalledTimes(1);
    expect(startListening).not.toHaveBeenCalled();
  });
});

// `screen.getByRole('button', { name })` reads from the live DOM,
// so we have to import it lazily to keep the helper at the bottom
// of the file and not have it shadowed by the `screen` import above.
import { screen as _screen } from '@testing-library/react';
function screenGetMicButton(name: string) {
  return _screen.getByRole('button', { name });
}
