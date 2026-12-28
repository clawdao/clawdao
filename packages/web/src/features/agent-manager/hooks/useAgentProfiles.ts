import { useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../../store';
import {
  createEmployee,
  updateEmployee,
  deleteEmployee,
  selectAllEmployees,
  fetchEmployees,
} from '../../../store/slices/employee.slice';
import type { Employee, CreateEmployeeInput, UpdateEmployeeInput } from '@clawdao/shared-types';
import { employeeToAgentCardView } from '../types';
import type { AgentCardViewData } from '../types';

export function useAgentProfiles(orgId?: string) {
  const dispatch = useDispatch<AppDispatch>();
  const employees = useSelector(selectAllEmployees);
  const loading = useSelector((state: RootState) => state.employee.loading);
  const error = useSelector((state: RootState) => state.employee.error);

  const agentCards: AgentCardViewData[] = employees.map(employeeToAgentCardView);

  const createAgent = useCallback(
    async (input: CreateEmployeeInput) => {
      try {
        await dispatch(createEmployee(input)).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const updateAgent = useCallback(
    async (input: UpdateEmployeeInput) => {
      try {
        await dispatch(updateEmployee(input)).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const removeAgent = useCallback(
    async (id: string) => {
      try {
        await dispatch(deleteEmployee(id)).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const refreshAgents = useCallback(async () => {
    if (!orgId) return { success: false as const, error: 'orgId required' };
    try {
      await dispatch(fetchEmployees(orgId)).unwrap();
      return { success: true as const };
    } catch (err) {
      return { success: false as const, error: err as string };
    }
  }, [dispatch, orgId]);

  const getAgentById = useCallback(
    (id: string): Employee | undefined => (employees as Employee[]).find((e: Employee) => e.id === id),
    [employees],
  );

  return {
    agentCards,
    employees,
    loading,
    error,
    createAgent,
    updateAgent,
    removeAgent,
    refreshAgents,
    getAgentById,
  };
}
