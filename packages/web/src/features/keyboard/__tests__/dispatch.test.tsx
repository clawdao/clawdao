/**
 * features/keyboard/__tests__/dispatch.test.tsx —— 全局快捷键**派发器**
 * （v1.0.37 / plan 157）
 *
 * ## 这里钉的是「按了键，事情真的发生」
 *
 * - 命中组合键 ⇒ 调用已注册的动作；
 * - 用户正在打字 ⇒ **不抢**（老规矩：宁可少触发，也不吃掉用户的输入）；
 * - 没有组件注册这个动作 ⇒ **静默不做事**（不报错、不弹窗）。
 */
import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import settingsReducer from '../../../store/settingsSlice';
import { defaultSettings } from '../../../services/settings';
import { useGlobalShortcuts } from '../useGlobalShortcuts';
import { registerShortcutHandler, clearShortcutHandlers } from '../actions';

/** 一个只含 settings 切片的最小 store。 */
function makeStore() {
  return configureStore({
    reducer: { settings: settingsReducer },
    preloadedState: {
      settings: {
        settings: { ...defaultSettings },
        loading: false,
        error: null,
        activeTab: 'service_monitor' as const,
      },
    },
  });
}

function Harness({ children }: { children?: React.ReactNode }) {
  useGlobalShortcuts();
  return <>{children}</>;
}

function renderHarness() {
  const store = makeStore();
  const utils = render(
    <Provider store={store}>
      <Harness />
    </Provider>,
  );
  return { store, ...utils };
}

/** 造一个键盘事件（jsdom）。 */
function press(key: string, init: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    ...init,
  });
  window.dispatchEvent(event);
  return event;
}

/**
 * 在**焦点元素**上按一个键（更贴近真实浏览器：事件从焦点元素冒泡到 window）。
 *
 * ⚠️ 直接往 window 上派发的话 `event.target` 是 window ⇒
 *   「正在打字就不抢」的判据会失效（那是判据的正确性，不能靠放宽测试来通过）。
 */
function pressOn(target: Element, key: string, init: Partial<KeyboardEventInit> = {}) {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('keyboard dispatch —— 全局派发器', () => {
  beforeEach(() => {
    clearShortcutHandlers();
    // 非 mac 平台：主修饰键 = Ctrl
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
  });

  afterEach(() => {
    cleanup();
    clearShortcutHandlers();
  });

  it('① ⭐ 命中组合键 ⇒ 调用已注册的动作', () => {
    const handler = vi.fn();
    const unregister = registerShortcutHandler('nav.settings', handler);
    renderHarness();

    press(',');

    expect(handler).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('② ⭐ 没有注册动作 ⇒ 静默不做事（不抛错）', () => {
    renderHarness();
    expect(() => press(',')).not.toThrow();
  });

  it('③ ⭐ 用户正在输入框里打字 ⇒ **不抢**快捷键', () => {
    const handler = vi.fn();
    // ⭐ 用一个**不在白名单**里的动作（`nav.settings` / `nav.shortcutGuide`
    //   是「查看类」⇒ 打字时照常触发，那是 ④ 钉的）。
    const unregister = registerShortcutHandler('session.new', handler);
    const { container } = renderHarness();

    const input = document.createElement('input');
    container.appendChild(input);
    input.focus();

    pressOn(input, 'n');

    expect(handler).not.toHaveBeenCalled();
    unregister();
  });

  it('④ ⭐ 但「速查 / 设置」这类查看类动作在打字时**照常**触发', () => {
    const handler = vi.fn();
    const unregister = registerShortcutHandler('nav.shortcutGuide', handler);
    const { container } = renderHarness();

    const input = document.createElement('input');
    container.appendChild(input);
    input.focus();

    pressOn(input, '/');

    expect(handler).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('⑤ 不匹配的键不触发', () => {
    const handler = vi.fn();
    const unregister = registerShortcutHandler('nav.settings', handler);
    renderHarness();

    press('.');

    expect(handler).not.toHaveBeenCalled();
    unregister();
  });

  it('⑥ 改过键之后，**新键**生效、旧键失效', () => {
    const handler = vi.fn();
    const unregister = registerShortcutHandler('nav.settings', handler);
    const { store } = renderHarness();

    // 模拟「用户把设置键改成了 Ctrl+M」
    act(() => {
      store.dispatch({
        type: 'settings/updateSettings',
        payload: { keyboardShortcuts: { 'nav.settings': 'CmdOrCtrl+M' } },
      });
    });

    press(',');
    expect(handler).not.toHaveBeenCalled();

    press('m');
    expect(handler).toHaveBeenCalledTimes(1);
    unregister();
  });

  it('⑦ 动作执行抛错 ⇒ 不炸掉整个应用（派发器吞掉并记日志）', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unregister = registerShortcutHandler('nav.settings', () => {
      throw new Error('boom');
    });
    renderHarness();

    expect(() => press(',')).not.toThrow();
    expect(spy).toHaveBeenCalled();
    unregister();
  });
});
