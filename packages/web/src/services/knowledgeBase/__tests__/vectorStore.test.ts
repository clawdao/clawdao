/**
 * services/knowledgeBase/vectorStore —— plan 166 W0-1/2/3 的渲染进程侧守卫。
 *
 * ⭐ 它守的是**契约形状**，不是算法（算法在 sidecar，`kb-commands.test.ts` 守）：
 * 1. 每条记录都必须带 `chunk_index` —— sidecar 传了 `file_path` 却缺它会**抛错**
 *    （防「整个文件的块塌成一行」）；漏传 = 写入直接失败。
 * 2. `insertChunks` 返回的是 **sidecar 落库后的 id**（调用方写链接要用它）。
 * 3. `searchSimilar` 把 `kb_id` / `document_id` / `file_path` 如实映射成 camelCase ——
 *    少映射一项，kbBridge 就又会回去猜 `kbIds[0]`。
 * 4. `deleteByDocument` / `deleteByPath` 调的是**真实命令**（`deleteByDocument`
 *    以前是空函数：注释说「kb_delete_document 会级联」，而它其实不删向量）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('@/services/tauri', () => ({ invoke }));

import {
  insertChunks,
  searchSimilar,
  deleteByDocument,
  deleteByPath,
  deleteByKnowledgeBase,
} from '../vectorStore';
import type { TextChunk } from '@clawdao/shared-types';

function makeChunk(index: number, sourceDoc = 'a/README.md'): TextChunk {
  return {
    id: `chunk-${sourceDoc}-${index}`,
    content: `内容 ${index}`,
    index,
    metadata: { sourceDoc, startPosition: 0, endPosition: 10 },
  };
}

beforeEach(() => {
  invoke.mockReset();
});

describe('insertChunks', () => {
  it('⭐ 每条记录都带 chunk_index 与 4 个新列，并返回 sidecar 落库的 id', async () => {
    invoke.mockResolvedValue(['c-abc-0', 'c-abc-1']);
    const ids = await insertChunks('kb1', [
      {
        chunk: makeChunk(0),
        embedding: [1, 0, 0],
        documentId: 'd1',
        filePath: 'a/README.md',
        contentHash: 'h1',
        embeddingModel: 'nomic-embed-text',
      },
      { chunk: makeChunk(1), embedding: [0, 1, 0], documentId: 'd1', filePath: 'a/README.md' },
    ]);

    expect(ids).toEqual(['c-abc-0', 'c-abc-1']);
    const [cmd, payload] = invoke.mock.calls[0];
    expect(cmd).toBe('kb_insert_chunks');
    const records = (payload as { chunks: Array<Record<string, unknown>> }).chunks;
    expect(records).toHaveLength(2);
    for (const r of records) {
      expect(typeof r.chunk_index).toBe('number');
      expect(r.knowledge_base_id).toBe('kb1');
    }
    expect(records[0]).toMatchObject({
      document_id: 'd1',
      file_path: 'a/README.md',
      content_hash: 'h1',
      embedding_model: 'nomic-embed-text',
      chunk_index: 0,
    });
    // 没传的字段如实是 null（不编造）
    expect(records[1].content_hash).toBeNull();
    expect(records[1].embedding_model).toBeNull();
    // metadata 里仍然带 sourceDoc（老数据的兜底删除靠它）
    expect(JSON.parse(String(records[0].metadata_json)).sourceDoc).toBe('a/README.md');
  });
});

describe('searchSimilar', () => {
  it('⭐ kb_id / document_id / file_path 如实映射成 camelCase', async () => {
    invoke.mockResolvedValue([
      {
        id: 'c1',
        kb_id: 'kb-second',
        document_id: 'doc-2',
        file_path: 'b/README.md',
        content: '内容',
        score: 0.9,
        metadata_json: '{"sourceDoc":"b/README.md"}',
      },
    ]);
    const hits = await searchSimilar([1, 0, 0], ['kb-first', 'kb-second'], 5, 0.5);
    expect(hits[0]).toMatchObject({
      id: 'c1',
      kbId: 'kb-second',
      documentId: 'doc-2',
      filePath: 'b/README.md',
      score: 0.9,
    });
    expect(hits[0].metadata.sourceDoc).toBe('b/README.md');
  });

  it('老数据的两列为 null ⇒ 如实为 null（不回落成 kbIds[0]）', async () => {
    invoke.mockResolvedValue([
      {
        id: 'legacy',
        kb_id: 'kb1',
        document_id: null,
        file_path: null,
        content: '老块',
        score: 0.8,
        metadata_json: '{}',
      },
    ]);
    const hits = await searchSimilar([1, 0, 0], ['kb1']);
    expect(hits[0].documentId).toBeNull();
    expect(hits[0].filePath).toBeNull();
    expect(hits[0].kbId).toBe('kb1');
  });

  it('空 kbIds ⇒ 不发请求（省一次往返）', async () => {
    expect(await searchSimilar([1, 0, 0], [])).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('删除向量', () => {
  it('⭐ deleteByDocument 调真实命令（以前是空函数）', async () => {
    invoke.mockResolvedValue(3);
    expect(await deleteByDocument('d1')).toBe(3);
    expect(invoke).toHaveBeenCalledWith('kb_delete_chunks_by_document', { documentId: 'd1' });
  });

  it('⭐ deleteByPath 必须带 kbId', async () => {
    invoke.mockResolvedValue(2);
    expect(await deleteByPath('kb1', 'a/old.md')).toBe(2);
    expect(invoke).toHaveBeenCalledWith('kb_delete_chunks_by_path', {
      kbId: 'kb1',
      filePath: 'a/old.md',
    });
  });

  it('deleteByKnowledgeBase 仍按 kb 删（重建索引用）', async () => {
    invoke.mockResolvedValue(0);
    await deleteByKnowledgeBase('kb1');
    expect(invoke).toHaveBeenCalledWith('kb_delete_chunks_by_kb', { kbId: 'kb1' });
  });
});
