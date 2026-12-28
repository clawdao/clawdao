export interface Organization {
  id: string;
  name: string;
  description?: string;
  logoUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationV2 extends Organization {
  status: 'dormant' | 'active' | 'running' | 'paused' | 'archived';
  nodes: OrgNode[];
  edges: OrgEdge[];
  heartbeatInterval?: number;
  standupEnabled?: boolean;
  autoScalingEnabled?: boolean;
  userPersona?: string;
  coreBusiness?: string;
  workspaceDir?: string;
  notificationConfig?: {
    enabled: boolean;
    channels: string[];
  };
}

export interface Team {
  id: string;
  orgId: string;
  name: string;
  description?: string;
  templateId?: string;
  employeeIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type OrgRole = 'owner' | 'admin' | 'member';

export interface OrgMember {
  id: string;
  orgId: string;
  employeeId: string;
  role: OrgRole;
  joinedAt: string;
}

// ── 组织编排连线 (v2.4) ──
import type { Employee } from './employee.types.js';

export type OrgEdgeType = 'hierarchy' | 'collaborate' | 'escalate' | 'consult';

export interface OrgNode extends Employee {
  position?: { x: number; y: number };
  level?: number;
}

export interface OrgEdge {
  id: string;
  orgId: string;
  sourceEmployeeId: string;
  targetEmployeeId: string;
  source?: string;
  target?: string;
  edgeType: OrgEdgeType;
  label?: string;
  bidirectional?: boolean;
  priority?: number;
  bandwidthLimit?: number;
  metadata?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface OrgTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  icon?: string;
  presetNodes: Array<{
    presetId: string;
    name?: string;
    roleTitle: string;
    roleGoal?: string;
    roleBackstory?: string;
    position: { x: number; y: number };
    level: number;
    department: string;
    icon?: string;
    color?: string;
    skills?: string[];
    tools?: string[];
    canDelegate?: boolean;
    canEscalate?: boolean;
    /**
     * ⭐ v1.0.32 / plan 071 W4 —— 兜底员工标记（053 C-7 的 **L2 层**载体）。
     * 判据：`isFallback === true` 且 `toolAccess === 'readwrite'`。
     */
    isFallback?: boolean;
    /** ⭐ plan 071 W4 —— 并发闸门（053 §3.4）。 */
    maxConcurrentTasks?: number;
  }>;
  presetEdges: Array<{
    sourceIndex: number;
    targetIndex: number;
    edgeType: OrgEdgeType;
    label?: string;
  }>;
}

export interface CreateOrgEdgeInput {
  orgId: string;
  sourceEmployeeId: string;
  targetEmployeeId: string;
  edgeType: OrgEdgeType;
  label?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateOrgEdgeInput {
  id: string;
  edgeType?: OrgEdgeType;
  label?: string;
  metadata?: Record<string, unknown>;
}
