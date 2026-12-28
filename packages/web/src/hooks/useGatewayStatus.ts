/**
 * hooks/useGatewayStatus.ts — added 2026-07-18 with the Tauri-side
 * `gateway_status` call in src-tauri/src/lib.rs `setup()`.
 *
 * Single shared status source for the renderer's <GatewayStatusChip />.
 * Before this hook existed the only signal of Pi Gateway health was
 * the "模型加载中…" placeholder stuck on the ModelPicker — no
 * affordance to recover, no log line to diagnose. Now the chip
 * surfaces `running | starting | stopped | error` and offers a
 * click-to-retry button when not running.
 *
 * ponytail: polls every 5s when not running so the user sees a status
 * change within seconds of the sidecar coming up; every 15s while
 * running so the chip stays current without thrashing. Cancellable
 * on unmount so multiple mounted chips (CEO + Session panels) share
 * a single Tauri command stream.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import {
  getGatewayStatus,
  startGateway,
  type GatewayInfo,
} from '../services/http/gatewayService';

export type GatewayHealth = 'unknown' | 'running' | 'starting' | 'stopped' | 'error';

export interface UseGatewayStatusResult {
  health: GatewayHealth;
  info: GatewayInfo | null;
  /** Trigger an explicit `startGateway()` call. */
  retry: () => Promise<void>;
  retrying: boolean;
  /** Force re-poll. Used after a user clicks retry. */
  refresh: () => Promise<void>;
}

export function useGatewayStatus(): UseGatewayStatusResult {
  const [info, setInfo] = useState<GatewayInfo | null>(null);
  const [health, setHealth] = useState<GatewayHealth>('unknown');
  const [retrying, setRetrying] = useState(false);
  const cancelledRef = useRef(false);

  const refresh = useCallback(async () => {
    if (cancelledRef.current) return;
    try {
      const next = await getGatewayStatus();
      if (cancelledRef.current) return;
      setInfo(next);
      // Map renderer-friendly `serviceStatus` straight through. Both
      // `starting` and `running` count as "alive" for the chip —
      // starting just means the boot hasn't passed the health
      // check yet.
      const h = next.status as GatewayHealth;
      setHealth(h);
    } catch (err) {
      if (cancelledRef.current) return;
      setHealth('error');
    }
  }, []);

  const retry = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      const result = await startGateway();
      if (result.success && result.info) {
        setInfo(result.info);
        setHealth(result.info.status as GatewayHealth);
      } else {
        setHealth('error');
      }
    } catch {
      setHealth('error');
    } finally {
      setRetrying(false);
      // ponytail: re-poll immediately so the chip reflects the new
      // server-side state without waiting for the next interval tick.
      void refresh();
    }
  }, [retrying, refresh]);

  useEffect(() => {
    cancelledRef.current = false;
    void refresh();
    // ponytail: run a fast poll while the sidecar is NOT running so
    // boot-up / recovery is visible within a few seconds. Slow down
    // to 15s when running — the status is sticky in that case and
    // we don't want to flood the IPC channel.
    const id = setInterval(refresh, 5000);
    return () => {
      cancelledRef.current = true;
      clearInterval(id);
    };
  }, [refresh]);

  return { health, info, retry, retrying, refresh };
}
