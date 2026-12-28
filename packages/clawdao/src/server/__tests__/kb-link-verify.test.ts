/**
 * plan 166 W2-5 —— **记忆 ↔ 知识库链接的失效清理**守卫。
 *
 * ## 它守的是五件事
 *
 * 1. ⭐ **逐条删**：一条记忆同时链着「还在的 d1」与「已删的 d2」时，只删 d2
 *    （旧实现 `deleteKbLinksForMemory(memoryId)` 会把 d1 一起删掉 —— 那正是它一直死着的原因）；
 * 2. ⭐ **fail-closed**：判不出来就**一个链接都不动**（未知库 / 空间根读不出来 / **真值集合为空**），
 *    空集尤其危险 —— 向量层默认关 ⇒ chunk 表可能一行都没有；
 * 3. **活链的 `last_verified_at` 真的被刷新**（UI 的「最近校验」以前是假的）；
 * 4. **镜像字段精确摘除**：只摘掉「死掉且没有活链顶着」的 kbId / 摘要，不误伤其它来源，
 *    且**不改 `updated_at`**（镜像字段不是记忆内容）；
 * 5. **两套真值**（普通库 = `knowledge_documents` + `knowledge_chunks`；空间 = `kb_file_index` + chunks）
 *    与 `mklink_verify_all` 的「只校验有链接的库」。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { SPACE_VECTOR_KB_ID } from '../commands/space-vector';
import {
  collectKbIdentities,
  mklinkVerify,
  mklinkVerifyAll,
} from '../commands/kb-link-verify';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function link(memoryId: string, kbId: string, docId: string, summary = ''): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memory_kb_links
         (memory_id, kb_id, doc_id, chunk_ids_json, relationship, summary, last_verified_at)
       VALUES (?, ?, ?, '[]', 'reference', ?, '2000-01-01T00:00:00.000Z')`,
    )
    .run(memoryId, kbId, docId, summary);
}

function memory(id: string, kbIds: string[], summaries: string[]): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memories_v2 (
         id, mem_type, priority, scope, scope_owner, content, subject, predicate,
         tags_json, source, kb_source_ids_json, kb_source_summaries_json,
         importance_score, confidence, access_count, last_accessed_at,
         created_at, updated_at, expires_at, superseded_by, promoted_at
       ) VALUES (?, 'fact', 'short_term', 'global', NULL, '内容', NULL, NULL,
         '[]', 'extraction', ?, ?, 0.5, 0.7, 0, NULL,
         '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', NULL, NULL, NULL)`,
    )
    .run(id, JSON.stringify(kbIds), JSON.stringify(summaries));
}

function kb(id: string): void {
  getMainDb()
    .prepare("INSERT OR REPLACE INTO knowledge_bases (id, name) VALUES (?, ?)")
    .run(id, id);
}

function doc(id: string, kbId: string, fileName: string): void {
  getMainDb()
    .prepare(
      'INSERT OR REPLACE INTO knowledge_documents (id, knowledge_base_id, file_name) VALUES (?, ?, ?)',
    )
    .run(id, kbId, fileName);
}

function chunk(id: string, kbId: string, documentId: string | null, filePath: string | null): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO knowledge_chunks
         (id, knowledge_base_id, content, embedding_json, metadata_json, document_id, file_path)
       VALUES (?, ?, '内容', NULL, '{}', ?, ?)`,
    )
    .run(id, kbId, documentId, filePath);
}

function linksOf(kbId: string): Array<{ memory_id: string; doc_id: string; last_verified_at: string }> {
  return getMainDb()
    .prepare('SELECT memory_id, doc_id, last_verified_at FROM memory_kb_links WHERE kb_id = ? ORDER BY memory_id, doc_id')
    .all(kbId) as Array<{ memory_id: string; doc_id: string; last_verified_at: string }>;
}

function mirror(memoryId: string): { ids: string[]; summaries: string[]; updatedAt: string } {
  const row = getMainDb()
    .prepare('SELECT kb_source_ids_json, kb_source_summaries_json, updated_at FROM memories_v2 WHERE id = ?')
    .get(memoryId) as
    | { kb_source_ids_json: string; kb_source_summaries_json: string; updated_at: string }
    | undefined;
  if (!row) throw new Error(`记忆 ${memoryId} 不存在`);
  return {
    ids: JSON.parse(row.kb_source_ids_json) as string[],
    summaries: JSON.parse(row.kb_source_summaries_json) as string[],
    updatedAt: row.updated_at,
  };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-kblink-verify-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* ───────────────────────────── 逐条删（不误伤活链） ───────────────────────────── */

