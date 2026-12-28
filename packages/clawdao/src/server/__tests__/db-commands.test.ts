/**
 * plan 076 W3 —— **DB-backed 命令族**的守卫（org / scene）。
 *
 * ⭐ 它守的是三件事：
 *
 * 1. **契约逐字对齐** —— 字段名 camelCase、参数形状 `{ input }` / `{ id }`、
 *    「找不到 ⇒ 报错」、`sceneGallery` 在接口上是 JSON 值而在库里是字符串。
 * 2. **数据完整性守卫照搬** —— `scene_delete` 的两个守卫
 *    （不能删最后一个场景 / 不能删被 stage 激活的场景）。
 * 3. **主数据库路径** —— 与 Rust 侧的 `app_data_dir()` **同一个文件**
 *    （`appDataDir.test.ts` 另有一条守卫盯 bundle id）。
 *
 * 测试用**临时目录**当 app data dir ⇒ 不碰用户真实数据 ✓
 * （`CLAWDAO_APP_DATA_DIR` 是 sidecar 专用的测试隔离开关）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { orgCreate, orgGet, orgList, orgUpdate, orgDelete } from '../commands/org';
import {
  sceneCreate,
  sceneGet,
  sceneList,
  sceneUpdate,
  sceneDelete,
} from '../commands/scene';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-dbcmd-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('org 族 —— 契约与 Rust 对齐', () => {
  test('create → get → list → update → delete 全链路', () => {
    const created = orgCreate({ input: { name: '研发中心', description: 'D&D' } });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.name).toBe('研发中心');
    expect(created.description).toBe('D&D');
    expect(created.logoUrl).toBeNull();
    expect(typeof created.createdAt).toBe('string');

    const got = orgGet({ id: created.id });
    expect(got.id).toBe(created.id);
    expect(got.name).toBe('研发中心');

    const list = orgList();
    expect(list.length).toBe(1);
    expect(list[0].id).toBe(created.id);

    const updated = orgUpdate({ input: { id: created.id, name: '研究院' } });
    expect(updated.name).toBe('研究院');
    // ⭐ 没给的字段**保留旧值**（Rust 的 `.or(existing.x)` 语义）。
    expect(updated.description).toBe('D&D');
    expect(updated.createdAt).toBe(created.createdAt);

    orgDelete({ id: created.id });
    expect(orgList().length).toBe(0);
  });

  test('get 不存在的 ⇒ 报错（与 Rust 一致：Organization not found）', () => {
    expect(() => orgGet({ id: 'nope' })).toThrow('Organization not found');
  });

  test('update 不存在的 ⇒ 报错', () => {
    expect(() => orgUpdate({ input: { id: 'nope', name: 'x' } })).toThrow(
      'Organization not found',
    );
  });

  test('⭐ 字段名是 camelCase（不是 snake_case）', () => {
    const created = orgCreate({ input: { name: 'X', logoUrl: 'https://x/y.png' } });
    expect(created).toHaveProperty('logoUrl');
    expect(created).not.toHaveProperty('logo_url');
    expect(created).not.toHaveProperty('created_at');
    expect(created).toHaveProperty('createdAt');
    expect(created).not.toHaveProperty('updated_at');
    expect(created).toHaveProperty('updatedAt');
  });
});

describe('scene 族 —— 契约与 Rust 对齐', () => {
  test('create → get → list → update → delete 全链路', () => {
    const created = sceneCreate({
      input: {
        name: '演播室',
        background: 'bg-1',
        lighting: 'warm',
        sceneGallery: [{ id: 'g1' }],
        activeSceneItemId: 'g1',
      },
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    // ⭐ sceneGallery 在**接口上**是 JSON 值（不是字符串）。
    expect(Array.isArray(created.sceneGallery)).toBe(true);
    expect((created.sceneGallery as any[])[0].id).toBe('g1');

    const got = sceneGet({ id: created.id });
    expect(got.id).toBe(created.id);
    expect(got.background).toBe('bg-1');

    expect(sceneList().length).toBe(1);

    const updated = sceneUpdate({ input: { id: created.id, lighting: 'cold' } });
    expect(updated.lighting).toBe('cold');
    // ⭐ 没给的字段保留旧值。
    expect(updated.background).toBe('bg-1');
    expect(updated.name).toBe('演播室');
    expect(updated.createdAt).toBe(created.createdAt);

    // ⭐ 删之前再建一个 —— 「不能删最后一个场景」是**有意**的守卫。
    const spare = sceneCreate({ input: { name: '备用' } });
    sceneDelete({ id: created.id });
    expect(sceneList().map((s) => s.id)).toEqual([spare.id]);
  });

  test('get 不存在的 ⇒ 报错（Scene not found）', () => {
    expect(() => sceneGet({ id: 'nope' })).toThrow('Scene not found');
  });

  test('⭐ 删除守卫 1：不能删最后一个场景', () => {
    const only = sceneCreate({ input: { name: '唯一' } });
    expect(() => sceneDelete({ id: only.id })).toThrow(
      'Cannot delete the only remaining scene',
    );
  });

  test('⭐ 删除守卫 2：不能删被 stage 激活的场景', () => {
    const a = sceneCreate({ input: { name: 'A' } });
    const b = sceneCreate({ input: { name: 'B' } });
    // 造一个引用 a 的 stage。
    const { getMainDb } = require('../db');
    getMainDb()
      .prepare(
        `INSERT INTO stages (id, stage_mode, active_scene_id, created_at, updated_at)
         VALUES ('stg-1', 'single', ?, '2024-01-01', '2024-01-01')`,
      )
      .run(a.id);

    expect(() => sceneDelete({ id: a.id })).toThrow(
      'Cannot delete a scene that is currently active in a stage',
    );
    // 不被引用的那个能删。
    sceneDelete({ id: b.id });
    expect(sceneList().length).toBe(1);
  });

  test('sceneGallery 为 null ⇒ 接口上也是 null', () => {
    const created = sceneCreate({ input: { name: 'no gallery' } });
    expect(created.sceneGallery).toBeNull();
  });
});

describe('⭐ 主数据库路径 —— 与 Rust 侧同一个文件', () => {
  test('DB 文件落在 CLAWDAO_APP_DATA_DIR 之下', () => {
    orgCreate({ input: { name: 'probe' } });
    const { getClawdaoMainDbPath } = require('../paths');
    expect(getClawdaoMainDbPath()).toBe(
      join(process.env.CLAWDAO_APP_DATA_DIR!, 'clawdao.db'),
    );
  });

  test('⭐ 表是共享 schema 建的（organizations / scenes 都在）', () => {
    const { getMainDb } = require('../db');
    const tables = (
      getMainDb()
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('organizations','scenes','employees')",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(tables.sort()).toEqual(['employees', 'organizations', 'scenes']);
  });
});
