/**
 * plan 076 W3 —— **知识库族**（kb_*）的守卫。
 *
 * ⭐ 它守的是四个容易做错的点：
 * 1. `kb_create` 的时间戳是**毫秒 epoch 字符串**（不是 RFC3339）——
 *    写错 ⇒ 与 Rust 侧的行**排序**不一致（`ORDER BY created_at`）。
 * 2. `kb_update_status` **只更新传了的字段**（Rust 侧动态拼 SET）。
 * 3. `kb_delete` / `kb_delete_document` **连带删**子表（不留悬挂行）。
 * 4. `kb_search_similar`：缺 embedding / 长度不等 / 低于阈值 的处理。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  kbCreate,
  kbList,
  kbGet,
  kbUpdate,
  kbUpdateStatus,
  kbDelete,
  kbAddDocument,
  kbListDocuments,
  kbDeleteDocument,
  kbAddChunkMeta,
  kbListChunkMetas,
  kbInsertChunks,
  kbGetChunkCount,
  kbDeleteChunksByKb,
  kbDeleteChunksByDocument,
  kbDeleteChunksByPath,
  kbSearchSimilar,
  cosineSimilarity,
  makeChunkId,
} from '../commands/kb';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-kb-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

function makeKb(id = 'kb1', name = '知识库') {
  kbCreate({
    kbId: id,
    name,
    description: '描述',
    sourceType: 'url',
    sourceUrl: 'https://example.invalid',
  });
}

describe('kb 本体', () => {
  test('⭐ create 的时间戳是毫秒 epoch 字符串（不是 RFC3339）', () => {
    makeKb();
    const kb = kbGet({ id: 'kb1' })!;
    expect(kb.created_at).toMatch(/^\d{13}$/); // 13 位毫秒
    expect(kb.created_at).not.toContain('T');
    expect(kb.status).toBe('indexing');
    expect(kb.embedding_model).toBe('nomic-embed-text');
    expect(kb.document_count).toBe(0);
    expect(kb.chunk_count).toBe(0);
  });

  test('list / get / delete', () => {
    makeKb('kb1');
    makeKb('kb2');
    expect(kbList().length).toBe(2);
    expect(kbGet({ id: 'kb1' })!.id).toBe('kb1');
    expect(kbGet({ id: 'nope' })).toBeNull();
    kbDelete({ id: 'kb1' });
    expect(kbList().length).toBe(1);
  });

  test('⭐ record 字段是 snake_case', () => {
    makeKb();
    const kb = kbGet({ id: 'kb1' })!;
    expect(kb).toHaveProperty('source_type');
    expect(kb).toHaveProperty('source_url');
    expect(kb).toHaveProperty('document_count');
    expect(kb).toHaveProperty('embedding_model');
    expect(kb).toHaveProperty('created_at');
    expect(kb).not.toHaveProperty('sourceType');
    expect(kb).not.toHaveProperty('createdAt');
  });

  test('⭐ update_status 只更新传了的字段', () => {
    makeKb();
    kbUpdateStatus({ id: 'kb1', status: 'ready', documentCount: 2, chunkCount: 5 });
    let kb = kbGet({ id: 'kb1' })!;
    expect(kb.status).toBe('ready');
    expect(kb.document_count).toBe(2);
    expect(kb.chunk_count).toBe(5);
    expect(kb.name).toBe('知识库'); // 没传 ⇒ 保留

    // 只传 status ⇒ 计数不变
    kbUpdateStatus({ id: 'kb1', status: 'indexing' });
    kb = kbGet({ id: 'kb1' })!;
    expect(kb.status).toBe('indexing');
    expect(kb.document_count).toBe(2);

    // 传 null（前端 error 分支就是这么传的）⇒ 不更新
    kbUpdateStatus({ id: 'kb1', status: 'error', documentCount: null, chunkCount: null });
    kb = kbGet({ id: 'kb1' })!;
    expect(kb.status).toBe('error');
    expect(kb.document_count).toBe(2);
  });

  test('update_status / update 找不到 ⇒ 报错', () => {
    expect(() => kbUpdateStatus({ id: 'nope', status: 'ready' })).toThrow();
    expect(() => kbUpdate({ id: 'nope', name: 'x' })).toThrow();
  });

  test('update 改 name + description', () => {
    makeKb();
    kbUpdate({ id: 'kb1', name: '新名字', description: '新描述' });
    const kb = kbGet({ id: 'kb1' })!;
    expect(kb.name).toBe('新名字');
    expect(kb.description).toBe('新描述');
  });
});

describe('文档与 chunk meta', () => {
  test('document CRUD + 连带删除 chunk meta', () => {
    makeKb();
    kbAddDocument({
      doc: {
        id: 'd1',
        knowledge_base_id: 'kb1',
        file_name: 'a.pdf',
        file_path: '/tmp/a.pdf',
        file_type: 'pdf',
        content: '内容',
        metadata_json: '{}',
        chunk_count: 2,
        created_at: '2026-01-01',
      },
    });
    expect(kbListDocuments({ kbId: 'kb1' }).length).toBe(1);

    kbAddChunkMeta({
      chunk: {
        id: 'c1',
        knowledge_base_id: 'kb1',
        document_id: 'd1',
        content: '块内容',
        chunk_index: 0,
        start_position: 0,
        end_position: 10,
        created_at: '2026-01-01',
      },
    });
    expect(kbListChunkMetas({ kbId: 'kb1' }).length).toBe(1);

    // ⭐ 删文档 ⇒ 连带删它的 chunk meta
    kbDeleteDocument({ id: 'd1' });
    expect(kbListDocuments({ kbId: 'kb1' }).length).toBe(0);
    expect(kbListChunkMetas({ kbId: 'kb1' }).length).toBe(0);
  });

  test('⭐ 删知识库 ⇒ 连带删文档与 chunk meta', () => {
    makeKb();
    kbAddDocument({
      doc: {
        id: 'd1',
        knowledge_base_id: 'kb1',
        file_name: 'a.pdf',
        file_path: null,
        file_type: 'pdf',
        content: null,
        metadata_json: '{}',
        chunk_count: 0,
        created_at: '2026-01-01',
      },
    });
    kbAddChunkMeta({
      chunk: {
        id: 'c1',
        knowledge_base_id: 'kb1',
        document_id: 'd1',
        content: 'x',
        chunk_index: 0,
        start_position: 0,
        end_position: 1,
        created_at: '2026-01-01',
      },
    });
    kbDelete({ id: 'kb1' });
    expect(kbListDocuments({ kbId: 'kb1' }).length).toBe(0);
    expect(kbListChunkMetas({ kbId: 'kb1' }).length).toBe(0);
  });
});

describe('向量块与相似检索', () => {
  const chunk = (id: string, embedding: number[] | null, kb = 'kb1') => ({
    id,
    knowledge_base_id: kb,
    content: `内容 ${id}`,
    embedding_json: embedding === null ? null : JSON.stringify(embedding),
    metadata_json: '{"a":1}',
  });

  test('insert / count / delete by kb', () => {
    // ⭐ `knowledge_chunks.knowledge_base_id` 有外键 ⇒ 必须先有知识库。
    makeKb('kb1');
    kbInsertChunks({ chunks: [chunk('c1', [1, 0, 0]), chunk('c2', [0, 1, 0])] });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(2);
    kbDeleteChunksByKb({ kbId: 'kb1' });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(0);
  });

  test('⭐ 余弦相似度：长度不等 ⇒ 0；零向量 ⇒ 0', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0); // 长度不等
    expect(cosineSimilarity([0, 0], [0, 0])).toBe(0); // 零向量
  });

  test('⭐ search_similar：阈值 / 排序 / 截断 / 缺 embedding 跳过', () => {
    makeKb('kb1');
    makeKb('kb-other');
    kbInsertChunks({
      chunks: [
        chunk('c1', [1, 0, 0]),
        chunk('c2', [0.9, 0.1, 0]),
        chunk('c3', [0, 1, 0]),
        chunk('c4', null), // 没有 embedding ⇒ 跳过
        chunk('c5', [1, 0, 0], 'kb-other'), // 不在 kbIds 里 ⇒ 不参与
      ],
    });

    const hits = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 10,
      threshold: 0.5,
    });
    expect(hits.map((h) => h.id).sort()).toEqual(['c1', 'c2']);
    // ⭐ 按分数降序
    expect(hits[0].id).toBe('c1');
    expect(hits[0].score).toBeCloseTo(1, 6);

    // 阈值更高 ⇒ 只剩满分那条
    // （c2 的向量 [0.9,0.1,0] 与 [1,0,0] 的余弦是 **0.994**，不是更低 ⇒ 阈值取 0.999）
    const strict = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 10,
      threshold: 0.999,
    });
    expect(strict.map((h) => h.id)).toEqual(['c1']);

    // topK 截断
    const one = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 1,
      threshold: 0.5,
    });
    expect(one.length).toBe(1);
    expect(one[0].id).toBe('c1');

    // 空 kbIds ⇒ 空结果
    expect(
      kbSearchSimilar({ kbIds: [], queryEmbedding: [1, 0, 0], topK: 5, threshold: 0.5 }),
    ).toEqual([]);
  });

  test('search_similar 的返回形状是 snake_case（metadata_json）', () => {
    makeKb('kb1');
    kbInsertChunks({ chunks: [chunk('c1', [1, 0, 0])] });
    const hit = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 5,
      threshold: 0.5,
    })[0];
    expect(hit).toHaveProperty('metadata_json');
    expect(hit).not.toHaveProperty('metadataJson');
  });
});

/* ====================================================================== */
/* plan 166 W0-1 / W0-2 / W0-3 —— 向量归属到文件、删除连带删向量、返回 kb_id */
/* ====================================================================== */

