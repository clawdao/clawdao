/**
 * employeeTemplateMapping.ts — 模板 ⇄ 员工的**唯一**映射实现
 *
 * v1.0.33 / plan 052 §0.2.4（B-8）：消除两套并存。
 *
 * ⚠️ **这段代码此前存在两份**（口径已经漂移）：
 *   1. `EmployeeTemplatePanel.tsx` 里的模块私有 `presetToEmployeeInput`
 *      —— **不带 `systemPrompt`**（模板的人格预设在建员工时被丢掉！）
 *   2. `EmployeeTemplateLibraryModal.tsx` 里我新写的一份 —— 带 `systemPrompt`
 *
 * 「两份映射」正是 plan 052 要消灭的病根本身（与 `presetToEmployeeInput`
 * vs `characterCardTo*` 并存同一族）。现在合并到本文件，各处只从这里取。
 *
 * 顺带修掉一个真实缺陷：原实现漏传 `systemPrompt` ⇒
 * 用模板建出来的员工**人格预设丢失**。而 `systemPrompt` 在
 * plan 052 §0.2.2 之后是**一等公民**（CEO 靠它做语义匹配），丢它 = 派工失败。
 *
 * @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2.3 / §0.2.4
 */

import type {
  AgentPreset,
  CreateEmployeeInput,
  Employee,
  EmployeeRole,
} from '@clawdao/shared-types';

/**
 * 并发上限默认值（用户 2026-10-25 拍板：CEO=4 / 成员=2 / 兜底=1）。
 * 可被模板的 `defaultMaxConcurrentTasks` 覆盖。
 */
const DEFAULT_MAX_CONCURRENT_TASKS = { director: 4, member: 2 } as const;

/** 模板分类 → 员工分类。找不到时保留原值（宁可保留未知值也不静默丢弃）。 */
export function mapPresetCategory(presetCategory: string): string | undefined {
  return presetCategory || undefined;
}

/**
 * 模板 → 员工创建输入。
 *
 * 字段口径（**唯一真相**，两个容器共用）：
 * · `capabilities` 取 `defaultCapabilities ?? skills` —— 兼容旧字段
 * · `skills` 取 `defaultSkills ?? skills`
 * · `systemPrompt` **必带**（人格预设，是 CEO 语义匹配的依据）
 * · `canDelegate` / `canEscalate` / `maxConcurrentTasks` / `isFallback` / `toolAccess`
 *   —— **派工闸门字段**（plan 071 W3 补齐；此前一个都没映射 ⇒ 模板里的派工权在建员工时丢失）
 */
export function presetToEmployeeInput(
  preset: AgentPreset,
  orgId: string,
  overrides?: Partial<CreateEmployeeInput>,
): CreateEmployeeInput {
  const base: CreateEmployeeInput = {
    name: preset.name,
    role: 'member' as EmployeeRole,
    orgId,
    avatarType: 'none',
    capabilities: preset.defaultCapabilities ?? preset.skills ?? [],
    knowledgeBaseIds: [],
    description: preset.description,
    // ⚠️ systemPrompt：原实现漏了它。模板的人格预设在建员工时被静默丢弃，
    // 而它在 plan 052 §0.2.2 之后是一等公民（CEO L1 匹配读它）。
    systemPrompt: preset.systemPrompt,
    roleTitle: preset.roleTitle,
    roleBackstory: preset.roleBackstory,
    icon: preset.icon,
    color: preset.color,
    category: mapPresetCategory(preset.category),
    skills: preset.defaultSkills ?? preset.skills ?? [],
    // ⭐ v1.0.32 / plan 071 W3 —— **派工闸门字段**（此前**一个都没映射**
    //   ⇒ 模板里写好的「派工权 / 并发上限」在建员工时被静默丢弃
    //   ⇒ 真机 employees.can_delegate 全为 NULL ⇒ 053 §3.4 的闸门恒真）。
    //
    //   这几个字段属于「**机器必须判定**」那一层（权限 / 路由）⇒ 允许结构化；
    //   语义层（擅长什么）仍然只由 system_prompt 承载（052 §0.2.2）。
    //   ⚠️ `isFallback` / `toolAccess` **不**在这里塞 —— AgentPreset 没有这两个字段，
    //   它们的来源是**组织模板的节点**（兜底员工）⇒ 这里塞了就是「undefined 键污染」。
    canDelegate: preset.defaultCanDelegate ?? false,
    canEscalate: preset.defaultCanEscalate ?? true,
    maxConcurrentTasks:
      preset.defaultMaxConcurrentTasks ?? DEFAULT_MAX_CONCURRENT_TASKS[preset.defaultCanDelegate ? 'director' : 'member'],
  };

  return overrides ? { ...base, ...overrides } : base;
}

/**
 * 员工 → 模板（导出的方向）。
 *
 * ⚠️ 只映射**模板 schema 真正有的字段**。
 * 员工有 49 列、模板只有 21 列 —— 反向映射必须是**显式白名单**，
 * 绝不能 `{ ...employee }` 那样把 id / orgId / createdAt 一并塞进模板
 * （那些是「实例」属性，不是「模板」属性，带出去会污染别人的库）。
 */
export function employeeToPreset(
  employee: Employee,
  overrides?: Partial<AgentPreset>,
): AgentPreset {
  const base = {
    id: employee.id,
    name: employee.name,
    description: employee.description ?? '',
    category: (employee.category ?? 'general') as AgentPreset['category'],
    icon: employee.icon,
    color: employee.color,
    roleTitle: employee.roleTitle,
    roleGoal: employee.roleGoal,
    roleBackstory: employee.roleBackstory,
    skills: employee.skills ?? [],
    tools: employee.tools ?? [],
    mcpServers: employee.mcpServers ?? [],
    systemPrompt: employee.systemPrompt,
    personality: employee.personality,
    identityMode: employee.identityMode,
    memoryMode: employee.memoryMode,
    temperature: employee.temperature,
    maxTokens: employee.maxTokens,
    // ⭐ plan 071 W3 —— 反向映射也要带上**派工闸门字段**
    //   （否则「把员工导出成模板」会把派工权/并发上限丢掉）。
    defaultCanDelegate: employee.canDelegate,
    defaultCanEscalate: employee.canEscalate,
    defaultMaxConcurrentTasks: employee.maxConcurrentTasks,
  } as AgentPreset;

  return overrides ? { ...base, ...overrides } : base;
}