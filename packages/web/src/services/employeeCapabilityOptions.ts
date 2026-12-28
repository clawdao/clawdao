/**
 * employeeCapabilityOptions.ts — 能力标签的**唯一**候选表
 *
 * v1.0.33 / plan 052 §0.2.3（B-8）：这段 8 项硬编码此前在两个文件里
 * **各写了一份**：
 *   1. `stage/components/CharacterSettingsModal.tsx`
 *   2. `employees/components/employee-detail.tsx`
 * ⇒ 两份必然漂移（加一项只改一处 = 另一个界面少一项）。
 *
 * ⚠️ **这些标签不是门禁**（plan 052 §0.2.1）：
 * 用户 2026-10-11 明确否决了「受控词表当硬门禁」方案 —— 词表永远不全，
 * 而真实需求（装环境 / 运维）正好落在词表外 ⇒ CEO 的 L1 匹配全军覆没。
 *
 * 新语义：**标签仅用于检索加速，LLM 真正读的是 `systemPrompt`。**
 * 所以这张表刻意**只覆盖常见项 + 允许自由输入**，而不是封闭枚举。
 *
 * @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2.1 / §0.2.2
 */

export interface CapabilityOption {
  id: string;
  label: string;
  /** 分组：仅用于 UI 分区展示，不影响匹配语义。 */
  group?: string;
}

/**
 * 候选标签。
 *
 * ⚠️ 故意**不覆盖** installation / devops 这类「运维类」——
 * 不是遗漏，是刻意的：词表一旦被当成完备清单就会误导。
 * UI 上「能力」区的定位是「你可能想要的常见项」，
 * 真正匹配靠 `systemPrompt`，输入框始终允许自由填写。
 */
export const CAPABILITY_OPTIONS: CapabilityOption[] = [
  { id: 'live-streaming', label: '直播', group: '直播' },
  { id: 'voice-interaction', label: '语音交互', group: '直播' },
  { id: 'live-control', label: '直播中控', group: '直播' },
  { id: 'customer-service', label: '客户服务', group: '服务' },
  { id: 'data-monitoring', label: '数据监控', group: '服务' },
  { id: 'data-analysis', label: '数据分析', group: '服务' },
  { id: 'content-writing', label: '内容写作', group: '内容' },
  { id: 'code-development', label: '代码开发', group: '技术' },
  { id: 'code-review', label: '代码评审', group: '技术' },
  { id: 'team-management', label: '团队管理', group: '管理' },
  { id: 'strategic-planning', label: '战略规划', group: '管理' },
];

/** 按 group 分组，供 UI 分区渲染（保持组内原顺序）。 */
export function capabilityOptionsByGroup(): Array<{
  group: string;
  options: CapabilityOption[];
}> {
  const groups = new Map<string, CapabilityOption[]>();
  for (const opt of CAPABILITY_OPTIONS) {
    const g = opt.group ?? '其他';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(opt);
  }
  return Array.from(groups.entries()).map(([group, options]) => ({
    group,
    options,
  }));
}

/** 快速判断某个已存标签是否在候选表内（决定渲染成按钮还是 chip）。 */
export function isKnownCapability(id: string): boolean {
  return CAPABILITY_OPTIONS.some((opt) => opt.id === id);
}