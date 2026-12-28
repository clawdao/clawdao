// @vitest-environment jsdom
/**
 * ChatShell.imeComposition.test.tsx — v1.0.28 IME (输入法) gate regression.
 *
 * Background:
 *   The handleKey callback in ChatInput treats any `Enter` (without Shift)
 *   as a submit trigger. Chinese / Japanese / Korean IMEs (e.g. 搜狗 / 微软
 *   拼音 / Sogou Pinyin) use Enter as the composition-confirm key: the first
 *   Enter finalises the candidate phrase and inserts it into the textarea;
 *   only a *second* Enter (after compositionend) should count as a submit.
 *
 *   Without the isComposing gate, typing "mo've" (候选词: 摸着 / 莫着 /
 *   墨着 / 莫泽...) and pressing Enter would:
 *     1. Let the IME commit the candidate (expected).
 *     2. But ALSO immediately fire onSubmit() on the same key event,
 *        sending the half-typed message out — and dropping the
 *        remaining characters the user was about to type
 *        (" 摩着了 ..." 根本来不及输)。
 *
 *   This is the exact symptom the user reported in 2026-08-27:
 *   "输入法与回车发送存在不匹配 ... 直接就会发送出去,后面内容就来不及输入了".
 *
 * The fix is a two-pronged check (React's synthetic + native fallback) on
 * `e.isComposing` / `e.nativeEvent.isComposing`. After compositionend, the
 * flag flips to false and the next Enter behaves normally.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import { ChatInput } from '../ChatShell';
import { __resetImeState } from '../../../utils/ime';

describe('ChatInput — v1.0.28 IME composition gate', () => {
  afterEach(() => {
    cleanup();
    // utils/ime 的状态是模块级的,跨用例必须清,否则时间窗/标志位会串。
    __resetImeState();
  });

  it('v1.0.35 — 组字中的回车即使 isComposing=false 也不发(WKWebView 顺序)', () => {
    // macOS Tauri 外壳(WKWebView)里,输入法组字时 keydown.isComposing
    // 一直是 false —— 只判它的话,半成品拼音会被当成消息发出去
    // (2026-09-15 用户截图:"增加的，tjibde")。
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="增加的，tjibde"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );
    const ta = screen.getByLabelText('message');
    fireEvent.compositionStart(ta);
    fireEvent.keyDown(ta, { key: 'Enter', isComposing: false });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter during IME composition does NOT call onSubmit (candidates get committed by IME)', () => {
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="mo've"  // 用户打到一半,候选词还没选
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );

    // Enter with isComposing=true (the IME is asking the host to commit
    // a candidate, NOT to submit). This is the first Enter in a Chinese
    // IME session — the candidate "摸着 / 莫着 / 墨着 / 莫泽" should
    // appear in the textarea, but no message should go out.
    fireEvent.keyDown(screen.getByLabelText('message'), {
      key: 'Enter',
      isComposing: true,
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter via nativeEvent.isComposing (older React / synthetic edge) also does NOT submit', () => {
    // Defensive fallback: 在 React 17+ 里,e.isComposing 已经被自动从
    // nativeEvent.isComposing 透传出来(所以前面的用例已经覆盖),但
    // 我们在 handleKey 里也直接读 e.nativeEvent.isComposing,作为
    // 某些 custom event / 测试桩路径的兜底。fireEvent.keyDown 的 init
    // 不允许覆盖 internal nativeEvent,所以这里用 createEvent 直接造
    // 一个 KeyboardEvent 并手动赋 isComposing,再 fire。
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="nimabi"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );
    const ta = screen.getByLabelText('message');
    // 直接派发一个 keydown,isComposing 通过 Object.defineProperty 写入
    // (KeyboardEvent.isComposing 在 jsdom 里是 getter,普通赋值会被吞掉)。
    const evt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(evt, 'isComposing', { value: true, configurable: true });
    ta.dispatchEvent(evt);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter AFTER compositionend still calls onSubmit (normal flow)', () => {
    // 第二次按 Enter,IME 已经把候选词 commit 进 textarea,isComposing=false
    // —— 这是真正「发送消息」的 Enter,必须 onSubmit。
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="摩着了"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), {
      key: 'Enter',
      isComposing: false,
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Shift+Enter during composition still inserts a newline (no submit, no IME confirm)', () => {
    // Shift+Enter is the multi-line break; it must not interact with the
    // IME composition flow at all (the IME typically ignores Shift+Enter
    // for candidate selection, so the user is just adding a newline).
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), {
      key: 'Enter',
      shiftKey: true,
      isComposing: false,
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Esc during composition cancels IME without affecting onSubmit', () => {
    // Esc is the IME cancel-candidate key. The current handler only acts
    // on Esc when the slash menu is visible, so a composing Esc is a
    // no-op for us — but we must make sure it does NOT call onSubmit.
    const onSubmit = vi.fn();
    render(
      <ChatInput
        value="mo"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        onStop={vi.fn()}
        isProcessing={false}
      />,
    );
    fireEvent.keyDown(screen.getByLabelText('message'), {
      key: 'Escape',
      isComposing: true,
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
