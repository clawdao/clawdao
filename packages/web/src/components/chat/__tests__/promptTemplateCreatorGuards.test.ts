/**
 * 提示词模板库 —— 「让AI创建技能 / 员工」两条模板的守卫
 *
 * ⭐ 用户 2026-11-29 批注：图5（skill-creator）/ 图6（employee-creator）
 *   两条模板要加入 CEO 提示词模板库，归「项目推进」类别。
 */
import { describe, it, expect } from 'vitest';
import { PROMPT_TEMPLATES } from '../promptTemplateData';
import {
  SKILL_CREATE_PROMPT,
  EMPLOYEE_CREATE_PROMPT,
  SKILL_CREATOR_SKILL_ID,
  EMPLOYEE_CREATOR_SKILL_ID,
} from '../../../features/capabilities/aiCreateHandoff';

const findByPrompt = (prompt: string) => PROMPT_TEMPLATES.find((t) => t.prompt === prompt);

describe('CEO 提示词模板库 —— 创建技能 / 员工（用户 2026-11-29 批注）', () => {
  it('① 图5 skill-creator 模板存在，且归「项目推进」', () => {
    const tpl = findByPrompt(SKILL_CREATE_PROMPT);
    expect(tpl, '提示词模板库里缺少「让AI创建技能」模板').toBeTruthy();
    expect(tpl!.category).toBe('project');
  });

  it('② 图6 employee-creator 模板存在，且归「项目推进」', () => {
    const tpl = findByPrompt(EMPLOYEE_CREATE_PROMPT);
    expect(tpl, '提示词模板库里缺少「让AI创建员工」模板').toBeTruthy();
    expect(tpl!.category).toBe('project');
  });

  it('③ ⭐ 模板名称按批注：「创建技能」/「创建员工」', () => {
    expect(findByPrompt(SKILL_CREATE_PROMPT)!.title).toBe('创建技能');
    expect(findByPrompt(EMPLOYEE_CREATE_PROMPT)!.title).toBe('创建员工');
  });

  it('④ ⭐ 模板携带 skillIds：点模板就选中对应 skill（图1批注）', () => {
    expect(findByPrompt(SKILL_CREATE_PROMPT)!.skillIds).toEqual([SKILL_CREATOR_SKILL_ID]);
    expect(findByPrompt(EMPLOYEE_CREATE_PROMPT)!.skillIds).toEqual([EMPLOYEE_CREATOR_SKILL_ID]);
  });
});
