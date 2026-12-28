/**
 * plan 076 W3 —— **共享 schema** 的 sidecar 侧守卫。
 *
 * ⭐ 它守的是「**sidecar 建出来的库**」与「**Rust 建出来的库**」是否一样。
 *   Rust 那边由 `apps/desktop/src-tauri/src/database/schema_parity_test.rs`
 *   逐表逐列比对；本测试守 sidecar **自己**的三件事：
 *
 *   1. **列不缺** —— v2.4 的 11 个新列（`role_title` / `identity_mode` …）必须在。
 *      ⭐ 实测踩过：抽取器只认「内联数组」式循环 ⇒ `for col in &v24_cols`
 *        这种「变量引用式」整段没抽 ⇒ sidecar 的 employees **少 8 列**。
 *   2. **条件块按判据执行** —— 老库上 `needs_rebuild` 必须成立 ⇒ 重建表
 *      （`title` 变可空）；`needs_fts_rebuild` 成立 ⇒ 重建 FTS 索引；
 *      `needs_chunk_doc_columns` 成立 ⇒ `knowledge_chunks` 补 4 列（plan 166 W0-1）。
 *   3. **判据与 Rust 一致** —— 判据文件是**生成物**，内容来自 Rust 源码。
 *
 * 它**不需要 Rust 编译器** ⇒ CI 上永远能跑。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { DatabaseSync } from 'node:sqlite';

import { applySchema, loadMigrations, migrationsDir } from '../schema';
import { SCHEMA_CONDITIONS } from '../generated/schema-conditions';

/** 包根（`packages/clawdao/`）—— migrations/ 与 generated/ 都在它下面。 */
const PKG_ROOT = resolve(__dirname, '..', '..', '..');

/** v2.4 新增的 11 个列 —— 缺一个就说明抽取漏了那一段循环。 */
const V24_COLUMNS = [
  'role_title',
  'role_goal',
  'role_backstory',
  'icon',
  'color',
  'category',
  'skills',
  'tools',
  'mcp_servers',
  'identity_mode',
  'memory_mode',
];

function freshDb(): { db: any; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-schema-'));
  const db = new DatabaseSync(join(dir, 'clawdao.db'));
  return { db, dir };
}

function columnsOf(db: any, table: string): string[] {
  return (db.prepare(`PRAGMA table_info('${table}')`).all() as any[]).map((r) => r.name);
}

function isNotNull(db: any, table: string, column: string): boolean {
  const row = (db.prepare(`PRAGMA table_info('${table}')`).all() as any[]).find(
    (r) => r.name === column,
  );
  if (!row) throw new Error(`表 ${table} 里没有列 ${column}`);
  return Number(row.notnull) !== 0;
}

