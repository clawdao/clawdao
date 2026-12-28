/**
 * ceoSessionDelete.ts — 「删除 CEO 会话」的**唯一**业务流程（v1.0.34）。
 *
 * ── 为什么把它从 right-panel.tsx 里抽出来 ──────────────────────────────
 *   `right-panel.tsx` 有 1200+ 行、依赖十来个 slice ⇒ 「删除了失败会不会
 *   有提示」这种**行为**在里面**没法断言**（渲染成本高于被测对象）。
 *   而这个 bug 的性质恰恰是「**失败路径不可见**」，所以必须有一个能
 *   注入依赖、能断言「失败时到底调了什么」的量具。
 *
 * ── 被修掉的那个 bug（用户实测：老板页右栏「会话」的垃圾桶点了没反应）────
 *   删除请求失败时，旧实现只调 `alert(...)`。但桌面端是 Tauri macOS
 *   WKWebView（wry 0.55）—— **它没有实现 `runJavaScriptAlertPanel`**
 *   ⇒ `alert` 是**静默 no-op** ⇒ 用户看到的「无响应」= 失败信息被吞掉。
 *   而且旧实现没给这个 DELETE 任何超时 ⇒ 请求挂住时连「失败」都不会来。
 *   ⇒ 现在：① 请求 10s 硬超时；② 失败走 `showAppToast(msg, 'error')`
 *      （`AppToastHost` 是本仓**唯一**的提示出口）+ `console.error` 留证据。
 *
 * ⭐ 成功路径的**磁盘优先顺序不变**：先等 DELETE 落盘，再删内存行。
 *   反过来做的话，请求失败/被立刻刷新打断时，下一次启动
 *   `restoreCeoChatFromDisk` 会把那条会话**复活**（老 bug 的成因）。
 *
 * @module stage/components/ceoSessionDelete
 */

/**
 * 删除请求的硬上限。10s 是「失败要**看得见**」与「慢网络也别误报」的折中：
 * 连不上 sidecar / 请求挂住 ⇒ 10 秒后一定会变成一条 toast，而不是永远静默。
 */
export const DELETE_CEO_SESSION_TIMEOUT_MS = 10_000;

export interface DeleteCeoSessionDeps {
  /** 落盘删除（`services/http/gatewayService.deleteSessionOnDisk`）。 */
  deleteSessionOnDisk: (
    sessionKey: string,
    options?: { timeoutMs?: number },
  ) => Promise<unknown>;
  /** FE session id → sidecar sessionKey（唯一来源 `sessionIdentity`）。 */
  toCeoSessionKey: (sessionId: string) => string;
  /** 删掉内存里的那一行（`deleteSession` action 的 dispatch）。 */
  dispatchDelete: (sessionId: string) => void;
  /** 覆盖持久化的置顶 id 列表（删掉的会话不能继续留在里面）。 */
  persistPinnedIds: (next: string[]) => void;
  /** 用户可见的提示出口（`services/toast.showAppToast`）。 */
  showToast: (message: string, kind: 'info' | 'error') => void;
  /** 失败时留证据的出口（默认 `console.error`；测试可注入 spy）。 */
  logError?: (...args: unknown[]) => void;
}

export interface DeleteCeoSessionParams {
  sessionId: string;
  isPinned: boolean;
  /** 当前完整的置顶 id 列表（成功且 isPinned 时才会写回）。 */
  pinnedIds: string[];
}

/**
 * @returns `true` = 删除成功；`false` = 失败（**已经**给用户发了 error toast）。
 *
 * ⚠️ 这个函数**自己吞掉**异常，不向调用方抛 —— 调用方的 `finally` 只负责
 *    清「删除中」状态，不应该再处理错误（否则又会走到某个静默分支）。
 */
export async function deleteCeoSessionWithFeedback(
  params: DeleteCeoSessionParams,
  deps: DeleteCeoSessionDeps,
): Promise<boolean> {
  const { sessionId, isPinned, pinnedIds } = params;
  try {
    await deps.deleteSessionOnDisk(deps.toCeoSessionKey(sessionId), {
      timeoutMs: DELETE_CEO_SESSION_TIMEOUT_MS,
    });
    deps.dispatchDelete(sessionId);
    if (isPinned) {
      deps.persistPinnedIds(pinnedIds.filter((id) => id !== sessionId));
    }
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    (deps.logError ?? console.error)('[ceo-session] 删除会话失败', err);
    // ⭐ 这里是本 bug 的修复点：**可见的错误出口**。
    //   不要再改回 `alert(...)` —— WKWebView 不实现 alert panel ⇒ 静默。
    deps.showToast(`删除会话失败：${msg}`, 'error');
    return false;
  }
}
