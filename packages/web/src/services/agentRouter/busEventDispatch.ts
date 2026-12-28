/**
 * busEventDispatch — handles incoming module bus events and dispatches them
 * to the Redux store and external listeners.
 *
 * v1.0.10 阶段 1 拆分（从 agentRouter.ts 抽出 handleIncomingEvent）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * ADR-034 Stage 3b (2026-09-02): Per ADR-034 §2.1, the bus's job is
 * reduced to (a) cross-process module discovery (`module:*` /
 * `registry:modules:sync`) and (b) IM sidecar exit
 * (`output:gen-ai:chat:message` inbound half). All other inbound cases
 * removed:
 *   - `transport:connection:heartbeat` — was a no-op (just `break`)
 *   - `error` / `complete` / `status:change` — were `console.log` only
 *   - `output:clawdao:tool-call` — moved to direct Redux dispatch via
 *     `toolCallBus.emitToolCallEvent` (Stage 3a)
 *   - `org:chat:message` — moved to orgChatSlice (Stage 3c)
 *   - voice events (`input:text:voice` / `input:voice`) — never had
 *     cases here (dead in dispatch already)
 *
 * Audit 2026-09-02: Rust never implements `app.emit("dao:bus:event", …)`
 * so this listener fires only from tauri-mock in tests. Removing cases
 * is pure cleanup.
 */
import { store } from '../../store';
import {
  moduleAnnounced,
  moduleDeAnnounced,
  eventReceived,
} from '../../store/slices/unified/daoBusSlice';
import { addOrUpdateInstance, removeInstance } from '../../store/agentRuntimeSlice';
import { addArtifact } from '../../store/slices/artifact.slice';
import { addSessionArtifactFiles } from '../../store/sessionSlice';
import type { ModuleBusEvent } from '@clawdao/shared-types';
import {
  isInternalModule,
  ANNOUNCE_DEDUP_MS,
  type RouterContext,
} from './types';

export interface BusEventDispatchResult {
  /** Whether any external listener was notified. */
  notifiedListeners: number;
  /** Whether the event was forwarded to Redux. */
  forwardedToRedux: boolean;
}

/**
 * Extract a plugin ID from a module's identity, falling back to a name prefix.
 */
function resolvePluginId(
  name: string,
  identity: Record<string, unknown> | undefined,
): string | undefined {
  if (identity?.plugin && typeof identity.plugin === 'object') {
    return (identity.plugin as Record<string, unknown>).id as string | undefined;
  }
  if (identity?.id) {
    return identity.id as string;
  }
  if (name.includes('-')) {
    return name.split('-')[0];
  }
  return undefined;
}

/**
 * Handle a single incoming module bus event.
 *
 * Mutates the `context.lastAnnounceTimes` map for dedup.  All other state
 * changes go through Redux dispatches.
 */
export function dispatchBusEvent(
  event: ModuleBusEvent,
  context: RouterContext,
): BusEventDispatchResult {
  // Suppress log noise for internal modules
  if (
    event.type === 'module:de-announced' &&
    isInternalModule(event.data?.name as string)
  ) {
    store.dispatch(eventReceived(event));
    return { notifiedListeners: 0, forwardedToRedux: true };
  }

  if (event.type !== 'registry:modules:sync' && event.type !== 'transport:connection:heartbeat') {
    console.log('[AgentRouter:dispatch] Incoming event:', event.type, event.data);
  }

  store.dispatch(eventReceived(event));
  let forwardedToRedux = true;

  switch (event.type) {
    case 'module:announced': {
      const name = event.data?.name as string;
      const identity = (event.data?.identity as Record<string, unknown>) || {};
      const possibleEvents = (event.data?.possibleEvents as string[]) || [];
      if (name && !isInternalModule(name)) {
        const now = Date.now();
        const lastTime = context.lastAnnounceTimes.get(name);
        if (lastTime && now - lastTime < ANNOUNCE_DEDUP_MS) {
          break; // silently skip
        }
        context.lastAnnounceTimes.set(name, now);

        store.dispatch(moduleAnnounced({
          name,
          identity,
          possibleEvents,
          announcedAt: new Date().toISOString(),
        }));
        const pluginId = resolvePluginId(name, identity);
        if (pluginId) {
          store.dispatch(addOrUpdateInstance({
            id: name,
            agentType: pluginId,
            status: 'running',
            config: identity || {},
          }));
        } else {
          console.warn('[AgentRouter:dispatch] module:announced but no pluginId found:', { name, identity });
        }
      }
      break;
    }
    case 'module:de-announced': {
      const name = event.data?.name as string;
      if (name && !isInternalModule(name)) {
        store.dispatch(moduleDeAnnounced(name));
        store.dispatch(removeInstance(name));
      }
      break;
    }
    case 'registry:modules:sync': {
      const modules = (event.data?.modules as Array<{
        name: string;
        identity: Record<string, unknown>;
        possibleEvents: string[];
      }>) || [];
      for (const mod of modules) {
        if (!mod.name || isInternalModule(mod.name)) continue;
        store.dispatch(moduleAnnounced({
          name: mod.name,
          identity: mod.identity || {},
          possibleEvents: mod.possibleEvents || [],
          announcedAt: new Date().toISOString(),
        }));
        const pluginId = resolvePluginId(mod.name, mod.identity);
        if (pluginId) {
          store.dispatch(addOrUpdateInstance({
            id: mod.name,
            agentType: pluginId,
            status: 'running',
            config: mod.identity || {},
          }));
        }
      }
      break;
    }
    case 'output:gen-ai:chat:message': {
      const artifactPaths = event.data?.artifactPaths as string[] | undefined;
      if (artifactPaths && artifactPaths.length > 0) {
        const sessionId = event.data?.sessionId as string | undefined;
        const agentType = event.data?.agentType as string | undefined;
        const agentName = event.data?.agentName as string | undefined;
        const timestamp = (event.data?.timestamp as string) || new Date().toISOString();
        for (const path of artifactPaths) {
          store.dispatch(addArtifact({
            path,
            agentId: agentType || 'unknown',
            agentName: agentName || agentType || 'Unknown Agent',
            sessionId,
            detectedAt: timestamp,
            source: 'bus-event',
            status: 'active',
          }));
        }
        if (sessionId) {
          store.dispatch(addSessionArtifactFiles({ sessionId, paths: artifactPaths }));
        }
        // v1.0.35+ — appendMessageArtifact 链路已删除：bus-event 上行
        // messageId 几乎从不带，appendMessageArtifact 实际是 no-op；
        // 产物展示统一由 SessionArtifactPill 从 toolCalls 派生 + artifact.slice 兜底。
      }
      break;
    }
  }

  return { notifiedListeners: 0, forwardedToRedux };
}