describe('⭐ plan 166 W0-1：chunk id = hash(file_path) + index', () => {
  test('makeChunkId 稳定、路径敏感、index 敏感、**kb 敏感**', () => {
    expect(makeChunkId('kb1', 'a/README.md', 0)).toBe(makeChunkId('kb1', 'a/README.md', 0));
    expect(makeChunkId('kb1', 'a/README.md', 0)).not.toBe(makeChunkId('kb1', 'b/README.md', 0));
    expect(makeChunkId('kb1', 'a/README.md', 0)).not.toBe(makeChunkId('kb1', 'a/README.md', 1));
    // ⭐ id 是整张表的全局主键 ⇒ kb 必须进哈希，否则两个库的同路径互相覆盖
    expect(makeChunkId('kb1', 'a/README.md', 0)).not.toBe(makeChunkId('kb2', 'a/README.md', 0));
    // 路径不直接进 id（可能很长 / 含分隔符）
    expect(makeChunkId('kb1', 'a/README.md', 0)).not.toContain('README');
    expect(makeChunkId('kb1', 'a/README.md', 0)).toMatch(/^c-[0-9a-f]{16}-\d+$/);
  });

  test('⭐ 两个知识库里的同一个 file_path ⇒ 互不覆盖（id 含 kb）', () => {
    makeKb('kb1');
    makeKb('kb2');
    kbInsertChunks({
      chunks: [
        {
          id: 'ignored',
          knowledge_base_id: 'kb1',
          content: 'kb1 的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          file_path: 'a/README.md',
          chunk_index: 0,
        },
        {
          id: 'ignored',
          knowledge_base_id: 'kb2',
          content: 'kb2 的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          file_path: 'a/README.md',
          chunk_index: 0,
        },
      ],
    });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);
    expect(kbGetChunkCount({ kbId: 'kb2' })).toBe(1);
  });

  test('⭐ 传了 file_path ⇒ id 由 sidecar 派生（传入的 id 被忽略），4 列落库', () => {
    makeKb('kb1');
    const ids = kbInsertChunks({
      chunks: [
        {
          id: 'chunk-README.md-0', // ⭐ 旧口径的 id（文件名）—— 必须被忽略
          knowledge_base_id: 'kb1',
          content: '内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          document_id: 'd1',
          file_path: 'a/README.md',
          content_hash: 'hash-1',
          embedding_model: 'nomic-embed-text',
          chunk_index: 0,
        },
      ],
    });
    expect(ids).toEqual([makeChunkId('kb1', 'a/README.md', 0)]);

    const row = getMainDb()
      .prepare('SELECT * FROM knowledge_chunks WHERE id = ?')
      .get(ids[0]) as Record<string, unknown>;
    expect(row.document_id).toBe('d1');
    expect(row.file_path).toBe('a/README.md');
    expect(row.content_hash).toBe('hash-1');
    expect(row.embedding_model).toBe('nomic-embed-text');
    // 旧 id 没有被写进去
    expect(
      getMainDb().prepare('SELECT COUNT(*) AS n FROM knowledge_chunks WHERE id = ?').get('chunk-README.md-0'),
    ).toEqual({ n: 0 });
  });

  test('⭐ 传了 file_path 却没传 chunk_index ⇒ 抛错（不许静默塌成同一行）', () => {
    makeKb('kb1');
    expect(() =>
      kbInsertChunks({
        chunks: [
          {
            id: 'x',
            knowledge_base_id: 'kb1',
            content: '内容',
            embedding_json: null,
            metadata_json: '{}',
            file_path: 'a/README.md',
          },
        ],
      }),
    ).toThrow(/chunk_index/);
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(0);
  });

  test('没传 file_path ⇒ 沿用传入的 id（老调用路径不破）', () => {
    makeKb('kb1');
    const ids = kbInsertChunks({
      chunks: [
        {
          id: 'legacy-1',
          knowledge_base_id: 'kb1',
          content: '内容',
          embedding_json: null,
          metadata_json: '{}',
        },
      ],
    });
    expect(ids).toEqual(['legacy-1']);
  });

  test('⭐ 两个不同目录下的同名文件 ⇒ 各自都能检索到，互不覆盖', () => {
    makeKb('kb1');
    kbInsertChunks({
      chunks: [
        {
          id: 'ignored',
          knowledge_base_id: 'kb1',
          content: '甲目录的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          file_path: 'a/README.md',
          chunk_index: 0,
        },
        {
          id: 'ignored',
          knowledge_base_id: 'kb1',
          content: '乙目录的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          file_path: 'b/README.md',
          chunk_index: 0,
        },
      ],
    });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(2);

    const hits = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 10,
      threshold: 0.5,
    });
    expect(hits.map((h) => h.file_path).sort()).toEqual(['a/README.md', 'b/README.md']);
    expect(hits.map((h) => h.content).sort()).toEqual(['乙目录的内容', '甲目录的内容']);
  });

  test('⭐ 重复写同一个文件的同一块 ⇒ 幂等覆盖（不堆重复行）', () => {
    makeKb('kb1');
    const one = {
      id: 'ignored',
      knowledge_base_id: 'kb1',
      content: '第一版',
      embedding_json: JSON.stringify([1, 0, 0]),
      metadata_json: '{}',
      file_path: 'a/README.md',
      chunk_index: 0,
    };
    kbInsertChunks({ chunks: [one] });
    kbInsertChunks({ chunks: [{ ...one, content: '第二版' }] });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);
    const row = getMainDb()
      .prepare('SELECT content FROM knowledge_chunks WHERE file_path = ?')
      .get('a/README.md') as { content: string };
    expect(row.content).toBe('第二版');
  });
});

