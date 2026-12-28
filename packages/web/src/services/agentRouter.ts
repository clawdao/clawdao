/**
 * agentRouter.ts — backward-compatible re-export shim.
 *
 * v1.0.10 阶段 1 拆分（1064 行 → 7 子模块 + types）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * The actual implementation now lives in `./agentRouter/`:
 *  - index.ts                 — public entry + singleton
 *  - agentRouterService.ts    — main class (delegator)
 *  - busEventDispatch.ts      — bus event handling
 *  - cronBridge.ts            — scheduled task bridges
 *  - imRouter.ts              — IM routing
 *  - ceoChatRouter.ts         — CEO chat routing
 *  - fileWatcherBridge.ts     — file watcher
 *  - unlistenRegistry.ts      — shared unlisten cleanup registry
 *  - types.ts                 — shared types
 *
 * Existing imports of `agentRouter` from this file continue to work.
 */
export {
  agentRouter,
  AgentRouterService,
  startFileWatcher,
  stopFileWatcher,
  isInternalModule,
  INTERNAL_MODULES,
  EVENT_TOOL_CALL,
} from './agentRouter/index';
export type { RouterContext, UnlistenRegistry, AgentRouterServiceLike } from './agentRouter/index';
