/**
 * useSessionContextWindow — v1.0.32 (Plan 049 follow-up)
 *
 * Lightweight hook that fetches and memoizes the live model
 * `contextWindow` for a given sessionKey, so the `TokenUsageStrip`
 * pill can render the right `used / total / %` triple instead of
 * falling back to a hardcoded 1M no-info default.
 *
 *   - Returns `null` while the first fetch is in flight.
 *   - Returns the resolved `contextWindow` once the sidecar
 *     confirms; updates on every `sessionKey` change.
 *   - Returns `null` when the sidecar 404s (session has no bound
 *     model yet — cold start before first prompt) or errors out.
 *     The caller falls back to `DEFAULT_FALLBACK_CONTEXT_WINDOW` (1M).
 *
 * The bridge function `fetchSessionContextWindow` dispatches
 * `setContextWindow` on the Redux side, so any other consumer
 * (e.g. the manual-compact modal) reading `selectContextWindow`
 * agrees with the pill without re-fetching.
 *
 * Re-fetch trigger: changing the model via the picker appends a
 * `model_change` entry to the JSONL. The hook's mount cycle will
 * pick that up on the next strip remount; for in-place model swaps
 * while the pill is mounted, callers can bump a `refreshKey` prop
 * to force a re-fetch. The common case (session already loaded
 * with its bound model) is a single round-trip on mount.
 */
import { useEffect, useState } from 'react';
import { fetchSessionContextWindow } from '../services/bus/tokenUsageBridge';

export function useSessionContextWindow(
  sessionKey: string | null | undefined,
  refreshKey?: string | number,
): number | null {
  const [contextWindow, setContextWindow] = useState<number | null>(null);

  useEffect(() => {
    if (!sessionKey) {
      setContextWindow(null);
      return;
    }
    let cancelled = false;
    void fetchSessionContextWindow(sessionKey).then((cw) => {
      if (cancelled) return;
      setContextWindow(cw);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionKey, refreshKey]);

  return contextWindow;
}
