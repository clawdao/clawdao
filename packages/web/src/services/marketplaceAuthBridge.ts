/**
 * marketplaceAuthBridge —— 应用市场 webview（ddn-hub）与**客户端**之间的授权握手。
 *
 * Planning: clawdao docs/plans/v1/v1.0.36/142-marketplace-webview-client-login.md
 *
 * ── 为什么需要这一层 ────────────────────────────────────────────────────────
 *
 * 「应用 → 发现」这一页是**嵌在桌面端里的 webview**（ddn-hub 应用市场，
 * 见 `apps/marketplace/ddn-hub-marketplace.tsx`）。用户在里面点「安装」时，
 * ddn-hub 需要身份（付费/积分安装要调后端 API，DAO 上下文也是后端强制的）。
 *
 * ⚠️ **原来的行为是一条断链**：
 *
 *   1. 客户端**从来没把身份带进 webview** ——
 *      `DdnHubMarketplaceView` 用 `useSelector((s: any) => s.account)` 取 token，
 *      而 **redux store 里根本没有 `account` 这个 slice**
 *      （见 `store/index.ts` 的 reducer 列表）⇒ `account` 恒为 `undefined`
 *      ⇒ iframe URL 永远不带 `token` / `daoId` ⇒ webview 永远是匿名访客。
 *   2. 于是 ddn-hub 把用户领到**它自己的** `/auth/login` ——
 *      那是**网页会话**登录，客户端的 `auth_state.ddnHub` 一无所知
 *      ⇒ 「在 webview 里登录了，客户端却还是未登录」。
 *   3. ddn-hub 那 4 个市场页面的 DAO 取值又取自 `currentUser?.daoId`
 *      —— 而**服务端会话接口从不返回这个字段**（它给的是 `currentDaoId`）
 *      ⇒ 付费/积分安装分支必然报「缺少 DAO 信息」。
 *
 * ⇒ 本模块把这条链补上：**webview 的登录必须同时把客户端也登上**。
 *
 * ── 协议（父窗口 = 客户端，iframe = ddn-hub）──────────────────────────────
 *
 *   iframe → 父：`clawdao-client-auth-required`
 *              「我这儿要登录了」—— webview 不自己开浏览器登录，
 *              而是**请客户端发起授权**（客户端才是 source of truth）。
 *
 *   父 → iframe：`clawdao-client-auth-grant`
 *              `{ state, deviceCode, port }` —— 一次性授权材料。
 *              `state` 是客户端生成的 CSRF 串（与网页登录同一份生命周期），
 *              `deviceCode` 是一次性取件码，`port` 是 Rust 起的 loopback 端口。
 *              webview 用自己的网页会话去服务端换一张**客户端专用凭证**，
 *              再把 `deviceCode` 投递到 loopback ⇒ 客户端换到自己的凭证。
 *              ⭐ **浏览器那张会话 JWT 永远不经过桌面端**（plan 141 的不变量）。
 *
 *   父 → iframe：`clawdao-client-session`
 *              `{ token, daoId }` —— 客户端已经登录时，把客户端的身份同步给
 *              webview（webview 侧存进自己的 localStorage）。
 *              这样「客户端已登录」时，webview **根本不需要再登录一次**。
 *
 *   iframe → 父：`clawdao-client-auth-delivered`
 *              `{ ok, message? }` —— 投递结果回报（成功/失败）。
 *
 * @module services/marketplaceAuthBridge
 */

import { invoke } from './tauri';
import { createDesktopAuthState, saveDesktopLoginState } from './desktopLoginState';
import { createDeviceCode } from './accountClientToken';
import { getDdnHubAdminBaseUrl } from './ddnHubConfig';

/* ------------------------------------------------------------ 消息类型 */

/** iframe → 父：webview 里的操作需要登录。 */
export const MARKETPLACE_MSG_AUTH_REQUIRED = 'clawdao-client-auth-required';
/** 父 → iframe：一次性授权材料（state + device_code + loopback 端口）。 */
export const MARKETPLACE_MSG_AUTH_GRANT = 'clawdao-client-auth-grant';
/** 父 → iframe：客户端已有身份 ⇒ 同步给 webview。 */
export const MARKETPLACE_MSG_CLIENT_SESSION = 'clawdao-client-session';
/** iframe → 父：授权材料投递结果。 */
export const MARKETPLACE_MSG_AUTH_DELIVERED = 'clawdao-client-auth-delivered';

/* ------------------------------------------------------------ 数据形状 */

/** 父 → iframe 的一次性授权材料。 */
export interface ClientAuthGrant {
  /** CSRF state（客户端生成，回调时校验）。 */
  state: string;
  /** 一次性取件码（webview 拿它去服务端换客户端专用凭证）。 */
  deviceCode: string;
  /** Rust 起的 loopback 端口（0 = 起不来 ⇒ webview 只能回落自己的登录）。 */
  port: number;
  /**
   * 生成时刻（毫秒）。
   *
   * ⭐ 用来判断「这份材料还能不能复用」：客户端的 CSRF state 只有
   *   **5 分钟** TTL（`services/desktopLoginState.ts`）⇒ 超过它之后
   *   再复用同一份 state，回调会被判「state 不匹配」⇒ 用户看到的是
   *   一句莫名其妙的「登录回调已过期」。
   *   ⇒ 过期就**换一份新的**（新的 state + 新的 device_code）。
   */
  createdAt: number;
}

