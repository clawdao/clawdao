/**
 * features/notifications/notificationTarget.ts —— 通知的「端定向」契约镜像（plan 130）
 *
 * ── 用户的判据（2026-11-18 截图批注，原话）──────────────────────────────
 *   「应该是当前客户端应该收到的信息……只要通知**以分发客户端**，
 *     且**客户端 UID 在通知之列**就可以」
 *
 * ⇒ 拆成**两个都必须成立**的条件：
 *   ① 通知声明了「面向客户端」（`target.channels` 含 `client`）；
 *   ② 本机客户端 UID 在通知的定向名单里（`target.clientUids`；为空 = 广播）。
 *
 * ⭐ **契约的定义权在服务端**（ddn-hub plan 025 §1.2 = 冻结表）⇒
 *   本文件只**镜像**那份契约，**不另立一份**（跨仓纪律：契约跟着实现权走）。
 *   ⭐ 冻结表（服务端侧权威）：
 *     `target = NULL`                                      ⇒ 网站向 ⇒ 客户端不可见
 *     `target = { channels: ['client'], clientUids: [] }`  ⇒ 广播给所有客户端
 *     `target = { channels: ['client'], clientUids: [uid]}`⇒ 只给名单内
 *     `target = { channels: ['website','client'], … }`     ⇒ 两端都发
 *
 * ── 为什么客户端还要再判一次（而不是全信服务端）──────────────────────────
 * 桌面端与 ddn-hub **独立发版** ⇒ 旧服务端会**忽略** `clientUid` 参数，
 * 于是把官网向通知原样返回 ⇒ 客户端若不自己判，面板里又会变成
 * 「一堆官网通知」（这正是用户 2026-11-18 截图里看到的那个问题）。
 * ⇒ **本地兜底判定：fail-closed**（拿不到 UID / 没有 target ⇒ 一律不给看）。
 *
 * ⚠️ 这是**服务端契约的镜像**，不是第二份判据：
 *   服务端那份在 `lib/notice-target.js`，由服务端契约用例表钉住；
 *   本文件那份由 `__tests__/notificationTarget.test.ts` 用**同一组用例**钉住。
 *
 * @module features/notifications/notificationTarget
 */

/** 渠道名：客户端（与服务端 `lib/notice-target.js` 的 `CLIENT_CHANNEL` 一致）。 */
export const CLIENT_TARGET_CHANNEL = 'client';

/** 通知的端定向信息（服务端 `notice_notifications.target` 列的形状）。 */
export interface NotificationTarget {
  /** 面向哪些端：`website` / `client`。 */
  channels?: string[] | null;
  /** 定向到哪些客户端 UID（空 / 缺省 = 广播给所有客户端）。 */
  clientUids?: string[] | null;
}

/**
 * 客户端标识（CID）的形态（= `client_installations.client_id`
 * = 本机 `identity.json` 的 `clientId`）。
 *
 * ⚠️ 镜像服务端 `lib/notice-target.js` 的 `CLIENT_UID_RE`（服务端侧是权威）。
 * ⚠️ **正则本身不用改**（UUID 形态没变）⇒ 但**本文件是客户端侧的唯一一份**
 *   （别再复制第二份；`notificationTarget.test.ts` 用与服务端同一组用例钉住它）。
 */
const CLIENT_UID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 归一化客户端 UID（小写 UUID；非法 ⇒ `null`）。
 *
 * ⚠️ **非法 UID 一律判无效**（fail-closed）—— 拿不到合法身份就不给看。
 */
export function normalizeClientUid(value?: string | null): string | null {
  const clean = String(value ?? '').trim().toLowerCase();
  return CLIENT_UID_RE.test(clean) ? clean : null;
}

/**
 * 这条通知是不是发给「本客户端」的。
 *
 * @param notification 服务端返回的通知（读它的 `target`）
 * @param clientUid 本机客户端 UID
 * @returns `true` = 该显示
 */
export function isTargetedToClient(
  notification: { target?: NotificationTarget | null } | null | undefined,
  clientUid?: string | null,
): boolean {
  const target = notification?.target;
  if (!target || typeof target !== 'object') {
    // 没有定向信息 ⇒ 网站向（历史默认）⇒ **不给看**。
    return false;
  }

  const channels = Array.isArray(target.channels)
    ? target.channels.map(c => String(c ?? '').trim().toLowerCase())
    : [];
  if (!channels.includes(CLIENT_TARGET_CHANNEL)) {
    return false;
  }

  const uid = normalizeClientUid(clientUid);
  if (!uid) {
    return false;
  }

  const clientUids = Array.isArray(target.clientUids)
    ? target.clientUids.map(u => String(u ?? '').trim().toLowerCase()).filter(Boolean)
    : [];

  // 名单为空 / 缺省 ⇒ 广播给所有客户端。
  if (clientUids.length === 0) {
    return true;
  }

  return clientUids.includes(uid);
}
