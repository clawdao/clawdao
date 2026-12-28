/**
 * services/http/ws.ts — Sub-Plan F-3 U3
 *
 * WebSocket service for cross-client session synchronization.
 * Multiple browser tabs can connect to the same Pi session via the
 * Bun sidecar gateway.
 *
 * ## Architecture
 *
 *   Tab A ──WS──> Bun sidecar (:5291) ──WS──> Tab B
 *                  │
 *                  └──> Pi Session (shared state via JSONL)
 *
 * ## Features
 * - Auto-reconnect with exponential backoff
 * - Session event broadcasting
 * - Multi-tab state sync
 */
import { getGatewayUrl, getGatewayToken } from './gatewayService';

export interface WsMessage {
  type: 'event' | 'sync' | 'ping' | 'pong' | 'error';
  sessionKey?: string;
  payload?: unknown;
  timestamp: number;
}

export interface WsOptions {
  onMessage?: (msg: WsMessage) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onError?: (err: Error) => void;
  /** Reconnect delay base (ms). Default: 1000 */
  reconnectDelayBase?: number;
  /** Max reconnect delay (ms). Default: 30000 */
  reconnectDelayMax?: number;
}

export class GatewayWs {
  private ws: WebSocket | null = null;
  private url: string;
  private token: string | null = null;
  private options: Required<WsOptions>;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(sessionKey: string, options: WsOptions = {}) {
    this.options = {
      onMessage: () => {},
      onConnect: () => {},
      onDisconnect: () => {},
      onError: () => {},
      reconnectDelayBase: 1000,
      reconnectDelayMax: 30000,
      ...options,
    };

    const gatewayUrl = getGatewayUrl().replace('http', 'ws');
    this.url = `${gatewayUrl}/api/ws/sessions/${encodeURIComponent(sessionKey)}`;
  }

  /** Connect to the gateway WebSocket. Idempotent. */
  async connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN || this.disposed) return;

    try {
      this.token = await getGatewayToken();
    } catch {
      // Gateway not started yet — will retry
    }

    const wsUrl = this.token
      ? `${this.url}?token=${encodeURIComponent(this.token)}`
      : this.url;

    this.ws = new WebSocket(wsUrl);
    this.ws.onopen = this.handleOpen.bind(this);
    this.ws.onmessage = this.handleMessage.bind(this);
    this.ws.onclose = this.handleClose.bind(this);
    this.ws.onerror = this.handleError.bind(this);
  }

  /** Disconnect and stop reconnecting. */
  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.close(1000, 'disposed');
      this.ws = null;
    }
  }

  /** Send a message to other session clients. */
  send(type: WsMessage['type'], payload?: unknown): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const msg: WsMessage = {
      type,
      payload,
      timestamp: Date.now(),
    };
    this.ws.send(JSON.stringify(msg));
  }

  /** Broadcast a session event to all connected clients. */
  broadcastEvent(event: unknown): void {
    this.send('event', event);
  }

  private handleOpen(): void {
    this.reconnectAttempt = 0;
    this.options.onConnect();

    // Start ping interval to keep connection alive
    this.pingTimer = setInterval(() => {
      this.send('ping');
    }, 30000);
  }

  private handleMessage(event: MessageEvent): void {
    try {
      const msg: WsMessage = JSON.parse(event.data as string);
      if (msg.type === 'pong') return; // Ignore pongs

      this.options.onMessage(msg);
    } catch {
      // Ignore malformed messages
    }
  }

  private handleClose(event: CloseEvent): void {
    this.clearTimers();
    this.options.onDisconnect();

    if (!this.disposed && event.code !== 1000) {
      this.scheduleReconnect();
    }
  }

  private handleError(event: Event): void {
    const err = new Error(`WebSocket error: ${event.type}`);
    this.options.onError(err);
  }

  private scheduleReconnect(): void {
    const { reconnectDelayBase, reconnectDelayMax } = this.options;
    const delay = Math.min(
      reconnectDelayBase * Math.pow(2, this.reconnectAttempt),
      reconnectDelayMax,
    );
    this.reconnectAttempt++;

    this.reconnectTimer = setTimeout(() => {
      if (!this.disposed) {
        this.connect().catch(() => {
          // Reconnect will be scheduled again by handleClose
        });
      }
    }, delay);
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
  }

  /** Check if WebSocket is currently connected. */
  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}

/**
 * Create a WebSocket connection for a session.
 * Convenience wrapper around GatewayWs.
 */
export function createSessionWs(
  sessionKey: string,
  handlers: WsOptions,
): GatewayWs {
  const ws = new GatewayWs(sessionKey, handlers);
  ws.connect();
  return ws;
}