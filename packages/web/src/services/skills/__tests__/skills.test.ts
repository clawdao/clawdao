/**
 * Tests for services/skills/skills.ts
 *
 * Coverage:
 *   - init() loads scanned + built-in + user skills
 *   - init() preserves the saved enabled state across reloads
 *   - init() is idempotent (second call is a no-op)
 *   - installUserSkill() writes via userSkillService and refreshes
 *   - updateUserSkill() updates via userSkillService
 *   - removeUserSkill() removes from registry; restores static fallback if any
 *   - removeUserSkill() returns false on no-op (file missing)
 *   - isUserSkill() reflects the current user-skill slice
 *   - buildSkillCatalog() returns a non-empty string built from the
 *     enabled skills only
 *
 * Tauri is mocked so the test runs in plain jsdom.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// In-memory store for localStore. We back it with a plain Map so we
// can assert persistence semantics without pulling in the Tauri
// plugin-store mock.
const storeBacking = new Map<string, unknown>();
vi.mock('@tauri-apps/plugin-store', () => {
  return {
    Store: {
      load: async () => ({
        get: async <T>(key: string): Promise<T | null> => (storeBacking.has(key) ? (storeBacking.get(key) as T) : null),
        set: async (key: string, value: unknown) => {
          storeBacking.set(key, value);
        },
        save: async () => {},
        delete: async (key: string) => {
          storeBacking.delete(key);
        },
      }),
    },
  };
});

// Tauri invoke mock — we control it per-test.
const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { skillService } from '../skills';

beforeEach(() => {
  storeBacking.clear();
  invokeMock.mockReset();
  // Reset the singleton's internal state for a clean slate per test.
  // We can do this by calling the public reset hook if one exists, but
  // for simplicity we re-import via dynamic import in each `describe`.
  // (See below.)
});

async function freshSkillService() {
  // Re-import the module to get a fresh singleton bound to the
  // freshly-mocked Tauri APIs.
  vi.resetModules();
  const mod = await import('../skills');
  return mod.skillService;
}

describe('SkillService.init', () => {
  it('loads scanned + built-in skills and no user skills when the directory is missing', async () => {
    invokeMock.mockResolvedValueOnce([]); // userSkillService.listAll
    const svc = await freshSkillService();
    await svc.init();
    const skills = svc.getSkills();
    expect(skills.length).toBeGreaterThan(0);
    // Every skill is initially enabled (no saved state)
    expect(svc.getEnabledSkills().length).toBe(skills.length);
  });

  it('appends user-installed skills to the registry', async () => {
    invokeMock.mockResolvedValueOnce([
      {
        id: 'my-user-skill',
        path: '/home/me/.clawdao/skills/my-user-skill.md',
        modifiedAt: '2026-06-13T00:00:00.000+08:00',
        size: 50,
        content:
          '---\nname: my-user-skill\ndescription: A user-installed skill\n---\nbody here',
      },
    ]);
    const svc = await freshSkillService();
    await svc.init();
    const found = svc.getSkillById('my-user-skill');
    expect(found).toBeDefined();
    expect(found?.description).toBe('A user-installed skill');
    expect(svc.isUserSkill('my-user-skill')).toBe(true);
  });

  it('restores the saved enabled state for a user skill', async () => {
    storeBacking.set('skills_enabled', { 'my-user-skill': false });
    invokeMock.mockResolvedValueOnce([
      {
        id: 'my-user-skill',
        path: '/x',
        modifiedAt: '2026-06-13T00:00:00.000+08:00',
        size: 10,
        content: '---\nname: my-user-skill\ndescription: d\n---\n',
      },
    ]);
    const svc = await freshSkillService();
    await svc.init();
    const found = svc.getSkillById('my-user-skill');
    expect(found?.enabled).toBe(false);
  });

  it('init is idempotent (second call is a no-op)', async () => {
    invokeMock.mockResolvedValue([]); // every listAll returns []
    const svc = await freshSkillService();
    await svc.init();
    const before = svc.getSkills().length;
    await svc.init(); // second call must not reload
    const after = svc.getSkills().length;
    expect(after).toBe(before);
  });
});

describe('SkillService.installUserSkill / updateUserSkill / removeUserSkill', () => {
  it('installUserSkill calls userSkillService.install and refreshes', async () => {
    // First call: listAll (init) → empty
    invokeMock.mockResolvedValueOnce([]);
    const svc = await freshSkillService();
    await svc.init();

    // Second call: install → returns the new file
    const newFile = {
      id: 'new-skill',
      path: '/x/new-skill.md',
      modifiedAt: '2026-06-13T00:00:00.000+08:00',
      size: 10,
      content: '---\nname: new-skill\ndescription: d\n---\n',
    };
    invokeMock.mockResolvedValueOnce(newFile);
    // Third call: refresh → listAll returns the new file
    invokeMock.mockResolvedValueOnce([newFile]);

    const result = await svc.installUserSkill('new-skill', newFile.content);
    expect(result.id).toBe('new-skill');
    expect(svc.isUserSkill('new-skill')).toBe(true);
  });

  it('updateUserSkill calls userSkillService.update', async () => {
    invokeMock.mockResolvedValueOnce([]); // init listAll
    const svc = await freshSkillService();
    await svc.init();

    const existingFile = {
      id: 'mine',
      path: '/x/mine.md',
      modifiedAt: '2026-06-13T00:00:00.000+08:00',
      size: 5,
      content: '---\nname: mine\ndescription: d\n---\nold',
    };
    invokeMock.mockResolvedValueOnce(existingFile); // update
    invokeMock.mockResolvedValueOnce([existingFile]); // refresh listAll

    const result = await svc.updateUserSkill('mine', existingFile.content);
    expect(result.id).toBe('mine');
  });

  it('removeUserSkill drops the row when no static fallback exists', async () => {
    const file = {
      id: 'one-off',
      path: '/x',
      modifiedAt: '2026-06-13T00:00:00.000+08:00',
      size: 1,
      content: '---\nname: one-off\ndescription: d\n---\n',
    };
    invokeMock.mockResolvedValueOnce([file]); // init
    const svc = await freshSkillService();
    await svc.init();
    expect(svc.isUserSkill('one-off')).toBe(true);

    invokeMock.mockResolvedValueOnce(true); // delete_user_skill returns true
    const ok = await svc.removeUserSkill('one-off');
    expect(ok).toBe(true);
    expect(svc.getSkillById('one-off')).toBeUndefined();
    expect(svc.isUserSkill('one-off')).toBe(false);
  });

  it('removeUserSkill returns false when the file did not exist', async () => {
    invokeMock.mockResolvedValueOnce([]); // init
    const svc = await freshSkillService();
    await svc.init();
    invokeMock.mockResolvedValueOnce(false); // delete returns false
    const ok = await svc.removeUserSkill('nope');
    expect(ok).toBe(false);
  });
});

describe('SkillService.getUserSkillContent（E3 回归）', () => {
  it('returns null and never invokes read_user_skill for a non-user skill', async () => {
    invokeMock.mockResolvedValueOnce([]); // init listAll
    const svc = await freshSkillService();
    await svc.init();
    invokeMock.mockClear();

    const content = await svc.getUserSkillContent('clawdao/skills@algorithmic-art');
    expect(content).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('marks user-installed skills with isUserCreated and returns their content', async () => {
    const file = {
      id: 'my-skill',
      path: '/x/my-skill/SKILL.md',
      modifiedAt: '2026-06-13T00:00:00.000+08:00',
      size: 12,
      content: '---\nname: my-skill\n---\nbody',
    };
    invokeMock.mockResolvedValueOnce([file]); // init listAll
    const svc = await freshSkillService();
    await svc.init();
    expect(svc.getSkillById('my-skill')?.isUserCreated).toBe(true);
    expect(await svc.getUserSkillContent('my-skill')).toBe(file.content);
  });
});

describe('SkillService.getSkillMap', () => {
  // ⚠️ v1.0.33 / plan 074 W2：`buildSkillCatalog()` 已删除（完整目录 48,205
  // 字符 = 每轮白送 ~12,000 token，且无生产调用方）⇒ 技能目录现在只走
  // `skillCatalogInjection`（恒定层 + 按需层）。
  // 同名能力的唯一真值落在 `getSkillMap()`（id → 描述）—— 这里是它的守卫。
  it('returns id → description for every skill', async () => {
    invokeMock.mockResolvedValueOnce([]); // init
    const svc = await freshSkillService();
    await svc.init();
    const map = svc.getSkillMap();
    expect(Object.keys(map).length).toBe(svc.getSkills().length);
    for (const s of svc.getSkills().slice(0, 3)) {
      expect(map[s.id]).toBe(s.description);
    }
  });

  it('the full-catalog builder is GONE from the service (no accidental 48K re-injection)', async () => {
    invokeMock.mockResolvedValueOnce([]); // init
    const svc = await freshSkillService();
    await svc.init();
    expect((svc as unknown as Record<string, unknown>).buildSkillCatalog).toBeUndefined();
  });
});
