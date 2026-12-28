/**
 * services/http/ddnHubApi.ts —— 打 ddn-hub 的**信封语义**与请求封装（plan 141 抽出）。
 *
 * ── 为什么把它抽出来 ────────────────────────────────────────────────────
 * plan 141 要新增「客户端专用凭证」的交换端点（`/api/v1/desktop-auth/*`），
 * 它和 `services/accountBridge.ts` 打的是**同一个服务**、吃**同一种信封**
 * （`{ status: 0 | success: true, data, msg }`）。
 * ⇒ 若在客户端凭证模块里再写一份「成功判定 + 错误取文案 + 发请求」，
 * 就是本仓反复踩的**同一机制两份实现**（违 coding-standards §10）。
 * ⇒ 这里把「信封语义 + 请求封装」收成**唯一一份**，两边都 import 它。
 *
 * ⭐ 传输仍然是 `services/http/accountFetch`（sidecar 代理，唯一出口）——
 *   本模块**不**自己碰 `fetch`，也不碰 `proxy_http_request`
 *   （否则会踩 `services/http/__tests__/noRawAccountFetch.test.ts` 的②号闸门）。
 *
 * @module services/http/ddnHubApi
 */

import { accountFetch } from './accountFetch';

/** ddn-hub 的统一响应信封。 */
export interface DdnHubApiEnvelope<T> {
  success?: boolean;
  status?: number;
  message?: string;
  msg?: string;
  error?: string;
  data?: T;
}

const normalizeText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

/**
 * 这份信封算「成功」吗？
 *
 * ⚠️ **两种形状都算成功**，因为 ddn-hub 仓库里两种都在用：
 * · `BaseController.success()` ⇒ `{ status: 0, msg, data }`
 * · 部分控制器 ⇒ `{ success: true, data }`
 * 只认一种会让另一半调用点**永远拿不到数据**（而不会报错 ⇒ 恒静默）。
 */
export const isSuccessEnvelope = <T>(
  payload: DdnHubApiEnvelope<T> | null | undefined,
): payload is DdnHubApiEnvelope<T> => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  return payload.success === true || payload.status === 0;
};

/**
 * 从信封里取一句**能给人看**的失败原因。
 *
 * 顺序：`message` → `error` → 调用方给的兜底。
 * ⚠️ `msg` 是 ddn-hub `BaseController.success()` 的字段名（见
 *   `services/issues/issueClient.ts` 的既有口径）⇒ 一并读，
 *   否则用 `msg` 的端点会退化成一句「HTTP 500」。
 */
export const getEnvelopeMessage = (
  payload: unknown,
  fallback: string,
): string => {
  if (!payload || typeof payload !== 'object') {
    return fallback;
  }
  const record = payload as Record<string, unknown>;
  return (
    normalizeText(record.message)
    || normalizeText(record.msg)
    || normalizeText(record.error)
    || fallback
  );
};

export interface DdnHubRequestOptions {
  baseUrl: string;
  path: string;
  method?: 'GET' | 'POST';
  token?: string;
  body?: Record<string, unknown>;
  fallbackMessage: string;
}

/**
 * 打 ddn-hub 一次，**成功时返回 `data`，失败时抛**。
 *
 * ⚠️ 出网走 `accountFetch`（sidecar 代理）⇒ 绕开 CORS 预检
 *   （见 `services/http/accountFetch.ts` 顶部的真机取证）。
 */
export const requestDdnHub = async <T>(options: DdnHubRequestOptions): Promise<T> => {
  const headers: Record<string, string> = {};
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await accountFetch({
    url: `${options.baseUrl}${options.path}`,
    method: options.method ?? 'GET',
    headers,
    body: options.body,
  });

  const payload = (res.json ?? null) as DdnHubApiEnvelope<T> | null;
  if (!res.ok || !isSuccessEnvelope(payload)) {
    // 优先用传输层带回来的**真实**错误（代理打不通 / 超时 / 不是 JSON），
    // 拿不到才退回调用方给的兜底文案。
    throw new Error(getEnvelopeMessage(payload, res.error || options.fallbackMessage));
  }

  return (payload.data ?? null) as T;
};