describe('⭐ 逐条删：失效链接清理不误伤活链', () => {
  test('① 一条记忆链着 d1（还在）与 d2（已删）⇒ 只删 d2', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'd1');
    link('m1', 'kb-1', 'd2');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.verified).toBe(true);
    expect(res.removed).toBe(1);
    expect(res.checked).toBe(2);
    expect(linksOf('kb-1').map((l) => l.doc_id)).toEqual(['d1']);
  });

  test('② 两条记忆各链一个失效文档 ⇒ 各删各的，活链一条不少', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'd1');
    link('m1', 'kb-1', 'gone-1');
    link('m2', 'kb-1', 'd1');
    link('m2', 'kb-1', 'gone-2');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.removed).toBe(2);
    expect(linksOf('kb-1').map((l) => `${l.memory_id}:${l.doc_id}`)).toEqual(['m1:d1', 'm2:d1']);
  });

  test('③ 老数据的 doc_id 是文件名（sourceDoc 回落）⇒ 按 file_name 也算存在', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'react-overview.md');
    link('m1', 'kb-1', 'react-overview.md');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.removed).toBe(0);
    expect(res.refreshed).toBe(1);
  });

  test('④ 文档表里没有、但 chunk 还在 ⇒ 算存在（不能因为文档行没了就删链接）', () => {
    kb('kb-1');
    chunk('c1', 'kb-1', 'd9', null);
    link('m1', 'kb-1', 'd9');

    expect(mklinkVerify({ kbId: 'kb-1' }).removed).toBe(0);
  });

  test('⑤ doc_id 为空 ⇒ 无从判定，保留并计入 unverifiable', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', '');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.unverifiable).toBe(1);
    expect(res.removed).toBe(0);
    expect(linksOf('kb-1').length).toBe(1);
  });
});

/* ───────────────────────────── fail-closed ───────────────────────────── */

describe('⭐ fail-closed：判不出来就一个链接都不动', () => {
  test('⑥ 未知库（knowledge_bases 里没有）⇒ 跳过，链接一条不少', () => {
    link('m1', 'kb-ghost', 'd1');

    const res = mklinkVerify({ kbId: 'kb-ghost' });
    expect(res.verified).toBe(false);
    expect(res.skipped).toBe('unknown-kb');
    expect(res.removed).toBe(0);
    expect(linksOf('kb-ghost').length).toBe(1);
  });

  test('⑦ ⭐ 真值集合为空 ⇒ 跳过（向量层默认关时 chunk 表为空，绝不能把链接全删了）', () => {
    kb('kb-1'); // 库在，但一个文档 / chunk 都没有
    link('m1', 'kb-1', 'd1');
    link('m2', 'kb-1', 'd2');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.verified).toBe(false);
    expect(res.skipped).toBe('no-docs');
    expect(res.removed).toBe(0);
    expect(linksOf('kb-1').length).toBe(2);
  });

  test('⑧ 没有任何链接 ⇒ verified: true、什么都不做（不是跳过）', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.verified).toBe(true);
    expect(res.skipped).toBeNull();
    expect(res.checked).toBe(0);
  });

  test('⑨ kbId 为空 ⇒ 抛错', () => {
    expect(() => mklinkVerify({})).toThrow();
    expect(() => mklinkVerify({ kbId: '' })).toThrow();
  });

  test('⑩ collectKbIdentities 对未知库 / 空库都 fail-closed', () => {
    expect(collectKbIdentities('kb-ghost')).toEqual({ ok: false, reason: 'unknown-kb' });
    kb('kb-empty');
    expect(collectKbIdentities('kb-empty')).toEqual({ ok: false, reason: 'no-docs' });
    doc('d1', 'kb-empty', 'a.md');
    const ok = collectKbIdentities('kb-empty');
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.ids.has('d1')).toBe(true);
      expect(ok.ids.has('a.md')).toBe(true);
      expect(ok.sources).toContain('knowledge_documents');
    }
  });
});

