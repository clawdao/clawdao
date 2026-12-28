/**
 * plan 166 W0-8 —— **空间根「唯一真值」守卫**（D13）。
 *
 * ## 它守什么
 *
 * 2026-12-05 取证：空间根的真值**只在渲染进程**（Tauri `settings.json` 的
 * `workspaceRoot`，写点 `RootFolderSelector.tsx` / `LegacyDataMigrationDialog.tsx`，
 * 读点 `file.slice.ts` / `services/memory/workspace.ts`），sidecar 只有默认
 * `getClawdaoHome()` ⇒ 用户自定义过空间根之后：
 *   ① W1-2 的索引下沉（cron 在 FE 不运行时也要跑）会指向**错的根**；
 *   ② W1-8 的「空间」系统提示词段会注入**错的路径**。
 *
 * ⇒ 真值下沉 sidecar（`space_settings` 单行表 + `space_get_root` / `space_set_root`），
 *   FE 的 `workspaceRoot` 降级为**一次性迁移来源**。
 *
 * ## ⭐ 为什么这条守卫必须有牙齿（本仓硬规矩）
 *
 * - 「单一机制」不是靠自觉：sidecar 侧**写** `space_settings` 的地方只允许
 *   `commands/space.ts` 一处；FE 侧**写** `workspaceRoot` 的只剩迁移代码。
 * - 判据取**执行那一行**（剥注释后匹配，见 `helpers/strip-comments.ts`）——
 *   注释里提一嘴不算数。
 * - 行为判据用**临时目录**实测（`CLAWDAO_APP_DATA_DIR` + `CLAWDAO_HOME`），
 *   **不写死任何历史路径**。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { defaultSpaceRoot, migrateSpaceRootToWorkspace, spaceGetRoot, spaceSetRoot } from '../commands/space';
import { stripComments } from './helpers/strip-comments';

/** 仓库根（`packages/clawdao/src/server/__tests__` → 上溯 5 层）。 */
const REPO_ROOT = resolve(import.meta.dir, '../../../../..');
const SERVER_DIR = join(REPO_ROOT, 'packages/clawdao/src/server');
const WEB_SRC = join(REPO_ROOT, 'packages/web/src');

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
const savedHome = process.env.CLAWDAO_HOME;
const savedRealHome = process.env.HOME;

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-space-root-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(tmpRoot, 'appdata');
  process.env.CLAWDAO_HOME = join(tmpRoot, 'ClawDao');
  // `expandHomeDir()` 读 `HOME` ⇒ 一起指到临时目录，绝不碰真实家目录。
  process.env.HOME = join(tmpRoot, 'home');
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  if (savedHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedHome;
  if (savedRealHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedRealHome;
});

/* ------------------------------------------------------------------ 行为 */

