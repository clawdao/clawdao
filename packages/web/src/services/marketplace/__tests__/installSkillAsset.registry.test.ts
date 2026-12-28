/**
 * installSkillAsset —— 「默认刷新必须真的把新技能放进注册表」的回归守卫。
 *
 * ## 真根因（用户 2026-12 反馈：zip 装完技能搜不到 / 看不到，重启或 reload 才出现）
 *
 * `installSkillAsset` 原来写的是：
 *
 * ```ts
 * const refresh = deps.refresh ?? skillService.refreshUserSkills;
 * await refresh(); // ← 类方法被解绑，this === undefined ⇒ TypeError
 * ```
 *
 * 抛错被 `catch` 吞成 `registryRefreshed = false` ⇒ 文件已落盘（技能能用），
 * 但内存里的技能注册表**没刷新** ⇒ 能力中心搜不到、看不到，只能重启。
 *
 * ⚠️ 旧的 `installSkillAsset.test.ts` 每次都**注入 mock refresh**
 *   ⇒ 完全掩盖了「默认实现被解绑」这件事 ⇒ 这里**不注入 refresh**，
 *   走真实的 `skillService`。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const storeBacking = new Map<string, unknown>();
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async <T>(key: string): Promise<T | null> =>
        storeBacking.has(key) ? (storeBacking.get(key) as T) : null,
      set: async (key: string, value: unknown) => {
        storeBacking.set(key, value);
      },
      save: async () => {},
      delete: async (key: string) => {
        storeBacking.delete(key);
      },
    }),
  },
}));

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import type { SkillAsset } from '../skillImport';

const ASSET: SkillAsset = {
  id: 'zip-skill',
  name: 'Zip Skill',
  description: '从 zip 装的技能',
  trigger: '',
  permissions: [],
  files: [
    { path: 'SKILL.md', content: '---\nname: zip-skill\ndescription: 从 zip 装的技能\n---\n\n# 正文\n' },
    { path: 'scripts/run.sh', content: '#!/bin/sh' },
  ],
};

/** 磁盘上新增的技能（形状同 `load_user_skills` 的返回）。 */
function diskSkill(id: string, name: string) {
  return {
    id,
    path: `/Users/me/.clawdao/skills/${id}/SKILL.md`,
    modified_at: '2026-12-18T10:00:00.000+08:00',
    size: 80,
    content: `---\nname: ${name}\ndescription: 从 zip 装的技能\n---\n\n# 正文\n`,
  };
}

function installReport() {
  return {
    id: 'zip-skill',
    root: '/Users/me/.clawdao/skills/zip-skill',
    written: ['SKILL.md', 'scripts/run.sh'],
    failed: [],
  };
}

beforeEach(() => {
  storeBacking.clear();
  invokeMock.mockReset();
});

describe('installSkillAsset —— 默认 refresh 不能脱绑（zip 装完立刻可见）', () => {
  it('① ⭐⭐⭐ 不注入 refresh：走真实 skillService.refreshUserSkills ⇒ 注册表立刻有新技能', async () => {
    vi.resetModules();
    const { skillService } = await import('../../skills/skills');
    const { installSkillAsset } = await import('../installSkillAsset');

    // init：磁盘上还没有这个技能
    invokeMock.mockResolvedValueOnce([]);
    await skillService.init();
    expect(skillService.getSkillById('zip-skill')).toBeUndefined();

    // 写盘走替身（避免要完整的落盘链路），刷新走**默认实现**
    const installFiles = vi.fn().mockResolvedValue(installReport());
    // 刷新会重读磁盘 ⇒ 此时磁盘上已有 zip-skill
    invokeMock.mockResolvedValueOnce([diskSkill('zip-skill', 'zip-skill')]);

    const result = await installSkillAsset(ASSET, { installFiles });

    expect(result.registryRefreshed).toBe(true);
    // ⭐ 关键：能力中心读的就是 skillService.getSkills() ⇒ 必须立刻看得到
    const skill = skillService.getSkillById('zip-skill');
    expect(skill).toBeDefined();
    expect(skill!.name).toBe('zip-skill');
    expect(skill!.enabled).toBe(true);
  });

  it('② ⭐⭐ 注册表变化会通知订阅者（已打开的能力列表能自己跟上）', async () => {
    vi.resetModules();
    const { skillService } = await import('../../skills/skills');
    const { installSkillAsset } = await import('../installSkillAsset');

    invokeMock.mockResolvedValueOnce([]);
    await skillService.init();
    const listener = vi.fn();
    skillService.subscribe(listener);

    const installFiles = vi.fn().mockResolvedValue(installReport());
    invokeMock.mockResolvedValueOnce([diskSkill('zip-skill', 'zip-skill')]);

    await installSkillAsset(ASSET, { installFiles });

    expect(listener).toHaveBeenCalled();
  });
});
