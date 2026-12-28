// 组织编排画布类型定义
import type { Node, Edge } from '@xyflow/react';
import type { Employee, OrgEdge as OrgEdgeType } from '@clawdao/shared-types';

// 自定义节点类型
export interface OrgNodeData extends Record<string, unknown> {
  employeeId: string;
  name: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  icon?: string;
  color?: string;
  skills?: string[];
  tools?: string[];
  canDelegate?: boolean;
  canEscalate?: boolean;
  /** ⭐ v1.0.32 / plan 071 W4 —— 兜底员工标记（L2 判据的载体）。 */
  isFallback?: boolean;
  /** ⭐ plan 071 W4 —— 并发闸门。 */
  maxConcurrentTasks?: number;
  status?: 'idle' | 'busy' | 'waiting' | 'error' | 'offline' | 'frozen';
}

// 画布连线 data
export interface OrgEdgeData extends Record<string, unknown> {
  label?: string;
}

// 画布节点类型
export type OrgNode = Node<OrgNodeData>;

// 画布连线类型
export type OrgEdge = Edge<OrgEdgeData>;

// 连线类型映射
export type EdgeType = 'hierarchy' | 'collaborate' | 'escalate' | 'consult';

// 画布视图状态
export interface OrgEditorState {
  nodes: OrgNode[];
  edges: OrgEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  isLayoutLocked: boolean;
  viewport: { x: number; y: number; zoom: number };
}

// 从 Employee 转换为画布节点
export function employeeToOrgNode(employee: Employee, position?: { x: number; y: number }): OrgNode {
  return {
    id: employee.id,
    type: 'org',
    position: position || { x: 0, y: 0 },
    data: {
      employeeId: employee.id,
      name: employee.name,
      roleTitle: employee.roleTitle,
      icon: employee.icon,
      color: employee.color,
      status: 'idle',
    },
  };
}

// 从 OrgEdge 转换为画布连线
export function orgEdgeTypeToCanvasEdge(edge: OrgEdgeType): OrgEdge {
  return {
    id: edge.id,
    source: edge.sourceEmployeeId,
    target: edge.targetEmployeeId,
    type: edge.edgeType === 'hierarchy' ? 'hierarchy' : 'custom',
    data: {
      label: edge.label,
    },
  };
}