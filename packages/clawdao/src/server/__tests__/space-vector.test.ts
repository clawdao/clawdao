/**
 * plan 166 W1-4 —— **空间向量层（开关 / 增量 / 检索）**守卫。
 *
 * ## 它守的是五件事
 *
 * 1. **默认关**（用户裁决 Q8 / D11）—— 关着的时候 `pending` / `search` **什么都不做**
 *    （plan §6 判据 6「未打开向量开关时全流程零模型调用」的 sidecar 侧一半；
 *    渲染侧那一半由 `space-vector.test.ts` 的 FE 用例钉住）；
 * 2. **严格增量**：内容没变 ⇒ 一个 embedding 都不该发（不在 `pending` 里）；
 * 3. **换 embedding 模型 ⇒ 旧向量全部作废**（维度都可能不一样）；
 * 4. **换空间根 ⇒ 整库清掉**（kb_id 是常量 `'space'`，不把根路径编进去 ——
 *    编进去老向量就永远删不掉）；
 * 5. **不新写第二套实现**：检索委托 `kbSearchSimilar`、块 id 由 `makeChunkId` 派生。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { kbInsertChunks } from '../commands/kb';
import {
  SPACE_VECTOR_KB_ID,
  spaceVectorGetSettings,
  spaceVectorMarkRoot,
  spaceVectorPending,
  spaceVectorSearch,
  spaceVectorSetSettings,
  spaceVectorStatus,
} from '../commands/space-vector';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

/** 手工塞一条向量块（模拟渲染进程写完一批）。 */
function insertChunk(filePath: string, contentHash: string, model = 'm1', index = 0): void {
  kbInsertChunks({
    chunks: [
      {
        knowledge_base_id: SPACE_VECTOR_KB_ID,
        content: `内容 ${filePath}`,
        embedding_json: JSON.stringify([1, 0, 0]),
        metadata_json: JSON.stringify({ index }),
        document_id: null,
        file_path: filePath,
        content_hash: contentHash,
        embedding_model: model,
        chunk_index: index,
      },
    ],
  });
}

