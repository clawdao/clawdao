/**
 * AgentRouterService — 纯粹的 IPC 桥梁层协调器。
 *
 * v1.0.10 阶段 1 拆分（主类 1064 → ~180 行；具体职责移到 5 个子模块）。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 *
 * 设计原则（保持 v1.0.0 不变）：
 *  - 不维护私有业务 state，所有状态来自/去至 Redux Store
 *  - 事件监听器仅用于外部组件的副作用（音效用 onEvent 转发）
 *  - 状态查询通过 Redux selectors 完成
 *
 * 子模块职责：
 *  - busEventDispatch.ts  : 处理 dao:bus:event 入站事件
 *  - cronBridge.ts        : 监听 task:scheduled:due + cron:task:due + 重注册
 *  - imRouter.ts          : 监听 im:incoming:message + 路由到 Session
 *  - ceoChatRouter.ts     : CEO 聊天响应（IM 驱动路径）
 *  - fileWatcherBridge.ts : 监听 file:watcher:created
 */
import { invoke } from '../tauri';
import { listen } from '@/services/tauri';
import { store } from '../../store';
import { busConnected, busDisconnected, eventReceived } from '../../store/slices/unified/daoBusSlice';
import { startFileWatcher as startFileWatcherBridge, stopFileWatcher as stopFileWatcherBridge } from './fileWatcherBridge';
import { registerImSendHandler, type IMSendOptions } from '../imReplyService';
import { dispatchBusEvent } from './busEventDispatch';
// v1.0.23+ plan 25 — unified tool-call bus event
export const EVENT_TOOL_CALL = 'output:clawdao:tool-call';

export interface ToolCallEventPayload {
  sessionId: string;
  timestamp: string;
  sourceModule?: string;
  agentType?: string;
  toolCall: {
    name: string;
    parameters?: string;
    result?: string;
    success?: boolean;
    durationMs?: number;
  };
}

import {
  startScheduledTaskListener,
  startCronSseListener,
  resyncCronRegistrations,
} from './cronBridge';
import { startImListeners, bindImRouterSendEvent } from './imRouter';
import { startFileWatcherListener } from './fileWatcherBridge';
import {
  createUnlistenRegistry,
} from './unlistenRegistry';
import {
  type RouterContext,
  type AgentRouterServiceLike,
} from './types';
import type { ModuleBusEvent, ModuleBusHealth, ModuleBusState } from '@clawdao/shared-types';

const SLOTS = {
  BUS: 'bus-event',
} as const;

export class AgentRouterService implements AgentRouterServiceLike {
  private context: RouterContext;
  private initialized = false;

  /** External side-effect listeners (sound, notifications). */
  private eventListeners: Set<(event: ModuleBusEvent) => void> = new Set();

