/**
 * `app/windowNavigation.ts` —— 窗口级导航事件的**唯一注册点**。
 *
 * ── 为什么单独成模块（v1.0.36 / plan 144 取证） ───────────────────────────
 *
 * 修一个真实的监听泄漏：`App.tsx` 里这五个窗口监听原本这样写 ——
 *
 * ```ts
 * window.addEventListener('clawdao-navigate-apps', () => setActiveView('apps'));
 * …
 * return () => {
 *   window.removeEventListener('clawdao-navigate-apps', () => setActiveView('apps'));  // ← 新函数！
 * };
 * ```
 *
 * `removeEventListener` 按**函数引用**匹配 ⇒ 这里传的是**另一个新箭头函数**
 * ⇒ **移除根本没发生** ⇒ 每当这个 effect 重跑一次，就多挂三个监听。
 *
 * 而这个 effect 的依赖里 `handleNavigateToEmployees` 是**普通函数**（每次渲染都是新引用）
 * ⇒ **每次渲染都重跑** ⇒ 监听**随渲染次数线性堆积**。
 * ⇒ 派发一次 `clawdao-navigate-apps` 会触发 N 次 `setActiveView('apps')`（N = 渲染次数）。
 *
 * ⚠️ 这类问题**不报错**：页面照常能用，只是越来越慢、越来越难查。
 *
 * ── 这里的做法 ────────────────────────────────────────────────────────────
 *
 * 1. handler 全部是**具名常量** ⇒ `addEventListener` 与 `removeEventListener`
 *    用的是**同一个引用** ⇒ 卸载一定摘得干净；
 * 2. 注册 / 卸载成对放在**同一个函数**里（`registerWindowNavigation`）
 *    ⇒ 以后新增窗口事件只改这一处，且**可被行为级测试覆盖**。
 *
 * @module app/windowNavigation
 */
import type { ViewType } from './types';
// ⭐ v1.0.38 —— 事件名的真值在 services 侧（发方）；这里只注册监听（依赖方向 app → services）。
import { NAVIGATE_TO_SESSIONS_EVENT } from '../services/space/spaceAiDispatch';
import { NAVIGATE_TO_PUBLISH_EVENT } from '../services/navigation';

export interface WindowNavigationOptions {
  /** 切主视图（`activeView` 是 App 壳层的本地 state，只有这里能切）。 */
  setActiveView: (view: ViewType) => void;
  /** 「打开应用」事件（`detail.url` / `detail.name`）。 */
  onOpenApp: (event: Event) => void;
  /** 「跳到员工页」事件（`detail.subView`）。 */
  onNavigateToEmployees: (event: Event) => void;
}

/**
 * 注册全部窗口级导航监听。
 *
 * @returns 卸载函数（React `useEffect` 的 cleanup 直接用它）。
 */
export function registerWindowNavigation(options: WindowNavigationOptions): () => void {
  const { setActiveView, onOpenApp, onNavigateToEmployees } = options;

  // ⚠️ 这三个**必须**是具名常量 ——
  //   add / remove 必须拿到**同一个函数引用**，否则移除无效（见文件头）。
  //   2026-09-09 — 老板页面板的空态按钮触发，切换到「应用」视图。
  const navigateToApps = () => setActiveView('apps');
  // 2026-09-10 (hotfix) — 「应用」卡片点「主页」时，dockOpener
  //   已经把浏览器 tab + URL 加进 dock 状态了，但用户当前在
  //   「应用」视图，dock 不会被渲染（dock 只挂在 stage / sessions）
  //   ⇒ 这时必须把视图切到老板页（stage）才能看见浏览器面板。
  const openBrowser = () => setActiveView('stage');
  // v1.0.35 / plan 123 —— 「在老板页打开」（发现 › 反馈 的任务卡）
  //   ⇒ 这里只负责**切视图**。
  const navigateToStage = () => setActiveView('stage');
  // ⭐ v1.0.38 —— 整理面板点「AI 整理 / 深度整理」后跳到「员工」Tab
  //   （真机：只写输入框不切视图 ⇒ 用户以为「点了没反应」）。
  const navigateToSessions = () => setActiveView('sessions');
  // ⭐ v1.0.41 / plan 204 —— 「去发布」独立页面（`/publish`），带可选预选目标。
  const navigateToPublishPage = () => setActiveView('publish');

  window.addEventListener('navigate-to-employees', onNavigateToEmployees);
  window.addEventListener('clawdao-open-app', onOpenApp);
  window.addEventListener('clawdao-navigate-apps', navigateToApps);
  window.addEventListener('clawdao-open-browser', openBrowser);
  window.addEventListener('clawdao-navigate-stage', navigateToStage);
  window.addEventListener(NAVIGATE_TO_SESSIONS_EVENT, navigateToSessions);
  window.addEventListener(NAVIGATE_TO_PUBLISH_EVENT, navigateToPublishPage);

  return () => {
    window.removeEventListener('navigate-to-employees', onNavigateToEmployees);
    window.removeEventListener('clawdao-open-app', onOpenApp);
    window.removeEventListener('clawdao-navigate-apps', navigateToApps);
    window.removeEventListener('clawdao-open-browser', openBrowser);
    window.removeEventListener('clawdao-navigate-stage', navigateToStage);
    window.removeEventListener(NAVIGATE_TO_SESSIONS_EVENT, navigateToSessions);
    window.removeEventListener(NAVIGATE_TO_PUBLISH_EVENT, navigateToPublishPage);
  };
}
