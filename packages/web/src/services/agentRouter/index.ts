/**
 * AgentRouter — public entry point.
 *
 * v1.0.10 阶段 1 拆分：原 1064 行文件 → 7 个子模块（5 子文件 + types + main）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * Backward-compatible export: the old `agentRouter` singleton is preserved
 * so existing imports keep working unchanged.
 */
import { AgentRouterService, ensureImReplyHandlerRegistered, EVENT_TOOL_CALL } from './agentRouterService';
import {
  startFileWatcher,
  stopFileWatcher,
} from './fileWatcherBridge';

export const agentRouter = new AgentRouterService();
ensureImReplyHandlerRegistered(agentRouter);

// Re-export startFileWatcher / stopFileWatcher at the package level for
// convenience (old import path: `import { startFileWatcher, stopFileWatcher } from './agentRouter'`).
export { startFileWatcher, stopFileWatcher };
export { AgentRouterService, EVENT_TOOL_CALL };
export type { RouterContext, UnlistenRegistry, AgentRouterServiceLike } from './types';
export type { ToolCallEventPayload } from './agentRouterService';
export { isInternalModule, INTERNAL_MODULES } from './types';
