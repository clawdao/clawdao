import { invoke } from '../services/tauri';
import type { AgentInstance, Task, TaskResult, ToolDefinition } from '@clawdao/shared-types';
import { opencodeAdapter } from './adapters/opencode';
import { mcpAdapter } from './adapters/mcp';
import { employeeAdapter } from './adapters/employeeAdapter';
import { store } from '../store';
import { CronService } from './cron/service';
import { tauriCronStore } from './cron/store';
import { EmployeeSessionManager } from './pi/employeeSessionManager';

/**
 * Pi Runtime Manager — 中央 Pi session / agent adapter 路由器。
 *
 * 历史命名：曾叫 `agentRuntime.ts`（v1.x 时期），2.13 重命名后改为
 * `piRuntimeManager.ts`，强调它现在同时管理两件事：
 *  1. 传统 adapter map（OpenClaw / OpenCode / MCP）— 通过 `agentId` 路由
 *  2. CEO / Employee 的 Pi session（Sub-Plan A+B+D 引入）— 内部默认走 Pi
 *
 * 这两个职责对外仍然以 `agentRuntime` 的形式暴露（向后兼容），
 * 实际上 `agentRuntime === piRuntimeManager` 同一个实例。
 */

// employeeAdapter is HTTP-gateway-based (not a separate process) and is handled
// by the HTTP gateway flow, so it is intentionally NOT in this adapters
// list. Including it would create a circular import (piRuntimeManager ←
// taskQueue.slice ← store ← taskQueue.slice, with employeeAdapter pulled in
// at module load time before pi.ts finishes evaluating).
const adapters = [opencodeAdapter, mcpAdapter];

export class PiRuntimeManager {
  private adapterMap: Map<string, typeof adapters[0]> = new Map();
  /** Track bus-discovered modules for cleanup */
  private busDiscoveredModules: Set<string> = new Set();
  private unsubscribeFromStore: (() => void) | null = null;

  constructor() {
    for (const adapter of adapters) {
      this.adapterMap.set(adapter.config.id, adapter);
    }
  }

  /**
   * Subscribe to module:announced events from the DaoBus and register
   * matching plugin adapters into the adapter map.
   *
   * This enables bus-discovered adapters (e.g., a remote MCP server that
   * announces itself) to be found via getAdapter() and routed tasks, while
   * maintaining backward compatibility with the static registration pattern.
   *
   * Call once after PiRuntimeManager is constructed.
   */
  discoverFromBus(): void {
    // Avoid duplicate subscriptions
    if (this.unsubscribeFromStore) return;

    this.unsubscribeFromStore = store.subscribe(() => {
      const currentModules = store.getState().daoBus.modules;
      for (const mod of currentModules) {
        if (this.busDiscoveredModules.has(mod.name)) continue;

        // Extract plugin ID from the module announcement's identity
        const identity = mod.identity;
        let pluginId: string | undefined;
        if (identity?.plugin && typeof identity.plugin === 'object') {
          pluginId = (identity.plugin as Record<string, unknown>).id as string | undefined;
        }
        if (!pluginId && identity?.id) {
          pluginId = identity.id as string;
        }
        if (!pluginId && mod.name.includes('-')) {
          pluginId = mod.name.split('-')[0];
        }
        if (!pluginId) continue;

        // Check if this plugin matches an adapter we already know
        if (this.adapterMap.has(pluginId)) {
          this.busDiscoveredModules.add(mod.name);
          console.log(`[AgentRuntime] Bus-discovered adapter: ${pluginId} (module: ${mod.name})`);
        }
      }
    });
  }

  /** Clean up store subscription */
  destroy(): void {
    if (this.unsubscribeFromStore) {
      this.unsubscribeFromStore();
      this.unsubscribeFromStore = null;
    }
    this.busDiscoveredModules.clear();
  }

  getAdapter(agentId: string) {
    return this.adapterMap.get(agentId);
  }

  async detect(agentId: string): Promise<boolean> {
    const adapter = this.getAdapter(agentId);
    if (!adapter) return false;
    return adapter.detect();
  }

