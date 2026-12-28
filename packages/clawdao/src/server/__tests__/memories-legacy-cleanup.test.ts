/**
 * `memories_v2` 存量清理 —— Rust `database/migrations.rs` 的
 * `cleanup_memories_v2_legacy_rows()` 的**逐字对齐**守卫（plan 076 W6）。
 *
 * 覆盖：
 *   1. (a) 精确重复折叠 —— keeper 选对、`access_count` 求和、其余指向 keeper；
 *   2. (b) `''` → NULL 归一化；
 *   3. (c) devSeed retag —— 只动 `tool_write`，不覆盖其它 source；
 *   4. ⭐ 幂等 —— 跑两遍结果一致；
 *   5. ⭐ keeper 的**三级 tie-break 每一级**都有用例
 *      （access_count 并列 → updated_at 并列 → id 并列）；
 *   6. ⭐ 分组键的 `IFNULL(scope_owner,'')` 语义（NULL 与 '' 同组）；
 *   7. ⭐ 只处理「活着的行」（已被 superseded 的行不进分组）；
 *   8. ⭐ 接线 —— `openClawdaoDb` 打开时就跑清理（= 启动时执行）。
 */
import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { cleanupMemoriesV2LegacyRows } from '../memories-legacy-cleanup';
import { applySchema, openClawdaoDb, resolvePackageRoot } from '../schema';
import { DEV_SEED_CONTENTS, DEV_SEED_MEMORIES } from '../../shared/devSeedContents';

const PKG_ROOT = resolvePackageRoot();

/** 一条 memories_v2 行（只暴露测试关心的列）。 */
interface Row {
  id: string;
  subject: string | null;
  predicate: string | null;
  content: string;
  scope: string;
  scope_owner: string | null;
  source: string;
  access_count: number;
  updated_at: string;
  superseded_by: string | null;
}

interface InsertOpts {
  id: string;
  content?: string;
  subject?: string | null;
  predicate?: string | null;
  scope?: string;
  scopeOwner?: string | null;
  source?: string;
  accessCount?: number;
  updatedAt?: string;
  supersededBy?: string | null;
}

/** 造一个带完整 schema 的内存库。 */
function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  applySchema(db as unknown as Parameters<typeof applySchema>[0], PKG_ROOT);
  return db;
}

