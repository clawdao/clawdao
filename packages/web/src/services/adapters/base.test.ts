/**
 * BaseAgentAdapter 测试（v2.11 P0）
 * 覆盖：subscribe / emit / getInstance / createEvent 等纯行为
 */
import { describe, it, expect, vi } from 'vitest'
import { BaseAgentAdapter } from './base'
import type {
  AgentConfig,
  AgentInstance,
  Task,
  TaskResult,
} from '@clawdao/shared-types'

class TestAdapter extends BaseAgentAdapter {
  readonly type = 'test'
  readonly config: AgentConfig = {
    id: 'test',
    name: 'Test Agent',
    displayName: 'Test Agent',
    description: 'Test adapter',
    version: '1.0.0',
    author: 'test',
    tags: [],
  }

  async detect() {
    return true
  }
  async install() {
    return { success: true, output: '' }
  }
  async start(): Promise<AgentInstance> {
    const inst: AgentInstance = {
      id: 'test-1',
      agentType: this.type,
      status: 'running',
      config: {},
      startedAt: new Date().toISOString(),
    }
    this.instances.set(inst.id, inst)
    return inst
  }
  async stop(_instanceId?: string) {}
  async execute(_instanceId?: string, _task?: any): Promise<TaskResult> {
    return { taskId: 't1', success: true }
  }
  protected async onInputText() {
    return 'ok'
  }
}

describe('BaseAgentAdapter', () => {
  describe('getInstance', () => {
    it('returns undefined for unknown instance', () => {
      const a = new TestAdapter()
      expect(a.getInstance('nonexistent')).toBeUndefined()
    })

    it('returns the registered instance after start()', async () => {
      const a = new TestAdapter()
      await a.start()
      expect(a.getInstance('test-1')).toBeDefined()
      expect(a.getInstance('test-1')!.status).toBe('running')
    })
  })

  describe('subscribe + emit', () => {
    it('subscribe returns an unsubscribe function', () => {
      const a = new TestAdapter()
      const cb = vi.fn()
      const unsub = a.subscribe('test-1', cb)
      expect(typeof unsub).toBe('function')
      unsub()
    })

    it('emits events to subscribers', async () => {
      const a = new TestAdapter()
      const cb = vi.fn()
      a.subscribe('test-1', cb)
      // emit is protected, so we use a subclass test
      ;(a as any).emit('test-1', { type: 'agent:status', timestamp: '', payload: { status: 'running' } })
      expect(cb).toHaveBeenCalledTimes(1)
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent:status' }))
    })

    it('unsubscribe stops further emits', async () => {
      const a = new TestAdapter()
      const cb = vi.fn()
      const unsub = a.subscribe('test-1', cb)
      ;(a as any).emit('test-1', { type: 'agent:status', timestamp: '', payload: {} })
      unsub()
      ;(a as any).emit('test-1', { type: 'agent:status', timestamp: '', payload: {} })
      expect(cb).toHaveBeenCalledTimes(1)
    })

    it('multiple subscribers all receive the event', () => {
      const a = new TestAdapter()
      const cb1 = vi.fn()
      const cb2 = vi.fn()
      a.subscribe('test-1', cb1)
      a.subscribe('test-1', cb2)
      ;(a as any).emit('test-1', { type: 'agent:status', timestamp: '', payload: {} })
      expect(cb1).toHaveBeenCalledTimes(1)
      expect(cb2).toHaveBeenCalledTimes(1)
    })

    it('emit on unknown instance is a noop', () => {
      const a = new TestAdapter()
      // Should not throw
      expect(() => {
        ;(a as any).emit('nonexistent', { type: 'agent:status', timestamp: '', payload: {} })
      }).not.toThrow()
    })
  })

  describe('createEvent', () => {
    it('builds an event with timestamp + payload', () => {
      const a = new TestAdapter()
      const ev = (a as any).createEvent('agent:status', { status: 'running' })
      expect(ev.type).toBe('agent:status')
      expect(ev.payload).toEqual({ status: 'running' })
      expect(ev.timestamp).toBeTruthy()
      // timestamp is ISO 8601
      expect(new Date(ev.timestamp).toString()).not.toBe('Invalid Date')
    })
  })

  describe('execute / stop error semantics', () => {
    it('execute never throws on contract', async () => {
      const a = new TestAdapter()
      const result = await a.execute('test-instance', { id: 't1', type: 'test', payload: {} } as any)
      expect(result).toHaveProperty('taskId')
      expect(result).toHaveProperty('success')
    })

    it('stop on unknown instance is idempotent', async () => {
      const a = new TestAdapter()
      await expect(a.stop('unknown-instance')).resolves.toBeUndefined()
    })
  })
})
