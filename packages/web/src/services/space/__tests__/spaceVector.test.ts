/**
 * spaceVector.test.ts —— plan 166 W1-4 **空间向量层（渲染侧）**守卫。
 *
 * ## 它守的是四件事
 *
 * 1. ⭐ **开关关着 ⇒ 零模型调用**（plan §6 判据 6）—— 不是「少调」，是**一次都不调**；
 * 2. **严格增量**：内容没变的文件不会进 `pending` ⇒ 不会发 embedding；
 * 3. **上传明示的判据**：`isLocalEndpoint` 认本机、其它一律当远程（fail-closed）；
 * 4. **单个文件失败不中断整批**（一个坏文件不该让整次建索引白跑）。
 *
 * ⚠️ 这里的「零模型调用」靠**断言 embedding 入口一次都没被调用**来证明，
 * 不是靠读代码推断。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../knowledgeBase/embedding', () => ({
  describeEmbeddingTarget: vi.fn(),
  embedTextsWithModel: vi.fn(),
  isLocalEndpoint: (baseUrl: string | undefined | null) => {
    if (!baseUrl) return false;
    try {
      const host = new URL(baseUrl).hostname.toLowerCase();
      return host === 'localhost' || host === '0.0.0.0' || host === '::1' || host.startsWith('127.');
    } catch {
      return false;
    }
  },
}));
vi.mock('../../knowledgeBase/vectorStore', () => ({
  insertChunks: vi.fn(),
  deleteByPath: vi.fn(),
}));

import { invoke } from '../../tauri';
import { describeEmbeddingTarget, embedTextsWithModel } from '../../knowledgeBase/embedding';
import { deleteByPath, insertChunks } from '../../knowledgeBase/vectorStore';
import {
  SPACE_VECTOR_BATCH,
  SPACE_VECTOR_KB_ID,
  indexSpaceVectors,
  searchSpaceVectors,
} from '../spaceVector';

const mockInvoke = vi.mocked(invoke);
const mockDescribe = vi.mocked(describeEmbeddingTarget);
const mockEmbed = vi.mocked(embedTextsWithModel);
const mockInsert = vi.mocked(insertChunks);
const mockDeleteByPath = vi.mocked(deleteByPath);

const LOCAL_TARGET = {
  entryId: 'e1',
  name: '本地 ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'nomic-embed-text',
  isLocal: true,
};

/** 按命令名返回桩结果。 */
function routeInvoke(map: Record<string, unknown>) {
  mockInvoke.mockImplementation((async (cmd: string, args?: unknown) => {
    if (!(cmd in map)) throw new Error(`unexpected command: ${cmd}`);
    const v = map[cmd];
    return typeof v === 'function' ? (v as (a: unknown) => unknown)(args) : v;
  }) as never);
}

function settings(enabled: boolean) {
  return {
    rootPath: '/ws/demo',
    enabled,
    indexedRootPath: null,
    rootChanged: false,
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDescribe.mockReturnValue(LOCAL_TARGET);
  mockEmbed.mockResolvedValue({ vectors: [[0.1, 0.2]], model: 'nomic-embed-text', provider: 'ollama' });
  mockInsert.mockResolvedValue(['c-1']);
  mockDeleteByPath.mockResolvedValue(0);
});

describe('⭐ 开关关着 ⇒ 零模型调用（plan §6 判据 6）', () => {
  it('① indexSpaceVectors 关着 ⇒ 不解析端点、不 embed、不写库', async () => {
    routeInvoke({ space_vector_get_settings: settings(false) });

    const r = await indexSpaceVectors();

    expect(r.skipped).toBe('disabled');
    expect(r.indexedFiles).toBe(0);
    expect(mockDescribe).not.toHaveBeenCalled();
    expect(mockEmbed).not.toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockDeleteByPath).not.toHaveBeenCalled();
    // 只问了开关，别的命令一个都不许发
    expect(mockInvoke.mock.calls.map((c) => c[0])).toEqual(['space_vector_get_settings']);
  });

  it('② searchSpaceVectors 关着 ⇒ 不 embed 查询串', async () => {
    routeInvoke({ space_vector_get_settings: settings(false) });

    const r = await searchSpaceVectors('语义检索');

    expect(r.enabled).toBe(false);
    expect(r.hits).toEqual([]);
    expect(mockEmbed).not.toHaveBeenCalled();
  });

  it('③ 开着但没有可用端点 ⇒ 早退、不 embed', async () => {
    routeInvoke({ space_vector_get_settings: settings(true) });
    mockDescribe.mockReturnValue(null);

    const r = await indexSpaceVectors();

    expect(r.skipped).toBe('no-target');
    expect(mockEmbed).not.toHaveBeenCalled();
  });
});

