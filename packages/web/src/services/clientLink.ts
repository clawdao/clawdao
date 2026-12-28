/**
 * `services/clientLink.ts` —— **登录成功后把本机 CID 关联到账号**（v1.0.37 / plan 161 §7.7）。
 *
 * ── 为什么需要这条链路 ──────────────────────────────────────────────────
 *
 * 服务端 `client_installations.userId` 曾经**没有任何写入路径**
 * ⇒ 灰度白名单只能按 CID（一台机器一枚 UUID）定向。
 * ⇒ 关联之后，白名单就能写**账号 / 邮箱**。
 *
 * ── 契约 ────────────────────────────────────────────────────────────────
 *
 * ```
 * POST {账号服务}/api/v1/client/link
 * Authorization: Bearer <账号令牌>
 * { "clientId": "<CID>" }
 * ```
 *
 * ⚠️ 语义：**历史不追溯** —— 关联只对**关联之后**的裁决生效
 *   （与身份文件里的注释一致）。
 *
 * ── 铁律 ────────────────────────────────────────────────────────────────
 *
 * · **失败绝不能影响登录流程** ⇒ 本模块**永不抛错**，调用方 fire-and-forget。
 * · 传输走 `services/http/ddnHubApi`（它内部走 `accountFetch` = 渲染层打官网的
 *   **唯一出口**）⇒ 不裸 fetch（守卫 `noRawAccountFetch.test.ts` 盯着）。
 * · 鉴权沿用**账号会话里已有的令牌**（`accountBridge` 的 `authToken`），
 *   **不另造**一套。
 *
 * @module services/clientLink
 */

import { requestDdnHub } from './http/ddnHubApi';
import { getAccountBaseUrl } from './ddnHubConfig';
import { getClientId } from './clientIdentity';

/** 关联接口需要的最小会话形状（`accountBridge` 的会话满足它）。 */
export interface LinkableAccountSession {
  baseUrl?: string;
  authToken?: string;
}

/**
 * 把本机 CID 关联到当前账号。
 *
 * @returns `true` = 关联成功；`false` = 没关联上（**不抛错**）
 */
export async function linkClientIdToAccount(
  session: LinkableAccountSession | null | undefined,
): Promise<boolean> {
  try {
    const token = String(session?.authToken ?? '').trim();
    if (!token) return false;
    const clientId = await getClientId();
    if (!clientId) return false;

    const baseUrl = String(session?.baseUrl ?? '').trim().replace(/\/+$/, '')
      || getAccountBaseUrl();

    await requestDdnHub<Record<string, unknown>>({
      baseUrl,
      path: '/api/v1/client/link',
      method: 'POST',
      token,
      body: { clientId },
      fallbackMessage: '关联本机标识失败',
    });
    return true;
  } catch (error) {
    // ⚠️ **静默失败**：关联只是「让灰度能按账号定向」的**增强**，
    //   失败**绝不能**把用户刚登上的号弄丢。
    console.warn('[clientLink] 关联本机标识失败（已忽略）：', error);
    return false;
  }
}