describe('space_* 命令行为', () => {
  test('⭐ 空表 ⇒ 回落 <clawdaoHome>/workspace（plan 184 D1），且 source 标明是默认值', () => {
    const r = spaceGetRoot();
    expect(r.source).toBe('default');
    // ⭐ plan 184：默认根**不再是** `getClawdaoHome()` 本身 —— 那里面混着
    //   sessions/ .trash/ .work/ outputs/ projects/ 等程序态目录。
    expect(r.rootPath).toBe(join(process.env.CLAWDAO_HOME!, 'workspace'));
    expect(r.rootPath).not.toBe(process.env.CLAWDAO_HOME!);
    expect(r.updatedAt).toBeNull();
  });

  test('⭐⭐ 迁移：库里存着「旧默认根」⇒ 一次性改成 <home>/workspace（幂等）', () => {
    const legacy = process.env.CLAWDAO_HOME!;
    spaceSetRoot({ rootPath: legacy });
    expect(spaceGetRoot().rootPath).toBe(legacy);

    const first = migrateSpaceRootToWorkspace();
    expect(first.changed).toBe(true);
    expect(first.reason).toBe('migrated');
    expect(first.from).toBe(legacy);
    expect(first.to).toBe(defaultSpaceRoot());
    expect(existsSync(defaultSpaceRoot())).toBe(true);
    expect(spaceGetRoot().rootPath).toBe(defaultSpaceRoot());

    // 第二次跑 ⇒ 不再改（幂等）
    const second = migrateSpaceRootToWorkspace();
    expect(second.changed).toBe(false);
    expect(second.reason).toBe('already-new-default');
    expect(spaceGetRoot().rootPath).toBe(defaultSpaceRoot());
  });

  test('⭐⭐ 迁移：用户自定义根**一律不动**（哪怕它就在 ~/ClawDao 下面）', () => {
    const custom = join(process.env.CLAWDAO_HOME!, '我的空间');
    spaceSetRoot({ rootPath: custom });
    const r = migrateSpaceRootToWorkspace();
    expect(r.changed).toBe(false);
    expect(r.reason).toBe('custom-root-kept');
    expect(spaceGetRoot().rootPath).toBe(custom);
  });

  test('⭐ 迁移：表空 ⇒ 不写库（保持 source=default），但默认目录会被创建', () => {
    expect(spaceGetRoot().source).toBe('default');
    const r = migrateSpaceRootToWorkspace();
    expect(r.changed).toBe(false);
    expect(r.reason).toBe('no-row');
    expect(existsSync(defaultSpaceRoot())).toBe(true);
    // 没配置过 ⇒ 不能凭空造一行「已配置」
    expect(spaceGetRoot().source).toBe('default');
  });

  test('⭐ set → get 往返：落库后 source=db，且目录被创建（cron/索引不能对着不存在的根跑）', () => {
    const target = join(tmpRoot, '我的空间');
    const set = spaceSetRoot({ rootPath: target });
    expect(set.source).toBe('db');
    expect(set.rootPath).toBe(target);
    expect(existsSync(target)).toBe(true);

    const got = spaceGetRoot();
    expect(got.source).toBe('db');
    expect(got.rootPath).toBe(target);
    expect(typeof got.updatedAt).toBe('string');
  });

  test('⭐ `~` 展开成绝对路径（否则相对路径会被当成 cwd 下的目录）', () => {
    const r = spaceSetRoot({ rootPath: '~/space-from-tilde' });
    expect(r.rootPath).toBe(join(tmpRoot, 'home', 'space-from-tilde'));
    expect(existsSync(r.rootPath)).toBe(true);
  });

  test('⭐ 非法入参一律拒绝（不静默接受相对路径 / 空串 / 非字符串）', () => {
    expect(() => spaceSetRoot({})).toThrow();
    expect(() => spaceSetRoot({ rootPath: '' })).toThrow();
    expect(() => spaceSetRoot({ rootPath: '   ' })).toThrow();
    expect(() => spaceSetRoot({ rootPath: 'relative/path' })).toThrow();
    expect(() => spaceSetRoot({ rootPath: 123 })).toThrow();
    // 拒绝之后真值不能被污染
    expect(spaceGetRoot().source).toBe('default');
  });

  test('⭐ 覆盖写：第二次 set 覆盖第一次（单行表，不是追加）', () => {
    spaceSetRoot({ rootPath: join(tmpRoot, 'a') });
    spaceSetRoot({ rootPath: join(tmpRoot, 'b') });
    expect(spaceGetRoot().rootPath).toBe(join(tmpRoot, 'b'));
  });

  test('⭐ 迁移幂等：同一个库**连开两次**不抛错（迁移每次开库都重跑，没有版本表）', () => {
    // 第一次开库（beforeEach 已经 reset 过）⇒ 建出 170/171/172 的全部对象
    spaceSetRoot({ rootPath: join(tmpRoot, 'idem') });
    // 第二次开库：ALTER TABLE ADD COLUMN 若无条件判据会在这里炸
    _resetMainDbForTests();
    expect(() => spaceGetRoot()).not.toThrow();
    expect(spaceGetRoot().rootPath).toBe(join(tmpRoot, 'idem'));

    // 171 的条件判据必须真的生效：列已存在
    const db = getMainDb();
    const cols = db
      .prepare("SELECT name FROM pragma_table_info('knowledge_chunks')")
      .all() as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    for (const col of ['document_id', 'file_path', 'content_hash', 'embedding_model']) {
      expect(names).toContain(col);
    }
  });
});

/* ------------------------------------------------------------ 单一机制 */

function readStripped(abs: string): string {
  return stripComments(readFileSync(abs, 'utf8'));
}

function listFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === '__snapshots__') continue;
      out.push(...listFiles(abs, exts));
    } else if (exts.some((e) => entry.endsWith(e))) {
      out.push(abs);
    }
  }
  return out;
}