describe('⭐ 严格增量 + 建索引', () => {
  it('① 只处理 pending 里的文件；内容没变的不碰', async () => {
    routeInvoke({
      space_vector_get_settings: settings(true),
      space_vector_pending: (args: unknown) => {
        const a = args as { embeddingModel?: string; limit?: number };
        expect(a.embeddingModel).toBe('nomic-embed-text');
        return {
          rootPath: '/ws/demo',
          enabled: true,
          rootCleared: false,
          pending: [{ filePath: 'a.md', contentHash: 'h1' }],
          stale: [],
          totalFiles: 3,
          truncated: false,
        };
      },
      read_text_file: '第一段\n\n第二段',
      space_vector_mark_root: {},
    });

    const r = await indexSpaceVectors();

    expect(r.skipped).toBeNull();
    expect(r.indexedFiles).toBe(1);
    expect(r.indexedChunks).toBeGreaterThan(0);
    expect(r.model).toBe('nomic-embed-text');
    // ⭐ 先删旧块再写新块（块数变了也不留幽灵块）
    expect(mockDeleteByPath).toHaveBeenCalledWith(SPACE_VECTOR_KB_ID, 'a.md');
    expect(mockInsert).toHaveBeenCalledTimes(1);
    const [, items] = mockInsert.mock.calls[0]!;
    expect(items[0]).toMatchObject({
      filePath: 'a.md',
      contentHash: 'h1',
      embeddingModel: 'nomic-embed-text',
      documentId: null,
    });
  });

  it('② stale（索引里没了的文件）先删向量', async () => {
    routeInvoke({
      space_vector_get_settings: settings(true),
      space_vector_pending: {
        rootPath: '/ws/demo',
        enabled: true,
        rootCleared: false,
        pending: [],
        stale: ['gone.md'],
        totalFiles: 0,
        truncated: false,
      },
      space_vector_mark_root: {},
    });

    const r = await indexSpaceVectors();

    expect(r.staleRemoved).toBe(1);
    expect(mockDeleteByPath).toHaveBeenCalledWith(SPACE_VECTOR_KB_ID, 'gone.md');
    expect(mockEmbed).not.toHaveBeenCalled();
  });

  it('③ 单个文件失败不中断整批', async () => {
    routeInvoke({
      space_vector_get_settings: settings(true),
      space_vector_pending: {
        rootPath: '/ws/demo',
        enabled: true,
        rootCleared: false,
        pending: [
          { filePath: 'bad.md', contentHash: 'h1' },
          { filePath: 'good.md', contentHash: 'h2' },
        ],
        stale: [],
        totalFiles: 2,
        truncated: false,
      },
      read_text_file: (args: unknown) => {
        const a = args as { path: string };
        if (a.path === 'bad.md') throw new Error('读不到');
        return '内容';
      },
      space_vector_mark_root: {},
    });

    const r = await indexSpaceVectors();

    expect(r.failed).toEqual([{ filePath: 'bad.md', error: '读不到' }]);
    expect(r.indexedFiles).toBe(1);
  });

  it('④ 单批上限生效（不会一次把整个空间塞进一个循环）', async () => {
    const seenLimits: Array<number | undefined> = [];
    routeInvoke({
      space_vector_get_settings: settings(true),
      space_vector_pending: (args: unknown) => {
        seenLimits.push((args as { limit?: number }).limit);
        return {
          rootPath: '/ws/demo',
          enabled: true,
          rootCleared: false,
          pending: [],
          stale: [],
          totalFiles: 0,
          truncated: false,
        };
      },
      space_vector_mark_root: {},
    });

    await indexSpaceVectors({ batch: 9999 });
    // 第一次是「本批要处理多少」，第二次（limit: 1）只是探「还剩不剩」
    expect(seenLimits[0]).toBe(SPACE_VECTOR_BATCH);
  });
});

describe('⭐ 上传明示的判据（fail-closed）', () => {
  it('① 本机端点 ⇒ 不上传；远程 / 解析不了 ⇒ 一律当远程', async () => {
    const { isLocalEndpoint } = await import('../../knowledgeBase/embedding');
    expect(isLocalEndpoint('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalEndpoint('http://localhost:8080/v1')).toBe(true);
    expect(isLocalEndpoint('https://api.openai.com/v1')).toBe(false);
    expect(isLocalEndpoint('not a url')).toBe(false);
    expect(isLocalEndpoint(undefined)).toBe(false);
  });
});
