/**
 * buildTeamFromTemplate —— **按组织模板建出真团队**。
 *
 * ⭐ v1.0.32 / plan 071 W4。
 *
 * ## 为什么需要它
 *
 * 组织模板（`features/org-editor/data/orgTemplates.ts`）此前只能**画**：
 * `handleApplyTemplate` 建出来的是 `employeeId: tpl-<stamp>-<idx>` 的**幽灵节点**
 * —— 既没有对应的员工行，也没有编排边落到真实 id
 * ⇒ 「默认组织」只是个**示意图**，点完没有任何团队可用。
 *
 * ⇒ 这里把模板翻译成三样真东西：
 * 1. **员工行**（`employee_create` ⇒ 落库，带角色 / 能力 / 权限 / 闸门）
 * 2. **画布节点**（`emp-node-<employeeId>` ⇒ 与真员工一一对应）
 * 3. **编排边**（模板的 `presetEdges` ⇒ hierarchy / collaborate / consult / escalate）
 *
 * ## 字段哲学（plan 052 §0.2.2）
 *
 * - **语义在 prompt**：角色的 `system_prompt` / `roleGoal` / `roleBackstory` 来自模板节点与 preset；
 * - **权限要结构化**：`isFallback` / `toolAccess` / `canDelegate` / `maxConcurrentTasks`
 *   只从**模板节点**取（preset 里没有这两个字段）⇒ 兜底员工由**组织模板**定义。
 *
 * @module features/org-editor/data/buildTeamFromTemplate
 */

import type { OrgTemplate } from '@clawdao/shared-types';
import type { CreateEmployeeInput } from '@clawdao/shared-types';
import { agentPresets } from '../../agent-manager/data/employeeTemplates';
import type { OrgNode, OrgEdge } from '../types';

/** 模板节点 → 员工输入。 */
export interface TeamMemberPlan {
  /** 节点在模板里的序号（编排边用 index 引用）。 */
  index: number;
  /** preset 的 identifier（模板节点用它引用 preset）。 */
  presetId: string;
  name: string;
  input: CreateEmployeeInput;
}

/** 找到 preset（按 identifier，兼容按 id 找）。 */
export function findPreset(presetId: string) {
  return (
    agentPresets.find((p) => p.identifier === presetId) ?? agentPresets.find((p) => p.id === presetId)
  );
}

/**
 * 把模板翻译成「要建哪些员工」。
 *
 * @param template 组织模板
 * @param orgId    落哪个组织（employees.org_id 是 NOT NULL ⇒ 必须有）
 */
export function planTeamFromTemplate(template: OrgTemplate, orgId: string): TeamMemberPlan[] {
  return template.presetNodes.map((node, index) => {
    const preset = findPreset(node.presetId);
    const name = node.name?.trim() || node.roleTitle?.trim() || preset?.name || node.presetId;
    const role = node.level === 0 ? 'director' : 'member';
    const skills = node.skills ?? preset?.defaultSkills ?? preset?.skills ?? [];
    const tools = node.tools ?? preset?.defaultTools ?? preset?.tools ?? [];
    const input: CreateEmployeeInput = {
      name,
      title: node.roleTitle ?? preset?.roleTitle ?? preset?.name,
      role,
      orgId,
      avatarType: 'none',
      // 语义（prompt 层）
      systemPrompt: preset?.defaultSystemPrompt ?? preset?.systemPrompt ?? '',
      personality: preset?.personality,
      roleTitle: node.roleTitle ?? preset?.roleTitle,
      roleGoal: node.roleGoal ?? preset?.roleGoal,
      roleBackstory: node.roleBackstory ?? preset?.roleBackstory,
      icon: node.icon,
      color: node.color,
      category: preset?.category,
      // 能力（**派生层**：capabilities 由**本节点的** skills 派生，不另造词表）
      // ⇒ 节点级 skills 覆盖 preset 时，capabilities 跟着节点走（更具体的那份为准）。
      capabilities: skills,
      skills,
      tools,
      // 权限 / 闸门（结构化层）
      canDelegate: node.canDelegate ?? preset?.defaultCanDelegate ?? false,
      canEscalate: node.canEscalate ?? preset?.defaultCanEscalate ?? true,
      ...(node.maxConcurrentTasks !== undefined
        ? { maxConcurrentTasks: node.maxConcurrentTasks }
        : preset?.defaultMaxConcurrentTasks !== undefined
          ? { maxConcurrentTasks: preset.defaultMaxConcurrentTasks }
          : {}),
      // ⭐ 兜底员工：053 C-7 的 L2 判据 = isFallback=true AND toolAccess='readwrite'
      ...(node.isFallback ? { isFallback: true, toolAccess: 'readwrite' as const } : {}),
    };
    return { index, presetId: node.presetId, name, input };
  });
}

/** 模板节点 + 真实员工 id ⇒ 画布节点。 */
export function buildTeamNodes(
  template: OrgTemplate,
  created: Array<{ id: string }>,
): OrgNode[] {
  return template.presetNodes.map((node, i) => {
    const employeeId = created[i]?.id ?? `tpl-${i}`;
    return {
      id: `emp-node-${employeeId}`,
      type: 'org',
      position: node.position,
      data: {
        employeeId,
        name: node.name ?? node.roleTitle,
        roleTitle: node.roleTitle,
        roleGoal: node.roleGoal,
        roleBackstory: node.roleBackstory,
        icon: node.icon,
        color: node.color,
        skills: node.skills,
        tools: node.tools,
        canDelegate: node.canDelegate,
        canEscalate: node.canEscalate,
        isFallback: node.isFallback,
        maxConcurrentTasks: node.maxConcurrentTasks,
        status: 'idle',
      },
    } as OrgNode;
  });
}

/** 模板编排边（按 index）⇒ 画布边（按真实节点 id）。 */
export function buildTeamEdges(template: OrgTemplate, nodes: OrgNode[]): OrgEdge[] {
  return template.presetEdges
    .map((edge, idx) => {
      const source = nodes[edge.sourceIndex];
      const target = nodes[edge.targetIndex];
      if (!source || !target) return null;
      return {
        id: `${edge.edgeType}-${idx}-${source.id}-${target.id}`,
        source: source.id,
        target: target.id,
        type: edge.edgeType === 'hierarchy' ? 'hierarchy' : 'custom',
        data: { label: edge.label },
      } as OrgEdge;
    })
    .filter((e): e is OrgEdge => e !== null);
}
