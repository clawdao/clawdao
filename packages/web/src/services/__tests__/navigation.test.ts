/**
 * `services/__tests__/navigation.test.ts` — v1.0.36 / plan 143
 *
 * 「打开设置 → 某 tab」的跨视图请求协议。
 *
 * ⚠️ 这条协议存在的**唯一理由**（plan 143 取证）：
 *   设置页的 tab 在 **Redux**（`settings.activeTab`），
 *   而「设置页有没有打开」在 **App.tsx 的本地 `activeView`** ——
 *   两者分家 ⇒ 只 `dispatch(setActiveTab('model'))` 时设置页**压根不开**
 *   ⇒ 用户看到的现象就是「点了没反应」。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  NAVIGATE_TO_SETTINGS_EVENT,
  applyNavigateToSettings,
  navigateToSettings,
  subscribeNavigateToSettings,
} from '../navigation';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plan 143 · 打开设置的跨视图请求', () => {
  it('事件名沿用仓内 `clawdao-navigate-*` 约定（不新增第二套协议）', () => {
    expect(NAVIGATE_TO_SETTINGS_EVENT).toBe('clawdao-navigate-settings');
  });

  it('navigateToSettings(tab) ⇒ 事件带目标 tab 发出', () => {
    const handler = vi.fn();
    window.addEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);
    navigateToSettings('model');
    window.removeEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);

    expect(handler).toHaveBeenCalledTimes(1);
    const detail = (handler.mock.calls[0][0] as CustomEvent).detail;
    expect(detail.tab).toBe('model');
  });

  it('navigateToSettings() 不带 tab ⇒ detail.tab 为 undefined（只开设置页，不改当前 tab）', () => {
    const handler = vi.fn();
    window.addEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);
    navigateToSettings();
    window.removeEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);

    expect((handler.mock.calls[0][0] as CustomEvent).detail.tab).toBeUndefined();
  });

  it('subscribeNavigateToSettings ⇒ 订阅者收到 tab；退订后不再收到', () => {
    const seen: Array<string | undefined> = [];
    const unsubscribe = subscribeNavigateToSettings((tab) => seen.push(tab));

    navigateToSettings('model');
    expect(seen).toEqual(['model']);

    unsubscribe();
    navigateToSettings('model');
    expect(seen, '退订后不该再收到请求').toEqual(['model']);
  });

  it('⚠️ 回归护栏：只切 tab（Redux）**不算**「打开设置」—— 请求必须真的发出去', () => {
    // 这条是本 bug 的**语义边界**：
    // `settings.activeTab` 变了但没发请求 ⇒ 设置页不会显示 ⇒ 用户点了没反应。
    // 所以判据是「事件发出去了」，不是「tab 被 dispatch 了」。
    const handler = vi.fn();
    window.addEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);
    navigateToSettings('model');
    window.removeEventListener(NAVIGATE_TO_SETTINGS_EVENT, handler);

    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('plan 143 · 「打开设置」的响应逻辑（App 壳层）', () => {
  it('指定 tab ⇒ **既**切 tab **又**打开设置页（两件事都要做）', () => {
    const setActiveView = vi.fn();
    const setTab = vi.fn();

    applyNavigateToSettings('model', setActiveView, setTab);

    expect(setTab, '没切 tab ⇒ 设置页打开后停在「服务监控」').toHaveBeenCalledWith('model');
    expect(setActiveView, '没开视图 ⇒ 用户看到的还是原页面（= 点了没反应）').toHaveBeenCalledWith(
      'settings',
    );
  });

  it('没指定 tab ⇒ 只开设置页，**不动**当前那一栏', () => {
    const setActiveView = vi.fn();
    const setTab = vi.fn();

    applyNavigateToSettings(undefined, setActiveView, setTab);

    expect(setTab).not.toHaveBeenCalled();
    expect(setActiveView).toHaveBeenCalledWith('settings');
  });
});