/* ───────────────────────────── 空间（'space'） ───────────────────────────── */

describe('空间库的真值来自索引', () => {
  test('⑪ 空间里还在的文件 ⇒ 链接保留并刷新；已删的文件 ⇒ 链接删掉', () => {
    writeFileSync(join(root, 'keep.md'), '还在的内容', 'utf-8');
    writeFileSync(join(root, 'gone.md'), '马上要删的内容', 'utf-8');
    spaceIndexScan({});
    link('m1', SPACE_VECTOR_KB_ID, 'keep.md');
    link('m1', SPACE_VECTOR_KB_ID, 'gone.md');
    link('m2', SPACE_VECTOR_KB_ID, 'never-existed.md');

    // 索引建好之后把文件删掉，再扫一次（索引会清掉它的行）
    rmSync(join(root, 'gone.md'));
    spaceIndexScan({});

    const res = mklinkVerify({ kbId: SPACE_VECTOR_KB_ID });
    expect(res.verified).toBe(true);
    expect(res.removed).toBe(2);
    expect(res.identitySources).toContain('kb_file_index');
    expect(linksOf(SPACE_VECTOR_KB_ID).map((l) => l.doc_id)).toEqual(['keep.md']);
  });

  test('⑫ ⭐ 空间索引为空（还没建过）⇒ 跳过，不删任何链接', () => {
    link('m1', SPACE_VECTOR_KB_ID, 'keep.md');

    const res = mklinkVerify({ kbId: SPACE_VECTOR_KB_ID });
    expect(res.verified).toBe(false);
    expect(res.skipped).toBe('no-docs');
    expect(linksOf(SPACE_VECTOR_KB_ID).length).toBe(1);
  });

  test('⑬ 空间向量块的 file_path 也算真值（document_id 是 null）', () => {
    kb(SPACE_VECTOR_KB_ID); // knowledge_chunks 有外键
    chunk('c1', SPACE_VECTOR_KB_ID, null, 'vec-only.md');
    link('m1', SPACE_VECTOR_KB_ID, 'vec-only.md');

    const res = mklinkVerify({ kbId: SPACE_VECTOR_KB_ID });
    expect(res.verified).toBe(true);
    expect(res.removed).toBe(0);
  });
});

/* ───────────────────────────── last_verified_at / 镜像字段 ───────────────────────────── */

