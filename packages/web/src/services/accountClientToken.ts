/**
 * services/accountClientToken.ts —— 桌面端**客户端专用凭证**的协议层（plan 141 · L1）。
 *
 * ── 为什么存在这一层 ────────────────────────────────────────────────────
 *
 * 旧协议（plan 141 之前）：网页端从 `localStorage.token` 读出**浏览器自己的
 * 会话 JWT** → 通过 loopback 交给桌面端 → 桌面端把它当长期凭证存盘。
 *
 * ⇒ 两端共用同一张票 ⇒ 网页端 token 一过期，桌面端**所有**接口（余额 / 用量 /
 *   官方网关 / 通知 / issue / 发布文章）同时哑掉，而界面还写着「已连接」。
 *
 * 新协议：网页端**不碰凭证**，只负责**授权**；**服务端**为这台桌面端签发一张
 * 专用的 `lims_` API 访问令牌（可吊销 / 可轮换 / 绑 DAO / 有独立有效期），
 * 桌面端用它一个换一个。
 *
 * ⭐ 浏览器那张用户 JWT **永不进入桌面端** ⇒ 两端生命周期彻底解耦。
 *
 * ── 协议（三步）───────────────────────────────────────────────────────────
 *
 *   ① 桌面端生成 `device_code`（一次性随机串），带它打开网页端的回调页
 *      `…/auth/desktop-callback?state=…&device_code=…`
 *   ② 网页端拿到用户会话后调 `POST /api/v1/desktop-auth/authorize`
 *      ⇒ 服务端校验会话 + 签发 `lims_` 令牌 + 存进「交接信箱」
 *   ③ 桌面端拿 `device_code` 调 `POST /api/v1/desktop-auth/token`
 *      ⇒ 取出凭证（**一次性消费**）⇒ 桌面端落盘
 *
 * ── 与旧协议的共存 ────────────────────────────────────────────────────────
 *
 * 过渡期**同时支持**两条路径：回调里带 `device_code` ⇒ 新协议；
 * 带 `token` ⇒ 旧协议。旧客户端退役后删掉旧分支（见 `accountBridge.loginViaCallback`）。
 *
 * @module services/accountClientToken
 */

import { requestDdnHub } from './http/ddnHubApi';
import { getAccountBaseUrl } from './ddnHubConfig';

/**
 * ddn-hub「API 访问令牌」的前缀（`lims_`）。
 *
 * ⭐ 这是**服务端**的约定（`ddn-hub server/app/constants/api-token.js` ——
 *   服务端签发与识别共用这一个定义点），客户端按前缀识别
 *   「这是一张 API 令牌，不是会话 JWT」——
 *   因为两者在**本地过期判定**上完全不同（见 `services/authTokenExpiry.ts`）。
 *
 * ⚠️ 旧前缀 `lims_` 已停用（服务端不再签发，客户端也不再识别）。
 */
export const API_TOKEN_PREFIX = 'lims_';

/** 客户端持有的一张专用凭证。 */
export interface ClientCredential {
  /** 凭证明文（`lims_…`）。 */
  token: string;
  /** 绑定的 DAO（服务端注入的 `currentDao`）。 */
  daoId?: string;
  /** 服务端 uuid（自助轮换用）。 */
  tokenUuid?: string;
  /** 服务端给出的到期时间（ISO 字符串）。 */
  expiresAt?: string;
}

/** 32 字节随机数 → base64url（无 padding）。与 `accountWebLogin` 的 state 同款编码。 */
export function createDeviceCode(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * 用 `device_code` 换客户端专用凭证。
 *
 * ⚠️ 这是**公开端点**（不挂 `appAuth`）—— 它的授权凭据就是 `device_code`
 *   本身（服务端用它做一次性取出）。所以这里**不带** `Authorization`：
 *   带了反而会让服务端把「这张令牌是谁的」与「这次授权是谁做的」搞混。
 *
 * @throws 服务端 401（`device_code` 未知 / 已用 / 过期）⇒ 统一在这里抛，
 *   调用方只需要区分「换到了」与「没换到」。
 */
export async function exchangeDeviceCodeForToken(deviceCode: string): Promise<ClientCredential> {
  const code = deviceCode.trim();
  if (!code) {
    throw new Error('缺少 device_code');
  }

  const data = await requestDdnHub<Partial<ClientCredential>>({
    baseUrl: getAccountBaseUrl(),
    path: '/api/v1/desktop-auth/token',
    method: 'POST',
    body: { deviceCode: code },
    fallbackMessage: '获取桌面端登录凭证失败',
  });

  const token = typeof data?.token === 'string' ? data.token.trim() : '';
  if (!token) {
    throw new Error('桌面端登录凭证为空');
  }

  return {
    token,
    daoId: typeof data?.daoId === 'string' ? data.daoId : undefined,
    tokenUuid: typeof data?.tokenUuid === 'string' ? data.tokenUuid : undefined,
    expiresAt: typeof data?.expiresAt === 'string' ? data.expiresAt : undefined,
  };
}

/**
 * 自助轮换自己的凭证（`POST /api/v1/user/api-tokens/:uuid/refresh`）。
 *
 * ⭐ 服务端认 `lims_`（`appAuth` 的 PAT 分支）⇒ **客户端可以拿自己的令牌
 *   换自己的新令牌** ⇒ 桌面端不再依赖网页端续命。
 *
 * ⚠️ 旧明文在刷新后立即失效 ⇒ 调用方**必须**用返回值替换落盘的那张。
 */
export async function rotateClientToken(
  tokenUuid: string,
  currentToken: string,
): Promise<ClientCredential> {
  const uuid = tokenUuid.trim();
  if (!uuid) {
    throw new Error('缺少令牌 uuid，无法轮换');
  }

  const data = await requestDdnHub<Partial<ClientCredential>>({
    baseUrl: getAccountBaseUrl(),
    path: `/api/v1/user/api-tokens/${encodeURIComponent(uuid)}/refresh`,
    method: 'POST',
    token: currentToken,
    body: {},
    fallbackMessage: '刷新桌面端登录凭证失败',
  });

  const token = typeof data?.token === 'string' ? data.token.trim() : '';
  if (!token) {
    throw new Error('刷新后的桌面端登录凭证为空');
  }

  return {
    token,
    daoId: typeof data?.daoId === 'string' ? data.daoId : undefined,
    tokenUuid: typeof data?.tokenUuid === 'string' ? data.tokenUuid : uuid,
    expiresAt: typeof data?.expiresAt === 'string' ? data.expiresAt : undefined,
  };
}
