import { invoke } from './tauri';
import { store } from '../store';
import type { ModelInstance } from './aigc';

// ───────────────────────────────────────────────
// Types
// ───────────────────────────────────────────────

import type { RuntimeMode, RemoteModelConfig, ModelEntry } from './llm';
import { withLocalEndpoint } from './http/localEndpoint';

export type CapabilityType = 'tts' | 'voiceClone' | 'asr' | 'videoGen' | 'live';

export interface ModelCapability {
  type: CapabilityType;
  endpoints: Record<string, string>; // e.g. { synthesize: '/tts', clone: '/voice_clone' }
}

export interface ModelDescriptor {
  id: string;
  name: string;
  capabilities: ModelCapability[];
  gpuMemory?: number; // MB
  healthEndpoint?: string; // defaults to /ping
  baseUrl?: string; // remote models skip local launch
  modelType: 'local' | 'remote';
  runtimeMode: RuntimeMode;
  proxyPort?: number;
  remoteConfig?: RemoteModelConfig;
}

export interface UseModelOptions {
  capability: CapabilityType;
  endpoint: string; // named endpoint within the capability
  payload: unknown; // JSON body or FormData
  timeout?: number; // ms, default 60000
  signal?: AbortSignal;
}

export interface UseModelResult<T = unknown> {
  data: T;
  modelId: string;
  port: number;
}

export class ModelNotAvailableError extends Error {
  constructor(capability: string) {
    super(`No registered model provides capability: ${capability}`);
    this.name = 'ModelNotAvailableError';
  }
}

export class ModelStartError extends Error {
  constructor(modelId: string, reason: string) {
    super(`Model ${modelId} failed to start: ${reason}`);
    this.name = 'ModelStartError';
  }
}

// ───────────────────────────────────────────────
// GPU Resource Detection (U11)
// ───────────────────────────────────────────────

export interface GpuVramInfo {
  total: number;
  available: number;
  used: number;
}

/**
 * Track running model GPU memory usage for capacity checks.
 * Updated by the ModelRunner whenever a model starts/stops.
 */
let runningModelGpuMemory: Map<string, number> = new Map();

/**
 * Check whether the system has enough GPU VRAM to launch a model.
 * Returns true if no GPU info is available (fail-open), or if there's
 * enough headroom. Skips check when Tauri is not available (e.g., test env).
 */
export async function checkGpuCapacity(descriptor: ModelDescriptor): Promise<boolean> {
  try {
    // Skip check when not running in a Tauri environment (test, SSR, browser)
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return true;
    }
    const { invoke } = await import('./tauri');
    const info = await invoke<GpuVramInfo | null>('gpu_vram_info');
    if (!info) return true; // No GPU info available, skip check

    const totalUsed = Array.from(runningModelGpuMemory.values())
      .reduce((sum, mem) => sum + mem, 0);
    const projected = totalUsed + (descriptor.gpuMemory || 0);

    return projected <= info.available;
  } catch {
    return true; // Fail open — GPU check errors shouldn't block
  }
}

/**
 * Get current GPU usage summary for display in the UI.
 * Returns zeroed values when no GPU info is available.
 */
export async function getGpuUsage(): Promise<{ total: number; used: number; available: number }> {
  try {
    const { invoke } = await import('./tauri');
    const info = await invoke<GpuVramInfo | null>('gpu_vram_info');
    const totalUsed = Array.from(runningModelGpuMemory.values())
      .reduce((sum, mem) => sum + mem, 0);

    if (info) {
      return {
        total: info.total,
        used: totalUsed || info.used,
        available: info.available,
      };
    }

    // No GPU info — return calculated values if we have any running models
    if (runningModelGpuMemory.size > 0) {
      return { total: totalUsed, used: totalUsed, available: 0 };
    }

    return { total: 0, used: 0, available: 0 };
  } catch {
    return { total: 0, used: 0, available: 0 };
  }
}

// ───────────────────────────────────────────────
// Static capability mapping (v1 — hardcoded)
// In v2 this moves to config.json `runner` field
// ───────────────────────────────────────────────

const CAPABILITY_MAP: Record<string, { type: CapabilityType; endpoints: Record<string, string> }> = {
  soundTTS: { type: 'tts', endpoints: { synthesize: '/tts' } },
  soundClone: { type: 'voiceClone', endpoints: { clone: '/voice_clone' } },
  videoGen: { type: 'videoGen', endpoints: { generate: '/video_generate' } },
  asr: { type: 'asr', endpoints: { recognize: '/asr' } },
};

// ───────────────────────────────────────────────
// ModelRunner service
// ───────────────────────────────────────────────

