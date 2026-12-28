/**
 * Shared types for AgentRouter sub-modules.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 移出，纯 move）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10 步骤 7。
 */
import type { ModuleBusEvent } from '@clawdao/shared-types';

/** Internal modules that should NOT be treated as user-facing agents. */
export const INTERNAL_MODULES: ReadonlySet<string> = new Set([
  'clawdao-bridge',
  'clawdao',
  'bridge',
]);

export function isInternalModule(name: string): boolean {
  return INTERNAL_MODULES.has(name) || INTERNAL_MODULES.has(name.split('-')[0]);
}

/** Context shared by all bridges — holds singleton refs. */
export interface RouterContext {
  /** Reference to the parent AgentRouterService (for sendEvent / onEvent). */
  readonly service: Pick<AgentRouterServiceLike, 'sendEvent' | 'onEvent'>;
  /** Mutable registry of unlisten functions, keyed by slot name. */
  unlisten: UnlistenRegistry;
  /** Dedup state for module:announced. */
  lastAnnounceTimes: Map<string, number>;
  /** Dedup state for IM messages. */
  lastImMessageIds: Map<string, number>;
  /** Dedup state for scheduled/cron due events. */
  recentDueTaskIds: Set<string>;
}

/** Minimal interface AgentRouterService exposes to bridges. */
export interface AgentRouterServiceLike {
  sendEvent(type: string, data: Record<string, unknown>): Promise<void>;
  onEvent(callback: (event: ModuleBusEvent) => void): () => void;
}

/** Registry of Tauri-event unlisten callbacks (id → cleanup fn). */
export interface UnlistenRegistry {
  set(id: string, fn: () => void): void;
  clear(id: string): void;
  clearAll(): void;
}

export const ANNOUNCE_DEDUP_MS = 2000;
export const IM_MESSAGE_DEDUP_MS = 10_000;
export const DEDUP_WINDOW_MS = 60_000;