  constructor() {
    this.context = {
      service: this,
      unlisten: createUnlistenRegistry(),
      lastAnnounceTimes: new Map(),
      lastImMessageIds: new Map(),
      recentDueTaskIds: new Set(),
    };
    bindImRouterSendEvent(async (conversationId, platform, content) => {
      await this.sendEvent('output:gen-ai:chat:message', {
        conversationId,
        platform,
        content,
      });
    });
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async init(): Promise<ModuleBusState | null> {
    if (this.initialized) {
      return this.getStateFromStore();
    }
    this.initialized = true;

    // Sync existing modules from Rust side
    await this.syncExistingModules();

    // Start all event bridges
    await this.startBusListener();
    await startImListeners(this.context);
    await startFileWatcherListener(this.context);
    await startScheduledTaskListener(this.context);
    startCronSseListener(this.context);

    // Re-register cron tasks with Pi Gateway (non-blocking)
    resyncCronRegistrations().catch(() => {});

    this.initialized = true;
    return this.getStateFromStore();
  }

  destroy(): void {
    this.context.unlisten.clearAll();
    this.initialized = false;
    store.dispatch(busDisconnected());
  }

  // ── Public API ────────────────────────────────────────────────────────────

  async refresh(): Promise<void> {
    try {
      const state = await invoke<ModuleBusState>('get_module_bus_status');
      store.dispatch(busConnected(state));
    } catch (e) {
      console.warn('[AgentRouter] Failed to get status:', e);
    }
  }

  async reconnect(): Promise<ModuleBusState> {
    const state = await invoke<ModuleBusState>('module_bus_reconnect');
    store.dispatch(busConnected(state));
    // ponytail: v1.0.34 — Pi Gateway's cron service is in-memory
    // only. After a reconnect (sidecar restart / crash recovery),
    // every cron registration we made before is gone. Re-register
    // from the Rust DB so the SSE `cron:task:due` path works again.
    // Non-blocking — the Rust scheduler is the primary trigger and
    // it never loses state, so this is best-effort.
    resyncCronRegistrations().catch((err) =>
      console.warn('[AgentRouter] cron resync after reconnect failed:', err)
    );
    return state;
  }

  getState(): ModuleBusState | null {
    return this.getStateFromStore();
  }

  isConnected(): boolean {
    return this.getStateFromStore()?.connected ?? false;
  }

  async getHealth(): Promise<ModuleBusHealth | null> {
    try {
      return await invoke<ModuleBusHealth>('get_bus_health');
    } catch (e) {
      console.warn('[AgentRouter] Failed to get health:', e);
      return null;
    }
  }

  async sendEvent(type: string, data: Record<string, unknown>): Promise<void> {
    await invoke('send_module_event', { eventType: type, data });
  }

  async registerConsumer(
    event: string,
    mode: 'consumer' | 'consumer-group' = 'consumer',
    group?: string,
  ): Promise<void> {
    await invoke('register_module_consumer', { event, mode, group });
  }

  /**
   * Subscribe to bus events — only for side effects (notifications, sounds).
   * State management goes through Redux.
   */
  onEvent(callback: (event: ModuleBusEvent) => void): () => void {
    this.eventListeners.add(callback);
    return () => { this.eventListeners.delete(callback); };
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private getStateFromStore(): ModuleBusState | null {
    return store.getState().daoBus.connection;
  }

  private async syncExistingModules(): Promise<void> {
    try {
      const modules = await invoke<Array<{ name: string; identity: Record<string, unknown>; possibleEvents: string[] }>>('get_registered_modules');
      for (const mod of modules) {
        // Reuse the bus event dispatcher to sync the same shape
        dispatchBusEvent(
          {
            type: 'module:announced',
            data: { name: mod.name, identity: mod.identity, possibleEvents: mod.possibleEvents || [] },
          },
          this.context,
        );
      }
      console.log('[AgentRouter] Synced', modules.length, 'agent modules from Rust');
    } catch (e) {
      console.warn('[AgentRouter] Failed to sync existing modules:', e);
    }
  }

  private async startBusListener(): Promise<void> {
    try {
      const unlisten = await listen<ModuleBusEvent>('dao:bus:event', (ev) => {
        this.handleIncomingEvent(ev.payload);
      });
      this.context.unlisten.set(SLOTS.BUS, unlisten);
    } catch (e) {
      console.warn('[AgentRouter] Failed to listen to Tauri events:', e);
    }
  }

  private handleIncomingEvent(event: ModuleBusEvent): void {
    dispatchBusEvent(event, this.context);
    for (const cb of this.eventListeners) {
      try { cb(event); } catch (err) { console.error('[AgentRouter] external listener error:', err); }
    }
  }
  /**
   * Start the Rust-side filesystem watcher on the workspace root.
   * Emits `file:watcher:created` events when new files appear.
   */
  async startFileWatcher(rootPath: string): Promise<void> {
    return startFileWatcherBridge(rootPath);
  }

  /**
   * Stop the Rust-side filesystem watcher.
   */
  async stopFileWatcher(): Promise<void> {
    return stopFileWatcherBridge();
  }
}

/**
 * Module-level IM reply status debug listener (survives HMR, always logs).
 * Kept here because it isn't part of the AgentRouterService's own
 * lifecycle (it logs even if init() failed).
 */
listen<{ type: string; data?: Record<string, unknown> }>('im:reply:status', (ev) => {
  console.log('[AgentRouter:Debug] IM reply status:', JSON.stringify(ev.payload));
}).catch(() => {});

/**
 * Register IM send handler so taskQueue / ceoChatRouter / imSessionService
 * can send messages back to IM platforms. v1.0.29 plan 043 W8 — single
 * handler replaces the legacy `registerImReplyHandler` + `registerImStreamHandler`
 * pair. Internal dispatch: `opts.stream` present → `output:gen-ai:chat:stream`
 * (sidecar routes to adapter.sendStreamFrame / fallback to sendOneShot on
 * finish); absent → `output:gen-ai:chat:message` (sidecar routes to
 * adapter.sendOneShot). module bus event names are immutable — plan 041
 * already-shipped sidecar depends on them.
 *
 * Kept at module-level to mirror the v1.0.0 side-effect ordering.
 */
let _imSendHandlerRegistered = false;
export function ensureImReplyHandlerRegistered(agentRouter: AgentRouterService): void {
  if (_imSendHandlerRegistered) return;
  _imSendHandlerRegistered = true;
  registerImSendHandler(async (opts: IMSendOptions) => {
    if (opts.stream) {
      // Stream frame path — 'start' / 'update' / 'finish' / 'cancel'.
      // Sidecar listens on `output:gen-ai:chat:stream` and either routes
      // to the platform adapter's `sendStreamFrame` (e.g. WeChat Work) or,
      // for adapters without streaming, falls back to `sendOneShot` on the
      // `finish` frame so a non-stream platform still gets the
      // user-visible message.
      await agentRouter.sendEvent('output:gen-ai:chat:stream', {
        conversationId: opts.conversationId,
        platform: opts.platform,
        streamId: opts.stream.streamId,
        op: opts.stream.op,
        content: opts.content,
        format: opts.format,
        priority: opts.priority,
        // plan 098 W3 — 多账号同平台时，只有 accountId 匹配的 sidecar 才发。
        accountId: opts.accountId,
      });
      console.log('[AgentRouter] Sent stream frame to IM platform:', opts.platform, opts.conversationId, opts.stream.op, opts.stream.streamId);
      return {
        ok: true,
        stream: { streamId: opts.stream.streamId, op: opts.stream.op },
      };
    }
    // 1-shot path — task completion notifications, simple acks, etc.
    await agentRouter.sendEvent('output:gen-ai:chat:message', {
      conversationId: opts.conversationId,
      platform: opts.platform,
      content: opts.content,
      format: opts.format,
      priority: opts.priority,
      accountId: opts.accountId,
    });
    console.log('[AgentRouter] Sent 1-shot reply to IM platform:', opts.platform, opts.conversationId);
    return { ok: true };
  });
}
