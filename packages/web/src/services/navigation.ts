/**
 * `services/navigation.ts` —— 「跳到设置 → 某个 tab」的**唯一入口**。
 *
 * ── 为什么需要它（v1.0.36 / plan 143 取证） ──────────────────────────────
 *
 * 「模型」弹窗底部的「**管理模型…（设置 → 模型）**」点了没反应，根因是：
 *
 *   · 设置页里的 tab（`settings.activeTab`）是 **Redux** 状态；
 *   · 而「设置页本身有没有打开」是 **App.tsx 的本地 `useState<ViewType>`**
 *     （`activeView === 'settings'` 才渲染 `<SettingsPanel />`）。
 *
 * ⇒ 原来只 `dispatch(setActiveTab('model'))` ⇒ **只切了设置页内部那一栏**，
 *   设置页压根没打开 ⇒ 用户看到的现象就是「点了没反应」
 *   （tab 其实已经改成「模型管理」了，只是没人把设置页显示出来）。
 *
 * ⚠️ 这不是「弹窗坏了」，是**两个真相分家**了：tab 在 Redux，视图在组件 state。
 *   本模块把「打开设置」这件事收成**一个跨视图的请求**：
 *   发起方（模型弹窗 / 任何按钮）只管喊一声，
 *   由 App 壳层（唯一持有 `activeView` 的地方）负责把设置页显示出来。
 *
 * ── 为什么用 window 事件（而不是把 activeView 塞进 Redux） ─────────────────
 *
 * 仓库里已有同款成例：`clawdao-navigate-apps` / `clawdao-navigate-stage` /
 * `clawdao-open-app` / `clawdao-open-browser` 都是「feature 发事件、App.tsx 切视图」。
 * ⇒ 沿用既有协议，**不新增第二套导航机制**（coding-standards §10 单一机制）。
 *
 * @module services/navigation
 */
import type { SettingsState } from '../store/settingsSlice';
import type { PublishKind } from './marketplace/publishParse';

/** 设置页的 tab key（真值 = `settingsSlice` 的 `activeTab` 联合类型）。 */
export type SettingsTabKey = SettingsState['activeTab'];

/**
 * 跨视图导航事件名。
 *
 * ⚠️ 命名沿用仓内既有 `clawdao-navigate-*` 约定（见 App.tsx 的监听块）。
 */
export const NAVIGATE_TO_SETTINGS_EVENT = 'clawdao-navigate-settings';

/** 事件负载：想打开的设置 tab（不传 = 只开设置页，不改当前 tab）。 */
export interface NavigateToSettingsDetail {
  tab?: SettingsTabKey;
}

/**
 * 请求「打开设置页」（可指定 tab）。
 *
 * 只负责**发请求** —— 真正切视图的是 App 壳层（`App.tsx`），
 * 因为只有它持有 `activeView`。
 */
export function navigateToSettings(tab?: SettingsTabKey): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<NavigateToSettingsDetail>(NAVIGATE_TO_SETTINGS_EVENT, {
      detail: { tab },
    }),
  );
}

/**
 * 订阅「打开设置页」的请求。
 *
 * @param handler 收到目标 tab（可能 `undefined` = 未指定）
 * @returns 取消订阅函数（React `useEffect` 的 cleanup 直接用它）
 */
export function subscribeNavigateToSettings(
  handler: (tab?: SettingsTabKey) => void,
): () => void {
  const onEvent = (event: Event) => {
    const detail = (event as CustomEvent<NavigateToSettingsDetail>).detail;
    handler(detail?.tab);
  };
  window.addEventListener(NAVIGATE_TO_SETTINGS_EVENT, onEvent);
  return () => window.removeEventListener(NAVIGATE_TO_SETTINGS_EVENT, onEvent);
}

/**
 * 「打开设置页」的**响应逻辑**（App 壳层专用）。
 *
 * ⭐ 为什么抽成函数：plan 143 的原始 bug 就是**只做了一半**——
 *   只切了设置页内部的 tab（Redux），没把设置页显示出来（`activeView`）。
 *   ⇒ 这里把「**切 tab + 开视图**」钉成**一条不可拆的契约**，
 *   并让它可被行为级测试覆盖（见 `services/__tests__/navigation.test.ts`）。
 *
 * @param tab 目标 tab（`undefined` = 只开设置页，不改当前那一栏）
 * @param setActiveView 切视图（App.tsx 持有 `activeView`）
 * @param setTab 切设置页内部的那一栏（Redux `settings.activeTab`）
 */
export function applyNavigateToSettings(
  tab: SettingsTabKey | undefined,
  setActiveView: (view: 'settings') => void,
  setTab: (tab: SettingsTabKey) => void,
): void {
  if (tab) setTab(tab);
  setActiveView('settings');
}

// ---------------------------------------------------------------------------
// v1.0.41 / plan 204 —— 「去发布」独立页面导航（`/publish`）
// ---------------------------------------------------------------------------

/** 跨视图导航事件名：打开统一发布页（可选预选类别与条目）。 */
export const NAVIGATE_TO_PUBLISH_EVENT = 'clawdao-navigate-publish';

export interface NavigateToPublishDetail {
  kind?: PublishKind;
  /** 预选条目的 id（技能 id / MCP id / 员工模板 id / 项目 id） */
  id?: string;
}

/**
 * 记住本次「去发布」的目标项。
 *
 * 为什么要单独记住：事件先发出、页面后挂载（App 收到事件才切视图），
 * 页面挂载时已经错过事件本身 ⇒ 由这里按「一次性消费」把目标交给页面。
 */
let pendingPublishTarget: NavigateToPublishDetail = {};

/**
 * 请求「打开统一发布页」（可预选类别与条目）。
 *
 * 与 `navigateToSettings` 同一协议：feature 只喊一声，App 壳层切视图。
 */
export function navigateToPublish(target: NavigateToPublishDetail = {}): void {
  pendingPublishTarget = { ...target };
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<NavigateToPublishDetail>(NAVIGATE_TO_PUBLISH_EVENT, {
      detail: pendingPublishTarget,
    }),
  );
}

/** 取走本次「去发布」的目标项（一次性；取完清空）。 */
export function consumePendingPublishTarget(): NavigateToPublishDetail {
  const target = pendingPublishTarget;
  pendingPublishTarget = {};
  return target;
}

