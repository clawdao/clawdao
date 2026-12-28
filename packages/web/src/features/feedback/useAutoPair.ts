/**
 * features/feedback/useAutoPair.ts —— **登录即自动连接**修复终端（plan 113）
 *
 * ⭐ 用户 2026-11-12 的原话：「用户登录自动配对不更好吗？登录之后，还要配对？」
 * ⇒ 客户端**不再有配对码输入框**；配对码那条路留给**后台**（给别人的机器配）。
 *
 * 流程：
 *   1. 读登录态（`useDdnHubAccountSession` —— 订阅 `clawdao:account-session-changed`，
 *      浏览器登录完成的**那一刻**就会更新，零延迟、零轮询）；
 *   2. 已登录 ⇒ 取**用户 JWT**（`getDdnHubSessionToken()` —— ADR-045 的唯一读取入口）
 *      ⇒ 交给 sidecar `issue_agent_auto_pair` ⇒ 服务端签发**窄权限设备令牌**；
 *   3. ⭐ **用户 JWT 不落盘**：sidecar 只把设备令牌写进凭据文件（plan 099 §9.6）。
 *
 * 幂等：sidecar 里已有凭据就直接返回 ⇒ 反复进页面**不会**多出设备。
 *
 * @module features/feedback/useAutoPair
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import { getDdnHubSessionToken } from '../../services/accountBridge';
import { toUserFacingError } from '../../services/gatewayError';
import { autoPairDevice } from './agentApi';

/** 修复终端的连接状态（**用户视角**，不是「设备档案」）。 */
export type DeviceConnectionState =
  | 'connected'    // 已连接（设备令牌就位）
  | 'connecting'   // 正在连接（首次签发 / 重试中）
  | 'needs-login'  // 还没登录亿检链账号
  | 'error';       // 连接失败（带原因）

export interface UseAutoPairResult {
  state: DeviceConnectionState;
  error: string | null;
  /** 手动重试（失败后用）。 */
  retry: () => void;
  /** 强制重新签发（设备被后台吊销后用）。 */
  reconnect: () => void;
  /** 打开系统浏览器发起 ddn-hub 登录（未登录时用）。 */
  login: () => void;
}

/**
 * ⭐ 把「自动连接失败」翻译成**人话 + 下一步**（plan 121）。
 *
 * ⚠️ 为什么要专门写一份：服务端旧版本会对「等级不足」回 403，而这句话在
 *   界面上等于**死胡同**（用户既看不到反馈、也不知道该干什么）。
 *   ⇒ 明确告诉他：**浏览不受影响**，只有「认领」才要等级。
 */
export function describeAutoPairError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/等级不足|level-too-low|L3/.test(raw)) {
    return '连接失败：贡献者等级不足（浏览反馈不受影响，仍可查看反馈队列；达到 L3 后即可认领）';
  }
  if (/未登录|登录态|401/.test(raw)) {
    return '请先登录亿检链账号（浏览反馈不需要登录，登录后可以认领）';
  }
  return toUserFacingError(error);
}

/** 配对成功回调；`instanceRebound=true` 表示「重新连接」把本机换绑到了当前账号。 */
export type AutoPairResult = { instanceRebound?: boolean };

export function useAutoPair(onPaired?: (result: AutoPairResult) => void): UseAutoPairResult {
  const { loggedIn, loading: sessionLoading, login } = useDdnHubAccountSession();
  const [state, setState] = useState<DeviceConnectionState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const pairedRef = useRef(onPaired);
  pairedRef.current = onPaired;

  const connect = useCallback(async (force: boolean) => {
    if (running.current) return;
    running.current = true;
    setState('connecting');
    setError(null);
    try {
      const token = await getDdnHubSessionToken();
      if (!token) {
        setState('needs-login');
        return;
      }
      const result = await autoPairDevice(token, force ? { force: true } : {});
      setState('connected');
      pairedRef.current?.(result);
    } catch (err) {
      // ⭐ 只显示**人话**（用户批注：不要把 `{"error":…}` 这种 JSON 甩给人）。
      setError(describeAutoPairError(err));
      setState('error');
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    if (sessionLoading) return;
    if (!loggedIn) {
      setState('needs-login');
      return;
    }
    void connect(false);
  }, [loggedIn, sessionLoading, connect]);

  const retry = useCallback(() => {
    void connect(false);
  }, [connect]);

  const reconnect = useCallback(() => {
    void connect(true);
  }, [connect]);

  return { state, error, retry, reconnect, login };
}
