/**
 * agentRouter 集成测试（v2.13 F-1 U1）
 * 覆盖：onEvent 订阅 / 取消订阅 / sendEvent 行为契约
 *
 * 历史：曾叫 moduleBus.test.ts，2.13 重命名后改为 agentRouter.test.ts。
 * routeInputText 测试已删除（该方法在 F-1 U1 中被移除，由 CEO Pi reasoning 取代）。
 */
import { describe, it, expect, vi } from 'vitest'

const mockInvoke = vi.fn()

// ⭐ plan 090 W4：事件面收敛到 `services/tauri` ⇒ 事件 mock 也挂在这一层。
vi.mock('../services/tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  listen: () => Promise.resolve(() => {}),
  emit: () => Promise.resolve(),
  emitTo: () => Promise.resolve(),
}))

vi.mock('../store', () => ({
  store: {
    getState: () => ({ daoBus: { connected: false }, im: { sessions: [] } }),
    subscribe: vi.fn().mockReturnValue(() => {}),
    dispatch: vi.fn(),
  },
}))
vi.mock('../store/slices/unified/daoBusSlice', () => ({
  busConnected: vi.fn().mockReturnValue({ type: 'bus/connected' }),
  busDisconnected: vi.fn().mockReturnValue({ type: 'bus/disconnected' }),
  moduleAnnounced: vi.fn().mockReturnValue({ type: 'bus/moduleAnnounced' }),
  moduleDeAnnounced: vi.fn().mockReturnValue({ type: 'bus/moduleDeAnnounced' }),
  eventReceived: vi.fn().mockReturnValue({ type: 'bus/eventReceived' }),
}))
vi.mock('../store/agentRuntimeSlice', () => ({
  addOrUpdateInstance: vi.fn().mockReturnValue({ type: 'agent/addOrUpdate' }),
  removeInstance: vi.fn().mockReturnValue({ type: 'agent/remove' }),
}))
vi.mock('../store/slices/ceoChat.slice', () => ({
  addCeoMessage: vi.fn().mockReturnValue({ type: 'ceoChat/add' }),
  addUserMessage: vi.fn().mockReturnValue({ type: 'ceoChat/addUser' }),
}))
vi.mock('../store/slices/taskQueue.slice', () => ({
  addTaskItem: vi.fn().mockReturnValue({ type: 'task/add' }),
}))
vi.mock('../store/sessionSlice', () => ({
  addMessage: vi.fn().mockReturnValue({ type: 'session/addMessage' }),
  findOrCreateImSession: vi.fn().mockReturnValue({ type: 'session/findOrCreate' }),
  persistMessage: vi.fn().mockResolvedValue({}),
  addSessionArtifactFiles: vi.fn(),
}))
vi.mock('../store/slices/artifact.slice', () => ({
  addArtifact: vi.fn(),
}))
vi.mock('../store/imGatewaySlice', () => ({
  receiveMessage: vi.fn().mockReturnValue({ type: 'im/receiveMessage' }),
}))
vi.mock('../stage/services/intent-classifier', () => ({
  classifyIntent: vi.fn().mockReturnValue({ type: 'unknown' }),
}))
vi.mock('../stage/services/ceo-chat-service', () => ({
  getCeoEmployee: vi.fn().mockReturnValue(null),
}))
vi.mock('./imReplyService', () => ({
  registerImSendHandler: vi.fn(),
}))
vi.mock('./imSessionService', () => ({
  handleImSessionResponse: vi.fn().mockResolvedValue(undefined),
}))

import { agentRouter } from './agentRouter'

describe('agentRouter.onEvent', () => {
  it('returns an unsubscribe function', () => {
    const cb = vi.fn()
    const unsub = agentRouter.onEvent(cb)
    expect(typeof unsub).toBe('function')
    unsub()
  })

  it('does not fire events to subscribers on subscribe alone', () => {
    const cb = vi.fn()
    agentRouter.onEvent(cb)
    expect(cb).not.toHaveBeenCalled()
  })

  it('multiple subscribers coexist', () => {
    const cb1 = vi.fn()
    const cb2 = vi.fn()
    const u1 = agentRouter.onEvent(cb1)
    const u2 = agentRouter.onEvent(cb2)
    expect(typeof u1).toBe('function')
    expect(typeof u2).toBe('function')
    u1()
    u2()
  })

  it('unsubscribe does not throw', () => {
    const cb = vi.fn()
    const unsub = agentRouter.onEvent(cb)
    expect(() => unsub()).not.toThrow()
  })
})

describe('agentRouter.sendEvent', () => {
  it('delegates to invoke with eventType and data', async () => {
    mockInvoke.mockClear()
    await agentRouter.sendEvent('output:gen-ai:chat:message', { foo: 'bar' })
    expect(mockInvoke).toHaveBeenCalledWith('send_module_event', {
      eventType: 'output:gen-ai:chat:message',
      data: { foo: 'bar' },
    })
  })

  it('handles empty data payload', async () => {
    mockInvoke.mockClear()
    await agentRouter.sendEvent('input:text', {})
    expect(mockInvoke).toHaveBeenCalledWith('send_module_event', {
      eventType: 'input:text',
      data: {},
    })
  })
})
