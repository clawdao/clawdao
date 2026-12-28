/**
 * Redux Store 工厂（v2.11）
 *
 * 提供标准化的 mock Redux store 创建 + 常见 state 预设。
 */
import { configureStore, type EnhancedStore, type Middleware } from '@reduxjs/toolkit'

export interface MockStoreOptions<S = Record<string, any>> {
  preloadedState?: Partial<S>
  reducers?: Record<string, any>
  middleware?: Middleware[]
}

export function createMockStore<S extends Record<string, any> = Record<string, any>>(
  options: MockStoreOptions<S> = {}
): EnhancedStore<S> {
  const rootReducer = (state: any = options.preloadedState ?? {}, action: any) => state
  return configureStore({
    reducer: rootReducer as any,
    preloadedState: options.preloadedState as any,
    middleware: (gDM) => {
      const mws = gDM({ serializableCheck: false, immutableCheck: false })
      if (options.middleware) {
        return mws.concat(options.middleware as any)
      }
      return mws
    },
  })
}

// ---------------------------------------------------------------------------
// 常见 state preset
// ---------------------------------------------------------------------------

export function withEmployees(count: number) {
  const items = Array.from({ length: count }, (_, i) => ({
    id: `emp-${i}`,
    name: `Employee ${i}`,
    role: i === 0 ? 'ceo' : `role-${i}`,
    status: 'active',
  }))
  return {
    employee: { items },
  }
}

export function withAgents(running: string[] = []) {
  return {
    agentRuntime: {
      instances: running.map((id) => ({
        id,
        status: 'running',
        agentType: 'opencode',
      })),
    },
  }
}

export function withSession(messages: any[] = []) {
  return {
    session: {
      current: 'session-1',
      items: [
        {
          id: 'session-1',
          title: 'Test Session',
          messages,
          createdAt: new Date().toISOString(),
        },
      ],
    },
  }
}

export function withBusConnection(connected = true) {
  return {
    daoBus: {
      connected,
      status: connected ? 'open' : 'disconnected',
      modules: [],
    },
  }
}
