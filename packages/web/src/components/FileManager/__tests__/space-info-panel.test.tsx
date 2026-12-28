/**
 * space-info-panel.test.tsx —— plan 166 W1-3 空间右栏（2026-12-05）。
 *
 * ⭐ 这个面板是 W1-3 的**全部用户可见部分** —— 查询层再对，用户看不到也等于没做。
 * 这里守的是「用户真正会看到 / 点到」的那几条：
 *
 * 1. 大纲 / 本文件标签 / 反向链接 / 出链 / 未解析链接 / 全空间标签**都真的渲染**；
 * 2. **未解析的链接要区分原因**（「目标还不存在」vs「逃出空间根」—— 后者是用户写错了）；
 * 3. **basename 歧义要标出来**（sidecar 取最短路径，不标用户会以为「就是它」）；
 * 4. **没进索引的文件不许显示成「空的」**（boot 不做首扫，这是真实会发生的状态）；
 * 5. 点反向链接 / 出链**真的调** `onOpenFile`；
 * 6. 读取失败 ⇒ 显示错误，**不许白屏**；
 * 7. 第一次打开会补一次索引扫描（`ensureSpaceIndexed`），不是每次查询都扫。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SpaceInfoPanel from '../SpaceInfoPanel';
import * as spaceLinks from '../../../services/space/spaceLinks';
import * as spaceRating from '../../../services/space/spaceRating';
import type {
  SpaceBacklinksResult,
  SpaceEdge,
  SpaceFileMetaResult,
  SpaceTagEntry,
} from '../../../services/space/spaceLinks';
import type { SpaceFileRating } from '../../../services/space/spaceRating';

vi.mock('../../../services/space/spaceLinks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceLinks')>();
  return {
    ...actual,
    ensureSpaceIndexed: vi.fn(),
    fetchBacklinks: vi.fn(),
    fetchFileMeta: vi.fn(),
    fetchTags: vi.fn(),
  };
});

vi.mock('../../../services/space/spaceRating', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceRating')>();
  return {
    ...actual,
    fetchFileRating: vi.fn(),
    rateFile: vi.fn(),
  };
});

const ROOT = '/ws/demo';

const mockEnsure = vi.mocked(spaceLinks.ensureSpaceIndexed);
const mockBacklinks = vi.mocked(spaceLinks.fetchBacklinks);
const mockMeta = vi.mocked(spaceLinks.fetchFileMeta);
const mockTags = vi.mocked(spaceLinks.fetchTags);
const mockFetchRating = vi.mocked(spaceRating.fetchFileRating);
const mockRate = vi.mocked(spaceRating.rateFile);

function edge(over: Partial<SpaceEdge> = {}): SpaceEdge {
  return {
    from: 'notes/a.md',
    to: 'target.md',
    kind: 'wiki',
    line: 3,
    target: 'target',
    ambiguous: false,
    candidates: [],
    ...over,
  };
}

function meta(over: Partial<SpaceFileMetaResult> = {}): SpaceFileMetaResult {
  return {
    rootPath: '/ws/demo',
    filePath: 'target.md',
    indexed: true,
    headings: [
      { level: 1, text: '一级标题', line: 1 },
      { level: 2, text: '二级标题', line: 9 },
    ],
    tags: ['项目', '想法'],
    ...over,
  };
}

function links(over: Partial<SpaceBacklinksResult> = {}): SpaceBacklinksResult {
  return {
    rootPath: '/ws/demo',
    filePath: 'target.md',
    indexed: true,
    backlinks: [edge()],
    outgoing: [edge({ from: 'target.md', to: 'notes/b.md', target: 'notes/b.md', kind: 'md' })],
    unresolvedOutgoing: [
      { from: 'target.md', target: '以后要写的', kind: 'wiki', line: 12, reason: 'missing' },
      { from: 'target.md', target: '../outside.md', kind: 'md', line: 13, reason: 'outside-root' },
    ],
    ...over,
  };
}

function tagsResult(tags: SpaceTagEntry[] = [{ tag: '项目', count: 2, files: ['a.md', 'b.md'], filesTruncated: false }]) {
  return { rootPath: '/ws/demo', fileCount: 2, tags };
}

function rating(over: Partial<SpaceFileRating> = {}): SpaceFileRating {
  return {
    filePath: 'target.md',
    rating: null,
    maturity: 'draft',
    frontmatterStatus: null,
    indexed: true,
    ...over,
  };
}

function mount(filePath: string | null = 'target.md', onOpenFile = vi.fn()) {
  render(<SpaceInfoPanel rootPath={ROOT} filePath={filePath} onClose={vi.fn()} onOpenFile={onOpenFile} />);
  return { onOpenFile };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockEnsure.mockResolvedValue(false);
  mockMeta.mockResolvedValue(meta());
  mockBacklinks.mockResolvedValue(links());
  mockTags.mockResolvedValue(tagsResult());
  mockFetchRating.mockResolvedValue(rating());
  mockRate.mockResolvedValue(rating({ rating: 'useful', maturity: 'reviewed' }));
});

describe('SpaceInfoPanel —— 用户真正会看到的东西', () => {
  it('⭐ 大纲 / 标签 / 反向链接 / 出链 / 未解析 / 全空间标签都真的渲染', async () => {
    mount();
    await waitFor(() => expect(screen.getByText('一级标题')).toBeTruthy());
    expect(screen.getByText('二级标题')).toBeTruthy();
    // 本文件标签与全空间标签都可能出现同一个标签 ⇒ 按区块取
    const fileTags = within(screen.getByTestId('space-info-file-tags'));
    expect(fileTags.getByText('#项目')).toBeTruthy();
    expect(fileTags.getByText('#想法')).toBeTruthy();
    expect(screen.getByText('notes/a.md')).toBeTruthy();
    expect(screen.getByText('notes/b.md')).toBeTruthy();
    expect(screen.getByText('以后要写的')).toBeTruthy();
    expect(screen.getByText('空间里的标签（1）')).toBeTruthy();
  });

  it('⭐ 未解析链接区分原因（目标不存在 vs 逃出空间根）', async () => {
    mount();
    await waitFor(() => expect(screen.getByText('以后要写的')).toBeTruthy());
    expect(screen.getByText('（目标还不存在）')).toBeTruthy();
    expect(screen.getByText('（逃出空间根）')).toBeTruthy();
  });

  it('⭐ basename 歧义如实标出（sidecar 取了最短路径）', async () => {
    mockBacklinks.mockResolvedValue(
      links({
        backlinks: [edge({ ambiguous: true, candidates: ['notes/a.md', 'deep/notes/a.md'] })],
      }),
    );
    mount();
    await waitFor(() => expect(screen.getByText(/同名文件有 2 个/)).toBeTruthy());
  });

  it('⭐ 没进索引的文件不许显示成「空的」', async () => {
    mockMeta.mockResolvedValue(meta({ indexed: false, headings: [], tags: [] }));
    mount();
    await waitFor(() => expect(screen.getByTestId('space-info-not-indexed')).toBeTruthy());
  });

  it('⭐ 点反向链接 / 出链真的调 onOpenFile', async () => {
    const user = userEvent.setup();
    const { onOpenFile } = mount();
    await waitFor(() => expect(screen.getByText('notes/a.md')).toBeTruthy());

    await user.click(screen.getByText('notes/a.md'));
    expect(onOpenFile).toHaveBeenCalledWith('notes/a.md');

    await user.click(screen.getByText('notes/b.md'));
    expect(onOpenFile).toHaveBeenCalledWith('notes/b.md');
  });

  it('⭐ 读取失败 ⇒ 显示错误，不白屏', async () => {
    mockBacklinks.mockRejectedValue(new Error('sidecar 挂了'));
    mount();
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain('sidecar 挂了');
  });

  it('⭐ 第一次打开会补一次索引扫描（不是每次查询都扫）', async () => {
    mount();
    await waitFor(() => expect(mockEnsure).toHaveBeenCalledTimes(1));
    expect(mockEnsure).toHaveBeenCalledWith();
  });

  it('⭐ 当前目录不是空间根 ⇒ 说清楚，而不是假的「还没进索引」', async () => {
    // sidecar 的越界报错（绝对路径不在空间根内）
    mockMeta.mockRejectedValue(new Error('space: filePath 必须在空间根之内：/elsewhere/a.md'));
    mount();
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain('当前目录不是「空间」根');
    expect(screen.queryByTestId('space-info-not-indexed')).toBeNull();
  });

  it('⭐ 传绝对路径给 sidecar（让它做边界判定），不是传相对路径', async () => {
    mount('notes/a.md');
    await waitFor(() => expect(mockMeta).toHaveBeenCalledWith('/ws/demo/notes/a.md'));
    expect(mockBacklinks).toHaveBeenCalledWith('/ws/demo/notes/a.md');
  });

  it('没有选中文件 ⇒ 提示而不是空白', () => {
    mount(null);
    expect(screen.getByText(/选中一个文件后显示/)).toBeTruthy();
    expect(mockMeta).not.toHaveBeenCalled();
  });

  it('换一个文件 ⇒ 重新查（不拿上一个文件的数据）', async () => {
    const { rerender } = render(
      <SpaceInfoPanel rootPath={ROOT} filePath="target.md" onClose={vi.fn()} onOpenFile={vi.fn()} />,
    );
    await waitFor(() => expect(mockMeta).toHaveBeenCalledWith('/ws/demo/target.md'));

    rerender(<SpaceInfoPanel rootPath={ROOT} filePath="other.md" onClose={vi.fn()} onOpenFile={vi.fn()} />);
    await waitFor(() => expect(mockMeta).toHaveBeenCalledWith('/ws/demo/other.md'));
  });
});

describe('SpaceInfoPanel —— 评价 / 成稿（plan 166 W2-3 / W2-4）', () => {
  it('⭐ 三个评价按钮真的渲染，且当前评价如实高亮', async () => {
    mockFetchRating.mockResolvedValue(rating({ rating: 'useful', maturity: 'reviewed' }));
    mount();
    const block = await screen.findByTestId('space-info-rating');
    expect(within(block).getByText('有用')).toBeTruthy();
    expect(within(block).getByText('无用')).toBeTruthy();
    expect(within(block).getByText('成稿')).toBeTruthy();
    // ⭐ maturity 由 sidecar 派生 ⇒ 面板如实显示「已过目」，不自己重算
    expect(within(block).getByText(/已过目/)).toBeTruthy();
    expect(within(block).getByText('有用').getAttribute('aria-pressed')).toBe('true');
    expect(within(block).getByText('成稿').getAttribute('aria-pressed')).toBe('false');
  });

  it('⭐ 点一个评价真的调 rateFile（传绝对路径 + 目标评价）', async () => {
    const user = userEvent.setup();
    mount();
    const block = await screen.findByTestId('space-info-rating');
    await user.click(within(block).getByText('成稿'));
    await waitFor(() => expect(mockRate).toHaveBeenCalledWith('/ws/demo/target.md', 'final'));
  });

  it('⭐ 再点一次已选中的评价 ⇒ 清除（传 null）', async () => {
    const user = userEvent.setup();
    mockFetchRating.mockResolvedValue(rating({ rating: 'useful', maturity: 'reviewed' }));
    mount();
    const block = await screen.findByTestId('space-info-rating');
    await user.click(within(block).getByText('有用'));
    await waitFor(() => expect(mockRate).toHaveBeenCalledWith('/ws/demo/target.md', null));
  });

  it('⭐ 评价成功后按 sidecar 返回值刷新（不自己猜 maturity）', async () => {
    const user = userEvent.setup();
    mockRate.mockResolvedValue(rating({ rating: 'final', maturity: 'final' }));
    mount();
    const block = await screen.findByTestId('space-info-rating');
    await user.click(within(block).getByText('成稿'));
    await waitFor(() => expect(within(block).getByText(/成稿只读/)).toBeTruthy());
  });

  it('⭐ 成稿来自 frontmatter（用户没点过）⇒ 说清楚来源', async () => {
    mockFetchRating.mockResolvedValue(
      rating({ rating: null, maturity: 'final', frontmatterStatus: 'final' }),
    );
    mount();
    const block = await screen.findByTestId('space-info-rating');
    expect(within(block).getByText(/status: final/)).toBeTruthy();
  });

  it('⭐ 评价失败 ⇒ 如实显示错误，不静默吞', async () => {
    const user = userEvent.setup();
    mockRate.mockRejectedValue(new Error('space_rate_file: 「target.md」还没进索引'));
    mount();
    const block = await screen.findByTestId('space-info-rating');
    await user.click(within(block).getByText('有用'));
    await waitFor(() =>
      expect(within(block).getByRole('alert').textContent).toContain('还没进索引'),
    );
  });

  it('⭐ 还没进索引 ⇒ 按钮禁用并说明原因（不许点了才报错）', async () => {
    mockFetchRating.mockResolvedValue(rating({ indexed: false }));
    mount();
    const block = await screen.findByTestId('space-info-rating');
    expect(within(block).getByText(/暂时不能评价/)).toBeTruthy();
    expect((within(block).getByText('有用') as HTMLButtonElement).disabled).toBe(true);
  });

  it('⭐ 评价区块与既有区块并存（不减少功能）', async () => {
    mount();
    await screen.findByTestId('space-info-rating');
    expect(screen.getByText('一级标题')).toBeTruthy();
    expect(screen.getByText('notes/a.md')).toBeTruthy();
  });
});
