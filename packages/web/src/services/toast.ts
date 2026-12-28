/**
 * services/toast.ts — 全局轻提示的统一出口（v1.0.33）。
 *
 * `AppToastHost` 是 `app:showToast` 事件的**唯一消费者**（见
 * `components/common/AppToastHost.tsx`）。此前只有登录回调那一条链路
 * 在 dispatch 这个事件，所以别处想提示只能各写各的 —— 这里收口。
 *
 * 用法：`showAppToast('审批超时，工具已被拦截', 'error')`
 */
export type AppToastKind = 'info' | 'error';

export function showAppToast(message: string, kind: AppToastKind = 'info'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('app:showToast', { detail: { message, kind } }),
  );
}
