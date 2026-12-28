// @vitest-environment jsdom
/**
 * ime.test.ts — 输入法回车守卫。
 *
 * 回归的是 2026-09-15 报的那个 bug:macOS WKWebView 里组字时按回车,
 * `isComposing` 是 false(1.0.28 的 gate 就是这么漏的),半成品拼音被发出去。
 * 这里把 WKWebView 可能的事件顺序都摆出来,守卫必须全挡。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isImeEnter, __resetImeState } from '../ime';

const ta = () => {
  const el = document.createElement('textarea');
  document.body.appendChild(el);
  return el;
};

/** 原生 keydown(非 React),keyCode 用 defineProperty 写(jsdom 里是只读)。 */
function keydown(init: { key?: string; keyCode?: number; isComposing?: boolean }) {
  const ev = new KeyboardEvent('keydown', { key: init.key ?? 'Enter', bubbles: true });
  Object.defineProperty(ev, 'keyCode', { value: init.keyCode ?? 13, configurable: true });
  Object.defineProperty(ev, 'isComposing', {
    value: init.isComposing ?? false,
    configurable: true,
  });
  return ev;
}

describe('isImeEnter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetImeState();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('普通回车(没在组字)放行', () => {
    expect(isImeEnter(keydown({}))).toBe(false);
  });

  it('isComposing=true 挡掉(Chrome / Firefox)', () => {
    expect(isImeEnter(keydown({ isComposing: true }))).toBe(true);
  });

  it('keyCode 229 挡掉(WebKit/Blink 的 IME 哨兵值)', () => {
    expect(isImeEnter(keydown({ keyCode: 229 }))).toBe(true);
  });

  it('组字中但 isComposing=false 也要挡 —— WKWebView 的顺序 1', () => {
    const el = ta();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    // 关键:真正的事件里 isComposing 这里是 false,否则也不会漏这么多年。
    expect(isImeEnter(keydown({ isComposing: false }))).toBe(true);
  });

  it('compositionend 紧跟着的同一次回车也要挡 —— WKWebView 的顺序 2', () => {
    const el = ta();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    // 同一个 task 里派发的 keydown,标志位还没清、时间戳也在窗口内。
    expect(isImeEnter(keydown({ isComposing: false }))).toBe(true);
  });

  it('组字结束后再按的回车放行(「回车选词 → 回车发送」的第二次)', () => {
    const el = ta();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    vi.advanceTimersByTime(400);
    expect(isImeEnter(keydown({ isComposing: false }))).toBe(false);
  });

  it('React 合成事件也能判(nativeEvent 取原始事件)', () => {
    expect(isImeEnter({ nativeEvent: keydown({ isComposing: true }) })).toBe(true);
  });
});
