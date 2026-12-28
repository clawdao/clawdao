/**
 * UnlistenRegistry — central registry for Tauri-event unlisten callbacks.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Bridges (cronBridge / imRouter / fileWatcherBridge) each register
 * their Tauri-event `unlisten` cleanup functions here.  The main
 * `AgentRouterService.destroy()` walks the registry and releases every
 * listener in one pass — preventing leaks when listeners are added
 * asynchronously after Strict-Mode double-mounts.
 */
import type { UnlistenRegistry } from './types';

export function createUnlistenRegistry(): UnlistenRegistry {
  const map = new Map<string, () => void>();
  return {
    set(id, fn) {
      const existing = map.get(id);
      if (existing) {
        try { existing(); } catch { /* swallow */ }
      }
      map.set(id, fn);
    },
    clear(id) {
      const fn = map.get(id);
      if (fn) {
        try { fn(); } catch { /* swallow */ }
        map.delete(id);
      }
    },
    clearAll() {
      for (const fn of map.values()) {
        try { fn(); } catch { /* swallow */ }
      }
      map.clear();
    },
  };
}
