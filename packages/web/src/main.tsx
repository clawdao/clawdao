import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';
import { store } from './store';
import App from './App';
import GlobalErrorBoundary from './components/ErrorBoundary/GlobalErrorBoundary';
import { ContextMenuHost } from './features/contextMenu/ContextMenuHost';
import { GlobalShortcuts } from './features/keyboard/GlobalShortcuts';
import { activateBusDiscovery } from './services/piRuntimeManager';
import { installTauriEventGuard } from './services/tauriEventGuard';
// ⭐ plan 076 W6 / A12 —— IPC 自检探针（模块加载期就跑，不等 React 挂载）。
import { runGatewayIpcProbe } from './services/gatewayIpcProbe';
import { startKeepAwakeSync } from './services/http/keepAwakeSync';
import './i18n';
import './index.css';

// ── Global error handlers ─────────────────────────────────────────────

// v1.0.31 — MUST run before anything can call unlisten(). Tauri v2's
// `_unlisten` deletes the JS listener entry synchronously and only
// THEN invokes Rust, whose `unlisten_js_script` reads
// `listeners[eventId].handlerId` off that already-deleted entry with no
// null guard (tauri-2.11.0 src/event/mod.rs:208-220). Every unlisten()
// therefore throws `TypeError: undefined is not an object (evaluating
// 'listeners[eventId].handlerId')` inside the WebView eval. The guard
// defers the entry deletion by a macrotask so the eval can read it.
// See services/tauriEventGuard.ts for the full mechanism.
installTauriEventGuard();

// ⭐⭐ plan 076 W6 / A12 —— **IPC 自检探针**。
//
// ⭐ 刻意放在**模块加载期**（不是 React effect）：
//   自检必须能回答「页面到底能不能用 IPC」⇒ 如果 React 因为等 IPC 而**挂死**
//   （这正是 A12 要防的场景），放在 effect 里就**永远不会跑** ⇒ 探针自己也失灵。
//   ⇒ 放在模块顶层 ⇒ 页面一加载就探 ⇒ 无论 SPA 是否挂死都有结论。
//
// 详见 `services/gatewayIpcProbe.ts`。
runGatewayIpcProbe();

// Secondary net: if the rejection still escapes (e.g. an upstream path
// we didn't route through safeUnlisten), swallow it here. The eval
// error is NOT an `unhandledrejection` in every WebView, so this is
// best-effort on top of the real fix above — not a substitute for it.
window.addEventListener('unhandledrejection', (event) => {
  if (
    event.reason instanceof TypeError &&
    typeof event.reason.message === 'string' &&
    event.reason.message.includes('listeners') &&
    event.reason.message.includes('handlerId')
  ) {
    event.preventDefault();
  }
});

// v2.11 stage 2: wire bus-discovered adapter tracking after store is ready.
activateBusDiscovery();

// ⭐ v1.0.39 / plan 189 —— 「任务运行时防止系统休眠」：启动时把设置同步给 sidecar，
//   之后随设置变化持续同步（真正需要保持唤醒的是 sidecar 里的回合 / 定时任务）。
startKeepAwakeSync(store);

// v1.0.25 splash-stuck 兜底：把 JS 错误打到 splash DOM 上（F12 之外多一层冗余）。
// ponytail: 原条件 `textContent === '正在准备本地工作区…'` 太严 — 初始状态是
// `'正在初始化…'`，React render 失败最早发生在这一步，错误就被吞了。
// 改成"当前是 splash 阶段"（progress < 50 + 还没 ready）就显示，避免 React
// 起来后还继续覆盖正常 UI 文案。
function isStillOnSplash(): boolean {
  const bar = document.getElementById('cs-progress-bar');
  const step = document.getElementById('cs-step');
  if (!bar || !step) return false;
  // React 没 mount 时 bar width 是 0（inline CSS default），progress < 50 表示
  // 还在 splash 阶段；error-shown 类防止后续正常 progress 把错误文案盖掉
  const barWidthPct = parseFloat(bar.style.width || '0');
  return barWidthPct < 50 && !step.classList.contains('error-shown');
}
window.addEventListener('error', (e) => {
  if (!isStillOnSplash()) return;
  const el = document.getElementById('cs-step');
  if (!el) return;
  el.textContent = `⚠ JS 错误: ${(e.error?.message || e.message || '').slice(0, 200)}`;
  el.style.color = '#FF4D4F';
  el.classList.add('error-shown');
});
window.addEventListener('unhandledrejection', (e) => {
  if (!isStillOnSplash()) return;
  const el = document.getElementById('cs-step');
  if (!el) return;
  const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
  el.textContent = `⚠ Promise 错误: ${reason.slice(0, 200)}`;
  el.style.color = '#FF4D4F';
  el.classList.add('error-shown');
});

