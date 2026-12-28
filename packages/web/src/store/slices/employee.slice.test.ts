/**
 * employee.slice 测试（v2.11 P0）
 * 覆盖：CRUD thunk / reducer / 状态转换 / 错误处理
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { configureStore } from '@reduxjs/toolkit'

const mockInvoke = vi.fn()
vi.mock('../../services/tauri', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

import employeeReducer, {
  fetchEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  setEmployees,
  addEmployee,
  updateEmployeeStatus,
  removeEmployee,
  setActiveEmployee,
} from './employee.slice'
import type { Employee } from '@clawdao/shared-types'

const fakeEmployee: Employee = {
  id: 'emp-1',
  name: 'Test',
  role: 'developer',
  status: 'active',
  organizationId: 'org-1',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} as any

const makeStore = () =>
  configureStore({
    reducer: { employee: employeeReducer },
    middleware: (gDM) => gDM({ serializableCheck: false }),
  })

describe('employee slice', () => {
  beforeEach(() => {
    mockInvoke.mockReset()
  })

  describe('reducers', () => {
    it('setEmployees replaces items', () => {
      const store = makeStore()
      store.dispatch(setEmployees([fakeEmployee]))
      expect(store.getState().employee.items).toHaveLength(1)
      expect(store.getState().employee.items[0].id).toBe('emp-1')
    })

    it('addEmployee appends item', () => {
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      store.dispatch(addEmployee({ ...fakeEmployee, id: 'emp-2' }))
      expect(store.getState().employee.items).toHaveLength(2)
    })

    it('updateEmployeeStatus updates matching item', () => {
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      store.dispatch(updateEmployeeStatus({ id: 'emp-1', status: 'paused' as any }))
      expect(store.getState().employee.items[0].status).toBe('paused')
    })

    it('updateEmployeeStatus noop for missing id', () => {
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      store.dispatch(updateEmployeeStatus({ id: 'nonexistent', status: 'paused' as any }))
      expect(store.getState().employee.items[0].status).toBe('active')
    })

    it('removeEmployee filters by id', () => {
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      store.dispatch(removeEmployee('emp-1'))
      expect(store.getState().employee.items).toHaveLength(0)
    })

    it('setActiveEmployee sets the active id', () => {
      const store = makeStore()
      store.dispatch(setActiveEmployee('emp-1'))
      expect(store.getState().employee.activeEmployeeId).toBe('emp-1')
      store.dispatch(setActiveEmployee(null))
      expect(store.getState().employee.activeEmployeeId).toBeNull()
    })
  })

  describe('fetchEmployees thunk', () => {
    it('fulfilled stores items', async () => {
      mockInvoke.mockResolvedValueOnce([fakeEmployee])
      const store = makeStore()
      await store.dispatch(fetchEmployees('org-1') as any)
      const state = store.getState().employee
      expect(state.items).toHaveLength(1)
      expect(state.loading).toBe(false)
    })

    it('rejected stores error', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('boom'))
      const store = makeStore()
      await store.dispatch(fetchEmployees('org-1') as any)
      const state = store.getState().employee
      expect(state.error).toBe('boom')
      expect(state.loading).toBe(false)
    })
  })

  describe('createEmployee thunk', () => {
    it('fulfilled appends the new employee', async () => {
      mockInvoke.mockResolvedValueOnce(fakeEmployee)
      const store = makeStore()
      await store.dispatch(
        createEmployee({ name: 'Test', role: 'developer' } as any) as any
      )
      expect(store.getState().employee.items).toHaveLength(1)
    })

    it('rejected with string error stores the message', async () => {
      mockInvoke.mockRejectedValueOnce('plain string error')
      const store = makeStore()
      await store.dispatch(
        createEmployee({ name: 'Test', role: 'developer' } as any) as any
      )
      expect(store.getState().employee.error).toBe('plain string error')
    })
  })

  describe('updateEmployee thunk', () => {
    it('fulfilled replaces the matching employee', async () => {
      mockInvoke.mockResolvedValueOnce({ ...fakeEmployee, name: 'Updated' })
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      await store.dispatch(
        updateEmployee({ id: 'emp-1', name: 'Updated' } as any) as any
      )
      expect(store.getState().employee.items[0].name).toBe('Updated')
    })
  })

  describe('deleteEmployee thunk', () => {
    it('fulfilled removes the employee', async () => {
      mockInvoke.mockResolvedValueOnce(undefined)
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      await store.dispatch(deleteEmployee('emp-1') as any)
      expect(store.getState().employee.items).toHaveLength(0)
    })

    it('rejected stores the error', async () => {
      mockInvoke.mockRejectedValueOnce(new Error('delete failed'))
      const store = makeStore()
      store.dispatch(addEmployee(fakeEmployee))
      await store.dispatch(deleteEmployee('emp-1') as any)
      expect(store.getState().employee.error).toBe('delete failed')
      expect(store.getState().employee.items).toHaveLength(1)
    })
  })

  /**
   * v1.0.27-pi D — cross-slice orphan-id cleanup. When ModelTab
   * removes a ModelEntry, every employee whose `modelProvider`
   * pointed at it must have the binding cleared. Otherwise the chat
   * panel's resolver keeps honoring the dangling id and routes
   * to a non-existent entry → 404 (the user-reported M-1 case).
   */
  describe('removeModel cross-slice cleanup', () => {
    it("clears modelProvider/modelName on employees pinned to the removed id", async () => {
      const { removeModel } = await import('../modelSlice');
      const ceo = {
        ...fakeEmployee,
        id: 'ceo-1',
        modelProvider: 'api-llm-deepseek-old',
        modelName: 'deepseek-v4-pro',
      } as any;
      const other = {
        ...fakeEmployee,
        id: 'emp-2',
        modelProvider: 'api-llm-minimax-1',  // unrelated
        modelName: 'MiniMax-M2.7',
      } as any;
      const store = makeStore();
      store.dispatch(setEmployees([ceo, other]));

      store.dispatch(removeModel('api-llm-deepseek-old'));

      const ceoAfter = store.getState().employee.items.find((e) => e.id === 'ceo-1');
      const otherAfter = store.getState().employee.items.find((e) => e.id === 'emp-2');
      // CEO's pin is gone — the next chat will fall through to the
      // first enabled LLM (or the user's manual pick) instead of
      // trying to route to a deleted entry.
      expect(ceoAfter?.modelProvider).toBeUndefined();
      expect(ceoAfter?.modelName).toBeUndefined();
      // The other employee's pin is preserved — we only clear
      // employees that pointed at the removed id.
      expect(otherAfter?.modelProvider).toBe('api-llm-minimax-1');
      expect(otherAfter?.modelName).toBe('MiniMax-M2.7');
    });
  })
})