  async start(agentId: string, config?: Record<string, unknown>): Promise<AgentInstance> {
    const adapter = this.getAdapter(agentId);
    if (!adapter) {
      throw new Error(`Unknown agent type: ${agentId}`);
    }

    // 1. Detect if installed
    const installed = await adapter.detect();
    if (!installed) {
      const installResult = await adapter.install();
      if (!installResult.success) {
        throw new Error(
          `${adapter.config.displayName} is not installed or not in PATH.\n${installResult.output}`
        );
      }
      // After install, try again
      const retry = await adapter.detect();
      if (!retry) {
        throw new Error(
          `${adapter.config.displayName} install appeared to succeed but still not detected. ` +
          `Please restart the app and try again.`
        );
      }
    }

    // 2. Start via adapter
    console.log('[AgentRuntime] Starting adapter for:', agentId);
    const instance = await adapter.start({
      id: agentId,
      ...config,
    });
    console.log('[AgentRuntime] Adapter returned instance:', JSON.stringify(instance));

    // 3. Persist to database (fire and forget)
    this.persistInstance(instance).catch(console.warn);

    return instance;
  }

  async stop(agentId: string): Promise<void> {
    const adapter = this.getAdapter(agentId);
    if (!adapter) return;

    await adapter.stop(agentId);

    // Update database
    try {
      await invoke('db_save_instance', {
        instance: {
          id: agentId,
          agent_id: agentId,
          status: 'stopped',
          pid: null,
          port: null,
          started_at: null,
          stopped_at: new Date().toISOString(),
          config_json: '{}',
        },
      });
    } catch (e) {
      console.warn('Failed to update instance status:', e);
    }
  }

  async execute(agentId: string, task: Task): Promise<TaskResult> {
    const adapter = this.getAdapter(agentId);
    if (!adapter) {
      return {
        taskId: task.id,
        success: false,
        error: `Unknown agent type: ${agentId}`,
      };
    }
    return adapter.execute(agentId, task);
  }

  subscribe(
    agentId: string,
    callback: (event: { type: string; payload: Record<string, unknown> }) => void
  ) {
    const adapter = this.getAdapter(agentId);
    if (!adapter) return () => {};
    return adapter.subscribe(agentId, (event) =>
      callback(event as unknown as { type: string; payload: Record<string, unknown> })
    );
  }

  getInstance(agentId: string): AgentInstance | undefined {
    const adapter = this.getAdapter(agentId);
    return adapter?.getInstance(agentId);
  }

  private async persistInstance(instance: AgentInstance): Promise<void> {
    await invoke('db_save_instance', {
      instance: {
        id: instance.id,
        agent_id: instance.agentType,
        status: instance.status,
        pid: instance.pid ?? null,
        port: instance.port ?? null,
        started_at: instance.startedAt ?? null,
        stopped_at: null,
        config_json: instance.config ? JSON.stringify(instance.config) : '{}',
      },
    });
  }
}

export const piRuntimeManager = new PiRuntimeManager();

/**
 * 历史别名：保留 `agentRuntime` 这个旧名字作为 re-export。
 * 让 2.13 之前的 caller 不至于立刻编译失败。下个 release cycle 会删。
 * @deprecated Use `piRuntimeManager` instead.
 */
export const agentRuntime = piRuntimeManager;

/**
 * v2.11 stage 2: activate bus-discovered adapter mechanism.
 *
 * Call this once at app startup, after the Redux store is initialized.
 * Without this call, adapters announced via the module bus would not be
 * tracked, and getAdapter() would return undefined for them.
 *
 * Exposed as a function (rather than auto-called on import) so tests
 * can construct their own store mock before the subscription is wired.
 */
export function activateBusDiscovery(): void {
  piRuntimeManager.discoverFromBus();
}

