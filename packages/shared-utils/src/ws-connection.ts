/**
 * WebSocket connection manager（v2.11 stage 4）
 *
 * Shared abstraction for adapters that need to maintain a WebSocket
 * connection with heartbeat + auto-reconnect. Used by:
 * - packages/im-gateway-generic/src/adapters/* (IM gateways)
 * - packages/web/src/services/adapters/base.ts (legacy Bus registration)
 *
 * Consolidates ~400 lines of duplicated reconnect/heartbeat logic.
 */

export type WSState = 'connecting' | 'open' | 'closing' | 'closed'
export type WSEventType = 'open' | 'close' | 'message' | 'error'

export interface WSEvent {
  type: WSEventType
  data?: string
  code?: number
  reason?: string
  error?: Error
}

export type WSEventHandler = (event: WSEvent) => void

export interface WebSocketConnectionOptions {
  url: string
  /** Heartbeat interval in ms (default: 15000 = 15s, matches the bus server-runtime) */
  heartbeatIntervalMs?: number
  /** Heartbeat message to send (e.g. JSON string). Set to null to disable heartbeat. */
  heartbeatMessage?: string | null
  /** Max reconnect attempts (default: 5) */
  maxReconnectAttempts?: number
  /** Initial reconnect delay in ms (default: 1000) */
  reconnectInitialDelayMs?: number
  /** Max reconnect delay in ms (default: 30000) */
  reconnectMaxDelayMs?: number
  /** Custom WebSocket factory (for tests) */
  wsFactory?: (url: string) => WebSocket
}

const DEFAULTS = {
  heartbeatIntervalMs: 15000,
  heartbeatMessage: null,
  maxReconnectAttempts: 5,
  reconnectInitialDelayMs: 1000,
  reconnectMaxDelayMs: 30000,
}

/**
 * Manages a single WebSocket connection with heartbeat + exponential-backoff
 * reconnect. Emits events to subscribers. Auto-cleans on close.
 *
 * Lifecycle:
 *   const conn = new WebSocketConnection({ url: 'ws://...' })
 *   const unsub = conn.onEvent((e) => ...)
 *   conn.connect()
 *   conn.send('...')
 *   ...
 *   conn.disconnect()
 *   unsub()
 */
export class WebSocketConnection {
  private ws: WebSocket | null = null
  private opts: Required<Omit<WebSocketConnectionOptions, 'heartbeatMessage' | 'wsFactory'>> & {
    heartbeatMessage: string | null
    wsFactory: (url: string) => WebSocket
  }
  private handlers = new Set<WSEventHandler>()
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectAttempts = 0
  private state: WSState = 'closed'
  private manuallyClosed = false

  constructor(options: WebSocketConnectionOptions) {
    this.opts = {
      url: options.url,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULTS.heartbeatIntervalMs,
      heartbeatMessage: options.heartbeatMessage ?? DEFAULTS.heartbeatMessage,
      maxReconnectAttempts: options.maxReconnectAttempts ?? DEFAULTS.maxReconnectAttempts,
      reconnectInitialDelayMs: options.reconnectInitialDelayMs ?? DEFAULTS.reconnectInitialDelayMs,
      reconnectMaxDelayMs: options.reconnectMaxDelayMs ?? DEFAULTS.reconnectMaxDelayMs,
      wsFactory: options.wsFactory ?? ((url) => new WebSocket(url)),
    }
  }

  getState(): WSState {
    return this.state
  }

  onEvent(handler: WSEventHandler): () => void {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  connect(): void {
    if (this.state === 'open' || this.state === 'connecting') return
    this.manuallyClosed = false
    this.state = 'connecting'
    try {
      this.ws = this.opts.wsFactory(this.opts.url)
    } catch (err) {
      this.emit({ type: 'error', error: err instanceof Error ? err : new Error(String(err)) })
      this.scheduleReconnect()
      return
    }
    this.ws.onopen = () => {
      this.state = 'open'
      this.reconnectAttempts = 0
      this.emit({ type: 'open' })
      this.startHeartbeat()
    }
    this.ws.onmessage = (ev: MessageEvent) => {
      this.emit({ type: 'message', data: typeof ev.data === 'string' ? ev.data : '' })
    }
    this.ws.onerror = () => {
      this.emit({ type: 'error', error: new Error('WebSocket error') })
    }
    this.ws.onclose = (ev: CloseEvent) => {
      this.state = 'closed'
      this.stopHeartbeat()
      this.emit({ type: 'close', code: ev.code, reason: ev.reason })
      if (!this.manuallyClosed) this.scheduleReconnect()
    }
  }

  send(data: string): void {
    if (this.state !== 'open' || !this.ws) {
      throw new Error(`Cannot send: connection state is ${this.state}`)
    }
    this.ws.send(data)
  }

  disconnect(): void {
    this.manuallyClosed = true
    this.stopHeartbeat()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws && this.state !== 'closed') {
      this.state = 'closing'
      try {
        this.ws.close(1000, 'manual disconnect')
      } catch {
        // ignore
      }
    }
    this.state = 'closed'
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed) return
    if (this.reconnectAttempts >= this.opts.maxReconnectAttempts) {
      this.emit({ type: 'error', error: new Error('Max reconnect attempts reached') })
      return
    }
    const delay = Math.min(
      this.opts.reconnectInitialDelayMs * 2 ** this.reconnectAttempts,
      this.opts.reconnectMaxDelayMs
    )
    this.reconnectAttempts++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private startHeartbeat(): void {
    if (!this.opts.heartbeatMessage) return
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.state === 'open') {
        try {
          this.ws?.send(this.opts.heartbeatMessage!)
        } catch {
          // swallow; onclose will handle reconnect
        }
      }
    }, this.opts.heartbeatIntervalMs)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private emit(event: WSEvent): void {
    for (const h of this.handlers) {
      try {
        h(event)
      } catch {
        // don't let one bad handler kill others
      }
    }
  }
}
