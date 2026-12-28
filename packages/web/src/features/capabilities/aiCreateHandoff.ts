/**
 * aiCreateHandoff —— 「让AI帮我创建」的提示词模板 + 跳 CEO 对话交接
 *
 * ⭐ 用户 2026-11-29 批注：
 *   · 创建技能弹窗 / 创建员工入口都要有「让AI帮我创建」按钮；
 *   · 点击后分别用图5（skill-creator）/ 图6（expert-manager→employee-creator）
 *     的提示词模板，填进 CEO 对话输入框；
 *   · 同一条模板也进 CEO 提示词模板库（promptTemplateData.ts，归「项目推进」）。
 *
 * ## 单一机制（coding-standards §10）
 * 提示词正文只在**本文件**定义一份：能力中心的按钮与 CEO 模板库都从这里取，
 * 避免两处各写一遍导致漂移。跳转/交接复用既有 `openInBoss` 机制
 * （写 handoff 键 + 发 `clawdao-navigate-stage` 事件），不新造协议。
 */

import {
  writeChatDraftHandoff,
  writeSkillHandoff,
  navigateToBoss,
} from '../feedback/openInBoss';

/** ⭐ 与提示词配套的 skill id —— 交接时同时选中，AI 才会调用对应技能。 */
export const SKILL_CREATOR_SKILL_ID = 'skill-creator';
export const EMPLOYEE_CREATOR_SKILL_ID = 'employee-creator';

/** 图5：让 AI 创建技能（配合 skill-creator 技能，已内置）。 */
export const SKILL_CREATE_PROMPT = '请帮我创建一个可以实现「……」的skill';

/** 图6：让 AI 创建员工（配合 employee-creator 技能， expert-manager 的 ClawDao 版）。 */
export const EMPLOYEE_CREATE_PROMPT =
  '帮我创建一个 XXX 员工，擅长 XXXXX。我的经验是：[请补充你的行业背景、相关经验]';

/**
 * 把一段提示词写进 CEO 输入框草稿**并选中配套技能**，然后跳到老板页。
 *
 * ⭐ 2026-11-29 图1批注：只填文本不够 —— 「能力」chips 没选中对应 skill，
 *   AI 未必会调用 skill-creator / employee-creator ⇒ 两个 handoff 一起写。
 *
 * @returns 文本是否写成功（隐私模式 / 配额满时返回 false，调用方据此提示）。
 */
export function handoffAiCreate(prompt: string, skillIds: readonly string[] = []): boolean {
  if (!writeChatDraftHandoff(prompt)) return false;
  if (skillIds.length > 0) writeSkillHandoff(skillIds);
  navigateToBoss();
  return true;
}
