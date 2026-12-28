/**
 * features/notifications/notificationClient.ts —— ddn-hub「通知中心」的数据层（plan 127 / plan 130）
 *
 * ── 这不是新功能，是「把服务端已有的东西接过来」──────────────────────────
 * ddn-hub **服务端**早就有完整的通知模块
 * （`server/app/service/notice/notification.js` + `server/app/controller/notice/notification.js`），
 * website 端也早有铃铛（`website/src/components/NotificationBell/index.tsx`）。
 * ⇒ 本文件只做一件事：**按桌面端的方式调用那套既有接口**。
 *
 * ── 传输：必须走 `accountFetch`（仓内唯一出口）───────────────────────────
 * 桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在 `limschain.com`
 * ⇒ 跨源 + 带 `Authorization` ⇒ 必须先过 CORS 预检 ⇒ 服务端不回 ACAO
 * ⇒ **预检就挂，真实请求压根发不出去**（界面只看到「Failed to fetch」）。
 * ⇒ 走 sidecar 代理（`services/http/accountFetch.ts`，plan 119）—— 全仓**只有这一份**
 *   传输实现；守卫 `services/http/__tests__/noRawAccountFetch.test.ts` 盯着。
 *
 * ── 响应信封 ────────────────────────────────────────────────────────────
 * ddn-hub `BaseController.success()` ⇒ `{ status: 0, msg, data }`
 * ⇒ 判据用 `status !== 0`（与 `services/issues/issueClient.ts` 同口径）。
 *
 * ── ⭐ 字段名以**服务端实现**为准（plan 127 §0 E7 / E8）────────────────────
 * · 列表：服务端给 `items`（website 端读的是 `.list` ⇒ website 列表恒空）；
 * · 未读数：服务端给 `total`（website 端读的是 `.count` ⇒ website 角标恒为 0）。
 * ⇒ 本文件以服务端为准，并保留 `list` / `count` 作为**回落**（服务端改字段名时
 *   不至于让桌面端整片空白）。**照抄 website 的前端代码会把这两个 bug 一起搬过来。**
 *
 * ── ⭐ plan 130：请求带 `clientUid`（端定向作用域）───────────────────────
 * 用户 2026-11-18 批注：「这里显示的都是官网才应该处理的通知，不对」。
 * ⇒ 桌面端只请求**定向到本机**的通知（服务端契约见 ddn-hub plan 025 §1.2）。
 * ⇒ `clientUid` = 本机 `identity.json` 的 `clientId`（CID；`services/clientIdentity.ts`）。
 *   ⚠️ `clientUid` 是**服务端的 query 参数名**（ddn-hub 契约）⇒ 不改；
 *     客户端这一侧的值是本机 CID（v1.0.37 / plan 161 §7.5）。
 * ⚠️ **服务端与服务端独立发版** ⇒ 旧服务端会忽略 `clientUid` ⇒
 *   所以响应里读 `scope`（服务端回声）判断「服务端是否真的收窄了」，
 *   本地再兜底过滤一次（`notificationTarget.ts`）。
 *
 * @module features/notifications/notificationClient
 */

import { accountBridgeService, getDdnHubAuthHeaders } from '../../services/accountBridge';
import { getAccountBaseUrl, getDdnHubAdminBaseUrl } from '../../services/ddnHubConfig';
import { accountFetch } from '../../services/http/accountFetch';
import type { NotificationTarget } from './notificationTarget';

/** 通知列表端点（服务端 `controller/notice/notification.js`）。 */
const NOTIFICATIONS_PATH = '/api/v1/notice/notifications';

/** website 的「我的通知」页（`website/config/routes/user.ts` → `path: 'notifications'`）。 */
export const NOTIFICATIONS_PAGE_PATH = '/user/notifications';

/** 服务端作用域回声：已按客户端 UID 收窄（服务端 `lib/notice-target.js`）。 */
export const SCOPE_CLIENT = 'client';