class ModelRunner {
  private descriptors: Map<string, ModelDescriptor> = new Map();
  private capabilityRegistry: Map<CapabilityType, Set<string>> = new Map();
  private statusListeners: Set<(modelId: string, status: ModelInstance['status']) => void> = new Set();
  private unsubscribeStore: (() => void) | null = null;

  // ── Registration ──

  /** Register a model descriptor manually. */
  registerModel(descriptor: ModelDescriptor): void {
    this.descriptors.set(descriptor.id, descriptor);

    for (const cap of descriptor.capabilities) {
      let ids = this.capabilityRegistry.get(cap.type);
      if (!ids) {
        ids = new Set();
        this.capabilityRegistry.set(cap.type, ids);
      }
      ids.add(descriptor.id);
    }
  }

  /** Auto-sync from aigcSlice.packages and modelSlice.entries. Call once on app init. */
  syncFromStore(): void {
    const state = store.getState() as Record<string, unknown>;

    // ── 1. Sync from aigcSlice.packages ──
    const aigcState = state.aigc as
      | { packages: Array<{ id: string; name: string; functions: string[]; config?: { easyServer?: { entry?: string }; settings?: unknown } }> }
      | undefined;

    if (aigcState?.packages) {
      for (const pkg of aigcState.packages) {
        if (this.descriptors.has(pkg.id)) continue;

        const capabilities: ModelCapability[] = [];
        for (const fn of pkg.functions) {
          const mapped = CAPABILITY_MAP[fn];
          if (mapped) {
            capabilities.push({ type: mapped.type, endpoints: mapped.endpoints });
          }
        }

        if (capabilities.length === 0) continue;

        const runtimeMode: RuntimeMode =
          pkg.config?.easyServer?.entry === 'launcher'
            ? 'one-shot-process'
            : 'persistent-http';

        this.registerModel({
          id: pkg.id,
          name: pkg.name,
          capabilities,
          modelType: 'local',
          runtimeMode,
        });
      }
    }

    // ── 2. Sync from modelSlice.entries (local models with configJson) ──
    const modelState = state.model as { entries: ModelEntry[] } | undefined;

    if (modelState?.entries) {
      for (const entry of modelState.entries) {
        if (this.descriptors.has(entry.id)) continue;
        if (entry.category !== 'local') continue;

        const functions = entry.functions ?? entry.configJson?.functions ?? entry.models ?? [];
        const capabilities: ModelCapability[] = [];
        for (const fn of functions) {
          const mapped = CAPABILITY_MAP[fn];
          if (mapped) {
            capabilities.push({ type: mapped.type, endpoints: mapped.endpoints });
          }
        }

        if (capabilities.length === 0) continue;

        const runtimeMode: RuntimeMode =
          entry.configJson?.easyServer?.entry === 'launcher'
            ? 'one-shot-process'
            : entry.runtimeMode ?? 'persistent-http';

        this.registerModel({
          id: entry.id,
          name: entry.name || entry.title || 'Unnamed Model',
          capabilities,
          modelType: 'local',
          runtimeMode,
          baseUrl: entry.localUrl,
          gpuMemory: entry.configJson?.gpuMemory,
          proxyPort: entry.proxyPort,
          remoteConfig: entry.remoteConfig,
        });
      }
    }
  }

  /** Start listening to store updates for new model packages. */
  enableAutoSync(): void {
    if (this.unsubscribeStore) return;
    this.syncFromStore(); // initial sync
    this.unsubscribeStore = store.subscribe(() => {
      this.syncFromStore();
    });
  }

  /** Stop listening to store updates. */
  disableAutoSync(): void {
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
  }

  // ── Query ──

  /** Find the first registered model providing a capability. */
  findModel(capability: CapabilityType): ModelDescriptor | null {
    const ids = this.capabilityRegistry.get(capability);
    if (!ids || ids.size === 0) return null;
    const firstId = ids.values().next().value;
    if (!firstId) return null;
    return this.descriptors.get(firstId) ?? null;
  }

  /** Get status of all instances (reads from aigcSlice redux state). */
  status(modelId?: string): (ModelInstance & { port: number }) | Map<string, ModelInstance & { port: number }> {
    const state = store.getState();
    const aigc = (state as Record<string, unknown>).aigc as { instances: ModelInstance[] } | undefined;
    const instances = aigc?.instances ?? [];
    const map = new Map<string, ModelInstance & { port: number }>();

    for (const inst of instances) {
      map.set(inst.id, { ...inst, port: inst.port ?? 0 });
    }

    if (modelId) {
      return map.get(modelId) ?? { id: modelId, name: '', status: 'idle', port: 0 };
    }
    return map;
  }

  /** Check if a model is in a usable state (running or ready). */
  isUsable(modelId: string): boolean {
    const s = this.status(modelId) as ModelInstance & { port: number };
    return s.status === 'running' || s.status === 'ready';
  }

