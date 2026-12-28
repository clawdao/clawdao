/**
 * **FTS5 可用性**守卫（plan 076 R5）。
 *
 * R5 原文：「**FTS5 在 `node:sqlite` 的可用性未测** —— `memories_v2` 用
 * `unicode-segmentation` 分词 + FTS5；W3 依赖它」。
 *
 * ⭐ 为什么这不是「一次性测一下就完」：
 *   `memories_v2_fts` 是**虚拟表**（`USING fts5(...)`）⇒
 *   若运行时（Node / Bun）的 SQLite **没编 FTS5** ⇒
 *   **建表直接失败** ⇒ 整条 `memories_v2` 迁移链挂掉 ⇒
 *   而症状会出现在「记忆搜索不工作」这种**离根因很远**的地方。
 *   ⇒ Node / Bun 升级（或换发行版）都可能悄悄去掉 FTS5 ⇒ 必须有守卫。
 *
 * ⭐⭐ 本守卫**跑真实迁移链**（`applySchema`）而不是只测一句 `CREATE VIRTUAL TABLE`：
 *   ⇒ 迁移里 FTS5 的**具体 DDL**（`tokenize='unicode61 remove_diacritics 2'`、
 *   外内容表 `content=memories_v2`、触发器）也一并被验到。
 *
 * 实测（2026-10-22）：Node v24.21.0 与 Bun 1.4.3 的 `node:sqlite` **都**支持 FTS5 ✓
 */

import { describe, expect, test } from 'bun:test';
import { DatabaseSync } from 'node:sqlite';

import { applySchema, resolvePackageRoot } from '../schema';

describe('⭐⭐ R5：`node:sqlite` 必须支持 FTS5（memories_v2 依赖它）', () => {
  test('① ⭐ 真实迁移链能跑通（建表 + 触发器）⇒ FTS5 在当前运行时可用', () => {
    const db = new DatabaseSync(':memory:');
    // ⭐ 不 catch：迁移失败就让它**响亮地**失败（这正是我们要发现的）
    applySchema(db as never, resolvePackageRoot());
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='memories_v2_fts'")
      .all();
    expect(rows.length).toBe(1);
  });

  test('② ⭐ FTS5 虚拟表能真的**写入 + 检索**（不只是建表成功）', () => {
    const db = new DatabaseSync(':memory:');
    applySchema(db as never, resolvePackageRoot());

    // memories_v2 的必填列 ⇒ 先插一行母表
    const cols = db.prepare('PRAGMA table_info(memories_v2)').all() as Array<{ name: string; notnull: number; dflt_value: string | null }>;
    const names = cols.map((c) => c.name);
    const idCol = names.includes('id') ? 'id' : names[0]!;
    const required = cols
      .filter((c) => c.notnull === 1 && c.dflt_value === null)
      .map((c) => c.name)
      .filter((n) => n !== idCol);
    const placeholders = required.map(() => '?').join(', ');
    const values = required.map((n) => (n.includes('time') || n.includes('date') ? new Date().toISOString() : 'fts5-probe'));
    db.prepare(
      `INSERT INTO memories_v2(${idCol}${required.length ? ', ' + required.join(', ') : ''}) VALUES (?${placeholders ? ', ' + placeholders : ''})`,
    ).run('fts5-probe-id', ...values);

    // 触发器应把内容同步进 fts 表 ⇒ 检索得到
    const hits = db
      .prepare('SELECT rowid FROM memories_v2_fts WHERE memories_v2_fts MATCH ?')
      .all('fts5');
    expect(hits.length).toBeGreaterThan(0);
  });
});