describe('共享 schema —— sidecar 侧', () => {
  let dir = '';
  let db: any;

  beforeEach(() => {
    const made = freshDb();
    dir = made.dir;
    db = made.db;
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      /* 已经关了 */
    }
    rmSync(dir, { recursive: true, force: true });
  });

  test('migrations/ 目录存在且不为空（抽取产物在位）', () => {
    expect(existsSync(migrationsDir(PKG_ROOT))).toBe(true);
    expect(loadMigrations(PKG_ROOT).length).toBeGreaterThan(100);
  });

  test('⭐ 新库建表后 employees 含 v2.4 的全部新列', () => {
    applySchema(db, PKG_ROOT);
    const cols = columnsOf(db, 'employees');
    for (const c of V24_COLUMNS) {
      expect(cols).toContain(c);
    }
    // 基线：v2.4 之前就有的列也不能少。
    for (const c of ['id', 'name', 'title', 'role', 'department', 'org_id', 'status']) {
      expect(cols).toContain(c);
    }
  });

  test('⭐ 判据文件是生成物，且含四个已知判据', () => {
    // ⭐ 这是一份**穷举**清单：新增判据必须在这里登记（连同它的形状），
    //   否则「判据名对不上 / 指向错的表」这类分叉没人回答。
    //   v1.0.38 / plan 166 W0-1 加了第三个 `needs_chunk_doc_columns`；
    //   v1.0.38 / plan 166 W2-3 加了第四个 `needs_kb_file_status_column`。
    expect(Object.keys(SCHEMA_CONDITIONS).sort()).toEqual([
      'needs_chunk_doc_columns',
      'needs_fts_rebuild',
      'needs_kb_file_status_column',
      'needs_rebuild',
    ]);
    const chunkDoc = SCHEMA_CONDITIONS['needs_chunk_doc_columns'];
    expect(chunkDoc.kind).toBe('tableSqlLacks');
    expect(chunkDoc.table).toBe('knowledge_chunks');
    // ⭐ marker 必须是**第一列**的名字：判据靠「建表 SQL 里有没有它」判断，
    //   换成别的列名 ⇒ 171 每次开库都重跑 ALTER ⇒ 直接抛错。
    expect(chunkDoc.marker).toBe('document_id');
    const kbStatus = SCHEMA_CONDITIONS['needs_kb_file_status_column'];
    expect(kbStatus.kind).toBe('tableSqlLacks');
    expect(kbStatus.table).toBe('kb_file_index');
    expect(kbStatus.marker).toBe('frontmatter_status');
    const rebuild = SCHEMA_CONDITIONS['needs_rebuild'];
    expect(rebuild.kind).toBe('columnsNotNull');
    expect(rebuild.table).toBe('employees');
    // ⭐ 判据列清单必须与 Rust 的 `nullable_cols` 逐项一致（29 列）——
    //   手抄时少几列 ⇒ 老库上两边行为分叉（实测踩过）。
    expect(rebuild.columns?.length).toBe(29);
    expect(rebuild.columns).toContain('title');
    expect(rebuild.columns).toContain('avatar_model_url');
    expect(rebuild.columns).toContain('extensions');

    const fts = SCHEMA_CONDITIONS['needs_fts_rebuild'];
    expect(fts.kind).toBe('tableSqlLacks');
    expect(fts.table).toBe('memories_v2_fts');
    expect(fts.marker).toBe('tokenize=');
  });

  test('⭐ 老库上 needs_rebuild 成立 ⇒ employees 被重建（title 变可空）', () => {
    // 造一个「老形状」的 employees：title 是 NOT NULL。
    db.exec(`
      CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        title TEXT NOT NULL,
        role TEXT NOT NULL,
        org_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'created',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    expect(isNotNull(db, 'employees', 'title')).toBe(true);

    applySchema(db, PKG_ROOT);

    // 重建后 title 应当**可空**（重建块把它改成了可空）。
    expect(isNotNull(db, 'employees', 'title')).toBe(false);
    // 重建后的表仍然要有 v2.4 的新列。
    for (const c of V24_COLUMNS) {
      expect(columnsOf(db, 'employees')).toContain(c);
    }
  });

  test('⭐ 老库上 needs_fts_rebuild 成立 ⇒ FTS 索引被重建成带 tokenize 的版本', () => {
    // 旧版 FTS 索引：建表 SQL **不含** tokenize=。
    db.exec('CREATE TABLE memories_v2_fts (content TEXT, subject TEXT, tags_json TEXT);');
    applySchema(db, PKG_ROOT);
    const row = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='memories_v2_fts'")
      .get() as any;
    expect(String(row.sql)).toContain('tokenize=');
  });

  test('新库上 FTS 索引**不**被重建（判据为假 ⇒ 条件块跳过）', () => {
    applySchema(db, PKG_ROOT);
    const row = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='memories_v2_fts'")
      .get() as any;
    expect(String(row.sql)).toContain('tokenize=');
    // 新库上判据为假 ⇒ 条件块被跳过 ⇒ 表是**基座 schema 建的那张**。
    expect(String(row.sql)).toContain("tokenize='unicode61 remove_diacritics 2'");
  });

  test('⭐ 老库上 needs_chunk_doc_columns 成立 ⇒ knowledge_chunks 补齐 4 列 + 2 索引', () => {
    // 旧形状 = 002_schema.sql 的原样（**没有** document_id / file_path / content_hash / embedding_model）。
    db.exec(`
      CREATE TABLE knowledge_chunks (
        id TEXT PRIMARY KEY,
        knowledge_base_id TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT,
        metadata_json TEXT DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    expect(columnsOf(db, 'knowledge_chunks')).not.toContain('document_id');

    applySchema(db, PKG_ROOT);

    const cols = columnsOf(db, 'knowledge_chunks');
    for (const c of ['document_id', 'file_path', 'content_hash', 'embedding_model']) {
      expect(cols).toContain(c);
    }
    const idx = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='knowledge_chunks'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(idx).toContain('idx_kb_chunks_doc');
    expect(idx).toContain('idx_kb_chunks_path');
  });

  test('⭐ 补过列之后再跑一遍迁移**不抛错**（判据转假 ⇒ 171 整份跳过）', () => {
    // ⭐ 这条是「为什么必须挂条件判据」的牙齿：`ALTER TABLE ADD COLUMN` 第二次必然报错，
    //   而迁移**每次开库都重跑**、且一个 .sql 是一次 db.exec（首条失败即中断该文件）。
    //   ⇒ 不挂判据的话，这条测试会以「duplicate column name」变红。
    db.exec(`
      CREATE TABLE knowledge_chunks (
        id TEXT PRIMARY KEY,
        knowledge_base_id TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT,
        metadata_json TEXT DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
    applySchema(db, PKG_ROOT);
    const first = columnsOf(db, 'knowledge_chunks');
    expect(() => applySchema(db, PKG_ROOT)).not.toThrow();
    expect(columnsOf(db, 'knowledge_chunks')).toEqual(first);
  });

  test('⭐ 列已在但索引缺失（171 被判据跳过）⇒ 173 无条件把索引补出来', () => {
    // ⭐ 这条守的是「索引不能住在带判据的 171 里」：
    //   判据转假后 171 整份被跳过 ⇒ 索引若在 171 里就**永远**建不出来且不报错
    //   （例如 171 曾执行到一半失败过一次：列已加、索引没建）。
    db.exec(`
      CREATE TABLE knowledge_chunks (
        id TEXT PRIMARY KEY,
        knowledge_base_id TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT,
        metadata_json TEXT DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        document_id TEXT,
        file_path TEXT,
        content_hash TEXT,
        embedding_model TEXT
      );
    `);
    applySchema(db, PKG_ROOT);

    const idx = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='knowledge_chunks'",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(idx).toContain('idx_kb_chunks_doc');
    expect(idx).toContain('idx_kb_chunks_path');
  });

  test('重复应用是幂等的（迁移会被反复跑）', () => {
    applySchema(db, PKG_ROOT);
    const first = columnsOf(db, 'employees');
    applySchema(db, PKG_ROOT);
    expect(columnsOf(db, 'employees')).toEqual(first);
  });
});
