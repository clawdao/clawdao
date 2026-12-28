/**
 * 统一 Tauri IPC Mock 基础设施（v2.11）
 *
 * 替代 `adapter-contract-testkit.ts` 中的 `mockInvokeResponses`，
 * 提供更通用的命令 mock + 事件 emit 控制。
 *
 * 使用：
 *   ```ts
 *   import { setupTauriMock } from '@/test-utils/tauri-mock'
 *   setupTauriMock()
 *   tauriMock.setCommandResponse('agent_list', [...])
 *   tauriMock.emit('dao:bus:event', { ... })
 *   ```
 */
import { vi, beforeEach, afterEach } from 'vitest'

export interface TauriMock {
  invoke: ReturnType<typeof vi.fn>
  listen: ReturnType<typeof vi.fn>
  emit: (event: string, payload: any) => void
  setCommandResponse: (cmd: string, response: any) => void
  setCommandError: (cmd: string, error: Error) => void
  reset: () => void
  getSentCommands: () => Array<{ cmd: string; args: any }>
  getEmittedEvents: () => Array<{ event: string; payload: any }>
}

class TauriMockImpl implements TauriMock {
  invoke = vi.fn()
  listen = vi.fn()
  private responses = new Map<string, any>()
  private errors = new Map<string, Error>()
  private sentCommands: Array<{ cmd: string; args: any }> = []
  private emittedEvents: Array<{ event: string; payload: any }> = []
  private listeners = new Map<string, Set<(event: any) => void>>()

  constructor() {
    this.invoke.mockImplementation(async (cmd: string, args?: any) => {
      this.sentCommands.push({ cmd, args })
      if (this.errors.has(cmd)) {
        throw this.errors.get(cmd)
      }
      if (this.responses.has(cmd)) {
        const r = this.responses.get(cmd)
        return typeof r === 'function' ? r(args) : r
      }
      // 默认 fallback：返回 undefined（与真实 Tauri 行为一致）
      return undefined
    })

    this.listen.mockImplementation(async (event: string, handler: (event: any) => void) => {
      if (!this.listeners.has(event)) {
        this.listeners.set(event, new Set())
      }
      this.listeners.get(event)!.add(handler)
      return () => {
        this.listeners.get(event)?.delete(handler)
      }
    })
  }

  emit(event: string, payload: any) {
    this.emittedEvents.push({ event, payload })
    const handlers = this.listeners.get(event)
    if (handlers) {
      for (const h of handlers) {
        try {
          h({ payload })
        } catch (e) {
          // swallow to keep emit stable
        }
      }
    }
  }

  setCommandResponse(cmd: string, response: any) {
    this.responses.set(cmd, response)
    this.errors.delete(cmd)
  }

  setCommandError(cmd: string, error: Error) {
    this.errors.set(cmd, error)
    this.responses.delete(cmd)
  }

  reset() {
    this.responses.clear()
    this.errors.clear()
    this.sentCommands = []
    this.emittedEvents = []
    this.listeners.clear()
    this.invoke.mockClear()
    this.listen.mockClear()
  }

  getSentCommands() {
    return [...this.sentCommands]
  }

  getEmittedEvents() {
    return [...this.emittedEvents]
  }
}

export const tauriMock = new TauriMockImpl()

/**
 * 装配 mock：覆盖 @tauri-apps/api/core 和 @tauri-apps/api/event。
 * 在 beforeEach 阶段调用。
 */
export function setupTauriMock() {
  vi.mock('@tauri-apps/api/core', () => ({
    invoke: tauriMock.invoke,
  }))
  vi.mock('@tauri-apps/api/event', () => ({
    listen: tauriMock.listen,
    emit: vi.fn(),
  }))

  // 模拟 Tauri 在 window 上的标记
  if (typeof window !== 'undefined') {
    ;(window as any).__TAURI_INTERNALS__ = {
      invoke: tauriMock.invoke,
    }
  }
}

/**
 * 卸载 mock：在 afterEach 调用，清理状态。
 */
export function teardownTauriMock() {
  tauriMock.reset()
  if (typeof window !== 'undefined') {
    delete (window as any).__TAURI_INTERNALS__
  }
}

/**
 * 在 describe 块中自动装配/卸载。
 */
export function withTauriMock() {
  beforeEach(() => {
    setupTauriMock()
  })
  afterEach(() => {
    teardownTauriMock()
  })
}