describe('⭐ 空间根单一真值（静态扫描，判据取执行那一行）', () => {
  test('sidecar：写 space_settings 的只有 commands/space.ts 一处', () => {
    const writers: string[] = [];
    for (const abs of listFiles(SERVER_DIR, ['.ts'])) {
      if (abs.includes('/__tests__/')) continue;
      const code = readStripped(abs);
      if (/(?:INSERT\s+INTO|UPDATE|REPLACE\s+INTO)\s+space_settings/i.test(code)) {
        writers.push(abs.slice(REPO_ROOT.length + 1));
      }
    }
    expect(writers).toEqual(['packages/clawdao/src/server/commands/space.ts']);
  });

  test('sidecar：registry 登记了 space_get_root / space_set_root', () => {
    const code = readStripped(join(SERVER_DIR, 'commands/registry.ts'));
    expect(code).toContain('space_get_root: spaceCommands.spaceGetRoot');
    expect(code).toContain('space_set_root: spaceCommands.spaceSetRoot');
  });

  test('⭐ FE：不再写 workspaceRoot（连迁移也走 sidecar），且不再有 localStorage 兜底写', () => {
    const writers: string[] = [];
    const localStorageWriters: string[] = [];
    for (const abs of listFiles(WEB_SRC, ['.ts', '.tsx'])) {
      if (abs.includes('/__tests__/')) continue;
      const code = readStripped(abs);
      if (/store\.set\(\s*['"]workspaceRoot['"]/.test(code)) {
        writers.push(abs.slice(REPO_ROOT.length + 1));
      }
      if (/localStorage\.setItem\(\s*['"]clawdao\.workspaceRoot['"]/.test(code)) {
        localStorageWriters.push(abs.slice(REPO_ROOT.length + 1));
      }
    }
    // ⭐ 写点必须为**零**：旧数据迁移（LegacyDataMigrationDialog）也改走
    //   `setSpaceRoot()` —— 否则用户已配置过空间根时（sidecar 有行），
    //   那个 retarget 会被 `restoreWorkspace` 忽略（它只认 sidecar）。
    expect(writers).toEqual([]);
    expect(localStorageWriters).toEqual([]);
  });

  test('⭐ FE：读 workspaceRoot 的只有 bootSpaceRoot（迁移 + 旧回落），别的文件一律不许', () => {
    const readers: string[] = [];
    for (const abs of listFiles(WEB_SRC, ['.ts', '.tsx'])) {
      if (abs.includes('/__tests__/')) continue;
      const code = readStripped(abs);
      if (/store\.get\(\s*['"]workspaceRoot['"]/.test(code)) {
        readers.push(abs.slice(REPO_ROOT.length + 1));
      }
    }
    // ⭐ 读点**只有一个文件**：`services/space/bootSpaceRoot.ts`
    //   （sidecar 没配置过时的一次性迁移 + sidecar 不可用时的旧回落）。
    //   `file.slice.ts` 已不再碰这个键 —— 空间根怎么定是「空间」的规则，
    //   不该散在 redux slice 里（且那个文件有 800 行硬门禁）。
    expect(readers).toEqual(['packages/web/src/services/space/bootSpaceRoot.ts']);
  });

  test('⭐ FE：空间根的读写出口收敛到 services/space/spaceRoot.ts', () => {
    const code = readStripped(join(WEB_SRC, 'services/space/spaceRoot.ts'));
    expect(code).toContain("'space_get_root'");
    expect(code).toContain("'space_set_root'");

    // 其它文件不许再直接 invoke 这两条命令（避免第二个出口）。
    // ⚠️ 例外：`services/gatewayCommands.ts` 是**生成物**（`scripts/gen-gateway-commands.mjs`
    //   从 registry 派生）—— 它只**声明路由**，不发起调用，漂移由
    //   `services/__tests__/gatewayCommands.test.ts` 单独盯。
    const others: string[] = [];
    for (const abs of listFiles(WEB_SRC, ['.ts', '.tsx'])) {
      if (abs.includes('/__tests__/')) continue;
      if (abs.endsWith('services/space/spaceRoot.ts')) continue;
      if (abs.endsWith('services/gatewayCommands.ts')) continue;
      const code2 = readStripped(abs);
      if (/['"]space_(?:get|set)_root['"]/.test(code2)) {
        others.push(abs.slice(REPO_ROOT.length + 1));
      }
    }
    expect(others).toEqual([]);
  });

  /* ------------------------------------------------ plan 184：落点与归档锚点 */

  test('⭐⭐ plan 184：归档锚点**不许**再走空间根（pi-runtime / projectRunner）', () => {
    for (const rel of ['pi-runtime.ts', 'projectRunner.ts']) {
      const code = readStripped(join(SERVER_DIR, rel));
      // 变异目标：把 `archiveRoot: getClawdaoArchiveRoot()` 改回 `spaceRoot: resolveSpaceRoot()`
      //   ⇒ 本条必须红（否则产物副本会重新堆进「只放知识」的空间）。
      expect(code).toContain('archiveRoot: getClawdaoArchiveRoot()');
      expect(code).not.toContain('spaceRoot:');
      expect(code).not.toMatch(/import\s*\{[^}]*resolveSpaceRoot[^}]*\}\s*from/);
    }
  });

  test('⭐⭐ plan 184：默认根子目录名只有 shared 一处真值（不许各写一遍字面量）', () => {
    const shared = readStripped(
      join(REPO_ROOT, 'packages/clawdao/src/shared/space-root-default.ts'),
    );
    expect(shared).toContain("export const SPACE_ROOT_DIRNAME = 'workspace'");
    expect(shared).toContain("export const SPACE_ARCHIVE_DIRNAME = '.archive'");

    // sidecar 与 FE 都必须引这一份，不许自己拼 `'workspace'`。
    expect(readStripped(join(SERVER_DIR, 'commands/space.ts'))).toContain(
      "from '../../shared/space-root-default'",
    );
    expect(readStripped(join(SERVER_DIR, 'paths.ts'))).toContain(
      "from '../shared/space-root-default'",
    );
    expect(readStripped(join(WEB_SRC, 'services/space/bootSpaceRoot.ts'))).toContain(
      "from '@clawdao/clawdao/shared/space-root-default'",
    );
  });
});
