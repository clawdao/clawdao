/**
 * unifiedSearch.test.tsx —— 2026-12-06「三种搜索合并」的行为守卫。
 *
 * 钉四件事：
 * 1. 文件名走 `search_files` **递归整根**（参数 root/query/limit）；
 * 2. 全文走唯一的 `searchContent`，截断提示如实显示；
 * 3. 语义默认关 ⇒ 不 embed、显示开启入口，回车才检索；
 * 4. 「前往」图标已换成箭头，不再是放大镜。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

import { UnifiedSearchBox } from '../UnifiedSearchBox';
import { GoToInput } from '../GoToInput';
import type { FsEntry } from '../../../store/slices/file.slice';

const mock = vi.hoisted(() => ({
  scope: 'space' as 'space' | 'current-app',
  invokeCalls: [] as Array<{ cmd: string; args?: Record<string, unknown> }>,
  searchFiles: [] as FsEntry[],
  content: {
    matches: [] as Array<{ path: string; line: number; text: string }>,
    stats: {
      scannedFiles: 10,
      matchedFiles: 1,
      truncated: false,
      truncatedBy: null as 'limit' | 'timeout' | 'files' | null,
      caseSensitive: true,
      regex: false,
    },
  },
  vectorEnabled: false,
  vectorCalls: [] as string[],
  opened: [] as string[],
}));

vi.mock('../index', () => ({
  useFileScope: () => mock.scope,
  useFileScopeState: () => ({ rootPath: '/ws/demo', currentPath: '.' }),
  useFileActions: () => ({ setCurrentPath: vi.fn(), loadDirectory: vi.fn() }),
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    mock.invokeCalls.push({ cmd, args });
    if (cmd === 'search_files') return mock.searchFiles;
    return null;
  }),
}));

vi.mock('../../../services/search/contentSearch', () => ({
  searchContent: vi.fn(async () => ({
    matches: mock.content.matches,
    stats: mock.content.stats,
  })),
}));

vi.mock('../../../services/space/spaceVector', () => ({
  fetchVectorSettings: vi.fn(async () => ({ enabled: mock.vectorEnabled })),
  fetchVectorStatus: vi.fn(async () => ({ vectorFileCount: 3 })),
  currentEmbeddingTarget: vi.fn(() => ({ name: '本机 ollama', isLocal: true })),
  setVectorEnabled: vi.fn(async (enabled: boolean) => {
    mock.vectorEnabled = enabled;
    mock.vectorCalls.push('set:' + enabled);
    return { enabled };
  }),
  indexSpaceVectors: vi.fn(async () => {
    mock.vectorCalls.push('build');
    return { indexedFiles: 1, indexedChunks: 1 };
  }),
  searchSpaceVectors: vi.fn(async () => {
    mock.vectorCalls.push('search');
    return { enabled: true, hits: [] };
  }),
}));

function entry(name: string, ext: string): FsEntry {
  return {
    name, path: `docs/${name}`, is_dir: false, size: 3,
    modified_at: '2026-12-06T00:00:00Z', extension: ext,
  };
}

function mount() {
  return render(<UnifiedSearchBox onOpenFile={(p) => mock.opened.push(p)} />);
}

async function type(q: string) {
  fireEvent.change(screen.getByTestId('unified-search-input'), { target: { value: q } });
}

beforeEach(() => {
  mock.scope = 'space';
  mock.vectorEnabled = false;
  mock.invokeCalls = [];
  mock.vectorCalls = [];
  mock.opened = [];
  mock.searchFiles = [entry('notes.md', 'md'), entry('index.ts', 'ts')];
  mock.content.matches = [{ path: 'docs/notes.md', line: 12, text: '命中这一行' }];
  mock.content.stats.truncated = false;
  mock.content.stats.truncatedBy = null;
});

describe('统一搜索框', () => {
  it('⭐ 文件名递归搜整个 root（search_files 参数 lock 住）', async () => {
    mount();
    await type('notes');
    await waitFor(() => {
      expect(mock.invokeCalls.some((c) => c.cmd === 'search_files')).toBe(true);
    });
    expect(mock.invokeCalls.find((c) => c.cmd === 'search_files')?.args).toEqual({
      root: '/ws/demo', query: 'notes', limit: 100,
    });
    expect((await screen.findAllByTestId('search-name-hit')).length).toBeGreaterThan(0);
  });

  it('⭐ 全部 / 文档 / 代码 筛选保留在当前分组', async () => {
    mount();
    await type('notes');
    await screen.findAllByTestId('search-name-hit');
    fireEvent.click(screen.getByTestId('search-tab-name'));
    expect(screen.getAllByTestId('search-name-hit')).toHaveLength(2);
    fireEvent.click(within(screen.getByTestId('search-name-filters')).getByText('代码'));
    expect(screen.getAllByTestId('search-name-hit')).toHaveLength(1);
    expect(screen.getByText('index.ts')).toBeTruthy();
  });

  it('⭐ 全文分组显示命中与截断提示，点结果能打开文件', async () => {
    mock.content.stats.truncated = true;
    mock.content.stats.truncatedBy = 'limit';
    mount();
    await type('命中');
    fireEvent.click(screen.getByTestId('search-tab-full'));
    expect(await screen.findByTestId('search-full-hit')).toBeTruthy();
    expect(screen.getByText('命中太多，只显示前一部分')).toBeTruthy();
    fireEvent.click(screen.getByTestId('search-full-hit'));
    expect(mock.opened).toEqual(['docs/notes.md']);
  });

  it('⭐ 语义默认关：不 embed，显示开启入口；开启后才调一次模型', async () => {
    mount();
    await type('工厂');
    fireEvent.click(screen.getByTestId('search-tab-vector'));
    expect(await screen.findByTestId('search-vector-enable')).toBeTruthy();
    expect(mock.vectorCalls).not.toContain('search');
    fireEvent.click(screen.getByTestId('search-vector-enable'));
    await waitFor(() => expect(mock.vectorCalls).toContain('set:true'));
  });

  it('⭐ 回车才触发语义检索（打字过程不 embed）', async () => {
    mock.vectorEnabled = true;
    mount();
    await type('工厂');
    await new Promise((r) => setTimeout(r, 350));
    expect(mock.vectorCalls).not.toContain('search');
    fireEvent.keyDown(screen.getByTestId('unified-search-input'), { key: 'Enter' });
    await waitFor(() => expect(mock.vectorCalls).toContain('search'));
  });

  it('⭐⭐ 结果浮层拉长：「全部」分组一次展示更多条，不再卡在 320px', async () => {
    mock.searchFiles = Array.from({ length: 12 }, (_, i) => entry(`note-${i}.md`, 'md'));
    mount();
    await type('note');
    const results = await screen.findByTestId('unified-search-results');
    expect(results.className).toContain('max-h-[70vh]');
    expect(results.className).not.toContain('max-h-80');
    await waitFor(() => {
      expect(screen.getAllByTestId('search-name-hit')).toHaveLength(8);
    });
  });

  it('⭐ current-app scope 下语义分组明确提示只在空间可用', async () => {
    mock.scope = 'current-app';
    mount();
    await type('工厂');
    fireEvent.click(screen.getByTestId('search-tab-vector'));
    expect(screen.getByText('语义检索只在「空间」可用。')).toBeTruthy();
    expect(mock.vectorCalls).not.toContain('search');
  });
});

describe('前往图标', () => {
  it('⭐ 放大镜已换成斜向右上方的箭头', () => {
    const { container } = render(<GoToInput />);
    expect(container.querySelector('[data-icon="goto-arrow-up-right"]')).toBeTruthy();
    expect(container.querySelector('[data-icon="goto-magnifier"]')).toBeNull();
    expect(container.querySelector('[data-icon="goto-arrow"]')).toBeNull();
  });
});
