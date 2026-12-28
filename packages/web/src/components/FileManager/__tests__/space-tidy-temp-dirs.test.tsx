/**
 * SpaceTidyTempDirs（临时目录页签）守卫 —— v1.0.38 / plan 166 §4.35–§4.36。
 *
 * ## 它守的是五件事
 *
 * 1. **删除只走 `deleteFiles`**（单一机制 ⇒ 进 `.trash/`，30 天可还原），不自己 invoke 删除；
 * 2. **受保护的目录默认不勾选**；「只选无受保护的」不碰它们；「全选」是用户显式动作；
 * 3. **体量如实**：磁盘真实文件数（含未进索引的）单独写出来；
 * 4. **必须二次确认**才真的删；
 * 5. ⭐ §4.36 —— 它是**页签内容**（不再是底部折叠块），页签标签要显示目录数。
 *
 * 组件只负责画，数据与动作在 `useTempDirs` ⇒ 这里用一个小壳把两者接起来测（真路径）。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import SpaceTidyTempDirs from '../SpaceTidyTempDirs';
import { useTempDirs } from '../useTempDirs';
import * as tempDirs from '../../../services/space/spaceTidyTempDirs';

const mockDispatch = vi.fn();
vi.mock('react-redux', () => ({ useDispatch: () => mockDispatch }));

const mockDeleteFiles = vi.fn((payload: unknown) => ({ type: 'file/deleteFiles', payload }));
vi.mock('../../../store/slices/file.slice', () => ({
  deleteFiles: (p: unknown) => mockDeleteFiles(p),
}));

// 读侧整体 mock（真值在 sidecar；这里只钉组件行为）
vi.mock('../../../services/space/spaceTidyTempDirs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/spaceTidyTempDirs')>();
  return { ...actual, fetchTempDirs: vi.fn() };
});

const mockFetch = vi.mocked(tempDirs.fetchTempDirs);

/** 把 hook 和组件接起来（面板里就是这么用的）。 */
function Harness(props: { onChanged?: () => void; onDone?: () => Promise<void> | void }) {
  const api = useTempDirs({ rootPath: '/ws/demo', ...props });
  return <SpaceTidyTempDirs {...api} />;
}

function dir(over: Partial<tempDirs.SpaceTempDirInfo> = {}): tempDirs.SpaceTempDirInfo {
  return {
    dir: 'outputs/.work',
    fileCount: 100,
    dirCount: 5,
    sizeBytes: 1024 * 1024,
    indexedCount: 42,
    protectedCount: 0,
    protectedSamples: [],
    exists: true,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDispatch.mockReset();
  mockDispatch.mockReturnValue({ unwrap: () => Promise.resolve() });
  mockFetch.mockResolvedValue({ ok: true, rootPath: '/ws/demo', dirs: [] });
});

describe('SpaceTidyTempDirs（临时目录页签）', () => {
  it('① 空间里没有临时目录 ⇒ 如实说「没有」，不假装', async () => {
    render(<Harness />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(screen.getByText(/空间里没有临时目录/)).toBeTruthy();
  });

  it('② ⭐ 体量如实：磁盘真实文件数与「没进索引」那部分分开写', async () => {
    mockFetch.mockResolvedValue({ ok: true, rootPath: '/ws/demo', dirs: [dir()] });
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('tidy-temp-dirs')).toBeTruthy());
    expect(screen.getByText(/磁盘 100 个文件/)).toBeTruthy();
    expect(screen.getByText(/其中 58 个没进索引/)).toBeTruthy();
  });

  it('③ ⭐ 受保护的目录：默认不勾选；「只选无受保护的」不碰它；「全选」才全勾', async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue({
      ok: true,
      rootPath: '/ws/demo',
      dirs: [
        dir({ dir: 'outputs/.work', protectedCount: 0 }),
        dir({
          dir: '每日科技/2026-12-01/raw',
          protectedCount: 2,
          protectedSamples: ['每日科技/2026-12-01/raw/a.md', '每日科技/2026-12-01/raw/b.md'],
        }),
      ],
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getAllByTestId('tidy-temp-dir-row')).toHaveLength(2));

    expect(screen.getByText(/含 2 个受保护文件/)).toBeTruthy();
    expect((screen.getByLabelText('选择目录 outputs/.work') as HTMLInputElement).checked).toBe(false);

    await user.click(screen.getByRole('button', { name: '只选无受保护的' }));
    expect((screen.getByLabelText('选择目录 outputs/.work') as HTMLInputElement).checked).toBe(true);
    expect(
      (screen.getByLabelText('选择目录 每日科技/2026-12-01/raw') as HTMLInputElement).checked,
    ).toBe(false);

    // ⭐ 用户显式「全选」⇒ 连受保护的也勾（确认框会再报一次数）
    await user.click(screen.getByTestId('tidy-temp-dirs-select-all'));
    expect(
      (screen.getByLabelText('选择目录 每日科技/2026-12-01/raw') as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('④ ⭐⭐ 删除只走 deleteFiles（进垃圾箱），且必须二次确认', async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue({ ok: true, rootPath: '/ws/demo', dirs: [dir()] });
    const onChanged = vi.fn();
    const onDone = vi.fn(async () => {});
    render(<Harness onChanged={onChanged} onDone={onDone} />);
    await waitFor(() => expect(screen.getByTestId('tidy-temp-dirs')).toBeTruthy());

    await user.click(screen.getByLabelText('选择目录 outputs/.work'));
    expect(mockDeleteFiles).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('tidy-temp-dirs-trash'));
    expect(screen.getByText(/整棵移入垃圾箱（30 天内可还原），确定？/)).toBeTruthy();
    expect(mockDeleteFiles).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('tidy-temp-dirs-confirm'));
    await waitFor(() => expect(mockDeleteFiles).toHaveBeenCalledTimes(1));
    // ⭐ 删的是**目录路径**，走既有单一机制
    expect(mockDeleteFiles).toHaveBeenCalledWith({ rootPath: '/ws/demo', paths: ['outputs/.work'] });
    expect(onChanged).toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it('⑤ 磁盘上已经不在的目录 ⇒ 不可勾选，并如实说明', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      rootPath: '/ws/demo',
      dirs: [dir({ exists: false, fileCount: 0, sizeBytes: 0 })],
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('tidy-temp-dirs')).toBeTruthy());
    expect((screen.getByLabelText('选择目录 outputs/.work') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/磁盘上已经不在了/)).toBeTruthy();
  });

  it('⑥ 读侧失败 ⇒ 如实显示原因，不假装「没有临时目录」', async () => {
    mockFetch.mockResolvedValue({ ok: false, rootPath: '', dirs: [], error: '索引打不开' });
    render(<Harness />);
    await waitFor(() => expect(screen.getByText('索引打不开')).toBeTruthy());
  });
});