describe('⭐ plan 166 W0-2：删除连带删向量', () => {
  const fileChunk = (filePath: string, index: number, documentId: string | null, content: string) => ({
    id: 'ignored',
    knowledge_base_id: 'kb1',
    content,
    embedding_json: JSON.stringify([1, 0, 0]),
    metadata_json: JSON.stringify({ sourceDoc: filePath }),
    document_id: documentId,
    file_path: filePath,
    chunk_index: index,
  });

  function addDoc(id: string, filePath: string, fileName = 'README.md') {
    kbAddDocument({
      doc: {
        id,
        knowledge_base_id: 'kb1',
        file_name: fileName,
        file_path: filePath,
        file_type: 'md',
        content: '内容',
        metadata_json: '{}',
        chunk_count: 1,
        created_at: '2026-01-01',
      },
    });
  }

  test('⭐ 删文档 ⇒ 它的向量一起消失（以前是永远删不掉的孤儿）', () => {
    makeKb('kb1');
    addDoc('d1', 'a/README.md');
    addDoc('d2', 'b/OTHER.md');
    kbInsertChunks({
      chunks: [
        fileChunk('a/README.md', 0, 'd1', '甲'),
        fileChunk('b/OTHER.md', 0, 'd2', '乙'),
      ],
    });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(2);

    kbDeleteDocument({ id: 'd1' });

    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);
    const left = getMainDb()
      .prepare('SELECT file_path FROM knowledge_chunks')
      .all() as Array<{ file_path: string }>;
    expect(left.map((r) => r.file_path)).toEqual(['b/OTHER.md']);
  });

  test('⭐ 老数据兜底：document_id 为 NULL 的块按 metadata.sourceDoc 删，且不误伤别的文档', () => {
    makeKb('kb1');
    addDoc('d1', 'a/README.md');
    // 老口径写入：没有 document_id / file_path，id 是 `chunk-<文件名>-<index>`
    kbInsertChunks({
      chunks: [
        {
          id: 'chunk-README.md-0',
          knowledge_base_id: 'kb1',
          content: '老块',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: JSON.stringify({ sourceDoc: 'README.md' }),
        },
        // ⭐ 同一个 kb 里另一个文档的块（document_id 明确）⇒ 不许被兜底误删
        fileChunk('b/OTHER.md', 0, 'd2', '乙'),
        // ⭐ 脏 metadata_json ⇒ 不许抛错
        {
          id: 'dirty',
          knowledge_base_id: 'kb1',
          content: '脏',
          embedding_json: null,
          metadata_json: 'not-json',
        },
      ],
    });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(3);

    expect(() => kbDeleteDocument({ id: 'd1' })).not.toThrow();

    const left = (
      getMainDb().prepare('SELECT id FROM knowledge_chunks ORDER BY id').all() as Array<{ id: string }>
    ).map((r) => r.id);
    expect(left).toContain('dirty');
    expect(left).toContain(makeChunkId('kb1', 'b/OTHER.md', 0));
    expect(left).not.toContain('chunk-README.md-0');
  });

  test('⭐ 改名后旧向量消失（按 (kb, file_path) 删）', () => {
    makeKb('kb1');
    kbInsertChunks({
      chunks: [
        fileChunk('a/old-name.md', 0, null, '旧内容'),
        fileChunk('a/old-name.md', 1, null, '旧内容第二块'),
      ],
    });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(2);

    // 「改名」= 索引器删掉旧路径 + 写入新路径
    expect(kbDeleteChunksByPath({ kbId: 'kb1', filePath: 'a/old-name.md' })).toBe(2);
    kbInsertChunks({ chunks: [fileChunk('a/new-name.md', 0, null, '新内容')] });

    const hits = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 10,
      threshold: 0.5,
    });
    expect(hits.map((h) => h.file_path)).toEqual(['a/new-name.md']);
    expect(hits.map((h) => h.content)).not.toContain('旧内容');
  });

  test('kb_delete_chunks_by_path 必须带 kbId（不许跨库删）', () => {
    makeKb('kb1');
    makeKb('kb2');
    kbInsertChunks({ chunks: [fileChunk('a/README.md', 0, null, '甲')] });
    kbInsertChunks({
      chunks: [{ ...fileChunk('a/README.md', 0, null, '乙'), knowledge_base_id: 'kb2' }],
    });
    expect(kbDeleteChunksByPath({ kbId: 'kb1', filePath: 'a/README.md' })).toBe(1);
    expect(kbGetChunkCount({ kbId: 'kb2' })).toBe(1);
  });

  test('kb_delete_chunks_by_document 只删该文档（共享 id 的另一个文档不受影响）', () => {
    makeKb('kb1');
    // 同一个 file_path 被两个文档先后导入 ⇒ id 相同，行的 document_id 归最后一次写入
    kbInsertChunks({ chunks: [fileChunk('a/README.md', 0, 'd-old', '旧导入')] });
    kbInsertChunks({ chunks: [fileChunk('a/README.md', 0, 'd-new', '新导入')] });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);

    // 删「旧文档」不该动到已经归属新文档的那一行
    expect(kbDeleteChunksByDocument({ documentId: 'd-old' })).toBe(0);
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);
    expect(kbDeleteChunksByDocument({ documentId: 'd-new' })).toBe(1);
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(0);
  });

  test('⭐ 删知识库 ⇒ 向量一起删（UI 说的「所有文档和索引将被清除」以前是假的）', () => {
    makeKb('kb1');
    kbInsertChunks({ chunks: [fileChunk('a/README.md', 0, 'd1', '甲')] });
    expect(kbGetChunkCount({ kbId: 'kb1' })).toBe(1);
    kbDelete({ id: 'kb1' });
    const n = getMainDb().prepare('SELECT COUNT(*) AS n FROM knowledge_chunks').get() as { n: number };
    expect(n.n).toBe(0);
  });
});