// v1.0.29.48 — 文件拖拽回到 WebKit 自己处理(见 tauri.conf.json 的
// `dragDropEnabled: false`)。换来的风险:文件落在**没有**声明接收的元素上时,
// WebKit 的默认行为是把 webview 导航到那个文件 —— 界面会被文件内容顶掉。
// 这里在 window 上兜底 preventDefault。只拦带 `Files` 的拖拽,纯文本拖拽不受
// 影响(输入框"把文字拖进去、落在光标处"仍走浏览器默认行为)。
const isFileDrag = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
window.addEventListener('dragover', (e) => {
  if (isFileDrag(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (isFileDrag(e)) e.preventDefault();
});

// v1.0.30 W3 风险 10 — forward every CSP violation to the audit log
// via the `audit_record_csp_violation` Tauri command. The browser
// fires `securitypolicyviolation` on `document`; we listen once
// at the window level. Best-effort: never throws into the React tree
// (a CSP violation reporter that itself triggers a CSP violation
// would be embarrassing).
//
// ponytail: dev mode will see lots of violations from Vite's HMR
// (it uses ws:// and inline scripts) — that's expected, the audit
// log makes them visible instead of silent.
//
// ⭐ 参数键是 **camelCase**（`blockedUri` / `sourceFile`）—— Tauri v2 的
//   命令参数规则（Rust 的 `blocked_uri` ⇒ JS 侧传 `blockedUri`；见
//   `tauri-macros` 的 `ArgumentCase::Camel` 默认值）。
//   ⚠️ 之前这里传的是 snake_case ⇒ Rust 侧 `blocked_uri: String` 必填参数
//   **取不到** ⇒ 桌面端的 CSP 事件其实**一条都没记上**（错误被 catch 吞了）。
const invokeCspAudit = (() => {
  type CspViolationPayload = {
    directive: string;
    blockedUri: string;
    sourceFile: string | null;
    line: number | null;
    column: number | null;
  };
  type InvokeFn = (cmd: string, args?: unknown) => Promise<unknown>;
  let invokePromise: Promise<InvokeFn | null> | null = null;
  const loadInvoke = (): Promise<InvokeFn | null> => {
    if (invokePromise === null) {
      // Lazy-resolve so we don't pull @tauri-apps/api at module top — some
      // dev tools (vitest) refuse the import.
      //
      // ⚠️ 必须是 **ESM 动态 import()**，不能用 CommonJS 的 `require()`：
      // 打包产物在 Tauri webview 里是纯 ESM，没有 `require` 这个绑定 ⇒
      // 旧写法在**第一条 CSP 事件**上必抛
      // `ReferenceError: Can't find variable: require`（指纹 E3-1wcmljm）。
      invokePromise = import('./services/tauri')
        .then((mod) => mod.invoke as InvokeFn)
        .catch((err: unknown) => {
          // eslint-disable-next-line no-console
          console.warn('[csp-audit] failed to load tauri adapter:', err);
          return null;
        });
    }
    return invokePromise;
  };
  return (payload: CspViolationPayload) => {
    void loadInvoke().then((invoke) => {
      if (!invoke) return;
      return invoke('audit_record_csp_violation', payload).catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.warn('[csp-audit] record failed:', err);
      });
    });
  };
})();

document.addEventListener('securitypolicyviolation', (e) => {
  invokeCspAudit({
    directive: e.violatedDirective,
    blockedUri: e.blockedURI,
    sourceFile: e.sourceFile || null,
    line: e.lineNumber || null,
    column: e.columnNumber || null,
  });
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Provider store={store}>
      <GlobalErrorBoundary>
        {/*
         * v1.0.27 v7.9.4 — 右键菜单宿主提到这里（Provider 内、App 外）
         * 背景：v1.0.27 收尾批用户反馈「右键 reload/inspect 按钮都关闭了」。
         * 真正根因：App.tsx 在 onboarding / overlay 状态会早 return，
         *   挂在 App.tsx 末尾的宿主根本没 mount。
         * 修法：sibling 化到 Provider 树，永远在 React 树顶层。
         *
         * ⭐ v1.0.37 / plan 157：宿主换成 `ContextMenuHost`
         *   （菜单内容由各页面注册 ⇒ 每个 Tab 都有自己的右键菜单）。
         */}
        <ContextMenuHost />
        {/*
         * ⭐ v1.0.37 / plan 157 —— 全局快捷键派发器 + 原生全局键同步。
         *   同样挂在这里（Provider 内、App 外）⇒ App 早 return 时也不会被卸载。
         */}
        <GlobalShortcuts />
        <App />
      </GlobalErrorBoundary>
    </Provider>
  </React.StrictMode>,
);
