import type {
  AgentConfig,
  AgentInstance,
  AgentEvent,
  Task,
  TaskResult,
  EventCallback,
  Unsubscribe,
  AdapterContract,
  AdapterCapabilities,
} from '@clawdao/shared-types';

// IMPORTANT: store + daoBusSlice thunks are loaded LAZILY to avoid a
// circular import: base.ts ← adapters/* ← piRuntimeManager ← store
// (via slice re-exports). A top-level `import { store } from '../../store'`
// causes `BaseAgentAdapter` to be `undefined` when adapters extend it
// (the store import resolves before the class export). Lazy resolution
// via dynamic import() breaks the cycle while keeping the call sites
// synchronous from the caller's perspective (we await the dynamic
// import inside async methods).
import type { store } from '../../store';
// AppDispatch type is inferred from the dynamic import result
type AppDispatch = (action: unknown) => unknown;
import type {
  connectBus as ConnectBusT,
  disconnectBus as DisconnectBusT,
  registerConsumer as RegisterConsumerT,
  sendBusEvent as SendBusEventT,
} from '../../store/slices/unified/daoBusSlice';
type BusThunks = {
  connectBus: typeof ConnectBusT;
  disconnectBus: typeof DisconnectBusT;
  registerConsumer: typeof RegisterConsumerT;
  sendBusEvent: typeof SendBusEventT;
};
let _busThunks: BusThunks | null = null;
async function getBusThunks(): Promise<BusThunks> {
  if (_busThunks) return _busThunks;
  const mod = await import('../../store/slices/unified/daoBusSlice');
  _busThunks = {
    connectBus: mod.connectBus,
    disconnectBus: mod.disconnectBus,
    registerConsumer: mod.registerConsumer,
    sendBusEvent: mod.sendBusEvent,
  };
  return _busThunks;
}
let _store: { dispatch: (action: unknown) => unknown; getState: () => unknown; subscribe: (cb: () => void) => () => void } | null = null;
async function getStore() {
  if (_store) return _store;
  const mod = await import('../../store');
  _store = mod.store as typeof _store & { dispatch: (action: unknown) => unknown };
  return _store!;
}

/**
 * Module Bus event envelope.
 * After v1.0.2, the bus is owned by Rust (DaoModuleBus is the SINGLE
 * WebSocket client to the bus server-runtime). Adapters talk to the bus
 * via Redux thunks (→ Tauri IPC → Rust), NOT via direct WebSocket.
 *
 * The shape remains identical to the old WebSocket envelope so existing
 * adapter logic in handleBusMessage() needs no changes.
 */
interface DaoBusEvent {
  type: string;
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  route?: Record<string, unknown>;
}

/**
 * Abstract base class for all Agent Adapters.
 * Provides common lifecycle management, event handling,
 * and optional Module bus registration.
 */
export abstract class BaseAgentAdapter implements AdapterContract {
  abstract readonly type: string;
  abstract readonly config: AgentConfig;

  /** Optional capabilities metadata for runtime discovery */
  readonly capabilities: AdapterCapabilities | undefined = undefined;

  protected instances: Map<string, AgentInstance> = new Map();
  protected subscribers: Map<string, Set<EventCallback>> = new Map();
  protected eventSourceMap: Map<string, EventSource> = new Map();

  /**
   * Per-instance Redux store subscriptions for incoming bus events.
   * Replaces the old per-instance WebSocket connections.
   * The Rust DaoModuleBus is the SINGLE bus client; adapters observe
   * its emitted events through daoBusSlice.recentEvents.
   */
  private busSubscriptions: Map<string, () => void> = new Map();
  /** Track last-seen events per instance to avoid double-dispatch. */
  private busLastSeenSize: Map<string, number> = new Map();

  abstract detect(): Promise<boolean>;
  abstract install(): Promise<{ success: boolean; output: string }>;
  abstract start(config: Record<string, unknown>): Promise<AgentInstance>;
  abstract stop(instanceId: string): Promise<void>;
  abstract execute(instanceId: string, task: Task): Promise<TaskResult>;