  // ── Lifecycle ──

  /** Start a model. Returns when health check passes or timeout. */
  async start(modelId: string, timeoutMs: number = 60_000): Promise<number> {
    const descriptor = this.descriptors.get(modelId);
    if (!descriptor) {
      throw new ModelStartError(modelId, 'model not registered');
    }

    // Remote models skip local launch — return port 0
    if (descriptor.modelType === 'remote' && descriptor.baseUrl) {
      this.notifyStatus(modelId, 'running');
      return 0;
    }

    // Check if already running (or ready for one-shot models)
    const status = this.status(modelId) as ModelInstance & { port: number };
    if (status.status === 'running' || status.status === 'ready') {
      return status.port;
    }

    // Route by runtime mode
    switch (descriptor.runtimeMode) {
      case 'persistent-http':
        return this.startPersistentHttp(modelId, timeoutMs);
      case 'one-shot-process':
        return this.activateOneShot(modelId);
      case 'remote-proxy':
        return this.startRemoteProxy(modelId);
      case 'direct-api':
        return 0;
      default:
        throw new ModelStartError(modelId, `Unknown runtime mode: ${descriptor.runtimeMode}`);
    }
  }

  private async startPersistentHttp(modelId: string, timeoutMs: number): Promise<number> {
    // Check GPU capacity before launching (best-effort)
    const descriptor = this.descriptors.get(modelId)!;
    try {
      const hasCapacity = await checkGpuCapacity(descriptor);
      if (!hasCapacity) {
        this.notifyStatus(modelId, 'error');
        throw new ModelStartError(
          modelId,
          `Insufficient GPU memory: model requires ${descriptor.gpuMemory ?? 'unknown'} MB`
        );
      }
    } catch (err) {
      if (err instanceof ModelStartError) throw err;
      console.warn('[ModelRunner] GPU check failed, proceeding:', err);
    }

    // Launch via existing aigc command
    this.notifyStatus(modelId, 'starting');
    const pkg = (store.getState() as Record<string, unknown>).aigc as {
      packages: Array<{ id: string; name: string; path: string; version: string; title: string; description: string; functions: string[]; config: Record<string, unknown> }>;
    };

    const found = pkg.packages.find((p) => p.id === modelId);
    if (!found) {
      throw new ModelStartError(modelId, 'package not found in aigcSlice');
    }

    let instance: ModelInstance;
    try {
      instance = await invoke<ModelInstance>('aigc_start_model', { package: found });
    } catch (err) {
      this.notifyStatus(modelId, 'error');
      throw new ModelStartError(modelId, String(err));
    }

    // Wait for health check (poll every 2s)
    const port = instance.port;
    if (!port) {
      this.notifyStatus(modelId, 'error');
      throw new ModelStartError(modelId, 'no port assigned');
    }

    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      try {
        const healthy = await invoke<boolean>('aigc_health_check', { id: modelId });
        if (healthy) {
          // Track GPU memory usage after successful start
          if (descriptor.gpuMemory) {
            runningModelGpuMemory.set(modelId, descriptor.gpuMemory);
          }
          this.notifyStatus(modelId, 'running');
          return port;
        }
      } catch {
        // not healthy yet, keep waiting
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    this.notifyStatus(modelId, 'error');
    throw new ModelStartError(modelId, `health check timed out after ${timeoutMs}ms`);
  }

  private async activateOneShot(modelId: string): Promise<number> {
    // One-shot models don't allocate a port
    // Launch via aigc command; health check will set status to Ready
    this.notifyStatus(modelId, 'activating');
    const pkg = (store.getState() as Record<string, unknown>).aigc as {
      packages: Array<{ id: string; name: string; path: string; version: string; title: string; description: string; functions: string[]; config: Record<string, unknown> }>;
    };

    const found = pkg.packages.find((p) => p.id === modelId);
    if (!found) {
      throw new ModelStartError(modelId, 'package not found in aigcSlice');
    }

    try {
      await invoke<ModelInstance>('aigc_start_model', { package: found });
    } catch (err) {
      this.notifyStatus(modelId, 'error');
      throw new ModelStartError(modelId, String(err));
    }

    // Return 0 — one-shot models don't use HTTP ports
    return 0;
  }

  private async startRemoteProxy(modelId: string): Promise<number> {
    const descriptor = this.descriptors.get(modelId);
    if (!descriptor?.remoteConfig) {
      throw new ModelStartError(modelId, 'remote config not found');
    }

    const rc = descriptor.remoteConfig;
    const proxyPort = rc.proxyPort ?? (await this.allocateProxyPort());

    // Register endpoint with Rust proxy
    await invoke('remote_proxy_add_endpoint', {
      endpoint: {
        id: modelId,
        name: descriptor.name,
        url: descriptor.baseUrl,
        apiKey: undefined,
        timeoutSeconds: rc.retryTimeout,
        retryPolicy: {
          maxAttempts: rc.retryMaxAttempts,
          baseDelayMs: 1000,
          maxDelayMs: 30000,
          retryableStatuses: [502, 503, 504, 429],
        },
        healthCheckInterval: rc.healthCheckInterval,
        healthCheckPath: rc.healthCheckPath,
      },
    });

    // Start local proxy server
    const actualPort = await invoke<number>('remote_proxy_start_server', { port: proxyPort });

    // Update descriptor
    descriptor.proxyPort = actualPort;
    this.descriptors.set(modelId, descriptor);

    return actualPort;
  }

  private async allocateProxyPort(): Promise<number> {
    // Use Rust port allocator
    return invoke<number>('get_available_port');
  }

  /** Stop a model. */
  async stop(modelId: string): Promise<void> {
    this.notifyStatus(modelId, 'stopping');
    try {
      await invoke('aigc_stop_model', { id: modelId });
      // Remove GPU memory tracking
      runningModelGpuMemory.delete(modelId);
      this.notifyStatus(modelId, 'stopped');
    } catch (err) {
      this.notifyStatus(modelId, 'error');
      throw err;
    }
  }

  // ── Core invoke ──

  /** Call a model capability. Auto-starts the model if not running. */
  async use<T = unknown>(options: UseModelOptions): Promise<UseModelResult<T>> {
    const { capability, endpoint: endpointName, payload, timeout = 60_000, signal } = options;

    const descriptor = this.findModel(capability);
    if (!descriptor) {
      throw new ModelNotAvailableError(capability);
    }

    // Find the endpoint URL for the named endpoint
    const capDef = descriptor.capabilities.find((c) => c.type === capability);
    const urlPath = capDef?.endpoints[endpointName];
    if (!urlPath) {
      throw new Error(`Capability ${capability} has no endpoint named "${endpointName}"`);
    }

    // Ensure model is ready based on runtime mode
    let baseUrl: string;
    switch (descriptor.runtimeMode) {
      case 'persistent-http': {
        const port = await this.start(descriptor.id, timeout);
        baseUrl = `http://127.0.0.1:${port}`;
        break;
      }
      case 'one-shot-process': {
        // Ensure launcher is activated
        await this.start(descriptor.id, timeout);
        // For one-shot, we still need the port if any (usually 0)
        const status = this.status(descriptor.id) as ModelInstance & { port: number };
        baseUrl = `http://127.0.0.1:${status.port || 0}`;
        break;
      }
      case 'remote-proxy': {
        const proxyPort = await this.start(descriptor.id, timeout);
        baseUrl = `http://127.0.0.1:${proxyPort}/proxy/${descriptor.id}`;
        break;
      }
      case 'direct-api': {
        if (descriptor.remoteConfig?.useLocalProxy && descriptor.proxyPort) {
          baseUrl = `http://127.0.0.1:${descriptor.proxyPort}/proxy/${descriptor.id}`;
        } else {
          baseUrl = descriptor.baseUrl ?? '';
        }
        break;
      }
    }

    const url = `${baseUrl.replace(/\/$/, '')}${urlPath}`;

    // Check abort signal before invoke
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      const result = await invoke<{ status: number; body: string }>('proxy_http_request', {
        req: withLocalEndpoint({
          url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          bodyJson: payload,
        }),
      });

      if (result.status >= 400) {
        throw new Error(`Model request failed: ${result.status} ${result.body}`);
      }

      const data = JSON.parse(result.body) as T;

      return {
        data,
        modelId: descriptor.id,
        port: 0,
      };
    } catch (err) {
      if (err instanceof ModelNotAvailableError || err instanceof ModelStartError) throw err;
      throw new Error(`Model invoke error for ${descriptor.id}/${endpointName}: ${err}`);
    }
  }

  // ── Events ──

  /** Subscribe to model status changes. Returns unsubscribe function. */
  onStatusChange(callback: (modelId: string, status: ModelInstance['status']) => void): () => void {
    this.statusListeners.add(callback);
    return () => {
      this.statusListeners.delete(callback);
    };
  }

  private notifyStatus(modelId: string, status: ModelInstance['status']): void {
    for (const cb of this.statusListeners) {
      try {
        cb(modelId, status);
      } catch {
        // swallow listener errors
      }
    }
  }

  // ── Cleanup ──

  destroy(): void {
    this.disableAutoSync();
    this.descriptors.clear();
    this.capabilityRegistry.clear();
    this.statusListeners.clear();
  }
}

export const modelRunner = new ModelRunner();