/**
 * 一份授权材料**可以复用**的时间窗。
 *
 * 取 4 分钟（而不是 state 的 5 分钟）：留 1 分钟余量，
 * 免得「刚发出 4 分 59 秒的 state，用户点确认时刚好过期」。
 */
export const CLIENT_AUTH_GRANT_REUSE_WINDOW_MS = 4 * 60 * 1000;

/** 父 → iframe 的客户端身份。 */
export interface ClientSessionContext {
  /** 客户端凭证（`lims_` 客户端专用令牌）。 */
  token: string;
  /** 客户端当前绑定的 DAO（不是密钥，是标识）。 */
  daoId?: string;
}

/* ------------------------------------------------------------ 生成授权材料 */

/**
 * 生成一份**一次性**授权材料，并把 CSRF state 存进 sessionStorage。
 *
 * ⚠️ `saveDesktopLoginState` 与网页登录**共用同一个 key**
 *   （`services/desktopLoginState.ts`）⇒ 同一时刻只允许存在一次待用的登录。
 *   这是刻意的：state 是单次消费 + 5 分钟 TTL 的 CSRF 锚点，
 *   两份并行 state 会让「谁先到谁消费」，另一份必然失配。
 */
export async function createClientAuthGrant(): Promise<ClientAuthGrant> {
  const state = createDesktopAuthState();
  saveDesktopLoginState(state);

  const deviceCode = createDeviceCode();

  // port = 0 表示 Rust 的 loopback 没起来 ⇒ webview 侧没法投递
  // ⇒ 那条路只能回落「webview 自己登录」，客户端这次不会被登上。
  let port = 0;
  try {
    port = await invoke<number>('get_desktop_auth_port');
  } catch (e) {
    console.warn('[marketplace-auth] get_desktop_auth_port failed:', e);
  }

  return { state, deviceCode, port, createdAt: Date.now() };
}

/* ------------------------------------------------------------ 发送 */

/**
 * 把授权材料发给 webview。
 *
 * ⚠️ `targetOrigin` 用 `'*'`：iframe 的 origin 由 ddn-hub 自己的部署决定，
 *   而**接收方**（webview）会在收到后用服务端校验过的 `device_code` 换凭证 ——
 *   真正的授权校验在服务端 + 客户端的 CSRF state 两道关卡上，
 *   不靠 postMessage 的 origin 保密。
 */
export function publishAuthGrant(
  frame: HTMLIFrameElement | null | undefined,
  grant: ClientAuthGrant,
): void {
  const target = frame?.contentWindow;
  if (!target) return;
  try {
    target.postMessage(
      {
        type: MARKETPLACE_MSG_AUTH_GRANT,
        state: grant.state,
        deviceCode: grant.deviceCode,
        port: grant.port,
      },
      '*',
    );
  } catch (e) {
    console.warn('[marketplace-auth] postMessage(grant) failed:', e);
  }
}

/** 把客户端已有的身份同步给 webview。 */
export function publishClientSession(
  frame: HTMLIFrameElement | null | undefined,
  session: ClientSessionContext,
): void {
  const target = frame?.contentWindow;
  if (!target) return;
  try {
    target.postMessage(
      {
        type: MARKETPLACE_MSG_CLIENT_SESSION,
        token: session.token,
        daoId: session.daoId,
      },
      '*',
    );
  } catch (e) {
    console.warn('[marketplace-auth] postMessage(session) failed:', e);
  }
}

/* ------------------------------------------------------------ 接收 */

/** 从 postMessage 的 `data` 里取出消息类型（只认字符串）。 */
export function readMessageType(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const type = (data as { type?: unknown }).type;
  return typeof type === 'string' ? type : null;
}

/** 「webview 需要登录」的信号。 */
export function isAuthRequiredMessage(data: unknown): boolean {
  return readMessageType(data) === MARKETPLACE_MSG_AUTH_REQUIRED;
}

/** 「授权材料投递结果」的信号。 */
export function isAuthDeliveredMessage(data: unknown): boolean {
  return readMessageType(data) === MARKETPLACE_MSG_AUTH_DELIVERED;
}

/* ------------------------------------------------------------ origin 白名单 */

/**
 * 允许的应用市场 origin。
 *
 * ⭐ 既有实现（plan 056 §6.3 风险 21）只写了两个**线上**域名，
 *   于是 **dev 模式（`http://localhost:8000`）的 postMessage 全被丢弃**
 *   ⇒ ddn-hub 侧只能等到 5s 超时，报「ClawDao 桌面端未响应」。
 *   ⇒ 这里补上「**当前配置的 admin base URL 的 origin**」——
 *   它就是本机实际要嵌的那张页面（可在设置里改），不是凭空放行。
 */
export function isAllowedMarketplaceOrigin(origin: string): boolean {
  if (!origin) return false;
  if (PROD_MARKETPLACE_ORIGINS.includes(origin)) return true;
  try {
    const configured = new URL(getDdnHubAdminBaseUrl()).origin;
    return configured === origin;
  } catch {
    return false;
  }
}

/** 线上已知的市场域名。 */
const PROD_MARKETPLACE_ORIGINS = ['https://www.limschain.com', 'https://m.limschain.com'];
