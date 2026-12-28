/**
 * services/confirmService.ts —— v1.0.35 / plan 131 W4
 *
 * 「确认一下再执行」的**唯一**入口（`safeConfirm`）+ 应用内确认弹窗的**唯一**队列。
 *
 * ── 为什么需要它（现场取证）──────────────────────────────────────────────
 *   1. ⭐ **桌面端 `window.confirm` 不可用**：
 *      wry 0.55 的 `WryWebViewUIDelegate`
 *      （`wry-0.55.0/src/wkwebview/class/wry_web_view_ui_delegate.rs`）
 *      **只实现了** `run_file_upload_panel` / `request_media_capture_permission` /
 *      `create_web_view_for_navigation_action` —— **没有实现**
 *      `runJavaScriptConfirmPanel…` ⇒ WKWebView **不弹面板**，
 *      `window.confirm()` 直接返回 `false`。
 *      ⇒ 仓库里「任务中心」「组织任务」用 `window.confirm` 的删除/触发
 *      **在桌面端点了没反应**（本仓 `right-panel.tsx` 的注释已写明
 *      「桌面端 WKWebView 不实现 `alert` panel（wry 0.55）」—— 同一机制）。
 *   2. ⭐ **原生 `@tauri-apps/plugin-dialog` 的 `confirm` 会炸**：
 *      Tauri v2 的 ACL 判定（`tauri-2.11.0/src/ipc/authority.rs:58`
 *      `Origin::matches`）要求当前 origin 在 `capabilities[].remote.urls` 里；
 *      不在 ⇒ `Command plugin:dialog|confirm not allowed by ACL` ⇒
 *      **Promise 拒绝** ⇒ 调用方没 catch ⇒ **未捕获拒绝**（E3 崩溃）。
 *      （用户 2026-11-18 的崩溃报告就是它。）
 *
 * ⇒ 所以：**原生面板（好看，能用就用）→ 应用内弹窗（永远可用）→ 永不抛**。
 *
 * ── 单一机制 ─────────────────────────────────────────────────────────────
 *   · 应用内弹窗只有一个队列（`confirmService`）⇒ 不会出现两个确认框抢层级。
 *   · 弹窗只有**一个**渲染宿主（`components/common/ConfirmDialog.tsx`）。
 *
 * @module services/confirmService
 */
import { isTauriMode } from './tauri';

/** 确认框的语义（决定配色）。 */
export type ConfirmKind = 'info' | 'warning' | 'danger';

/** 确认框选项。 */
export interface ConfirmOptions {
  title?: string;
  kind?: ConfirmKind;
  /** 确认按钮文案。 */
  confirmLabel?: string;
  /** 取消按钮文案。 */
  cancelLabel?: string;
}

/** 一个待确认的请求。 */
export interface ConfirmRequest {
  id: string;
  message: string;
  options: ConfirmOptions;
}

type Resolver = (ok: boolean) => void;
type Listener = (request: ConfirmRequest | null) => void;

const queue: ConfirmRequest[] = [];
const resolvers = new Map<string, Resolver>();
const listeners = new Set<Listener>();

/**
 * ⭐ 原生对话框是否已判定「不可用」。
 *
 * 判一次就记住 ⇒ 不会每次都撞一次 ACL 拒绝 + 一条 warn。
 */
let nativeDialogBroken = false;

/** 当前队首（渲染宿主用）。 */
export function getActiveConfirm(): ConfirmRequest | null {
  return queue[0] ?? null;
}

/** 订阅队列变化（渲染宿主用；返回取消订阅函数）。 */
export function subscribeConfirm(listener: Listener): () => void {
  listeners.add(listener);
  listener(getActiveConfirm());
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  const head = getActiveConfirm();
  for (const listener of listeners) {
    try {
      listener(head);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[confirm] 订阅者抛错:', err);
    }
  }
}

/**
 * ⭐ 弹一个**应用内**确认框，返回用户的决定。
 *
 * ⚠️ 队列：一次只显示一个（后来的排队）⇒ 不会出现两个确认框叠在一起。
 */
export function requestConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  const id = `cf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<boolean>(resolve => {
    queue.push({ id, message: String(message ?? ''), options });
    resolvers.set(id, resolve);
    notify();
  });
}

/**
 * ⭐ 结算一个确认框（渲染宿主调）。
 *
 * @param ok 用户的选择。
 */
export function resolveConfirm(id: string, ok: boolean): void {
  const resolver = resolvers.get(id);
  if (!resolver) return;
  resolvers.delete(id);
  const index = queue.findIndex(item => item.id === id);
  if (index >= 0) queue.splice(index, 1);
  notify();
  resolver(ok);
}

/** 测试 seam：清空队列（全部按「取消」结算）。 */
export function _resetConfirmServiceForTests(): void {
  for (const resolver of resolvers.values()) resolver(false);
  resolvers.clear();
  queue.length = 0;
  nativeDialogBroken = false;
  notify();
}

/**
 * ⭐⭐ **确认一下再执行**（全仓唯一的确认入口）。
 *
 * 顺序：
 *   1. Tauri 形态 ⇒ 原生 `plugin-dialog` 的 `confirm`（**好看**）；
 *      一旦失败（ACL 拒绝 / 插件不可用）⇒ **记住** ⇒ 之后直接走 ②。
 *   2. 浏览器形态 ⇒ `window.confirm`（浏览器里它是可用的）。
 *   3. 兜底 ⇒ **应用内**确认弹窗（**任何形态都可用**）。
 *
 * ⚠️ **绝不抛**：确认框挂掉不该把业务流程带崩 ⇒ 最差返回 `false`（= 不执行破坏性操作）。
 */
export async function safeConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  if (isTauriMode() && !nativeDialogBroken) {
    try {
      const { confirm } = await import('@tauri-apps/plugin-dialog');
      return await confirm(message, {
        title: options.title ?? '请确认',
        kind: options.kind === 'danger' ? 'warning' : (options.kind ?? 'info'),
      });
    } catch (err) {
      // ⭐ 记一笔：这条 warn 会进崩溃上下文的「最近日志」⇒ 下次能看见。
      // eslint-disable-next-line no-console
      console.warn('[confirm] 原生确认框不可用（改用应用内弹窗）:', err);
      nativeDialogBroken = true;
    }
  } else if (!isTauriMode() && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    try {
      return window.confirm(message);
    } catch {
      // 落到应用内弹窗。
    }
  }
  try {
    return await requestConfirm(message, options);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[confirm] 应用内确认框失败:', err);
    return false;
  }
}