/** 插一条最小可用的 memories_v2 行。 */
function insertMemory(db: DatabaseSync, opts: InsertOpts): void {
  db.prepare(
    `INSERT INTO memories_v2
       (id, mem_type, priority, scope, scope_owner, content, subject, predicate,
        source, access_count, created_at, updated_at, superseded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    opts.id,
    'fact',
    'long_term',
    opts.scope ?? 'global',
    opts.scopeOwner ?? null,
    opts.content ?? 'content',
    opts.subject ?? 'project',
    opts.predicate ?? 'pred',
    opts.source ?? 'extraction',
    opts.accessCount ?? 0,
    '2024-01-01T00:00:00.000Z',
    opts.updatedAt ?? '2024-01-01T00:00:00.000Z',
    opts.supersededBy ?? null,
  );
}

/** 读出全部行（按 id 排序，便于逐字比对）。 */
function readAll(db: DatabaseSync): Row[] {
  return (
    db
      .prepare(
        `SELECT id, subject, predicate, content, scope, scope_owner, source,
                access_count, updated_at, superseded_by
         FROM memories_v2 ORDER BY id`,
      )
      .all() as unknown as Row[]
  );
}

describe('memories_v2 存量清理 —— (a) 精确重复折叠', () => {
  test('三行完全重复 ⇒ 选 access_count 最高的当 keeper，其余指向它，access_count 求和', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 1, updatedAt: '2024-03-01T00:00:00.000Z' });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 5, updatedAt: '2024-01-01T00:00:00.000Z' });
    insertMemory(db, { id: 'c', content: 'dup', accessCount: 3, updatedAt: '2024-02-01T00:00:00.000Z' });

    const res = cleanupMemoriesV2LegacyRows(db);

    const rows = readAll(db);
    const keeper = rows.find((r) => r.id === 'b')!;
    expect(keeper.superseded_by).toBeNull();
    // ⭐ 全组求和（1 + 5 + 3 = 9）写回 keeper。
    expect(keeper.access_count).toBe(9);
    expect(rows.find((r) => r.id === 'a')!.superseded_by).toBe('b');
    expect(rows.find((r) => r.id === 'c')!.superseded_by).toBe('b');
    expect(res.folded).toBe(2);
    expect(res.groups).toBe(1);
    db.close();
  });

  test('分组键不同 ⇒ 不折叠（content / subject / predicate / scope 任一不同）', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'x', subject: 'project' });
    insertMemory(db, { id: 'b', content: 'y', subject: 'project' });
    insertMemory(db, { id: 'c', content: 'x', subject: 'team' });
    insertMemory(db, { id: 'd', content: 'x', subject: 'project', predicate: 'other' });
    insertMemory(db, { id: 'e', content: 'x', subject: 'project', scope: 'agent' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.folded).toBe(0);
    for (const row of readAll(db)) {
      expect(row.superseded_by).toBeNull();
      expect(row.access_count).toBe(0);
    }
    db.close();
  });

  test('⭐ 分组键用 IFNULL(scope_owner,\'\') ⇒ scope_owner 为 NULL 与 \'\' 属于同一组', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', scopeOwner: null, accessCount: 4 });
    insertMemory(db, { id: 'b', content: 'dup', scopeOwner: '', accessCount: 2 });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.groups).toBe(1);
    expect(res.folded).toBe(1);
    const rows = readAll(db);
    expect(rows.find((r) => r.id === 'a')!.access_count).toBe(6);
    expect(rows.find((r) => r.id === 'b')!.superseded_by).toBe('a');
    db.close();
  });

  test('⭐ 只处理「活着的行」：已被 superseded 的行不进分组', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 9 });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 1, supersededBy: 'somewhere-else' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.folded).toBe(0);
    const rows = readAll(db);
    expect(rows.find((r) => r.id === 'a')!.access_count).toBe(9);
    expect(rows.find((r) => r.id === 'a')!.superseded_by).toBeNull();
    expect(rows.find((r) => r.id === 'b')!.superseded_by).toBe('somewhere-else');
    db.close();
  });
});

describe('memories_v2 存量清理 —— keeper 的三级 tie-break', () => {
  test('第 1 级：access_count 最高者胜（并列时交给下一级）', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 7, updatedAt: '2024-01-01T00:00:00.000Z' });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 2, updatedAt: '2024-09-09T00:00:00.000Z' });

    cleanupMemoriesV2LegacyRows(db);

    const rows = readAll(db);
    // access_count 高者胜，哪怕它的 updated_at 更旧。
    expect(rows.find((r) => r.id === 'a')!.superseded_by).toBeNull();
    expect(rows.find((r) => r.id === 'b')!.superseded_by).toBe('a');
    db.close();
  });

  test('第 2 级：access_count 并列 ⇒ updated_at 最新者胜', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 3, updatedAt: '2024-01-01T00:00:00.000Z' });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 3, updatedAt: '2024-06-01T00:00:00.000Z' });

    cleanupMemoriesV2LegacyRows(db);

    const rows = readAll(db);
    expect(rows.find((r) => r.id === 'b')!.superseded_by).toBeNull();
    expect(rows.find((r) => r.id === 'a')!.superseded_by).toBe('b');
    db.close();
  });

  test('第 3 级：access_count 与 updated_at 都并列 ⇒ id 最小者胜（确定性）', () => {
    const db = freshDb();
    insertMemory(db, { id: 'b-id', content: 'dup', accessCount: 3, updatedAt: '2024-06-01T00:00:00.000Z' });
    insertMemory(db, { id: 'a-id', content: 'dup', accessCount: 3, updatedAt: '2024-06-01T00:00:00.000Z' });
    insertMemory(db, { id: 'c-id', content: 'dup', accessCount: 3, updatedAt: '2024-06-01T00:00:00.000Z' });

    cleanupMemoriesV2LegacyRows(db);

    const rows = readAll(db);
    expect(rows.find((r) => r.id === 'a-id')!.superseded_by).toBeNull();
    expect(rows.find((r) => r.id === 'b-id')!.superseded_by).toBe('a-id');
    expect(rows.find((r) => r.id === 'c-id')!.superseded_by).toBe('a-id');
    db.close();
  });
});

describe('memories_v2 存量清理 —— (b) \'\' → NULL 归一化', () => {
  test('superseded_by = \'\' ⇒ NULL（没有重复组的行也要归一化）', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'lonely', supersededBy: '' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.normalized).toBe(1);
    expect(readAll(db)[0]!.superseded_by).toBeNull();
    db.close();
  });

  test('已是 NULL 的行不受影响', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'lonely' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.normalized).toBe(0);
    expect(readAll(db)[0]!.superseded_by).toBeNull();
    db.close();
  });
});

describe('memories_v2 存量清理 —— (c) devSeed retag', () => {
  test('source=\'tool_write\' 且 content 命中种子 ⇒ 改成 dev_seed', () => {
    const db = freshDb();
    const content = DEV_SEED_CONTENTS[0]!;
    insertMemory(db, { id: 'a', content, source: 'tool_write' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.retagged).toBe(1);
    expect(readAll(db)[0]!.source).toBe('dev_seed');
    db.close();
  });

  test('⭐ 其它 source 不受影响（extraction / user_manual / auto_sync）', () => {
    const db = freshDb();
    const content = DEV_SEED_CONTENTS[1]!;
    insertMemory(db, { id: 'a', content, source: 'extraction' });
    insertMemory(db, { id: 'b', content, source: 'user_manual' });
    insertMemory(db, { id: 'c', content, source: 'auto_sync' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.retagged).toBe(0);
    for (const row of readAll(db)) {
      expect(row.source).not.toBe('dev_seed');
    }
    db.close();
  });

  test('⭐ 全部 8 条种子内容都会被 retag', () => {
    const db = freshDb();
    for (let i = 0; i < DEV_SEED_CONTENTS.length; i++) {
      insertMemory(db, { id: `m-${i}`, content: DEV_SEED_CONTENTS[i]!, source: 'tool_write' });
    }

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.retagged).toBe(DEV_SEED_CONTENTS.length);
    for (const row of readAll(db)) {
      expect(row.source).toBe('dev_seed');
    }
    db.close();
  });

  test('非种子内容（source=tool_write）不被 retag', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: '这是一条真实的工具写入记忆', source: 'tool_write' });

    const res = cleanupMemoriesV2LegacyRows(db);

    expect(res.retagged).toBe(0);
    expect(readAll(db)[0]!.source).toBe('tool_write');
    db.close();
  });
});

describe('memories_v2 存量清理 —— 幂等', () => {
  test('⭐ 跑两遍 ⇒ 数据完全一致（第二遍是 no-op）', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 1 });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 5 });
    insertMemory(db, { id: 'c', content: 'dup', accessCount: 3, supersededBy: '' });
    insertMemory(db, { id: 'd', content: 'seed', source: 'tool_write' });
    insertMemory(db, { id: 'e', content: DEV_SEED_CONTENTS[0]!, source: 'tool_write' });
    insertMemory(db, { id: 'f', content: 'lonely', supersededBy: '' });

    const first = cleanupMemoriesV2LegacyRows(db);
    const snapshot1 = readAll(db);

    const second = cleanupMemoriesV2LegacyRows(db);
    const snapshot2 = readAll(db);

    expect(snapshot2).toEqual(snapshot1);
    // ⭐ 第二遍什么都不该再改。
    expect(second.folded).toBe(0);
    expect(second.normalized).toBe(0);
    expect(second.retagged).toBe(0);
    // 第一遍确实干了活（否则这个断言没意义）。
    expect(first.folded).toBeGreaterThan(0);
    expect(first.normalized).toBeGreaterThan(0);
    expect(first.retagged).toBeGreaterThan(0);
    db.close();
  });

  test('跑三遍仍然一致', () => {
    const db = freshDb();
    insertMemory(db, { id: 'a', content: 'dup', accessCount: 2 });
    insertMemory(db, { id: 'b', content: 'dup', accessCount: 4 });
    insertMemory(db, { id: 'c', content: 'seed', source: 'tool_write' });

    cleanupMemoriesV2LegacyRows(db);
    const snapshot1 = readAll(db);
    cleanupMemoriesV2LegacyRows(db);
    const snapshot2 = readAll(db);
    cleanupMemoriesV2LegacyRows(db);
    const snapshot3 = readAll(db);

    expect(snapshot2).toEqual(snapshot1);
    expect(snapshot3).toEqual(snapshot1);
    db.close();
  });
});

describe('memories_v2 存量清理 —— 接线（启动时执行）', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'clawdao-memcleanup-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('⭐ openClawdaoDb 打开时就跑清理（Rust 的 run_migrations 同构）', () => {
    const file = join(dir, 'clawdao.db');
    // 先造一个「有存量重复」的库（模拟老用户的数据）。
    const seed = new DatabaseSync(file);
    applySchema(seed as unknown as Parameters<typeof applySchema>[0], PKG_ROOT);
    insertMemory(seed, { id: 'keeper', content: 'dup', accessCount: 5 });
    insertMemory(seed, { id: 'dup', content: 'dup', accessCount: 2 });
    insertMemory(seed, { id: 'seeded', content: DEV_SEED_CONTENTS[0]!, source: 'tool_write' });
    seed.close();

    // 再用 openClawdaoDb 打开（= sidecar 启动时的路径）。
    const db = openClawdaoDb(PKG_ROOT, file);

    const rows = readAll(db as unknown as DatabaseSync);
    expect(rows.find((r) => r.id === 'keeper')!.access_count).toBe(7);
    expect(rows.find((r) => r.id === 'keeper')!.superseded_by).toBeNull();
    expect(rows.find((r) => r.id === 'dup')!.superseded_by).toBe('keeper');
    expect(rows.find((r) => r.id === 'seeded')!.source).toBe('dev_seed');
    (db as unknown as DatabaseSync).close();
  });
});

describe('dev 种子清单 —— 与 Rust 侧逐条一致', () => {
  test('⭐ 共享清单与 Rust 的 DEV_SEED_CONTENTS 逐条一致（Rust 退役后本条自动跳过）', () => {
    const rustFile = join(
      PKG_ROOT,
      '..',
      '..',
      'apps',
      'desktop',
      'src-tauri',
      'src',
      'database',
      'migrations.rs',
    );
    if (!existsSync(rustFile)) {
      // Rust DB 层已退役 ⇒ 没有可比对的镜像了 ⇒ 跳过（不算失败）。
      return;
    }
    const rust = readFileSync(rustFile, 'utf-8');
    const block = /const DEV_SEED_CONTENTS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rust);
    expect(block).not.toBeNull();
    const rustList = [...block![1]!.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);

    expect(rustList).toEqual(DEV_SEED_CONTENTS);
    expect(DEV_SEED_MEMORIES.length).toBe(DEV_SEED_CONTENTS.length);
    // 种子行恒为 dev_seed（taint 门靠它排除演示数据）。
    for (const m of DEV_SEED_MEMORIES) expect(m.source).toBe('dev_seed');
  });
});
