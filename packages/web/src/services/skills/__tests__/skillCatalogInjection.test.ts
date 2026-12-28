/**
 * skillCatalogInjection.test.ts — v1.0.33 / plan 074 W2
 *
 * 覆盖：
 *   1. **恒定层**入口的基本行为
 *   2. ⭐ **单一入口漂移守卫**：技能目录有两个注入点（CEO 的
 *      `buildCeoSystemPrompt` 与 SessionPanel 的 `chatWithCharacter`），
 *      它们**必须**都走 `skillCatalogInjection`。
 *      历史上正是「两处各拼各的」导致改一处漏一半（coding-standards §10）。
 *      这条守卫把「必须共用同一入口」钉死在源码层。
 *   3. ⭐⭐ v1.0.33 / fix-41 —— **按需层不再由前端注入**：
 *      前端注入 ⇒ 「本轮相关技能详解」那一大坨混进**用户气泡**，
 *      且与 sidecar 那份构成**两份镜像实现** ⇒ 已收敛到 sidecar 唯一注入点。
 *      这条守卫把「前端不得再注入按需层」钉死在源码层。
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

// ── Tauri mock（同 skills.test.ts 的写法）───────────────────────────────
// `skillService.init()` 要读 localStore（plugin-store）+ 列用户技能
// （tauri invoke）⇒ 不 mock 就跑不起来。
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

import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// __dirname = <repo>/apps/desktop/src/services/skills/__tests__
// ⇒ 上 4 级到 <repo>/apps/desktop
const DESKTOP_ROOT = resolve(__dirname, '../../../..');

type Injection = typeof import('../skillCatalogInjection');
let injection: Injection;

beforeAll(async () => {
  invokeMock.mockResolvedValue([]); // userSkillService.listAll → 空
  const mod = await import('../skills');
  await mod.skillService.init();
  injection = await import('../skillCatalogInjection');
});

describe('skillCatalogInjection — 入口行为', () => {
  it('已启用技能池非空（SkillService 已初始化）', () => {
    const pool = injection.getEnabledSkillPool();
    expect(pool.length).toBeGreaterThan(100);
  });

  it('恒定层：非空、含 id 清单、且显著小于完整目录', () => {
    const out = injection.buildConstantSkillCatalog();
    expect(out).toContain('## 可用技能 (Skills)');
    expect(out).toContain('load_skill');
    expect(out.length).toBeLessThan(10000);
  });

  it('恒定层：逐轮稳定（两次调用完全相同）', () => {
    expect(injection.buildConstantSkillCatalog()).toBe(
      injection.buildConstantSkillCatalog(),
    );
  });

  it('⭐ 禁用清单：默认全启用 ⇒ 空数组（sidecar 无需排除任何技能）', () => {
    // ⚠️ v1.0.33 / fix-41 —— 前端只负责**下发禁用清单**；
    //   「怎么召回」是 sidecar 的唯一预筛器（FE 那份镜像已删）。
    expect(injection.getDisabledSkillIds()).toEqual([]);
  });
});

describe('⭐ 单一入口漂移守卫', () => {
  const CALL_SITES = [
    {
      file: resolve(DESKTOP_ROOT, 'src/stage/services/ceo-chat-service.ts'),
      label: 'CEO buildCeoSystemPrompt',
    },
    {
      file: resolve(DESKTOP_ROOT, 'src/components/SessionPanel/index.tsx'),
      label: 'SessionPanel chatWithCharacter',
    },
  ];

  it('两个注入点都从 skillCatalogInjection 取目录', () => {
    for (const { file, label } of CALL_SITES) {
      const src = readFileSync(file, 'utf-8');
      expect(src, `${label} 必须走 skillCatalogInjection`).toContain(
        'services/skills/skillCatalogInjection',
      );
    }
  });

  it('两个注入点都不再直接调旧的完整目录 API', () => {
    for (const { file, label } of CALL_SITES) {
      const src = readFileSync(file, 'utf-8');
      // `skillService.buildSkillCatalog()` = 完整目录（48K 字符）⇒ 不能再用
      expect(src, `${label} 不得直接调 skillService.buildSkillCatalog()`).not.toContain(
        'skillService.buildSkillCatalog(',
      );
      // 也不许绕过入口直接调渲染器
      expect(src, `${label} 不得直接调 buildSkillCatalogShort(`).not.toContain(
        'buildSkillCatalogShort(',
      );
    }
  });

  it('⭐ 浏览器操控开关关掉 ⇒ 恒定层不列 browser 技能', () => {
    // 开关关掉 ⇒ sidecar 会把 browser 类工具**剥离**
    // ⇒ 恒定层还列着 browser 技能就是在广告一批调不通的工具。
    const withBrowser = injection.buildConstantSkillCatalog(undefined, { allowBrowser: true });
    const withoutBrowser = injection.buildConstantSkillCatalog(undefined, { allowBrowser: false });
    expect(withBrowser).toContain('browser-navigate');
    expect(withoutBrowser).not.toContain('browser-navigate');
    expect(withoutBrowser.length).toBeLessThan(withBrowser.length);
  });

  it('⭐ 两个注入点都在建提示词前「确保技能服务已初始化」', () => {
    // 竞态：`skillService.init()` 只在 UI 挂载时调 ⇒ 若会话在 init 完成前
    // 被创建，它的 system prompt 里**一个技能都没有**；
    // 而 system prompt 在 SDK 里是**会话创建时钉死**的 ⇒ 事后补不回来。
    for (const { file, label } of CALL_SITES) {
      const src = readFileSync(file, 'utf-8');
      expect(src, `${label} 必须先 await ensureSkillPoolReady()`).toContain(
        'await ensureSkillPoolReady()',
      );
    }
  });
});

describe('⭐⭐ fix-41：按需层**只有 sidecar 一个注入点**', () => {
  const CALL_SITES = [
    {
      file: resolve(DESKTOP_ROOT, 'src/stage/services/ceo-chat-service.ts'),
      label: 'CEO buildCeoSystemPrompt',
    },
    {
      file: resolve(DESKTOP_ROOT, 'src/components/SessionPanel/index.tsx'),
      label: 'SessionPanel chatWithCharacter',
    },
  ];

  it('前端两个注入点都不再注入按需层', () => {
    for (const { file, label } of CALL_SITES) {
      const src = readFileSync(file, 'utf-8');
      // ⚠️ 这两个符号一旦重新出现 ⇒ 前端又开始往**用户消息正文**里塞
      //   「## 本轮相关技能详解」⇒ bug 原样复现（且与 sidecar 两份并存）。
      expect(src, `${label} 不得再调 buildSkillDetailForIntent(`).not.toContain(
        'buildSkillDetailForIntent(',
      );
      expect(src, `${label} 不得再调 buildSkillCatalogDetailed(`).not.toContain(
        'buildSkillCatalogDetailed(',
      );
    }
  });

  it('⭐ 预筛器**只有一份实现**（FE 的镜像文件已删除）', () => {
    const mirror = resolve(
      DESKTOP_ROOT,
      'src/services/skills/skillRelevance.ts',
    );
    expect(existsSync(mirror), 'FE 侧不得再保留按需层预筛器镜像').toBe(false);
  });
});
