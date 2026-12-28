/**
 * FilePreviewPrefsSection —— 设置面板里的「文件预览」开关（v1.0.33 / fix-51）。
 *
 * 用户要求「可以通过配置关闭或开启」多标签页。这里钉住三件事：
 *   1. 默认开启（旧持久化数据没有这个字段时也不能变成关闭）；
 *   2. 点开关 ⇒ redux 立即更新 **且** 落盘 ——
 *      只改 redux 不落盘的话重启就丢（仓里已有这种反例）；
 *   3. 上限 3~30 夹紧（输入 99 不能变成 99 个标签）。
 *
 * ⭐ v1.0.37 / plan 150 —— 第 2 条的落盘**机制**变了：
 *   组件不再自己调 `saveSettings`（那是「每个页面各自记得落盘」的约定，
 *   实测漏了 15 个页面）⇒ 改成**统一调度器**（`store/settingsPersistence.ts`）。
 *   ⇒ 本测试**接上同一个调度器**来验证「改完真的落盘」，
 *      而不是断言组件内部调了哪个函数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import settingsReducer from '../../../store/settingsSlice';
import { createSettingsPersistScheduler } from '../../../store/settingsPersistence';
import { FilePreviewPrefsSection } from '../FilePreviewPrefsSection';

vi.mock('../../../services/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/settings')>();
  return { ...actual, saveSettings: vi.fn(async () => undefined) };
});

import { saveSettings } from '../../../services/settings';

function mount() {
  const store = configureStore({ reducer: { settings: settingsReducer } });
  // ⭐ 接上**统一落盘调度器**（与 `store/index.ts` 同一份机制）。
  //   防抖窗口设 0 ⇒ 测试不用等 300ms，但**仍然走真实的防抖路径**。
  const scheduler = createSettingsPersistScheduler({
    getState: () => store.getState().settings.settings ?? undefined,
    persist: (state) => {
      void saveSettings(state as any);
    },
    debounceMs: 0,
  });
  store.subscribe(scheduler.notify);

  const utils = render(
    <Provider store={store}>
      <FilePreviewPrefsSection />
    </Provider>,
  );
  return { store, scheduler, ...utils };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('设置 → 文件预览', () => {
  it('默认开启多标签页，上限 10；开关与上限都渲染出来', () => {
    mount();
    const toggle = screen.getByTestId('file-preview-tabs-toggle');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(
      (screen.getByTestId('file-preview-max-tabs-input') as HTMLInputElement).value,
    ).toBe('10');
    expect(screen.getByText('文件预览')).toBeTruthy();
  });

  it('⭐ 关掉开关 ⇒ redux 立即变 false + 落盘（重启不丢）', async () => {
    const { store } = mount();
    fireEvent.click(screen.getByTestId('file-preview-tabs-toggle'));

    await waitFor(() => {
      expect(store.getState().settings.settings?.filePreview?.tabsEnabled).toBe(false);
    });
    // ⭐ 落盘由统一调度器完成 ⇒ 断言「真的写了盘，且写的内容含新值」。
    await waitFor(() => {
      expect(saveSettings).toHaveBeenCalled();
    });
    const saved = vi.mocked(saveSettings).mock.calls[0][0] as any;
    expect(saved.filePreview).toEqual({ tabsEnabled: false, maxTabs: 10 });
    expect(screen.getByTestId('file-preview-tabs-toggle').getAttribute('aria-checked')).toBe(
      'false',
    );
  });

  it('选预设 5 ⇒ 上限变 5 并落盘', async () => {
    const { store } = mount();
    fireEvent.click(screen.getByTestId('file-preview-max-tabs-5'));

    await waitFor(() => {
      expect(store.getState().settings.settings?.filePreview?.maxTabs).toBe(5);
    });
    await waitFor(() => {
      expect(saveSettings).toHaveBeenCalled();
    });
    const saved = vi.mocked(saveSettings).mock.calls[0][0] as any;
    expect(saved.filePreview.maxTabs).toBe(5);
  });

  it('手输 99 ⇒ 夹到 30（不会真的允许 99 个标签）', async () => {
    const { store } = mount();
    fireEvent.change(screen.getByTestId('file-preview-max-tabs-input'), {
      target: { value: '99' },
    });

    await waitFor(() => {
      expect(store.getState().settings.settings?.filePreview?.maxTabs).toBe(30);
    });
  });

  it('⭐⭐ 连打 N 次数字 ⇒ **只落盘一次**（防抖：不能每敲一键就重写整个 store.bin）', async () => {
    const { store, scheduler } = mount();
    const input = screen.getByTestId('file-preview-max-tabs-input');
    for (const v of ['1', '12', '123', '1234']) {
      fireEvent.change(input, { target: { value: v } });
    }
    await waitFor(() => {
      expect(store.getState().settings.settings?.filePreview?.maxTabs).toBe(30);
    });
    // 全部改完 → 排一次防抖 → 只写一次。
    scheduler.flush();
    await waitFor(() => {
      expect(saveSettings).toHaveBeenCalledTimes(1);
    });
  });
});
