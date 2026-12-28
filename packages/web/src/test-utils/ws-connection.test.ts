/**
 * WebSocketConnection 单元测试（v2.11 stage 4）
 */
import { describe, it, expect, vi } from 'vitest'
import { WebSocketConnection, type WSEvent } from '@clawdao/shared-utils'

class FakeWS {
  static instances: FakeWS[] = []
  static reset() {
    FakeWS.instances = []
  }

  readyState: number
  sent: string[] = []
  closed = false
  onopen: ((ev: Event) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  sentOpenAt: number | null = null

  constructor(public url: string) {
    this.readyState = 0 // CONNECTING
    FakeWS.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code = 1000, reason = '') {
    this.closed = true
    this.readyState = 3
    const ev = { code, reason } as CloseEvent
    this.onclose?.(ev)
  }

  // Test helpers
  simulateOpen() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }
  simulateMessage(data: string) {
    this.onmessage?.(new MessageEvent('message', { data }))
  }
  simulateError() {
    this.onerror?.(new Event('error'))
  }
}

describe('WebSocketConnection', () => {
  it('connects on connect()', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    conn.connect()
    expect(FakeWS.instances).toHaveLength(1)
    expect(conn.getState()).toBe('connecting')
  })

  it('emits open event when socket opens', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    const events: WSEvent[] = []
    conn.onEvent((e) => events.push(e))
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    expect(events.map((e) => e.type)).toEqual(['open'])
    expect(conn.getState()).toBe('open')
  })

  it('emits message event when receiving data', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    const events: WSEvent[] = []
    conn.onEvent((e) => events.push(e))
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    FakeWS.instances[0].simulateMessage('hello')
    expect(events).toContainEqual({ type: 'message', data: 'hello' })
  })

  it('send() forwards data when open', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    conn.send('ping')
    expect(FakeWS.instances[0].sent).toEqual(['ping'])
  })

  it('send() throws when not open', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    // The internal state is 'closed' before connect() is called
    expect(() => conn.send('x')).toThrow(/connection state is (closed|connecting)/)
  })

  it('disconnect() closes and prevents reconnect', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    conn.disconnect()
    expect(FakeWS.instances[0].closed).toBe(true)
  })

  it('heartbeat sends messages at the configured interval', () => {
    vi.useFakeTimers()
    FakeWS.reset()
    const conn = new WebSocketConnection({
      url: 'ws://test',
      heartbeatMessage: 'ping',
      heartbeatIntervalMs: 100,
      wsFactory: (u) => new FakeWS(u) as any,
    })
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    vi.advanceTimersByTime(350)
    expect(FakeWS.instances[0].sent.filter((m) => m === 'ping').length).toBe(3)
    vi.useRealTimers()
  })

  it('subscribe / unsubscribe via onEvent', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    const cb = vi.fn()
    const unsub = conn.onEvent(cb)
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    expect(cb).toHaveBeenCalled()
    cb.mockClear()
    unsub()
    FakeWS.instances[0].simulateMessage('after unsub')
    expect(cb).not.toHaveBeenCalled()
  })

  it('handler exceptions do not break other handlers', () => {
    FakeWS.reset()
    const conn = new WebSocketConnection({ url: 'ws://test', wsFactory: (u) => new FakeWS(u) as any })
    const good = vi.fn()
    conn.onEvent(() => { throw new Error('boom') })
    conn.onEvent(good)
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    expect(good).toHaveBeenCalled()
  })

  it('schedules reconnect on unexpected close', () => {
    vi.useFakeTimers()
    FakeWS.reset()
    const conn = new WebSocketConnection({
      url: 'ws://test',
      reconnectInitialDelayMs: 100,
      maxReconnectAttempts: 3,
      wsFactory: (u) => new FakeWS(u) as any,
    })
    conn.connect()
    FakeWS.instances[0].simulateOpen()
    // Trigger unexpected close (not from manual disconnect)
    FakeWS.instances[0].close(1006, 'abnormal')
    vi.advanceTimersByTime(150)
    // Should have reconnected
    expect(FakeWS.instances.length).toBeGreaterThanOrEqual(2)
    vi.useRealTimers()
  })
})