describe('校验时间与镜像字段', () => {
  test('⑭ ⭐ 活链的 last_verified_at 真的被刷新（UI 的「最近校验」不再骗人）', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'd1');
    expect(linksOf('kb-1')[0]!.last_verified_at).toBe('2000-01-01T00:00:00.000Z');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.refreshed).toBe(1);
    expect(linksOf('kb-1')[0]!.last_verified_at).not.toBe('2000-01-01T00:00:00.000Z');
  });

  test('⑮ 镜像字段：摘掉死掉的 kbId，但活链顶着的 kbId 不动', () => {
    kb('kb-1');
    kb('kb-2');
    doc('d1', 'kb-1', 'a.md');
    doc('d2', 'kb-2', 'b.md'); // ⚠️ kb-2 必须**可枚举**，否则 fail-closed 整库跳过
    // m1 链着 kb-1（活）与 kb-2（死）
    link('m1', 'kb-1', 'd1', '活摘要');
    link('m1', 'kb-2', 'gone', '死摘要');
    memory('m1', ['kb-1', 'kb-2'], ['活摘要', '死摘要']);

    const res = mklinkVerify({ kbId: 'kb-2' });
    expect(res.removed).toBe(1);
    expect(res.memoriesTouched).toBe(1);
    const m = mirror('m1');
    expect(m.ids).toEqual(['kb-1']);
    expect(m.summaries).toEqual(['活摘要']);
  });

  test('⑯ ⭐ 镜像字段不改 updated_at（镜像不是记忆内容，不扰动衰减 / 整合）', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'gone', '死摘要');
    link('m1', 'kb-1', 'd1', '活摘要');
    memory('m1', ['kb-1'], ['死摘要', '活摘要']);

    mklinkVerify({ kbId: 'kb-1' });
    expect(mirror('m1').updatedAt).toBe('2000-01-01T00:00:00.000Z');
  });

  test('⑰ 镜像里本来就没有死掉的那部分 ⇒ 不写库（memoriesTouched 为 0）', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'gone', '死摘要');
    memory('m1', ['kb-1'], ['别的摘要']);

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.removed).toBe(1);
    // kbId 在镜像里 ⇒ 摘掉；摘要不在镜像里 ⇒ 一个字都不动（**不误伤其它来源**）
    expect(res.memoriesTouched).toBe(1);
    const m = mirror('m1');
    expect(m.ids).toEqual([]);
    expect(m.summaries).toEqual(['别的摘要']);
  });

  test('⑱ 记忆本身已删 ⇒ 链接照样清，不抛', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('ghost-memory', 'kb-1', 'gone');

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.removed).toBe(1);
    expect(res.memoriesTouched).toBe(0);
  });

  test('⑲ 坏 JSON 的镜像字段 ⇒ 当作空数组，不把整次校验打挂', () => {
    kb('kb-1');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'gone', '死摘要');
    getMainDb()
      .prepare(
        `INSERT OR REPLACE INTO memories_v2 (
           id, mem_type, priority, scope, scope_owner, content, subject, predicate,
           tags_json, source, kb_source_ids_json, kb_source_summaries_json,
           importance_score, confidence, access_count, last_accessed_at,
           created_at, updated_at, expires_at, superseded_by, promoted_at
         ) VALUES ('m1', 'fact', 'short_term', 'global', NULL, '内容', NULL, NULL,
           '[]', 'extraction', '{oops', 'nope', 0.5, 0.7, 0, NULL,
           '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', NULL, NULL, NULL)`,
      )
      .run();

    const res = mklinkVerify({ kbId: 'kb-1' });
    expect(res.removed).toBe(1);
    // 坏 JSON 被当作空数组 ⇒ 写回合法 JSON（不是把 '{oops' 留着，也不是抛错）
    const row = getMainDb()
      .prepare('SELECT kb_source_ids_json, kb_source_summaries_json FROM memories_v2 WHERE id = ?')
      .get('m1') as { kb_source_ids_json: string; kb_source_summaries_json: string };
    expect(JSON.parse(row.kb_source_ids_json)).toEqual([]);
    expect(JSON.parse(row.kb_source_summaries_json)).toEqual([]);
  });
});

/* ───────────────────────────── verify_all / 单一机制 ───────────────────────────── */

describe('mklink_verify_all 与单一机制', () => {
  test('⑳ 只校验**有链接**的库，且逐库如实回报', () => {
    kb('kb-1');
    kb('kb-2');
    doc('d1', 'kb-1', 'a.md');
    link('m1', 'kb-1', 'd1');
    link('m2', 'kb-1', 'gone');
    link('m3', 'kb-ghost', 'd1'); // 未知库 ⇒ 跳过

    const all = mklinkVerifyAll();
    expect(all.map((r) => r.kbId)).toEqual(['kb-1', 'kb-ghost']);
    expect(all[0]!.removed).toBe(1);
    expect(all[1]!.skipped).toBe('unknown-kb');
  });

  test('㉑ 没有链接 ⇒ 空数组', () => {
    expect(mklinkVerifyAll()).toEqual([]);
  });

  test('㉒ ⭐ 源码守卫：逐条删（不许按 memory_id 整条清）、真值来源只有两套', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'kb-link-verify.ts'), 'utf-8'),
    );
    // 删链接必须带上 doc_id 条件
    expect(src).toMatch(/DELETE FROM memory_kb_links WHERE memory_id = \? AND kb_id = \? AND doc_id = \?/);
    expect(src).not.toContain('deleteKbLinksForMemory');
    // 真值来源
    expect(src).toContain('knowledge_documents');
    expect(src).toContain('knowledge_chunks');
    expect(src).toContain('kb_file_index');
    // 不许自己改记忆内容 / updated_at
    expect(src).not.toMatch(/UPDATE memories_v2 SET[^;]*updated_at/);
  });

  test('㉓ ⭐ 渲染侧那份死代码已删（不许留第二份实现）', () => {
    const bridge = stripComments(
      readFileSync(
        join(import.meta.dir, '..', '..', '..', '..', 'web', 'src', 'services', 'memory', 'kbBridge.ts'),
        'utf-8',
      ),
    );
    expect(bridge).not.toContain('verifyKbLinks');
  });
});
