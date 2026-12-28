import { invoke } from '../services/tauri';
import type {
  Organization,
  Team,
} from '@clawdao/shared-types';

export interface CreateOrgData {
  name: string;
  description?: string;
  logoUrl?: string;
}

export interface UpdateOrgData {
  id: string;
  name?: string;
  description?: string;
  logoUrl?: string;
}

/**
 * Service layer for organization CRUD operations via Tauri IPC.
 */
export const OrgManager = {
  async create(data: CreateOrgData): Promise<Organization> {
    return invoke<Organization>('org_create', { input: data });
  },

  async get(id: string): Promise<Organization> {
    return invoke<Organization>('org_get', { id });
  },

  async list(): Promise<Organization[]> {
    return invoke<Organization[]>('org_list');
  },

  async update(data: UpdateOrgData): Promise<Organization> {
    return invoke<Organization>('org_update', { input: data });
  },

  async delete(id: string): Promise<void> {
    return invoke<void>('org_delete', { id });
  },

  /**
   * Export org data (including employees, teams) as JSON.
   */
  async exportTemplate(orgId: string): Promise<object> {
    return invoke<object>('org_export_template', { orgId });
  },

  /**
   * Import org data from JSON.
   */
  async importTemplate(data: object): Promise<Organization> {
    return invoke<Organization>('org_import_template', { data });
  },

  async createTeam(data: {
    orgId: string;
    name: string;
    description?: string;
    templateId?: string;
    employeeIds?: string[];
  }): Promise<Team> {
    return invoke<Team>('team_create', { input: data });
  },

  async listTeams(orgId: string): Promise<Team[]> {
    return invoke<Team[]>('team_list', { orgId });
  },
};
