/**
 * `server/context-tools-cache.ts` —— v1.0.39 / plan 171 D2：
 * **按会话缓存的 tools 清单**（provider 真正收到的那份）。
 *
 * ## 为什么需要它（plan 171 §2 D2）
 *
 * provider 的超窗判定是按 **`prompt + tools`** 算的（tools schema 每次请求
 * 都要整份重发），而扩展的 `context` 钩子**拿不到工具清单**
 * （`ExtensionContext` 里没有 tools）⇒ 唯一可靠的来源是
 * `before_provider_request` 钩子里的**请求载荷**。
 *
 * ⇒ 该钩子量出 tools 后**按会话缓存**（key = `ctx.sessionManager.getSessionId()`），
 *   `context` 钩子取缓存值参与**估算**与**目标水位**计算。
 *
 * ## ⚠️ 顺序
 *
 * 同一次请求里 `context` **先于** `before_provider_request`
 * ⇒ **首个请求用上一次观测值**（工具集在会话内稳定 ⇒ 误差可控）；
 * 会话的**第一次**请求无缓存 ⇒ 按 0 计入（此时由 D1 修好的窗口兜底）。
 *
 * ## 单独成模块的原因（coding-standards §1.1）
 *
 * 「缓存」与「裁剪」是**两件事** ⇒ 不塞进 `context-guard.ts`（那个文件已经
 * 背着扩展本体 + 两个纯函数 + 一堆阈值常量）。
 *
 * @module server/context-tools-cache
 */

import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

/** 会话 id → tools 清单（provider 请求载荷里的那份）。 */
const sessionToolsCache = new Map<string, unknown[]>();

/** 记下某个会话这一轮用的 tools 清单（空 ⇒ 清掉缓存）。 */
export function rememberSessionTools(sessionId: string, tools: unknown): void {
  if (!sessionId) return;
  if (Array.isArray(tools) && tools.length > 0) {
    sessionToolsCache.set(sessionId, tools);
  } else {
    sessionToolsCache.delete(sessionId);
  }
}

/** 取某个会话缓存的 tools 清单（没有 ⇒ `undefined` ⇒ 按 0 计入）。 */
export function readSessionTools(sessionId: string | undefined): unknown[] | undefined {
  if (!sessionId) return undefined;
  return sessionToolsCache.get(sessionId);
}

/**
 * 从扩展上下文里取当前会话缓存的 tools 清单。
 *
 * ⚠️ 取不到（没有 sessionManager / 抛了）⇒ `undefined` ⇒ 按 0 计入
 *    （宁可低估也不让护栏挂掉）。
 */
export function readSessionToolsForContext(ctx: ExtensionContext | undefined): unknown[] | undefined {
  try {
    const sessionId = ctx?.sessionManager?.getSessionId?.();
    return readSessionTools(sessionId);
  } catch {
    return undefined;
  }
}

/** 仅测试用：清空缓存。 */
export function __resetSessionToolsCacheForTests(): void {
  sessionToolsCache.clear();
}