/** 单条通知（服务端 `model/notice_notification.js` 的列，**只声明我们真用到的**）。 */
export interface DdnHubNotification {
  id: number;
  title: string;
  content?: string | null;
  type?: string | null;
  category?: string | null;
  priority?: string | null;
  isRead: boolean;
  /** 服务端写好的 website 相对路径（如 `/posts/12`）；可能为空。 */
  actionUrl?: string | null;
  relatedId?: string | null;
  daoId?: string | null;
  metadata?: Record<string, unknown> | null;
  /**
   * ⭐ plan 130 —— 端定向信息（服务端 `notice_notifications.target` 列）。
   * · `null` / 缺省 ⇒ **网站向** ⇒ 客户端**不显示**；
   * · `channels` 含 `client` ⇒ 面向客户端；
   * · `clientUids` 为空 / 缺省 ⇒ 广播；否则只给名单内的客户端。
   */
  target?: NotificationTarget | null;
  createdAt?: string | null;
}

/** 通知列表（服务端返回 `{ items, total, page, pageSize, scope }`）。 */
export interface DdnHubNotificationList {
  items: DdnHubNotification[];
  total: number;
  /**
   * 服务端是否**真的**按客户端 UID 收窄了（响应里 `scope === 'client'`）。
   * ⚠️ 旧服务端没有 `scope` ⇒ `false` ⇒ 上层改用「已取到的列表」本地计数。
   */
  scoped: boolean;
}

/** 未读数（服务端返回 `{ total, scope }`）。 */
export interface UnreadCountResult {
  total: number;
  /** 同上：服务端是否真的收窄了作用域。 */
  scoped: boolean;
}

/** ddn-hub 的响应信封。 */
interface Envelope<T> {
  status?: number;
  msg?: string;
  message?: string;
  data?: T;
}

/** 没登录 / 凭证过期（服务端 401）。 */
export class NotificationAuthRequiredError extends Error {
  constructor() {
    super('需要登录 ddn-hub 账号');
    this.name = 'NotificationAuthRequiredError';
  }
}

/**
 * 打 ddn-hub 通知接口。
 *
 * ⚠️ **不自己读凭证**：`getDdnHubAuthHeaders()` 是 ADR-045 规定的**唯一**凭证入口
 *   （渲染层直接读 `store.bin` / `localStorage` 会静默拿到空串 ⇒ 服务端 401 ⇒
 *   界面还显示「已连接」—— 本仓踩过）。
 */
async function request<T>(path: string, method: 'GET' | 'PUT' = 'GET'): Promise<T> {
  const auth = await getDdnHubAuthHeaders();
  if (!auth.Authorization) {
    throw new NotificationAuthRequiredError();
  }

  const result = await accountFetch({
    url: `${getAccountBaseUrl()}${path}`,
    method,
    headers: auth,
  });

  const payload = (result.json as Envelope<T> | null) ?? null;
  if (result.status === 401) {
    // ⭐⭐ plan 141 —— 带凭证却收到 401 ⇒ 凭证**真的失效了** ⇒ 走唯一的降级入口
    //   （清会话 + 提示一次）⇒ 顶栏不再写「已连接」，用户也知道该重新登录。
    //   ⚠️ 上面那个「没有 Authorization」的分支**不**降级：那不是「失效」，
    //   是「本来就没登录」⇒ 不该弹「登录已失效」。
    void accountBridgeService.handleAuthFailure();
    throw new NotificationAuthRequiredError();
  }
  if (result.status < 200 || result.status >= 300 || !payload || payload.status !== 0) {
    throw new Error(
      payload?.msg || payload?.message || result.error || `HTTP ${result.status}`,
    );
  }

  return payload.data as T;
}

/** 把客户端 UID 写进查询参数（没有就**不带这个参数**）。 */
function appendClientUid(params: URLSearchParams, clientUid?: string | null): void {
  const uid = (clientUid ?? '').trim();
  if (uid) {
    params.set('clientUid', uid);
  }
}

/** 读服务端的作用域回声（旧服务端没有 ⇒ `false`）。 */
function readScoped(data: { scope?: unknown } | null | undefined): boolean {
  return String(data?.scope ?? '') === SCOPE_CLIENT;
}

/**
 * 通知列表。
 *
 * ⭐ **按客户端作用域取**（plan 130）：带 `clientUid` ⇒ 服务端只返回
 *   「以分发客户端 + 本机 UID 在名单里」的那些（服务端契约 = ddn-hub plan 025 §1.2）。
 *
 * @param query `clientUid`（本机客户端 UID）/ `page` / `pageSize` / `isRead`
 */