function hashOf(filePath: string): string {
  const row = require('../db')
    .getMainDb()
    .prepare('SELECT content_hash FROM kb_file_index WHERE root_path = ? AND file_path = ?')
    .get(root, filePath) as { content_hash: string } | undefined;
  if (!row) throw new Error(`索引里没有 ${filePath}`);
  return row.content_hash;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-vector-'));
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

/* ───────────────────────────── 开关 ───────────────────────────── */

describe('⭐ 开关（默认关）', () => {
  test('① 默认关；关着 ⇒ pending / search 什么都不做', () => {
    write('a.md', '内容');
    spaceIndexScan();

    expect(spaceVectorGetSettings().enabled).toBe(false);
    const p = spaceVectorPending();
    expect(p.enabled).toBe(false);
    expect(p.pending).toEqual([]);
    expect(p.stale).toEqual([]);
    expect(p.totalFiles).toBe(0); // ⭐ 关着连索引都不查

    const s = spaceVectorSearch({ queryEmbedding: [1, 0, 0] });
    expect(s.enabled).toBe(false);
    expect(s.hits).toEqual([]);
  });

  test('② 能开能关；关掉**不删**已有向量（删是破坏性动作）', () => {
    spaceVectorSetSettings({ enabled: true });
    expect(spaceVectorGetSettings().enabled).toBe(true);
    insertChunk('a.md', 'h', 'm1');
    expect(spaceVectorStatus().chunkCount).toBe(1);

    spaceVectorSetSettings({ enabled: false });
    expect(spaceVectorGetSettings().enabled).toBe(false);
    expect(spaceVectorStatus().chunkCount).toBe(1);
  });

  test('③ ⭐ 外键行：开启时建 knowledge_bases 行；被旧界面删掉后 pending 自愈', () => {
    const db = require('../db').getMainDb();
    const hasRow = () =>
      (db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(SPACE_VECTOR_KB_ID) as
        | { id: string }
        | undefined) !== undefined;

    // 没开过 ⇒ 没有这一行（不预先污染 kb_list）
    expect(hasRow()).toBe(false);

    spaceVectorSetSettings({ enabled: true });
    expect(hasRow()).toBe(true);

    // 用户在旧「知识库」界面把它删了 ⇒ 下一次 pending 必须补回来，否则写向量会 FK 失败
    db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(SPACE_VECTOR_KB_ID);
    expect(hasRow()).toBe(false);
    spaceVectorPending();
    expect(hasRow()).toBe(true);
  });
});

/* ───────────────────────────── 严格增量 ───────────────────────────── */

describe('⭐ 严格增量（内容没变 ⇒ 不重算）', () => {
  test('① 新文件 ⇒ pending；建好向量后 ⇒ 不再 pending', () => {
    spaceVectorSetSettings({ enabled: true });
    write('a.md', '内容');
    spaceIndexScan();

    const first = spaceVectorPending();
    expect(first.pending.map((p) => p.filePath)).toEqual(['a.md']);

    insertChunk('a.md', hashOf('a.md'), 'm1');
    spaceVectorMarkRoot();
    expect(spaceVectorPending().pending).toEqual([]);
  });

  test('② 内容改了（hash 变）⇒ 重新 pending；没改的文件不受影响', () => {
    spaceVectorSetSettings({ enabled: true });
    write('a.md', '内容 A');
    write('b.md', '内容 B');
    spaceIndexScan();
    insertChunk('a.md', hashOf('a.md'), 'm1');
    insertChunk('b.md', hashOf('b.md'), 'm1');

    write('a.md', '内容 A 改过');
    spaceIndexScan();

    const p = spaceVectorPending();
    expect(p.pending.map((x) => x.filePath)).toEqual(['a.md']);
  });

  test('③ 换 embedding 模型 ⇒ 旧向量全部作废', () => {
    spaceVectorSetSettings({ enabled: true });
    write('a.md', '内容');
    spaceIndexScan();
    insertChunk('a.md', hashOf('a.md'), 'm1');
    expect(spaceVectorPending({ embeddingModel: 'm1' }).pending).toEqual([]);

    const p = spaceVectorPending({ embeddingModel: 'm2' });
    expect(p.pending.map((x) => x.filePath)).toEqual(['a.md']);
  });

  test('④ 索引里没了的文件（有向量）⇒ 出现在 stale（调用方要删掉）', () => {
    spaceVectorSetSettings({ enabled: true });
    write('gone.md', '内容');
    spaceIndexScan();
    insertChunk('gone.md', hashOf('gone.md'), 'm1');
    spaceVectorMarkRoot();

    rmSync(join(root, 'gone.md'));
    spaceIndexScan();

    const p = spaceVectorPending();
    expect(p.stale).toEqual(['gone.md']);
  });

  test('⑤ limit 截断时如实回报 truncated', () => {
    spaceVectorSetSettings({ enabled: true });
    for (let i = 0; i < 5; i++) write(`f${i}.md`, `内容 ${i}`);
    spaceIndexScan();
    const p = spaceVectorPending({ limit: 2 });
    expect(p.pending).toHaveLength(2);
    expect(p.totalFiles).toBe(5);
    expect(p.truncated).toBe(true);
  });
});

/* ───────────────────────────── 换根 ───────────────────────────── */

describe('⭐ 换空间根', () => {
  test('① 换根 ⇒ rootChanged；下一次 pending 整库清掉并如实回报 rootCleared', () => {
    spaceVectorSetSettings({ enabled: true });
    write('a.md', '内容');
    spaceIndexScan();
    insertChunk('a.md', hashOf('a.md'), 'm1');
    spaceVectorMarkRoot();
    expect(spaceVectorStatus().chunkCount).toBe(1);
    expect(spaceVectorStatus().rootChanged).toBe(false);

    const root2 = join(base, 'space2');
    mkdirSync(root2, { recursive: true });
    spaceSetRoot({ rootPath: root2 });

    expect(spaceVectorStatus().rootChanged).toBe(true);
    const p = spaceVectorPending();
    expect(p.rootCleared).toBe(true);
    expect(spaceVectorStatus().chunkCount).toBe(0);
    expect(spaceVectorStatus().rootChanged).toBe(false); // 已记下新根
  });

  test('② 没建过向量（root_path 为 null）⇒ 不算换根、不清库', () => {
    spaceVectorSetSettings({ enabled: true });
    expect(spaceVectorGetSettings().rootChanged).toBe(false);
    expect(spaceVectorPending().rootCleared).toBe(false);
  });
});

/* ───────────────────────────── 检索 ───────────────────────────── */

describe('⭐ 检索', () => {
  test('① 开着 ⇒ 按余弦相似度返回命中，带 filePath 与 chunkIndex', () => {
    spaceVectorSetSettings({ enabled: true });
    insertChunk('a.md', 'h', 'm1', 0);
    insertChunk('b.md', 'h', 'm1', 0);
    // b 的向量与查询正交 ⇒ 不该命中
    kbInsertChunks({
      chunks: [
        {
          knowledge_base_id: SPACE_VECTOR_KB_ID,
          content: '内容 b',
          embedding_json: JSON.stringify([0, 1, 0]),
          metadata_json: JSON.stringify({ index: 0 }),
          file_path: 'b.md',
          content_hash: 'h',
          embedding_model: 'm1',
          chunk_index: 0,
        },
      ],
    });

    const r = spaceVectorSearch({ queryEmbedding: [1, 0, 0], threshold: 0.5 });
    expect(r.enabled).toBe(true);
    expect(r.hits.map((h) => h.filePath)).toEqual(['a.md']);
    expect(r.hits[0]?.chunkIndex).toBe(0);
  });

  test('② 空查询向量 ⇒ 空结果（不抛）', () => {
    spaceVectorSetSettings({ enabled: true });
    expect(spaceVectorSearch({ queryEmbedding: [] }).hits).toEqual([]);
  });
});

/* ───────────────────────────── 接线守卫 ───────────────────────────── */

describe('⭐ 接线守卫（剥注释后扫源码）', () => {
  const src = stripComments(
    readFileSync(join(import.meta.dir, '..', 'commands', 'space-vector.ts'), 'utf8'),
  );

  test('① kb_id 是常量，**不**把根路径编进去', () => {
    expect(src).toContain("export const SPACE_VECTOR_KB_ID = 'space';");
    expect(src).not.toMatch(/SPACE_VECTOR_KB_ID\s*=\s*`/);
  });

  test('② 检索委托 kbSearchSimilar（不新写第二套相似度）', () => {
    expect(src).toContain('kbSearchSimilar(');
    expect(src).not.toMatch(/cosineSimilarity\(/);
  });

  test('③ 不自己算 chunk id（id 只能由 makeChunkId 派生）', () => {
    expect(src).not.toMatch(/makeChunkId\(/);
    expect(src).not.toMatch(/createHash/);
  });

  test('④ 开关关着 ⇒ pending / search 都早退', () => {
    // 两处早退：pending 与 search
    const guards = src.match(/settings\.enabled !== 1/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(2);
  });
});
