/**
 * quick-switcher.test.tsx —— plan 166 W1-5 命令面板（文件 + 标签 + 命令 三类）（2026-12-05）。
 *
 * plan §2 D9 / §5 守卫：「命令面板三类结果」。这里守的是用户真正会用到的那几条：
 *
 * 1. **三类结果都真的出现**（文件 / 标签 / 命令），且有分组标题；
 * 2. 选中命令**真的执行**并关面板；
 * 3. 选中标签 ⇒ 结果集换成**带这个标签的文件**（不是跳到一个不存在的「标签页」）；
 * 4. **Esc 先退标签筛选、再关面板** —— 否则一按 Esc 就把整块上下文丢了；
 *    ⭐ 首跑抓到真缺陷：点完标签焦点离开输入框，Esc 直接失效（已修，容器层接 Esc + 归还焦点）；
 * 5. 选中文件 / 目录的既有行为没变（预览 / 进目录 / 记最近）；
 * 6. **非 space scope 不加载标签**（`space_tags` 只对空间根生效，别把「查不到」显示成「没有标签」）；
 * 7. `filesTruncated` 如实提示；
 * 8. 键盘 ↓ + Enter 选中的是第二项。
 *
 * ## fixture 约定
 *
 * 三个类共用一个查询词 `alpha`（文件 `alpha.md` / 标签 `alpha` / 命令 `alpha 刷新`），
 * 否则「三类同时出现」根本构造不出来 —— 命令与标签都按查询词过滤。
 * 文件的 `name` 与 `path` 故意不同（`alpha.md` / `notes/alpha.md`），
 * 免得同一段文字渲染两次把断言变成「找到多个」。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { QuickSwitcher, type QuickCommand } from '../QuickSwitcher';
import * as spaceLinks from '../../../services/space/spaceLinks';
import type { SpaceTagEntry } from '../../../services/space/spaceLinks';

const mockSetCurrentPath = vi.fn();
const mockSetPreviewFile = vi.fn();
const mockLoadDirectory = vi.fn();
const mockRecordRecent = vi.fn();
const mockInvoke = vi.fn();
let mockScope: 'space' | 'current-app' = 'space';

vi.mock('../index', () => ({
  useFileActions: () => ({
    setCurrentPath: mockSetCurrentPath,
    setPreviewFile: mockSetPreviewFile,
    loadDirectory: mockLoadDirectory,
  }),
  useFileScope: () => mockScope,
  useFileScopeState: () => ({ rootPath: '/ws/demo', currentPath: '.' }),
}));

vi.mock('../../../services/tauri', () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));

vi.mock('../recentFiles', () => ({
  getRecentFiles: () => [],
  recordRecentFile: (...args: unknown[]) => mockRecordRecent(...args),
}));

vi.mock('../../../services/space/spaceLinks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceLinks')>();
  return { ...actual, fetchTags: vi.fn() };
});

const mockTags = vi.mocked(spaceLinks.fetchTags);

function tag(over: Partial<SpaceTagEntry> = {}): SpaceTagEntry {
  return {
    tag: 'alpha',
    count: 2,
    files: ['notes/one.md', 'sub/two.md'],
    filesTruncated: false,
    ...over,
  };
}

function fileEntry(over: Record<string, unknown> = {}) {
  return {
    name: 'alpha.md',
    path: 'notes/alpha.md',
    is_dir: false,
    size: 0,
    modified_at: '',
    extension: 'md',
    ...over,
  };
}

const mockRunRefresh = vi.fn();
const mockRunTrash = vi.fn();
const COMMANDS: QuickCommand[] = [
  { id: 'refresh', label: 'alpha 刷新', run: mockRunRefresh },
  { id: 'trash', label: '打开垃圾箱', hint: '30 天内可还原', run: mockRunTrash },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockScope = 'space';
  mockTags.mockResolvedValue({ rootPath: '/ws/demo', fileCount: 2, tags: [tag()] });
  mockInvoke.mockResolvedValue([fileEntry()]);
});

async function search(text: string) {
  const input = screen.getByPlaceholderText(/搜文件/);
  await userEvent.clear(input);
  await userEvent.type(input, text);
  return input;
}

describe('QuickSwitcher —— 三类结果', () => {
  it('⭐ 文件 / 标签 / 命令三类都出现，且有分组标题', async () => {
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('标签')).toBeTruthy());
    expect(screen.getByText('命令')).toBeTruthy();
    // 文件（来自 search_files）
    expect(screen.getByText('alpha.md')).toBeTruthy();
    expect(screen.getByText('notes/alpha.md')).toBeTruthy();
    // 标签
    expect(screen.getByText('alpha')).toBeTruthy();
    expect(screen.getByText('2 个文件')).toBeTruthy();
    // 命令
    expect(screen.getByText('alpha 刷新')).toBeTruthy();
  });

  it('⭐ 选中命令真的执行并关面板', async () => {
    const onClose = vi.fn();
    render(<QuickSwitcher onClose={onClose} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha 刷新')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha 刷新'));
    expect(mockRunRefresh).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('⭐ 选中标签 ⇒ 结果集换成带这个标签的文件（不再跑文件名搜索）', async () => {
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('#alpha')).toBeTruthy());
    expect(screen.getByText('one.md')).toBeTruthy();
    expect(screen.getByText('notes/one.md')).toBeTruthy();
    expect(screen.getByText('two.md')).toBeTruthy();
    // 文件名搜索的结果（alpha.md）已经不在了 ⇒ 结果集确实被换掉了。
    expect(screen.queryByText('alpha.md')).toBeNull();
    // 选中标签后不再跑文件名搜索（结果集完全来自 space_tags）⇒ 只有那一次调用。
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it('⭐ filesTruncated 如实提示', async () => {
    mockTags.mockResolvedValue({
      rootPath: '/ws/demo',
      fileCount: 99,
      tags: [tag({ count: 99, files: ['one.md'], filesTruncated: true })],
    });
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText(/只列出前一部分/)).toBeTruthy());
  });

  it('⭐ Esc 先退标签筛选，不会直接关面板（点完标签焦点已离开输入框）', async () => {
    const onClose = vi.fn();
    render(<QuickSwitcher onClose={onClose} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('#alpha')).toBeTruthy());
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('#alpha')).toBeNull());
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('⭐ 焦点不在输入框时 Esc 仍然生效（点面板空白处之后）', async () => {
    const onClose = vi.fn();
    render(<QuickSwitcher onClose={onClose} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('#alpha')).toBeTruthy());
    // 把焦点从输入框上拿走（点在面板底部的说明文字上，不会关面板）。
    await userEvent.click(screen.getByText('↑↓ 选择'));
    expect(document.activeElement).not.toBe(screen.getByPlaceholderText(/搜文件/));
    await userEvent.keyboard('{Escape}');
    // 先退标签筛选，不关面板。
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('#alpha')).toBeNull());
  });

  it('⭐ 手动改查询会退出标签筛选（否则用户以为在搜全部）', async () => {
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha'));
    await waitFor(() => expect(screen.getByText('#alpha')).toBeTruthy());
    await userEvent.type(screen.getByPlaceholderText(/搜文件/), 'x');
    await waitFor(() => expect(screen.queryByText('#alpha')).toBeNull());
  });
});

describe('QuickSwitcher —— 既有行为没变', () => {
  it('选中文件 ⇒ 预览 + 记最近 + 关面板', async () => {
    const onClose = vi.fn();
    render(<QuickSwitcher onClose={onClose} commands={[]} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha.md')).toBeTruthy());
    await userEvent.click(screen.getByText('alpha.md'));
    expect(mockSetPreviewFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/alpha.md' }),
    );
    expect(mockRecordRecent).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/alpha.md' }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('选中目录 ⇒ 进目录而不是预览', async () => {
    mockInvoke.mockResolvedValue([
      fileEntry({ name: 'notes', path: 'sub/notes', is_dir: true, extension: null }),
    ]);
    render(<QuickSwitcher onClose={() => {}} commands={[]} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('notes')).toBeTruthy());
    await userEvent.click(screen.getByText('notes'));
    expect(mockSetCurrentPath).toHaveBeenCalledWith('sub/notes');
    expect(mockLoadDirectory).toHaveBeenCalledWith({ rootPath: '/ws/demo', path: 'sub/notes' });
    expect(mockSetPreviewFile).not.toHaveBeenCalled();
  });

  it('⭐ 非 space scope 不加载标签（space_tags 只对空间根生效）', async () => {
    mockScope = 'current-app';
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha.md')).toBeTruthy());
    expect(mockTags).not.toHaveBeenCalled();
    expect(screen.queryByText('标签')).toBeNull();
  });

  it('标签取不到 ⇒ 不影响文件与命令（这一类直接不出现）', async () => {
    mockTags.mockRejectedValue(new Error('not space root'));
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('alpha.md')).toBeTruthy());
    expect(screen.getByText('alpha 刷新')).toBeTruthy();
    expect(screen.queryByText('标签')).toBeNull();
  });

  it('⭐ 键盘 ↓ + Enter 选中第二项', async () => {
    mockInvoke.mockResolvedValue([
      fileEntry({ name: 'alpha.md', path: 'notes/alpha.md' }),
      fileEntry({ name: 'beta.md', path: 'notes/beta.md' }),
    ]);
    mockTags.mockResolvedValue({ rootPath: '/ws/demo', fileCount: 2, tags: [] });
    render(<QuickSwitcher onClose={() => {}} commands={[]} />);
    await search('alpha');
    await waitFor(() => expect(screen.getByText('beta.md')).toBeTruthy());
    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');
    expect(mockSetPreviewFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/beta.md' }),
    );
  });

  it('没匹配 ⇒ 如实说三类都没有', async () => {
    mockInvoke.mockResolvedValue([]);
    mockTags.mockResolvedValue({ rootPath: '/ws/demo', fileCount: 0, tags: [] });
    render(<QuickSwitcher onClose={() => {}} commands={COMMANDS} />);
    await search('zzz');
    await waitFor(() =>
      expect(screen.getByText(/没有匹配的文件 \/ 标签 \/ 命令/)).toBeTruthy(),
    );
  });
});
