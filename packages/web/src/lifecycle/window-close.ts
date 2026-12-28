/**
 * lifecycle/window-close.ts — Plan 045 (v1.0.29) graceful-close handler.
 *
 * Wired from the main <App> via a single useEffect call to
 * `installCloseHandler(store.dispatch)`. The Rust side (see
 * `src-tauri/src/lifecycle.rs` + `lib.rs on_window_event`) intercepts
 * the OS close button and emits `app://close-requested`; this file
 * answers the handshake.
 *
 * ## 3-option dialog
 *
 * `chatTaskRegistry.activeCount()` reads the in-process registry of
 * in-flight chat tasks. If it's 0 the close is unconditional (no
 * dialog, just confirm). If > 0 the user sees:
 *
 *   ┌─ 有 N 个会话正在运行,确定要退出吗? ───────────────────┐
 *   │                                                       │
 *   │  [ 取消 ]  [ 确认退出(任务将在后台继续) ]              │
 *   │  [ 停止所有任务并退出 ]                                 │
 *   └───────────────────────────────────────────────────────┘
 *
 *   - 取消 → `confirmCloseWindow({ allow: false })`
 *   - 确认退出 → `confirmCloseWindow({ allow: true, stopTasks: false })`
 *   - 停止所有任务 → abort every registry task, then
 *     `confirmCloseWindow({ allow: true, stopTasks: true })`
 *
 * ## State — global, not React-local
 *
 * We use Redux to hold the dialog's "asking" state because multiple
 * routes may try to show it (the main App + the Overlay window, in
 * theory). A useState in App.tsx would tie the dialog to a single
 * mount; a Redux slice survives unmount/remount and lets any future
 * window participate without re-wiring the listener.
 *
 * (v1.0.29 ships with the dialog gated to the main window only;
 * secondary webviews bypass the handshake entirely on the Rust side —
 * `if window.label() != "main" { return; }` in `on_window_event`.)
 *
 * ⚠ 2026-10-14 订正：上面"multiple routes 可以参与"在 v1.0.32 之前是
 * **不成立的**——弹窗只挂在 App.tsx 主壳层的返回分支，而
 * `showOnboarding` 是一条早返回分支，首启向导期间弹窗根本没渲染，
 * 叠加 Rust 侧无条件 `prevent_close()` 就成了"点 X 完全关不掉"。
 * 现在向导分支也挂了弹窗，并且向导期间走 `setOnboardingCloseBypass`
 * 直接放行（详见该函数的注释）。
 */
import { listen, type UnlistenFn } from '@/services/tauri';
import { invoke } from '../services/tauri';
import { chatTaskRegistry } from '../services/chat/chatTaskRegistry';
import { closeConfirmationSlice } from '../store/slices/closeConfirmation.slice';
import { store } from '../store';

/**
 * Wire the `app://close-requested` event to the confirmation flow.
 *
 * The returned promise resolves to the unlisten function so the
 * caller can clean up if the App component itself unmounts (rare,
 * but the dialog is global state, so a stray listener would be a
 * bug).
 */
/**
 * 首启向导期间的「直接关闭」旁路。
 *
 * ## 为什么需要它（2026-10-14）
 *
 * Rust 侧 `lib.rs` 的 `on_window_event` 对 main 窗口**无条件** `prevent_close()`，
 * 关闭必须由前端回 `confirm_close_window` 才继续。而
 * `<CloseConfirmationDialog />` 只挂在 App.tsx 的主壳层返回分支上 ——
 * `showOnboarding` 是一条**早返回分支**，首启向导期间它根本没渲染。
 *
 * 后果比"弹窗没显示"严重：弹窗不显示 → 没人回答 → OS 关闭被永久拦下，
 * **窗口彻底关不掉**，只能从任务管理器强杀；且 Redux 里 `activeCount`
 * 一直非 null，之后每次点 X 都重复这一遍。
 *
 * ## 为什么首启可以直接关
 *
 * 首启向导期间应用刚起来，没有任何 chat task、cron 或员工循环在跑 ——
 * 正是"确认框要保护的那份工作"为空的场景。此时弹确认框是纯噪音。
 *
 * ## 注意
 *
 * 这是**兜底**而不是主修复：App.tsx 的向导分支同时挂上了
 * `<CloseConfirmationDialog />`，所以即使这个 flag 被漏设，用户看到的也
 * 是一个能点的弹窗，而不是一个点了没反应的窗口。
 */
let onboardingCloseBypass = false;

/** 首启向导进入/退出时调用。`onboarding` 为 true 时点 X 直接关闭。 */
export function setOnboardingCloseBypass(onboarding: boolean): void {
  onboardingCloseBypass = onboarding;
}

/** 导出仅供测试断言；生产代码请用 setOnboardingCloseBypass。 */
export function isOnboardingCloseBypass(): boolean {
  return onboardingCloseBypass;
}

export async function installCloseHandler(): Promise<UnlistenFn> {
  return listen('app://close-requested', () => {
    void handleCloseRequest();
  });
}

async function handleCloseRequest(): Promise<void> {
  if (onboardingCloseBypass) {
    // 直接放行：不派发确认状态，也就不需要弹窗回答。
    await invoke('confirm_close_window', { args: { allow: true, stopTasks: false } });
    return;
  }
  const activeCount = chatTaskRegistry.activeCount();
  // Plan 062 W1.1.4 — 用户反馈「特别是有循环或定时任务时,也应弹确认框」。
  // 后台 cron / scheduled task / employee 循环不在 chatTaskRegistry 里,
  // 它们在跑时 activeCount 仍可能为 0;改成无条件派发,dialog 文案分两档。
  store.dispatch(closeConfirmationSlice.actions.request({ activeCount }));
}

/**
 * Answer the dialog. Called by the dialog's three buttons.
 * `stopTasks` is true only for the "停止所有任务并退出" path.
 */
export async function answerCloseRequest(
  decision: 'cancel' | 'allow-background' | 'allow-stop',
): Promise<void> {
  if (decision === 'cancel') {
    store.dispatch(closeConfirmationSlice.actions.dismiss());
    await invoke('confirm_close_window', { args: { allow: false } });
    return;
  }
  const stopTasks = decision === 'allow-stop';
  if (stopTasks) {
    // Abort every active task. Each call is fire-and-forget — the
    // registry's `aborter` was registered when the task started
    // and signals the in-flight prompt to stop. After this loop
    // the registry's `activeCount` should be 0 (or dropping to 0
    // as the post-abort finish() calls land).
    for (const sessionId of chatTaskRegistry.listActiveSessions()) {
      chatTaskRegistry.abort(sessionId);
    }
  }
  store.dispatch(closeConfirmationSlice.actions.dismiss());
  await invoke('confirm_close_window', {
    args: { allow: true, stopTasks },
  });
}
