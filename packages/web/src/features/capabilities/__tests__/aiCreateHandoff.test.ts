/**
 * aiCreateHandoff —— 「让AI帮我创建」模板与交接的行为守卫
 *
 * ⭐ 用户 2026-11-29 批注：技能 / 员工两条模板图，点击后填进 CEO 对话。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const storeBacking = new Map<string, string>();
const navigateSpy = vi.fn();

vi.mock('../../feedback/openInBoss', () => ({
  writeChatDraftHandoff: (text: string) => {
    storeBacking.set('handoff', text);
    return true;
  },
  writeSkillHandoff: (ids: string[]) => {
    storeBacking.set('skills', JSON.stringify(ids));
    return true;
  },
  navigateToBoss: () => navigateSpy(),
}));

import {
  SKILL_CREATE_PROMPT,
  EMPLOYEE_CREATE_PROMPT,
  SKILL_CREATOR_SKILL_ID,
  EMPLOYEE_CREATOR_SKILL_ID,
  handoffAiCreate,
} from '../aiCreateHandoff';

describe('aiCreateHandoff —— 让AI帮我创建（用户 2026-11-29 批注）', () => {
  beforeEach(() => {
    storeBacking.clear();
    navigateSpy.mockClear();
  });

  it('① 技能模板 = 图5「请帮我创建一个可以实现……的skill」', () => {
    expect(SKILL_CREATE_PROMPT).toBe('请帮我创建一个可以实现「……」的skill');
  });

  it('② 员工模板 = 图6「帮我创建一个 XXX 员工，擅长……我的经验是……」', () => {
    expect(EMPLOYEE_CREATE_PROMPT).toContain('帮我创建一个 XXX 员工');
    expect(EMPLOYEE_CREATE_PROMPT).toContain('我的经验是');
  });

  it('③ handoffAiCreate 写入草稿并跳老板页', () => {
    expect(handoffAiCreate(SKILL_CREATE_PROMPT, [SKILL_CREATOR_SKILL_ID])).toBe(true);
    expect(storeBacking.get('handoff')).toBe(SKILL_CREATE_PROMPT);
    expect(navigateSpy).toHaveBeenCalledTimes(1);
  });

  it('④ ⭐ 同时交接技能 id：CEO 输入框下方的「能力」自动选中对应 skill', () => {
    handoffAiCreate(SKILL_CREATE_PROMPT, [SKILL_CREATOR_SKILL_ID]);
    expect(JSON.parse(storeBacking.get('skills') ?? '[]')).toEqual(['skill-creator']);
    handoffAiCreate(EMPLOYEE_CREATE_PROMPT, [EMPLOYEE_CREATOR_SKILL_ID]);
    expect(JSON.parse(storeBacking.get('skills') ?? '[]')).toEqual(['employee-creator']);
  });
});
