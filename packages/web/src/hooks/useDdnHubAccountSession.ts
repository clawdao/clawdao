/**
 * hooks/useDdnHubAccountSession.ts — ddn-hub 登录态的共享读法。
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ21 (E-1), ADR-045（账号与凭证模型）。
 *
 * ── 为什么不自己读 ────────────────────────────────────────────────────────
 * 登录态的真相只有一处：`accountBridgeService.getSession()`。凭证怎么存、
 * token 怎么续、deep-link 怎么回调，全是那个 service 的事（ADR-045）。
 * 组件自己读 localStorage 就是第二套认证 —— 这是本 plan 明确禁止的。
 *
 * ── 为什么不轮询 ──────────────────────────────────────────────────────────
 * 登录是在**系统浏览器**里完成的，本窗口全程收不到任何通知。轮询既费电
 * 又慢。`accountBridgeService` 在唯一的写入点 `persistSession()` 里广播
 * `clawdao:account-session-changed`，本 hook 订阅它 —— 浏览器登录成功的
 * 那一刻界面就更新，零延迟、零请求。
 *
 * 挂载时仍读一次：事件只覆盖「本次运行内的变化」，冷启动的既有登录态
 * 得自己捞。
 */
import { useCallback, useEffect, useState } from 'react';
import {
  ACCOUNT_SESSION_CHANGED_EVENT,
  accountBridgeService,
  type DdnHubAccountSession,
} from '../services/accountBridge';
import { beginWebLogin } from '../services/accountWebLogin';
import { isSessionTokenUsable } from '../services/authTokenExpiry';
import { API_TOKEN_PREFIX } from '../services/accountClientToken';

/**
 * plan 141 —— 一次会话的登录态是否可用（按凭证种类分叉）。
 *
 * 抽成纯函数是为了可单测、也让 hook 的 return 保持声明式。
 * ⚠️ 判据优先用会话落盘时记下的 `credentialKind`；老会话没这个字段时
 *    按 token 前缀兜底（`normalizeSession` 通常已回填，这里再兜一层）。
 */
function isCredentialSessionUsable(
  session: DdnHubAccountSession | null | undefined,
): boolean {
  if (!session) return false;
  const token = session.authToken;
  if (!token) return false;

  const isApiToken =
    session.credentialKind === 'api-token'
    || (session.credentialKind == null && token.startsWith(API_TOKEN_PREFIX));

  // lims_ 客户端凭证：本地无 exp 可判 ⇒ 信任会话存在，以服务端 401 为准。
  if (isApiToken) return true;
  // 网页端会话 JWT：走本地 exp 判定。
  return isSessionTokenUsable(token);
}

export interface UseDdnHubAccountSessionResult {
  session: DdnHubAccountSession | null;
  loggedIn: boolean;
  /** 首次读取尚未完成（区别于「确认没登录」）。 */
  loading: boolean;
  /** 打开系统浏览器发起 ddn-hub 登录。resolve 只代表浏览器已打开。 */
  login: () => Promise<void>;
  /** 主动重读一次（不改变登录态）。 */
  refresh: () => Promise<void>;
  loginError: string | null;
}

export function useDdnHubAccountSession(): UseDdnHubAccountSessionResult {
  const [session, setSession] = useState<DdnHubAccountSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginError, setLoginError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setSession(await accountBridgeService.getSession());
    } catch {
      // 读不到就当没登录 —— 组件会展示「登录」入口，不是致命错误。
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();

    const onChanged = () => {
      void refresh();
    };
    window.addEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onChanged);
  }, [refresh]);

  const login = useCallback(async () => {
    setLoginError(null);
    try {
      await beginWebLogin();
    } catch (e) {
      setLoginError(e instanceof Error ? e.message : '无法打开登录页面，请重试');
    }
  }, []);

  return {
    session,
    // ⭐⭐⭐ 2026-11-13 —— 原来是 `Boolean(session)`：**只看会话在不在，
    //   不看凭证还有效没有**。
    //
    //   真实现场：token 已过期 7.9 小时（JWT `exp` 早已到点、服务端实打
    //   `GET /api/v1/balance` 确实回 401），而账号中心顶部照样显示
    //   「已连接 · 亿检智能体」⇒ **界面状态与实际凭证有效性脱节**。
    //
    // ⭐⭐ plan 141 —— 登录态按**凭证种类**分叉（口径见 `authTokenExpiry.ts`）：
    //   · `session-jwt`（网页端会话 JWT）：本地有 `exp` 可读 ⇒ 走
    //     `isSessionTokenUsable`（非空 + 没过期），过期的 JWT 立刻说「未登录」；
    //   · `api-token`（服务端专为桌面端签发的 `lims_`）：本地**没有 exp** ⇒
    //     不能本地判过期，有效性以**服务端 401** 为准 ⇒ 这里信任「会话存在」。
    //     凭证真失效时，401 → `handleAuthFailure()` → `clearSession()` → 广播
    //     `ACCOUNT_SESSION_CHANGED_EVENT` → 本 hook 重读到 null ⇒ loggedIn 降级。
    //
    //   ⚠️ 两种凭证的「谁裁决有效性」不同，但**殊途同归**：JWT 由本地 exp 裁决、
    //   lims_ 由服务端 401 裁决，最终都落到「顶栏不再谎称已连接」。
    //   ⚠️ 缺省（老会话没有 credentialKind 字段）按 authToken 前缀推断：
    //   `accountBridge.normalizeSession` 已保证读回来的会话带 credentialKind。
    loggedIn: Boolean(session) && isCredentialSessionUsable(session),
    loading,
    login,
    refresh,
    loginError,
  };
}
