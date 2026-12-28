import { invoke } from '../services/tauri';
import type {
  Employee,
  CreateEmployeeInput,
  UpdateEmployeeInput,
} from '@clawdao/shared-types';

/**
 * Service layer for employee CRUD operations via Tauri IPC.
 */
export const EmployeeManager = {
  async create(data: CreateEmployeeInput): Promise<Employee> {
    return invoke<Employee>('employee_create', { input: data });
  },

  async list(orgId: string): Promise<Employee[]> {
    return invoke<Employee[]>('employee_list', { orgId });
  },

  async get(id: string): Promise<Employee> {
    return invoke<Employee>('employee_get', { id });
  },

  async update(data: UpdateEmployeeInput): Promise<Employee> {
    return invoke<Employee>('employee_update', { input: data });
  },

  async delete(id: string): Promise<void> {
    return invoke<void>('employee_delete', { id });
  },

  async start(id: string): Promise<void> {
    return invoke<void>('employee_start', { id });
  },

  async stop(id: string): Promise<void> {
    return invoke<void>('employee_stop', { id });
  },
};
