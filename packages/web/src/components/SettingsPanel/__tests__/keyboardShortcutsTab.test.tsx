/**
 * components/SettingsPanel/__tests__/keyboardShortcutsTab.test.tsx
 * —— 「系统设置 › 快捷键」页（v1.0.37 / plan 157）
 *
 * ## 用户 2026-11-27 截图 2 的验收点
 *
 * 「在系统设置里添加快捷键设置功能」⇒ 这一页必须：
 * ① 列得全（按分类分组，**覆盖真值表的每一条**）；
 * ② 改得了键（录制 ⇒ 写进 redux ⇒ 自动落盘）；
 * ③ 恢复得了默认（单个 / 全部）。
 */
import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import settingsReducer from '../../../store/settingsSlice';
import { defaultSettings } from '../../../services/settings';
import KeyboardShortcutsTab from '../KeyboardShortcutsTab';
import { SHORTCUT_DEFINITIONS } from '../../../features/keyboard/definitions';

function makeStore() {
  return configureStore({
    reducer: { settings: settingsReducer },
    preloadedState: {
      settings: {
        settings: { ...defaultSettings },
        loading: false,
        error: null,
        activeTab: 'keyboard' as const,
      },
    },
  });
}

describe('KeyboardShortcutsTab —— 系统设置 › 快捷键', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' });
  });

  it('① ⭐ 列出**真值表里的每一条**快捷键', () => {
    render(
      <Provider store={makeStore()}>
        <KeyboardShortcutsTab />
      </Provider>,
    );

    for (const definition of SHORTCUT_DEFINITIONS) {
      expect(
        screen.getByText(definition.label),
        `设置页漏了「${definition.label}」`,
      ).toBeTruthy();
    }
  });

  it('② 按分类分组展示', () => {
    render(
      <Provider store={makeStore()}>
        <KeyboardShortcutsTab />
      </Provider>,
    );

    expect(screen.getByTestId('shortcut-group-global')).toBeTruthy();
    expect(screen.getByTestId('shortcut-group-navigation')).toBeTruthy();
    expect(screen.getByTestId('shortcut-group-session')).toBeTruthy();
    expect(screen.getByTestId('shortcut-group-workspace')).toBeTruthy();
  });

  it('③ ⭐ 改键 ⇒ 写进 redux（自动落盘的那份真值）', () => {
    const store = makeStore();
    render(
      <Provider store={store}>
        <KeyboardShortcutsTab />
      </Provider>,
    );

    // 点开「打开系统设置」那一行的录制器（第一个 recorder 不一定是它 ⇒ 按顺序取）
    const recorders = screen.getAllByTestId('shortcut-recorder');
    const settingsRow = SHORTCUT_DEFINITIONS.findIndex((d) => d.id === 'nav.settings');
    const recorder = recorders[settingsRow];

    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: 'm', ctrlKey: true });

    const state = store.getState() as {
      settings: { settings: { keyboardShortcuts?: Record<string, string> } };
    };
    expect(state.settings.settings.keyboardShortcuts?.['nav.settings']).toBe('CmdOrCtrl+M');
  });

  it('④ 没有改动时「恢复默认」是禁用的', () => {
    render(
      <Provider store={makeStore()}>
        <KeyboardShortcutsTab />
      </Provider>,
    );

    const resetAll = screen.getByText('恢复默认').closest('button') as HTMLButtonElement;
    expect(resetAll.disabled).toBe(true);
  });
});
