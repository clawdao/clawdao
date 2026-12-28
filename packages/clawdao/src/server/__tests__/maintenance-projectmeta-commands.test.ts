/**
 * plan 076 W3 —— **应用级维护**（core 族）与 **project_meta** 族的守卫。
 *
 * ⭐ 这两族动的是**用户的文件** ⇒ 守卫盯的是「会不会误删 / 误搬」：
 * 1. `detect_legacy_data`：**目标目录已存在 ⇒ 一律「不需要迁移」**。
 * 2. `perform_legacy_migration`：**逐个子目录**搬；目标已存在 ⇒ `skipped`；
 *    单个失败**不中断**其余。
 * 3. `clear_log_files`：**不递归**子目录（子目录计入 `skipped`）。
 * 4. `project_meta`：**原子写**（.tmp + rename）+ **合并写**（没带的字段保留旧值）
 *    + **schema 版本不认识 ⇒ 当作没有**（返回 null，不崩）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  clearLogFiles,
  detectLegacyData,
  performLegacyMigration,
} from '../commands/app-maintenance';
import {
  readProjectMeta,
  writeProjectMeta,
  projectMetaExists,
  type ProjectMeta,
} from '../commands/project-meta';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
const savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
const savedHome = process.env.CLAWDAO_HOME;

beforeEach(() => {
  process.env.CLAWDAO_APP_DATA_DIR = mkdtempSync(join(tmpdir(), 'clawdao-m-'));
  process.env.CLAWDAO_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'clawdao-mc-'));
  process.env.CLAWDAO_HOME = mkdtempSync(join(tmpdir(), 'clawdao-mh-'));
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  for (const k of ['CLAWDAO_APP_DATA_DIR', 'CLAWDAO_CONFIG_HOME', 'CLAWDAO_HOME'] as const) {
    rmSync(process.env[k]!, { recursive: true, force: true });
  }
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
  if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  if (savedHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedHome;
});

describe('老数据迁移', () => {
  test('detect：老目录不存在 ⇒ 不需要迁移', () => {
    const report = detectLegacyData();
    expect(report.needs_migration).toBe(false);
    expect(report.user_data_entries).toEqual([]);
  });

  test('⭐ detect：目标目录**已存在** ⇒ 一律「不需要迁移」', () => {
    const legacy = process.env.CLAWDAO_CONFIG_HOME!;
    mkdirSync(join(legacy, 'sessions'), { recursive: true });
    // 目标目录已存在
    mkdirSync(process.env.CLAWDAO_HOME!, { recursive: true });
    const report = detectLegacyData();
    expect(report.needs_migration).toBe(false);
    expect(report.user_data_entries).toEqual([]);
  });

  test('detect：老目录有用户数据子目录 ⇒ 需要迁移', () => {
    const legacy = process.env.CLAWDAO_CONFIG_HOME!;
    mkdirSync(join(legacy, 'sessions'), { recursive: true });
    mkdirSync(join(legacy, 'memories'), { recursive: true });
    writeFileSync(join(legacy, 'auth.json'), '{}');
    // 目标目录还不存在
    rmSync(process.env.CLAWDAO_HOME!, { recursive: true, force: true });

    const report = detectLegacyData();
    expect(report.needs_migration).toBe(true);
    expect(report.user_data_entries.sort()).toEqual(['memories', 'sessions']);
    expect(report.system_config_entries).toContain('auth.json');
  });

  test('⭐ perform：逐个子目录搬；已存在的记 skipped', () => {
    const legacy = process.env.CLAWDAO_CONFIG_HOME!;
    const target = process.env.CLAWDAO_HOME!;
    mkdirSync(join(legacy, 'sessions'), { recursive: true });
    mkdirSync(join(legacy, 'memories'), { recursive: true });
    mkdirSync(join(target, 'memories'), { recursive: true }); // 目标已存在 ⇒ skipped

    const result = performLegacyMigration();
    expect(result.moved).toEqual(['sessions']);
    expect(result.skipped).toEqual(['memories']);
    expect(result.failed).toEqual([]);
    expect(existsSync(join(target, 'sessions'))).toBe(true);
  });
});

describe('clear_log_files', () => {
  test('⭐ 删文件、不递归子目录（子目录计入 skipped）', () => {
    const logs = join(process.env.CLAWDAO_CONFIG_HOME!, 'logs');
    mkdirSync(join(logs, 'sub'), { recursive: true });
    writeFileSync(join(logs, 'a.log'), 'x');
    writeFileSync(join(logs, 'b.log'), 'x');

    const result = clearLogFiles();
    expect(result.cleared).toBe(2);
    expect(result.skipped).toBe(1); // 子目录
    expect(existsSync(join(logs, 'a.log'))).toBe(false);
    expect(existsSync(join(logs, 'sub'))).toBe(true); // 子目录没动
  });

  test('日志目录不存在 ⇒ 计数为 0', () => {
    expect(clearLogFiles()).toEqual({ cleared: 0, skipped: 0 });
  });
});

describe('project_meta', () => {
  const meta = (over: Partial<ProjectMeta> = {}): ProjectMeta => ({
    schemaVersion: 1,
    description: '一个项目',
    tags: ['a'],
    version: '1.0.0',
    kind: 'web',
    sourceManifests: [],
    generatedAt: '2026-01-01T00:00:00Z',
    generatorVersion: '1.0.33',
    ...over,
  });

  test('write → read → exists', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    expect(projectMetaExists({ projectRoot: root })).toBe(false);
    expect(readProjectMeta({ projectRoot: root })).toBeNull();

    writeProjectMeta({ projectRoot: root, meta: meta() });
    expect(projectMetaExists({ projectRoot: root })).toBe(true);
    const read = readProjectMeta({ projectRoot: root })!;
    expect(read.description).toBe('一个项目');
    expect(read.tags).toEqual(['a']);
    expect(read.kind).toBe('web');
    rmSync(root, { recursive: true, force: true });
  });

  test('⭐ 合并写：没带的字段保留旧值（ports/protocol/name）', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    writeProjectMeta({
      projectRoot: root,
      meta: meta({ name: '原名', ports: { web: 5180 }, protocol: { lifecycle: 'x' } }),
    });
    writeProjectMeta({ projectRoot: root, meta: meta({ description: '只改描述' }) });

    const read = readProjectMeta({ projectRoot: root })!;
    expect(read.description).toBe('只改描述');
    expect(read.name).toBe('原名'); // ⭐ 保留
    expect(read.ports).toEqual({ web: 5180 }); // ⭐ 保留
    expect(read.protocol).toEqual({ lifecycle: 'x' }); // ⭐ 保留
    rmSync(root, { recursive: true, force: true });
  });

  test('⭐ schema 版本不对 ⇒ 拒绝写', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    expect(() =>
      writeProjectMeta({ projectRoot: root, meta: meta({ schemaVersion: 99 }) }),
    ).toThrow(/schemaVersion must be 1/);
    rmSync(root, { recursive: true, force: true });
  });

  test('⭐ 读时版本不认识 ⇒ 当作没有（返回 null，不崩）', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    mkdirSync(join(root, '.clawdao'), { recursive: true });
    writeFileSync(
      join(root, '.clawdao', 'project.json'),
      JSON.stringify({ schemaVersion: 99, description: 'x' }),
    );
    expect(readProjectMeta({ projectRoot: root })).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });

  test('JSON 坏了 ⇒ 报错（不是静默 null）', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    mkdirSync(join(root, '.clawdao'), { recursive: true });
    writeFileSync(join(root, '.clawdao', 'project.json'), '{ 这不是 JSON');
    expect(() => readProjectMeta({ projectRoot: root })).toThrow(/not valid JSON/);
    rmSync(root, { recursive: true, force: true });
  });

  test('写是原子的（不留 .tmp）', () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-proj-'));
    writeProjectMeta({ projectRoot: root, meta: meta() });
    expect(existsSync(join(root, '.clawdao', 'project.json.tmp'))).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
