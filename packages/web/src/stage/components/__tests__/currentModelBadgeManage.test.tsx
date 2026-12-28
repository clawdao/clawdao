/**
 * `stage/components/__tests__/currentModelBadgeManage.test.tsx` — v1.0.36 / plan 143
 *
 * 用户报障（2026-11-23，桌面端截图 + 批注）：
 *   老板页 composer 的「模型」弹窗底部，**「管理模型…（设置 → 模型）」点了没反应**。
 *
 * 根因（代码级）：
 *   · 设置页内部那一栏（tab）在 **Redux**：`settings.activeTab`；
 *   · 设置页**本身有没有打开**在 **App.tsx 的本地 `useState<ViewType>`**：
 *     `{activeView === 'settings' && <SettingsPanel />}`。
 *   ⇒ 原来 `onManage` 只 `dispatch(setActiveTab('model'))`
 *     ⇒ tab 确实切了，但**没人把设置页显示出来** ⇒ 用户看到「点了没反应」。
 *
 * 本文件守两层：
 *   ① **行为级**：点「管理模型…」⇒ 必须发出「打开设置 → model」的跨视图请求。
 *   ② **防退化（源码级）**：两处入口都不许再出现「只 dispatch setActiveTab」的旧写法。
 *      源码级判据一律先剥注释（fix-39 教训：不剥注释的守卫恒绿）。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { CurrentModelBadge } from '../CurrentModelBadge';
import { NAVIGATE_TO_SETTINGS_EVENT } from '../../../services/navigation';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const SRC_ROOT = path.resolve(__dirname, '../../..');
const readCode = (rel: string) =>
  stripComments(readFileSync(path.join(SRC_ROOT, rel), 'utf8'));

function makeStore() {
  return configureStore({
    reducer: { settings: (state = { activeTab: 'service_monitor' }) => state },
    preloadedState: { settings: { activeTab: 'service_monitor' } } as any,
  });
}

/** 一个**能解析成功**的模型条目（否则徽标会显示「已删除：…」）。 */
const LLM_ENTRY = {
  id: 'entry-deepseek',
  name: 'DeepSeek',
  providerId: 'deepseek',
  type: 'llm',
  category: 'api',
  enabled: true,
  models: ['deepseek-flash', 'deepseek-chat'],
} as any;

const CEO = {
  id: 'ceo-1',
  name: 'Alex',
  modelProvider: 'deepseek',
  modelName: 'deepseek-flash',
} as any;

const renderBadge = () =>
  render(
    <Provider store={makeStore()}>
      <CurrentModelBadge variant="composer" ceo={CEO} modelEntries={[LLM_ENTRY]} />
    </Provider>,
  );

afterEach(() => cleanup());

describe('plan 143 · 「管理模型…（设置 → 模型）」点了要有反应', () => {
  it('行为级：点「管理模型…」⇒ 发出「打开设置 → model」的跨视图请求', () => {
    const handler = vi.fn();
    window.addEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);

    renderBadge();
    // ① 先点开模型弹窗
    fireEvent.click(screen.getByRole('button', { name: '修改模型' }));
    expect(screen.getByText('选择 CEO 的模型')).toBeTruthy();

    // ② 再点底部那个入口
    fireEvent.click(screen.getByText('管理模型…（设置 → 模型）'));

    expect(handler, '「管理模型…」必须发出打开设置页的请求').toHaveBeenCalledTimes(1);
    const detail = (handler.mock.calls[0][0] as CustomEvent).detail;
    expect(detail.tab, '请求里必须带目标 tab（模型管理）').toBe('model');

    window.removeEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);
  });

  it('行为级：请求发出后，模型弹窗自己收起（不留在屏幕上）', () => {
    renderBadge();
    fireEvent.click(screen.getByRole('button', { name: '修改模型' }));
    fireEvent.click(screen.getByText('管理模型…（设置 → 模型）'));

    expect(screen.queryByText('选择 CEO 的模型'), '弹窗应收起（视图已切走）').toBeNull();
  });

  it('防退化：`CurrentModelBadge` 不许再「只切 tab 不开视图」', () => {
    const code = readCode('stage/components/CurrentModelBadge.tsx');
    expect(
      /setActiveTab\(/.test(code),
      'CurrentModelBadge 又直接 dispatch(setActiveTab(...)) 了 ⇒ '
      + '只切设置页内部的 tab、设置页并不会打开 ⇒ 又是「点了没反应」。'
      + '请改走 navigateToSettings(...)（services/navigation.ts）。',
    ).toBe(false);
    expect(code).toContain('navigateToSettings');
  });

  it('防退化：`ModelPicker` 的同款 CTA 也不许再「只切 tab 不开视图」', () => {
    const code = readCode('components/chat/ModelPicker.tsx');
    expect(
      /setActiveTab\(/.test(code),
      'ModelPicker 的「去配置模型」又只 dispatch(setActiveTab(...)) 了 ⇒ 同款 bug。',
    ).toBe(false);
    expect(code).toContain('navigateToSettings');
  });

  it('防退化：App 壳层必须订阅这个请求（否则请求发出去了也没人接）', () => {
    const code = readCode('App.tsx');
    expect(code, 'App.tsx 里没有订阅打开设置的请求 ⇒ 发了也没人接').toContain(
      'subscribeNavigateToSettings',
    );
    // 响应逻辑走 `applyNavigateToSettings`（那条「切 tab + 开视图」的契约
    // 有行为级测试兜着 ⇒ App 侧不许自己拆开写）。
    expect(code).toContain('applyNavigateToSettings');
  });
});