export async function listNotifications(query: {
  clientUid?: string | null;
  page?: number;
  pageSize?: number;
  /** 只看未读 / 只看已读；缺省 = 全部。 */
  isRead?: boolean;
} = {}): Promise<DdnHubNotificationList> {
  const params = new URLSearchParams();
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? 20));
  if (typeof query.isRead === 'boolean') {
    params.set('isRead', String(query.isRead));
  }
  appendClientUid(params, query.clientUid);

  const data = await request<{
    items?: DdnHubNotification[];
    /** 回落：website 端用的字段名（服务端当前给的是 `items`）。 */
    list?: DdnHubNotification[];
    total?: number;
    scope?: string;
  }>(`${NOTIFICATIONS_PATH}?${params.toString()}`);

  const items = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.list)
      ? data.list
      : [];
  const total = Number(data?.total);

  return {
    items,
    total: Number.isFinite(total) ? total : items.length,
    scoped: readScoped(data),
  };
}

/**
 * 未读通知数。
 *
 * ⚠️ 服务端给的是 `{ total }`（见文件头 E7）⇒ website 端读 `.count` 读不到 ⇒ 角标恒 0。
 *
 * @param query `clientUid` —— 客户端作用域（与列表同口径 ⇒ 角标不会比列表多）
 */
export async function fetchUnreadCount(query: {
  clientUid?: string | null;
} = {}): Promise<UnreadCountResult> {
  const auth = await getDdnHubAuthHeaders();
  // 未登录 ⇒ 服务端会回 `{ total: 0 }`，但**压根没必要发这一枪**。
  if (!auth.Authorization) {
    return { total: 0, scoped: false };
  }

  const params = new URLSearchParams();
  appendClientUid(params, query.clientUid);
  const queryString = params.toString();

  const data = await request<{ total?: number; count?: number; scope?: string }>(
    `${NOTIFICATIONS_PATH}/unread/count${queryString ? `?${queryString}` : ''}`,
  );
  const raw = data?.total ?? data?.count;
  const value = Number(raw);

  return {
    total: Number.isFinite(value) ? value : 0,
    scoped: readScoped(data),
  };
}

/** 把单条通知标记为已读。 */
export async function markNotificationRead(id: number): Promise<void> {
  await request(`${NOTIFICATIONS_PATH}/${encodeURIComponent(String(id))}/read`, 'PUT');
}

/**
 * 标记全部通知为已读，返回服务端报告的受影响条数。
 *
 * ⭐ plan 130：必须带 `clientUid` ⇒ 只把**定向到本客户端**的通知标已读
 *   （不带的话会把官网向通知也标掉 —— 那是用户在官网那边的事）。
 */
export async function markAllNotificationsRead(query: {
  clientUid?: string | null;
} = {}): Promise<number> {
  const params = new URLSearchParams();
  appendClientUid(params, query.clientUid);
  const queryString = params.toString();

  const data = await request<{ affectedCount?: number }>(
    `${NOTIFICATIONS_PATH}/read-all${queryString ? `?${queryString}` : ''}`,
    'PUT',
  );
  const value = Number(data?.affectedCount);

  return Number.isFinite(value) ? value : 0;
}

/**
 * 通知点击的落点 —— **一律落到 ddn-hub website**（桌面端没有对应的内部路由）。
 *
 * · `actionUrl` 是服务端写好的 website 相对路径（`/posts/:id`、`/issues/:publicNo`…）
 *   ⇒ 拼 website 基址；
 * · `actionUrl` 缺失 ⇒ 落到「我的通知」列表页。
 *
 * ⚠️ **不解析 `metadata.routeAction`**：那张「routeAction → website 路由」的映射表
 *   住在 **ddn-hub website 仓**（`NotificationPopover` 的 `buildWebRoute`）
 *   ⇒ 客户端复制一份 = 第二份实现（违 coding-standards §10 单一机制）。
 */
export function resolveNotificationUrl(
  notification: Pick<DdnHubNotification, 'actionUrl'>,
): string {
  const websiteBase = getDdnHubAdminBaseUrl().replace(/\/+$/, '');
  const actionUrl = (notification.actionUrl ?? '').trim();

  if (!actionUrl) {
    return `${websiteBase}${NOTIFICATIONS_PAGE_PATH}`;
  }
  if (/^https?:\/\//i.test(actionUrl)) {
    return actionUrl;
  }

  return `${websiteBase}${actionUrl.startsWith('/') ? '' : '/'}${actionUrl}`;
}
