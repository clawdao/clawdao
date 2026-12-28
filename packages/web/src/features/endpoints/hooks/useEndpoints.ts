/**
 * 连接监控 —— 端点健康快照的轮询 hook
 *
 * 3s 一次（与 useGatewayStatus / tokenUsageBridge 同款节奏）。慢探测时
 * 跳过本轮而不是叠请求 —— 快照里每个端口都要 lsof，叠起来会互相拖慢。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauriMode } from '../../../services/tauri';
import { fetchEndpoints } from '../service';
import type { EndpointStatus } from '../types';

export const ENDPOINTS_POLL_MS = 3000;

export interface UseEndpointsResult {
  endpoints: EndpointStatus[];
  error: string | null;
  updatedAt: number | null;
  refresh: () => Promise<void>;
}

export function useEndpoints(intervalMs: number = ENDPOINTS_POLL_MS): UseEndpointsResult {
  const [endpoints, setEndpoints] = useState<EndpointStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    // 纯浏览器里没有这些命令 —— 静默跳过，别把面板变成一条常红错误
    if (!isTauriMode() || inFlight.current) return;
    inFlight.current = true;
    try {
      const list = await fetchEndpoints();
      setEndpoints(list);
      setUpdatedAt(Date.now());
      setError(null);
    } catch (err) {
      // 保持上一条快照，只记错误（下一轮自愈）
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [refresh, intervalMs]);

  return { endpoints, error, updatedAt, refresh };
}
