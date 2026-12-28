/**
 * WebSocket Mock（v2.11）
 *
 * 扩展 adapter-contract-testkit.ts 的 mockWebSocket，支持：
 * - 事件序列回放
 * - 重连模拟
 * - 消息断言
 */
import { vi, type Mock } from 'vitest'

export interface MockWebSocketMessage {
  data: string
  delay?: number
}

export interface MockWebSocketOptions {
  /** 初始消息序列（自动按 delay 发送） */
  initialMessages?: MockWebSocketMessage[]
  /** 是否在 onopen 后立即模拟 close（用于重连测试） */
  closeAfter?: number
  /** 初始 readyState */
  initialReadyState?: number
}

export interface MockWebSocket {
  readyState: number
  send: Mock
  close: Mock
  addEventListener: Mock
  removeEventListener: Mock
  onopen: ((ev: Event) => void) | null
  onclose: ((ev: CloseEvent) => void) | null
  onmessage: ((ev: MessageEvent) => void) | null
  onerror: ((ev: Event) => void) | null
  // Test control
  simulateOpen: () => void
  simulateMessage: (data: any) => void
  simulateClose: (code?: number, reason?: string) => void
  simulateError: () => void
  simulateReconnect: (newMock: MockWebSocket) => void
  // Assertions
  sentMessages: any[]
  events: Array<{ type: string; payload?: any; timestamp: number }>
}

const READY_STATES = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
}

export function createMockWebSocket(options: MockWebSocketOptions = {}): MockWebSocket {
  const sentMessages: any[] = []
  const events: Array<{ type: string; payload?: any; timestamp: number }> = []
  const handlers = {
    open: new Set<(ev: Event) => void>(),
    close: new Set<(ev: Event) => void>(),
    message: new Set<(ev: MessageEvent) => void>(),
    error: new Set<(ev: Event) => void>(),
  }

  let readyState = options.initialReadyState ?? READY_STATES.CONNECTING

  const ws: MockWebSocket = {
    get readyState() {
      return readyState
    },
    set readyState(v) {
      readyState = v
    },
    send: vi.fn((data: any) => {
      sentMessages.push(data)
      events.push({ type: 'send', payload: data, timestamp: Date.now() })
    }),
    close: vi.fn(() => {
      readyState = READY_STATES.CLOSED
      events.push({ type: 'close', timestamp: Date.now() })
      ws.onclose?.(new CloseEvent('close', { code: 1000, reason: '' }))
      handlers.close.forEach((h) => h(new CloseEvent('close')))
    }),
    addEventListener: vi.fn((event: string, handler: any) => {
      if (handlers[event as keyof typeof handlers]) {
        handlers[event as keyof typeof handlers].add(handler)
      }
    }),
    removeEventListener: vi.fn((event: string, handler: any) => {
      if (handlers[event as keyof typeof handlers]) {
        handlers[event as keyof typeof handlers].delete(handler)
      }
    }),
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,

    simulateOpen() {
      readyState = READY_STATES.OPEN
      const ev = new Event('open')
      events.push({ type: 'open', timestamp: Date.now() })
      ws.onopen?.(ev)
      handlers.open.forEach((h) => h(ev))
      if (options.closeAfter) {
        setTimeout(() => ws.simulateClose(), options.closeAfter)
      }
    },
    simulateMessage(data: any) {
      const payload = typeof data === 'string' ? data : JSON.stringify(data)
      const ev = new MessageEvent('message', { data: payload })
      events.push({ type: 'message', payload: data, timestamp: Date.now() })
      ws.onmessage?.(ev)
      handlers.message.forEach((h) => h(ev))
    },
    simulateClose(code = 1000, reason = '') {
      readyState = READY_STATES.CLOSED
      const ev = new CloseEvent('close', { code, reason })
      events.push({ type: 'close', payload: { code, reason }, timestamp: Date.now() })
      ws.onclose?.(ev)
      handlers.close.forEach((h) => h(ev))
    },
    simulateError() {
      const ev = new Event('error')
      events.push({ type: 'error', timestamp: Date.now() })
      ws.onerror?.(ev)
      handlers.error.forEach((h) => h(ev))
    },
    simulateReconnect(newMock: MockWebSocket) {
      // 模拟断线后用新 socket 重连
      ws.simulateClose(1006, 'abnormal')
      readyState = READY_STATES.CONNECTING
    },
    sentMessages,
    events,
  }

  // 如果指定了 initialMessages，在 simulateOpen 后自动发送
  if (options.initialMessages?.length) {
    const origOpen = ws.simulateOpen
    ws.simulateOpen = () => {
      origOpen()
      for (const msg of options.initialMessages!) {
        if (msg.delay) {
          setTimeout(() => ws.simulateMessage(msg.data), msg.delay)
        } else {
          ws.simulateMessage(msg.data)
        }
      }
    }
  }

  return ws
}

/**
 * 全局 stub WebSocket 构造函数。每次调用 createMockWebSocket 替换。
 */
export function stubWebSocket(initial: MockWebSocketOptions = {}): MockWebSocket {
  const ws = createMockWebSocket(initial)
  const WSCtor = vi.fn(() => ws)
  vi.stubGlobal('WebSocket', WSCtor)
  return ws
}