// ── CEO session manager (v1.0.25-pi) ────────────────────────────────
//
// The CEO is a singleton long-lived Pi session. The shape differs
// from the per-Employee adapter map above: there's only ever one CEO.
// Lazily created on first call, disposed only on explicit `reset()`.
//
// v1.0.25-pi — inlined from `services/pi/ceoSession.ts` (deleted).
// The original module was a no-op stub: `promptCeo` only logged,
// `executeCeo` returned `success: true` without ever talking to the
// SDK. The CEO chat UI actually goes through
// `ceo-chat-service.ts → createCeoSessionViaGateway` (HTTP Gateway),
// so the only thing `ceoSession.ts` was actually doing was maintaining
// module-level singleton state + types. Moving that state here keeps
// the singleton close to its only consumer (this file) and lets us
// delete a whole layer of indirection.

// Plan 053 §3.1 — re-export from canonical location.
// Historical: this file used to define `CEO_SESSION_KEY` as the old
// legacy key. That literal drifted from the sidecar canonical
// `'clawdao:employee:ceo'` (used by ask-user-question.ts). Now sourced
// from ceoSessionKey.ts so a single constant drives every site.
export { CEO_SESSION_KEY } from './pi/ceoSessionKey';
import { CEO_SESSION_KEY } from './pi/ceoSessionKey';

export interface EmployeeRegistryLike {
  getById(id: string): unknown;
  list(): unknown[];
}

export interface EmployeeDispatcherLike {
  dispatch(
    employeeId: string,
    task: string,
    signal: AbortSignal,
  ): Promise<{ reply: string; durationMs: number; errored: boolean }>;
}

export interface FsWriter {
  writeFile(path: string, contents: string): Promise<void>;
  exists(path: string): Promise<boolean>;
}

export interface CeoSessionDeps {
  globalTools?: ToolDefinition[];
  employeeRegistry: EmployeeRegistryLike;
  dispatcher: EmployeeDispatcherLike;
  fsWriter: FsWriter;
}

export interface CeoSessionState {
  employeeId: string;
  subscribers: Set<unknown>;
  createdAt: string;
}

let _ceoSessionState: CeoSessionState | null = null;

/**
 * Lazy singleton — returns the same `CeoSessionState` on every call.
 * The state object carries only metadata (subscriber set + createdAt);
 * the actual session lives in the HTTP Gateway sidecar (keyed by
 * `CEO_SESSION_KEY`).
 */
async function getOrCreateCeoSession(_deps: CeoSessionDeps): Promise<CeoSessionState> {
  if (_ceoSessionState) return _ceoSessionState;
  _ceoSessionState = {
    employeeId: CEO_SESSION_KEY,
    subscribers: new Set(),
    createdAt: new Date().toISOString(),
  };
  return _ceoSessionState;
}

/** Tear down the singleton. Safe to call when no session exists. */
async function resetCeoSession(): Promise<void> {
  _ceoSessionState = null;
}

export interface CeoSessionManagerOptions {
  employeeRegistry?: EmployeeRegistryLike;
  dispatcher?: EmployeeDispatcherLike;
  fsWriter?: FsWriter;
  globalTools?: CeoSessionDeps['globalTools'];
}

/**
 * Default employee registry backed by the Redux `employee` slice.
 * The CEO's `dispatch_to_employee` tool calls `getById` to verify
 * the target exists, and the system-prompt builder calls `list()` to
 * snapshot the org structure.
 */
function reduxEmployeeRegistry(): EmployeeRegistryLike {
  return {
    getById: (id) => store.getState().employee.items.find((e: { id: string }) => e.id === id),
    list: () => store.getState().employee.items,
  };
}

export const ceoSessionManager = {
  /** Idempotent: returns the same instance on every call. */
  async getOrCreate(overrides: CeoSessionManagerOptions = {}) {
    return getOrCreateCeoSession({
      employeeRegistry: overrides.employeeRegistry ?? reduxEmployeeRegistry(),
      dispatcher: overrides.dispatcher ?? createDefaultDispatcher(),
      fsWriter: overrides.fsWriter ?? createDefaultFsWriter(),
      globalTools: overrides.globalTools,
    });
  },
  /** Tear down the singleton. Safe to call when no session exists. */
  async reset() {
    await resetCeoSession();
  },
  /** The session key Pi uses. Exposed for logging / debugging. */
  sessionKey: CEO_SESSION_KEY,
};

