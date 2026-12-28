import type { AgentAdapter, AgentConfig, AgentInstance, EventCallback, Unsubscribe } from './index.js';

/**
 * AdapterContract — explicit interface for all agent adapters.
 *
 * Extends AgentAdapter with standardized error handling, documented
 * behavioral contracts, and runtime capability metadata.
 *
 * ## Lifecycle Contract
 *
 * ### detect()
 * - Pre-condition: None (safe to call at any time).
 * - Post-condition: Returns `true` if agent is available, `false` otherwise.
 * - Never throws — returns `false` on any error.
 *
 * ### install()
 * - Pre-condition: `detect()` returned `false` (or safe to call regardless).
 * - Post-condition: Returns `{ success: true }` on successful install.
 * - May open external URLs for manual download — returns `{ success: false, output }` in that case.
 *
 * ### start(config)
 * - Pre-condition: `detect()` returned `true`, or install succeeded.
 * - Post-condition: Returns `AgentInstance` with status `'running'` or `'starting'`.
 * - On failure: throws `Error` with user-facing message (❌ prefix for Chinese UI).
 * - SHOULD register with the module bus on successful start (see bus registration contract).
 * - SHOULD be idempotent if instance already exists (return existing or restart).
 *
 * ### stop(instanceId)
 * - Pre-condition: `start()` was called and returned an instance.
 * - Post-condition: Instance map entry removed, process killed, bus disconnected.
 * - Idempotent: safe to call multiple times on the same or non-existent instanceId.
 * - MUST clean up: bus WebSocket connections, OS processes, SSE EventSource, heartbeat timers.
 *
 * ### execute(instanceId, task)
 * - Pre-condition: Agent instance is running.
 * - Post-condition: Returns `TaskResult` with `success`/`error` status.
 * - NEVER throws — returns `TaskResult` with error string on failure.
 * - For bus-driven adapters: SHOULD delegate to `onInputText()`.
 *
 * ## Error Contract
 * - All error returns SHOULD use `AppError.code` from `ERRORS` for programmatic consumers.
 * - User-facing error messages SHOULD use Chinese with ❌ prefix.
 * - Methods SHOULD NOT throw unless the error is unrecoverable.
 * - `execute()` MUST return `TaskResult` with error string, never throw.
 * - Error details SHOULD include `AppError` in `TaskResult.data` so callers can inspect `data.code`.
 *
 * ## Bus Registration Contract
 * - `start()` SHOULD call `registerWithBusStandard()` after instance is running.
 * - `stop()` MUST call `unregisterFromBus()` before cleanup.
 * - Bus registration failure SHOULD NOT prevent adapter from starting (graceful degradation).
 * - Heartbeat MUST be maintained while bus connection is open (every 15s).
 *
 * ## Resource Cleanup Contract
 * - `stop()` MUST close bus connections, kill processes, clear instance map.
 * - `stop()` is idempotent — calling on non-existent instanceId is a no-op.
 * - Event listeners (SSE, WebSocket) MUST be cleaned up on stop.
 */
export interface AdapterContract extends AgentAdapter {
  /** Adapter type identifier (e.g., 'opencode', 'openclaw', 'mcp') */
  readonly type: string;

  /** Adapter metadata configuration */
  readonly config: AgentConfig;

  /**
   * Optional capabilities metadata for runtime discovery.
   * Describes which event types, execution paths, and bus features this adapter supports.
   */
  readonly capabilities?: AdapterCapabilities;

  /**
   * Get a running instance by ID.
   * Returns undefined if no instance exists for the given ID.
   */
  getInstance(instanceId: string): AgentInstance | undefined;

  /**
   * Subscribe to instance events (stdout, stderr, status_change, task_output, error).
   * Returns an unsubscribe function that removes the callback.
   */
  subscribe(instanceId: string, callback: EventCallback): Unsubscribe;
}

/**
 * Metadata about an adapter's capabilities and requirements.
 * Used for runtime capability discovery and contract verification.
 */
export interface AdapterCapabilities {
  /** Event types this adapter can produce on the bus (e.g., 'output:gen-ai:chat:message') */
  supportedEventTypes?: string[];

  /** Whether this adapter supports the execute() (CEO task queue) path */
  supportsExecute?: boolean;

  /** Whether this adapter supports the onInputText() (bus-driven) path */
  supportsOnInputText?: boolean;

  /** Whether this adapter requires bus registration for full functionality */
  requiresBus?: boolean;
}
