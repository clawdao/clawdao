/**
 * fix-47 —— 「自装 skill 在「能力」弹窗里搜不到」的**注册表层**守卫。
 *
 * ## 背景（2026-10-30 用户实测）
 *
 * 用户把 `html-ppt-skill` 装进 `~/.clawdao/skills/`（`npx skills add …` 或
 * 手动复制），agent 侧**用得上**（sidecar 扫的是同一个目录），但前端
 * 「能力」弹窗里**搜不到**。
 *
 * ## 真根因（两层）
 *
 * 1. ⭐ **注册表是启动时的快照**：`skillService.init()` 只在 mount 时读一次
 *    磁盘 ⇒ 用户**之后**装进去的技能，内存里根本没有。
 *    而「自己拷进去」这种装法**根本不会触发任何前端代码** ⇒ 永远读不到。
 * 2. ⭐ **失败被吞掉**：`listAll()` 抛错时只有一句 `console.warn`
 *    ⇒ 用户看到的是「装了但没有」，且**没有任何线索**。
 *
 * ⇒ 这里钉住三件事：
 *   ① 重新读盘后，磁盘上的用户技能**真的**出现在注册表里；
 *   ② 注册表变化会**通知**订阅者（UI 能自己跟上）；
 *   ③ 加载失败时**原因可见**（`getUserSkillsError()`），不是静默。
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

import { skillService } from '../skills';

async function freshSkillService() {
  vi.resetModules();
  const mod = await import('../skills');
  return mod.skillService;
}

/** 一条磁盘上的用户技能（形状同 `load_user_skills` 的返回）。 */
function userSkillFile(id: string, name: string) {
  return {
    id,
    path: `/Users/me/.clawdao/skills/${id}/SKILL.md`,
    modified_at: '2026-10-30T13:47:00.000+08:00',
    size: 100,
    content: `---\nname: ${name}\ndescription: 自装技能 ${name}\n---\n\n# ${name}\n`,
  };
}

beforeEach(() => {
  storeBacking.clear();
  invokeMock.mockReset();
});

describe('fix-47 —— 用户技能的可见性', () => {
  it('① 重新读盘后，磁盘上的用户技能真的进注册表（手工安装的场景）', async () => {
    // 第一次：磁盘上什么都没有
    invokeMock.mockResolvedValueOnce([]);
    const svc = await freshSkillService();
    await svc.init();
    expect(svc.getSkillById('html-ppt-skill')).toBeUndefined();

    // 用户随后把技能目录拷了进去 —— 下一次读盘必须能看到
    invokeMock.mockResolvedValueOnce([userSkillFile('html-ppt-skill', 'html-ppt')]);
    await svc.refreshUserSkills();

    const skill = svc.getSkillById('html-ppt-skill');
    expect(skill).toBeDefined();
    expect(skill!.name).toBe('html-ppt');
    expect(skill!.isBuiltIn).toBe(false);
    // 默认启用 ⇒ 「能力」弹窗（只列启用中的）能列出来
    expect(skill!.enabled).toBe(true);
  });

  it('② 注册表变化会通知订阅者（UI 不必重启）', async () => {
    invokeMock.mockResolvedValueOnce([]);
    const svc = await freshSkillService();
    await svc.init();

    const listener = vi.fn();
    const unsubscribe = svc.subscribe(listener);
    expect(listener).not.toHaveBeenCalled();

    invokeMock.mockResolvedValueOnce([userSkillFile('html-ppt-skill', 'html-ppt')]);
    await svc.refreshUserSkills();
    expect(listener).toHaveBeenCalled();

    // 取消订阅后不再通知
    unsubscribe();
    listener.mockClear();
    invokeMock.mockResolvedValueOnce([userSkillFile('html-ppt-skill', 'html-ppt')]);
    await svc.refreshUserSkills();
    expect(listener).not.toHaveBeenCalled();
  });

  it('③ 加载失败时原因可见（不再被静默吞掉），静态技能仍在列表里', async () => {
    invokeMock.mockRejectedValueOnce(new Error('sidecar unreachable'));
    const svc = await freshSkillService();
    await svc.init();

    expect(svc.getUserSkillsError()).toContain('sidecar unreachable');
    // 静态技能不受影响
    expect(svc.getSkills().length).toBeGreaterThan(0);
    expect(svc.getSkillById('web-search')).toBeDefined();
  });

  it('④ 读盘恢复正常后错误被清掉', async () => {
    invokeMock.mockRejectedValueOnce(new Error('boom'));
    const svc = await freshSkillService();
    await svc.init();
    expect(svc.getUserSkillsError()).not.toBeNull();

    invokeMock.mockResolvedValueOnce([userSkillFile('html-ppt-skill', 'html-ppt')]);
    await svc.refreshUserSkills();
    expect(svc.getUserSkillsError()).toBeNull();
  });

  it('⑤ init() 是单飞的：并发调用不会把用户技能合并两遍', async () => {
    invokeMock.mockResolvedValue([userSkillFile('html-ppt-skill', 'html-ppt')]);
    const svc = await freshSkillService();
    await Promise.all([svc.init(), svc.init(), svc.init()]);
    const matches = svc.getSkills().filter((s) => s.id === 'html-ppt-skill');
    expect(matches.length).toBe(1);
  });
});

// 让 `skillService`（顶层 import 的那个单例）不被 unused-import 警告。
void skillService;
