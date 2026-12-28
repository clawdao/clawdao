/**
 * orgImport.ts — 把市场里的「组织模板」落成一组员工 + 一张协作图
 *
 * v1.0.32 / plan 069
 *
 * ## 它是 6 类里唯一的**复合型**资产
 *
 * 别的类型落地一个东西；组织模板落地**一批员工 + 一张关系图**：
 * · `presetNodes` → 每个节点建 1 个员工（带 roleTitle / roleGoal / roleBackstory）
 * · `presetEdges` → 每条边建 1 条 org 协作关系（层级 / 协作 / 升级 / 咨询）
 *
 * ## 为什么不复用「组织编排」的导入
 *
 * `OrgEditorCanvas.handleFileImport` 是**覆盖整个画布**（setNodes/setEdges）——
 * 那是「导入一份文件替换当前组织」，正是用户预期。
 * 但从市场导入一个团队时，用户要的是**往当前组织里加一支队伍**，
 * 不能把他现有的组织图冲掉。所以这里走「新增」而不是「覆盖」。
 *
 * ⚠️ 这是两个语义不同的操作，共用一份 snapshot 格式，但落地方式不同。
 */

import {
  parseOrgTemplateSnapshot,
  type MarketplaceSnapshot,
} from './marketplaceTransfer';
import type { OrgEdgeType } from '@clawdao/shared-types';
import type { CreateEmployeeInput } from '@clawdao/shared-types';

export type OrgImportResult =
  | {
      ok: boolean;
      message: string;
      createdEmployees: number;
      createdEdges: number;
      skippedEmployees: number;
    };

export interface OrgImportDeps {
  createEmployee: (input: CreateEmployeeInput) => Promise<{ id?: string } | unknown>;
  createOrgEdge: (input: {
    orgId: string;
    sourceEmployeeId: string;
    targetEmployeeId: string;
    edgeType: OrgEdgeType;
    label?: string;
  }) => Promise<unknown>;
  orgId: string;
}

/** 节点 data 里我们真正认的几个字段（其余原样留给 CreateEmployeeInput） */
interface OrgNodeData {
  name?: string;
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  systemPrompt?: string;
  icon?: string;
  color?: string;
  level?: number;
  department?: string;
  canDelegate?: boolean;
  canEscalate?: boolean;
  skills?: string[];
}

/**
 * 组织模板节点 → CreateEmployeeInput。
 *
 * ⚠️ `roleGoal` 折叠进 `systemPrompt`：`CreateEmployeeInput` 没有独立字段，
 * 但组织模板的「这个角色要达成什么」正是 CEO 派工时最需要的信息，
 * 丢掉就等于建了一群没有目标的空壳员工。
 */
export function orgNodeToEmployeeInput(
  nodeId: string,
  data: OrgNodeData,
  orgId: string,
): CreateEmployeeInput {
  const goal = data.roleGoal?.trim();
  const backstory = data.roleBackstory?.trim();
  const systemPrompt = [data.systemPrompt?.trim(), goal, backstory]
    .filter(Boolean)
    .join('\n\n');

  return {
    name: data.name?.trim() || `成员-${nodeId}`,
    role: 'member' as CreateEmployeeInput['role'],
    orgId,
    avatarType: 'none',
    capabilities: [],
    knowledgeBaseIds: [],
    description: goal,
    systemPrompt: systemPrompt || undefined,
    roleTitle: data.roleTitle,
    roleBackstory: backstory,
    icon: data.icon,
    color: data.color,
    department: data.department,
    skills: data.skills ?? [],
  } as CreateEmployeeInput;
}

/** 从 createEmployee 的返回值里取 id —— thunk 可能返回 payload 或整个 action */
function extractId(res: unknown): string | null {
  if (!res || typeof res !== 'object') return null;
  const r = res as any;
  if (typeof r.id === 'string') return r.id;
  if (r.payload && typeof r.payload === 'object' && typeof r.payload.id === 'string') {
    return r.payload.id;
  }
  if (typeof r.uuid === 'string') return r.uuid;
  return null;
}

/**
 * 落地一支团队。
 *
 * ⚠️ **不做整批回滚**：中途失败时已建的员工保留，并在结果里说清
 * 「建成几个、跳过几个、哪些边没连上」—— 用户要知道自己拿到了什么。
 */
export async function installOrgTemplate(
  snapshot: MarketplaceSnapshot,
  name: string,
  deps: OrgImportDeps,
): Promise<OrgImportResult> {
  const { payload, problems } = parseOrgTemplateSnapshot(snapshot);
  if (problems.length > 0) {
    return {
      ok: false,
      message: `无法导入组织模板「${name}」：${problems[0]}`,
      createdEmployees: 0,
      createdEdges: 0,
      skippedEmployees: 0,
    };
  }
  if (!deps.orgId) {
    return {
      ok: false,
      message: '当前没有组织，无法导入组织模板',
      createdEmployees: 0,
      createdEdges: 0,
      skippedEmployees: 0,
    };
  }

  // 1. 逐个建员工，记下 node.id → 新员工 id 的映射（边要靠它连）
  const idMap = new Map<string, string>();
  let createdEmployees = 0;
  let skippedEmployees = 0;

  for (const node of payload.nodes) {
    const data = (node.data || {}) as OrgNodeData;
    try {
      const input = orgNodeToEmployeeInput(node.id, data, deps.orgId);
      const res = await deps.createEmployee(input);
      const newId = extractId(res);
      if (newId) {
        idMap.set(node.id, newId);
        createdEmployees += 1;
      } else {
        skippedEmployees += 1;
      }
    } catch {
      skippedEmployees += 1;
    }
  }

  if (createdEmployees === 0) {
    return {
      ok: false,
      message: `组织模板「${name}」一个成员都没建成`,
      createdEmployees: 0,
      createdEdges: 0,
      skippedEmployees,
    };
  }

  // 2. 连边 —— 端点必须是**这次真建出来**的员工
  let createdEdges = 0;
  let danglingEdges = 0;
  for (const edge of payload.edges) {
    const src = idMap.get(edge.source);
    const dst = idMap.get(edge.target);
    if (!src || !dst) {
      // 典型：某个成员建失败，连带它身上的边也连不上
      danglingEdges += 1;
      continue;
    }
    try {
      await deps.createOrgEdge({
        orgId: deps.orgId,
        sourceEmployeeId: src,
        targetEmployeeId: dst,
        edgeType: (edge.type as OrgEdgeType) || 'hierarchy',
        label: (edge.data as any)?.label,
      });
      createdEdges += 1;
    } catch {
      danglingEdges += 1;
    }
  }

  const notes: string[] = [];
  if (skippedEmployees > 0) notes.push(`${skippedEmployees} 位成员没建成`);
  if (danglingEdges > 0) notes.push(`${danglingEdges} 条协作关系没连上`);
  const suffix = notes.length > 0 ? `（${notes.join('、')}）` : '';

  return {
    ok: true,
    message: `已从「${name}」建成 ${createdEmployees} 位员工、${createdEdges} 条协作关系${suffix}`,
    createdEmployees,
    createdEdges,
    skippedEmployees,
  };
}