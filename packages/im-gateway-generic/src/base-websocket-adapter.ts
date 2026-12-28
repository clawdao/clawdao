/**
 * base-websocket-adapter — shared WebSocket adapter base (v1.0.4)
 *
 * Consolidates connection lifecycle (connect / heartbeat / reconnect /
 * message dispatch) for all IM platform adapters. Each adapter
 * (wechat, feishu, telegram, ...) previously wrote its own WebSocket
 * management; this base class provides the common pattern.
 *
 * ## Usage
 *
 * ```ts
 * import { BaseWebSocketAdapter } from './base-websocket-adapter'
 *
 * class WechatAdapter extends BaseWebSocketAdapter {
 *   protected getEndpoint(): string {
 *     return 'wss://ws.wechat.example.com/v1'
 *   }
 *
 *   protected onMessage(msg: unknown): void {
 *     // adapter-specific message handling
 *   }
 *
 *   protected getHeartbeatPayload(): unknown {
 *     return { type: 'ping' }
 *   }
 *
 *   protected getHeartbeatIntervalMs(): number {
 *     return 30_000
 *   }
 * }
 * ```
 *
 * ## Why a base class?
 *
 * 1. **DRY** — 9 IM adapters had near-identical connect/heartbeat/reconnect
 * 2. **Consistent UX** — single reconnect backoff strategy across platforms
 * 3. **Easier testing** — one base class to mock
 * 4. **Better observability** — single place to add logging/metrics
 */

export type AdapterState = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface BaseWebSocketAdapterOptions {
  /** Initial reconnect delay in ms. Default: 1000. */
  initialReconnectDelayMs?: number;
  /** Max reconnect delay (exponential backoff cap). Default: 30000. */
  maxReconnectDelayMs?: number;
  /** Heartbeat interval in ms. Default: 30000. */
  heartbeatIntervalMs?: number;
  /** Connection timeout in ms. Default: 10000. */
  connectionTimeoutMs?: number;
  /** Max reconnect attempts. Default: Infinity. */
  maxReconnectAttempts?: number;
  /** Optional logger callback. */
  onLog?: (level: 'debug' | 'info' | 'warn' | 'error', message: string) => void;
  /** Optional state change callback. */
  onStateChange?: (state: AdapterState, error?: Error) => void;
}

/**
 * Abstract base for WebSocket-based IM adapters.
 *
 * Subclasses override `getEndpoint`, `onMessage`, and (optionally)
 * `getHeartbeatPayload` / `getHeartbeatIntervalMs`.
 */
export abstract class BaseWebSocketAdapter {
  protected ws: WebSocket | null = null;
  protected state: AdapterState = 'disconnected';
  protected reconnectAttempts = 0;
  protected reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  protected heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  protected connectionTimer: ReturnType<typeof setTimeout> | null = null;
  protected shouldReconnect = true;

  constructor(protected readonly options: BaseWebSocketAdapterOptions = {}) {}

  /** Get the WebSocket endpoint URL. Subclass MUST implement. */
  protected abstract getEndpoint(): string;

  /** Handle an incoming message. Subclass MUST implement. */
  protected abstract onMessage(data: unknown): void;

  /** Get the heartbeat payload. Default: empty object. */
  protected getHeartbeatPayload(): unknown {
    return {};
  }

  /** Get the heartbeat interval in ms. Default: 30000. */
  protected getHeartbeatIntervalMs(): number {
    return this.options.heartbeatIntervalMs ?? 30_000;
  }

  /** Optional auth headers (e.g., for Sec-WebSocket-Protocol). */
  protected getAuthHeaders(): Record<string, string> {
    return {};
  }

  /** Connect to the WebSocket endpoint. */
  connect(): Promise<void> {
    if (this.state === 'connected' || this.state === 'connecting') {
      return Promise.resolve();
    }
    this.shouldReconnect = true;
    this.setState('connecting');

    return new Promise((resolve, reject) => {
      try {
        // In browser, WebSocket doesn't support custom headers; subclasses
        // can use Sec-WebSocket-Protocol via the second arg if needed.
        this.ws = new WebSocket(this.getEndpoint());
        const timeoutMs = this.options.connectionTimeoutMs ?? 10_000;
        this.connectionTimer = setTimeout(() => {
          this.log('error', 'Connection timeout');
          this.handleClose();
          reject(new Error('Connection timeout'));
        }, timeoutMs);

        this.ws.onopen = () => {
          if (this.connectionTimer) {
            clearTimeout(this.connectionTimer);
            this.connectionTimer = null;
          }
          this.setState('connected');
          this.reconnectAttempts = 0;
          this.startHeartbeat();
          this.log('info', 'Connected');
          resolve();
        };

        this.ws.onmessage = (ev) => {
          let data: unknown = ev.data;
          if (typeof data === 'string') {
            try {
              data = JSON.parse(data);
            } catch {
              // keep as string
            }
          }
          this.onMessage(data);
        };

        this.ws.onerror = (ev) => {
          this.log('error', 'WebSocket error', ev);
          this.setState('error', new Error('WebSocket error'));
        };

        this.ws.onclose = () => {
          this.handleClose();
        };
      } catch (e) {
        this.setState('error', e as Error);
        reject(e);
      }
    });
  }

  /** Disconnect and prevent reconnection. */
  disconnect(): void {
    this.shouldReconnect = false;
    this.handleClose();
  }

  /** Send a message to the WebSocket. */
  send(data: unknown): void {
    if (this.state !== 'connected' || !this.ws) {
      this.log('warn', 'Cannot send: not connected');
      return;
    }
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    this.ws.send(payload);
  }

  /** Get the current state. */
  getState(): AdapterState {
    return this.state;
  }

  // ── internal ─────────────────────────────────────────────────────

  protected setState(state: AdapterState, error?: Error): void {
    this.state = state;
    this.options.onStateChange?.(state, error);
  }

  protected startHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.getHeartbeatIntervalMs();
    this.heartbeatTimer = setInterval(() => {
      try {
        this.send(this.getHeartbeatPayload());
      } catch (e) {
        this.log('warn', 'Heartbeat send failed', e);
      }
    }, interval);
  }

  protected stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  protected handleClose(): void {
    this.stopHeartbeat();
    if (this.connectionTimer) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.state === 'connected' || this.state === 'connecting') {
      this.setState('disconnected');
    }
    if (this.shouldReconnect) {
      this.scheduleReconnect();
    }
  }

  protected scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    if (
      this.options.maxReconnectAttempts !== undefined &&
      this.reconnectAttempts >= this.options.maxReconnectAttempts
    ) {
      this.log('error', 'Max reconnect attempts reached, giving up');
      this.setState('error', new Error('Max reconnect attempts reached'));
      return;
    }
    const initial = this.options.initialReconnectDelayMs ?? 1_000;
    const max = this.options.maxReconnectDelayMs ?? 30_000;
    const delay = Math.min(initial * Math.pow(2, this.reconnectAttempts), max);
    this.reconnectAttempts += 1;
    this.log('info', `Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        // error already handled via state change
      });
    }, delay);
  }

  protected log(level: 'debug' | 'info' | 'warn' | 'error', message: string, ...args: unknown[]): void {
    this.options.onLog?.(level, message);
    if (typeof console !== 'undefined') {
      const tag = `[${this.constructor.name}]`;
      if (level === 'error') console.error(tag, message, ...args);
      else if (level === 'warn') console.warn(tag, message, ...args);
      else if (level === 'info') console.info(tag, message, ...args);
      else console.debug(tag, message, ...args);
    }
  }
}