describe('⭐ plan 166 W0-3：kb_search_similar 如实返回 kb_id', () => {
  test('多 kb 场景：每条命中带回自己的 kb_id / document_id / file_path', () => {
    makeKb('kbA');
    makeKb('kbB');
    kbInsertChunks({
      chunks: [
        {
          id: 'ignored',
          knowledge_base_id: 'kbA',
          content: 'A 的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          document_id: 'docA',
          file_path: 'a/README.md',
          chunk_index: 0,
        },
        {
          id: 'ignored',
          knowledge_base_id: 'kbB',
          content: 'B 的内容',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
          document_id: 'docB',
          file_path: 'b/README.md',
          chunk_index: 0,
        },
      ],
    });

    const hits = kbSearchSimilar({
      kbIds: ['kbA', 'kbB'],
      queryEmbedding: [1, 0, 0],
      topK: 10,
      threshold: 0.5,
    });
    const byKb = new Map(hits.map((h) => [h.content, h]));
    expect(byKb.get('A 的内容')!.kb_id).toBe('kbA');
    expect(byKb.get('A 的内容')!.document_id).toBe('docA');
    expect(byKb.get('A 的内容')!.file_path).toBe('a/README.md');
    expect(byKb.get('B 的内容')!.kb_id).toBe('kbB');
    expect(byKb.get('B 的内容')!.document_id).toBe('docB');
  });

  test('老数据（无 document_id / file_path）⇒ 两列如实为 null，不编造', () => {
    makeKb('kb1');
    kbInsertChunks({
      chunks: [
        {
          id: 'legacy',
          knowledge_base_id: 'kb1',
          content: '老块',
          embedding_json: JSON.stringify([1, 0, 0]),
          metadata_json: '{}',
        },
      ],
    });
    const hit = kbSearchSimilar({
      kbIds: ['kb1'],
      queryEmbedding: [1, 0, 0],
      topK: 5,
      threshold: 0.5,
    })[0];
    expect(hit.kb_id).toBe('kb1');
    expect(hit.document_id).toBeNull();
    expect(hit.file_path).toBeNull();
  });
});