// ── Per-employee Pi session manager (Plan 053 §3.2) ───────────────
//
// Every non-CEO Employee gets its own long-lived Pi session, with
// LRU cap = 50. The CEO is intentionally NOT in this manager — its
// lifecycle is one global session that never gets evicted; ceoSessionManager
// above handles that case. The default singleton here is wired lazily
// so tests can construct their own EmployeeSessionManager before the
// first `getOrCreate` lands.

/**
 * Plan 053 §3.2 — per-employee long-lived Pi session manager.
 * Sits next to `ceoSessionManager` (above) and follows the same
 * lazy-singleton pattern. The CEO has its own dedicated manager
 * because its lifecycle is different (one global session, never
 * evicted); this manager is for every other Employee in the org.
 *
 * The plan §3.2 关键决策 apply: reuse the Pi HTTP gateway transport
 * (the same `AgentServerSession` the CEO uses), LRU cap = 50, no
 * background eviction task, no persistence.
 */
export {
  EmployeeSessionManager,
  MAX_EMPLOYEE_SESSIONS,
  DEFAULT_EMPLOYEE_SESSION_ID,
  makeSessionKey as makeEmployeeSessionKey,
  parseSessionKey as parseEmployeeSessionKey,
  _resetEmployeeSessionManagerForTest,
  type EmployeeSessionInfo,
} from './pi/employeeSessionManager';

import { getEmployeeSessionManager } from './pi/employeeSessionManager';
/**
 * Default singleton — wired lazily on first access. Callers that
 * need a manager with custom deps (tests, scripts) can construct
 * their own `EmployeeSessionManager` directly via
 * `import { EmployeeSessionManager } from './pi/employeeSessionManager'`.
 */
export const employeeSessionManager: EmployeeSessionManager = getEmployeeSessionManager();

function createDefaultDispatcher(): EmployeeDispatcherLike {
  // Sub-Plan D: in-process dispatch via the Pi adapter. The adapter
  // already handles "session not running" by returning a TaskResult
  // with `success: false`, so we never throw.
  return {
    async dispatch(employeeId, task, signal) {
      const startedAt = Date.now();
      const t: Task = {
        id: `ceo-dispatch-${Date.now()}`,
        type: 'chat',
        payload: { content: task },
      };
      const result = await employeeAdapter.execute(employeeId, t);
      if (signal.aborted) {
        return { reply: '', durationMs: Date.now() - startedAt, errored: true };
      }
      const reply = result.error ?? (typeof result.data?.text === 'string' ? result.data.text : '');
      return {
        reply,
        durationMs: Date.now() - startedAt,
        errored: !result.success,
      };
    },
  };
}

function createDefaultFsWriter(): FsWriter {
  return {
    async writeFile(path, contents) {
      const { invoke } = await import('@/services/tauri');
      await invoke('write_text_file', { path, contents });
    },
    async exists(path) {
      try {
        const { invoke } = await import('@/services/tauri');
        return await invoke<boolean>('path_exists', { path });
      } catch {
        return false;
      }
    },
  };
}

// ── CronService integration (Sub-Plan U3) ──────────────────────────
//
// Singleton CronService instance wired to the production store and
// default employee dispatcher.  Call `activateCronService()` once at
// app startup to begin polling for due jobs.

export let cronService: CronService | null = null;

/**
 * Create and start the singleton CronService.
 *
 * Idempotent — returns the same instance on subsequent calls.
 * The first tick fires immediately; subsequent ticks every 5 seconds.
 */
export function activateCronService(): CronService {
  if (cronService) return cronService;
  cronService = new CronService({
    store: tauriCronStore,
    dispatcher: createDefaultDispatcher(),
    tickMs: 5_000,
  });
  cronService.start().catch(console.error);
  return cronService;
}