  /**
   * Handle input:text events from the ClawDao Module Bus or direct invocation.
   * Subclasses should implement this to process incoming text messages.
   * Returns the response text for direct invocation mode.
   */
  protected abstract onInputText(
    instanceId: string,
    text: string,
    sessionId?: string,
    skipBus?: boolean,
    history?: Array<{ role: string; content: string; agentName?: string }>
  ): Promise<string>;

  getInstance(instanceId: string): AgentInstance | undefined {
    return this.instances.get(instanceId);
  }

  subscribe(instanceId: string, callback: EventCallback): Unsubscribe {
    if (!this.subscribers.has(instanceId)) {
      this.subscribers.set(instanceId, new Set());
    }
    this.subscribers.get(instanceId)!.add(callback);

    return () => {
      this.subscribers.get(instanceId)?.delete(callback);
    };
  }

  protected emit(instanceId: string, event: AgentEvent): void {
    const callbacks = this.subscribers.get(instanceId);
    if (callbacks) {
      callbacks.forEach((cb) => cb(event));
    }
  }

  protected createEvent(
    type: AgentEvent['type'],
    payload: Record<string, unknown>
  ): AgentEvent {
    return {
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
  }

  // ───────────────────────────────────────────────
  // ───────────────────────────────────────────────
  // Module Bus Registration (v1.0.2: Redux thunks, no per-instance WebSocket)
  // ───────────────────────────────────────────────
  //
  // Architecture: Rust's DaoModuleBus is the SINGLE WebSocket client to
  // The bus server-runtime. Adapters talk to it via Redux thunks (→ Tauri IPC
  // → Rust). This eliminates the N+1 connection problem and centralizes
  // reconnection/heartbeat/consumer-cache logic in Rust.
  //
  // Subclass API is UNCHANGED: `registerWithBus` / `registerBusConsumer` /
  // `sendOutputToBus` / `sendBusEvent` / `unregisterFromBus` keep their
  // signatures. The only change is their internal implementation, which
  // now dispatches Redux thunks instead of opening WebSockets.

  /**
   * Connect this adapter to the bus (idempotent).
   * Dispatches `connectBus` thunk (→ Rust IPC → Rust connects the singleton
   * WebSocket to the bus) and sets up a Redux subscription that dispatches
   * incoming bus events to this adapter's `handleBusMessage()`.
   *
   * Subclass API unchanged: subclasses call this exactly as before.
   */
  protected async registerWithBus(
    instanceId: string,
    moduleName: string,
    possibleEvents: string[],
    _port: number = 18790,
    _maxRetries: number = 3
  ): Promise<void> {
    const store = await getStore();
    const dispatch = store.dispatch as AppDispatch;

    // Connect Rust bus bridge (no-op if already connected).
    try {
      const result = await dispatch(_busThunks?.connectBus());
      if (_busThunks?.connectBus.rejected.match(result)) {
        throw new Error(
          `[${this.type}] Rust bus bridge connect failed: ${(result.payload as string) || 'unknown'}`
        );
      }
    } catch (err) {
      throw new Error(
        `[${this.type}] Bus registration failed for ${moduleName}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    // Set up Redux subscription that watches daoBusSlice.recentEvents
    // and dispatches new events to handleBusMessage.
    await this.subscribeToBusEvents(instanceId);
    console.log(`[${this.type}] Bus registered for ${moduleName} (events: ${possibleEvents.join(', ')})`);
  }

  /**
   * Subscribe to incoming bus events from the Rust bridge via Redux.
   * Each new event pushed to daoBusSlice.recentEvents is dispatched to
   * this instance's `handleBusMessage()` (which subclasses override via
   * `onInputText` for input:text events).
   */
  private async subscribeToBusEvents(instanceId: string): Promise<void> {
    // Don't double-subscribe.
    if (this.busSubscriptions.has(instanceId)) return;

    const store = await getStore();
    let lastSize = 0;
    const unsubscribe = store.subscribe(() => {
      const state = store.getState() as { daoBus?: { recentEvents?: unknown[] } };
      const events = state.daoBus?.recentEvents ?? [];
      // Only process new events (FIFO: most recent at index 0).
      if (events.length <= lastSize) {
        // Either no change or events were trimmed (reset baseline).
        lastSize = events.length;
        return;
      }
      const newCount = events.length - lastSize;
      const newEvents = events.slice(0, newCount) as DaoBusEvent[];
      for (const event of newEvents) {
        // Filter: only route events this adapter declared interest in
        // (best-effort: we route input:* and output:* events to all
        // subclasses; subclasses' handleBusMessage() further filters).
        this.handleBusMessage(instanceId, event);
      }
      lastSize = events.length;
    });

    this.busSubscriptions.set(instanceId, unsubscribe);
    this.busLastSeenSize.set(instanceId, 0);
  }

  /**
   * Register as a consumer for a bus event.
   * Dispatches `registerConsumer` thunk (→ Rust IPC → Rust's
   * DaoModuleBus caches the registration and re-asserts it on reconnect).
   */
  protected registerBusConsumer(
    instanceId: string,
    event: string,
    mode: 'consumer' | 'consumer-group' = 'consumer',
    group?: string
  ): void {
    // Sync fire-and-forget: warm the thunks cache on first use, then
    // dispatch synchronously on subsequent calls.
    const fire = () => {
      const thunks = _busThunks;
      const store = _store;
      if (!thunks || !store) return;
      const action = thunks.registerConsumer({ event, mode, group });
      (store.dispatch as AppDispatch)(action as unknown as Parameters<AppDispatch>[0]);
    };
    if (_busThunks && _store) {
      fire();
    } else {
      void getBusThunks().then(() => { fire(); });
    }
  }

  /**
   * Send an event to the bus.
   * Dispatches `sendBusEvent` thunk (→ Rust IPC → Rust's DaoModuleBus
   * sends the envelope to the bus over its single WebSocket).
   */
  protected sendBusEvent(
    instanceId: string,
    eventType: string,
    data: Record<string, unknown>
  ): void {
    const fire = () => {
      const thunks = _busThunks;
      const store = _store;
      if (!thunks || !store) return;
      const action = thunks.sendBusEvent({ eventType, data });
      (store.dispatch as AppDispatch)(action as unknown as Parameters<AppDispatch>[0]);
    };
    if (_busThunks && _store) {
      fire();
    } else {
      void getBusThunks().then(() => { fire(); });
    }
  }

  /**
   * Unregister from the bus. Idempotent.
   * Dispatches `disconnectBus` thunk (Rust tears down the singleton
   * WebSocket if no other consumers remain).
   */
  protected unregisterFromBus(instanceId: string): void {
    this.disconnectFromBus(instanceId);
  }

  /**
   * Close the bus connection for this instance.
   * Tears down the Redux subscription. Safe to call when no subscription
   * exists.
   */
  protected disconnectFromBus(instanceId: string): void {
    const unsub = this.busSubscriptions.get(instanceId);
    if (unsub) {
      unsub();
      this.busSubscriptions.delete(instanceId);
      this.busLastSeenSize.delete(instanceId);
    }
    // Note: Rust's disconnectBus is intentionally NOT called here —
    // the singleton bus is shared across all adapter instances. Use
    // `dispatch(dis_busThunks?.connectBus())` explicitly if you need to tear
    // down the global bridge (rare; usually only on app shutdown).
  }

  /**
   * Send an output message to the ClawDao Module Bus.
   * This should be called by subclasses when they have a response to send.
   * Implementation unchanged: still calls `sendBusEvent` internally.
   */
  protected sendOutputToBus(
    instanceId: string,
    text: string,
    sessionId?: string,
    extra: Record<string, unknown> = {}
  ): void {
    // plan 25 — parse text output for tool call patterns and emit unified events
    // so the SessionPanel can render ExecBlock folds for non-Pi agents
    // (OpenClaw / OpenCode / MCP etc.) whose tool calls happen internally.
    // Uses fire-and-forget — failures in parsing won't block the output event.
    this.parseTextAndEmitToolEvents(text, instanceId, sessionId).catch(() => {});
    this.sendBusEvent(instanceId, 'output:gen-ai:chat:message', {
      text,
      sessionId,
      agentType: this.type,
      ...extra,
    });
  }

  /**
   * Parse agent text output for tool call patterns and emit unified tool call events.
   * Non-Pi agents run tools internally and return text; this extracts patterns
   * like "Running git init... ✓" or "Creating backend/main.py" into ExecStep events.
   */
  private async parseTextAndEmitToolEvents(
    text: string,
    instanceId: string,
    sessionId?: string,
  ): Promise<void> {
    try {
      const { parseTextToExecSteps, emitToolCallEvent } = await import('../agentRouter/toolCallBus');
      const steps = parseTextToExecSteps(text);
      for (const step of steps) {
        emitToolCallEvent({
          sessionId: sessionId || instanceId,
          timestamp: new Date().toISOString(),
          sourceModule: `${this.type}-${instanceId}`,
          agentType: this.type,
          toolCall: {
            name: step.command,
            result: step.output,
            success: step.status !== 'failed',
          },
        });
      }
    } catch (e) {
      // Non-fatal: parsing failures should not block the output event
      console.warn('[base] parseTextAndEmitToolEvents failed:', e);
    }
  }

  /**
   * Send a tool-call event to the bus.
   * Used by adapters that surface tool execution (e.g. MCP).
   */
  protected sendToolCallToBus(
    instanceId: string,
    toolName: string,
    args: Record<string, unknown>,
    sessionId?: string,
    result?: string,
  ): void {
    // plan 25 — unified tool call bus event via agentRouter (not sendBusEvent)
    // so the SessionPanel's EVENT_TOOL_CALL listener receives it.
    // Dynamic import avoids circular dep with agentRouter → ... → store.
    import('../agentRouter/toolCallBus').then(({ emitToolCallEvent }) => {
      emitToolCallEvent({
        sessionId: sessionId || instanceId,
        timestamp: new Date().toISOString(),
        sourceModule: `${this.type}-${instanceId}`,
        agentType: this.type,
        toolCall: {
          name: toolName,
          parameters: typeof args === 'string' ? args : JSON.stringify(args),
          result,
          success: true,
        },
      });
    }).catch((err) => console.warn('[base] sendToolCallToBus failed:', err));
  }

  /**
   * Dispatch a bus event to the subclass's `onInputText` (or similar).
   * This method is now triggered by the Redux subscription (see
   * `subscribeToBusEvents`) rather than a direct WebSocket callback.
   * The method body is unchanged from the original WebSocket-based
   * implementation — it still filters on event.type and dispatches
   * input:text / input:voice to `onInputText`.
   */
  protected handleBusMessage(instanceId: string, event: DaoBusEvent): void {
    if (event.type !== 'transport:connection:heartbeat' && event.type !== 'module:announced') {
      console.log(`[${this.type}] Bus event:`, event.type, event.data);
    }

    switch (event.type) {
      case 'input:text': {
        const text = event.data?.text as string;
        const sessionId = event.data?.sessionId as string | undefined;
        const history = event.data?.history as Array<{ role: string; content: string; agentName?: string }> | undefined;
        if (text) {
          this.onInputText(instanceId, text, sessionId, false, history).catch((err) => {
            console.error(`[${this.type}] onInputText failed:`, err);
            this.sendOutputToBus(
              instanceId,
              `Error: ${err instanceof Error ? err.message : String(err)}`,
              sessionId,
              { error: true }
            );
          });
        }
        break;
      }
      // ADR-034 Stage 3 — `input:voice` case removed. The event was a dead
      // bus path (no producer since v1.0.x voice rewrite, see
      // SessionPanel/index.tsx:876-878 historical comment). Voice input
      // now flows through Tauri events (StageVoiceContext.tsx) → chat
      // sessions directly, not via the module bus.
      default:
        // Subclasses can handle other event types
        break;
    }
  }
}
