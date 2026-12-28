/**
 * trash-panel.test.tsx —— plan 166 W0-4 垃圾箱面板（2026-12-05）。
 *
 * ⭐ 这个面板在 W0-4 之前**从未被渲染过**（用户看不到的东西等于没做）。
 * 这里守的是「用户真正会看到 / 点到」的那几条：
 *
 * 1. **保留期 / 占用 / 条数来自 sidecar，不写死 30**（plan §6 判据 9）；
 * 2. 还原 / 彻底删除点下去**真的调**对应命令，并让文件树刷新（`onChanged`）；
 * 3. **一键清空必须二次确认**（不可还原 —— 点一下就清空是事故）；
 * 4. 实体已丢失 ⇒ 还原按钮禁用（不让用户点了才报错）；
 * 5. 加载失败 / 还原被拒（原位置已存在）⇒ 显示错误，**不许白屏**。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TrashPanel } from '../FileOperations/TrashPanel';
import * as trashService from '../../../services/space/trash';
import type { TrashEntry, TrashListResult } from '../../../services/space/trash';

// formatBytes 用真实现（它也是用户会看到的字符串），只把四条命令换成桩
vi.mock('../../../services/space/trash', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/space/trash')>();
  return {
    ...actual,
    listTrash: vi.fn(),
    restoreTrashEntry: vi.fn(),
    deleteTrashEntry: vi.fn(),
    emptyTrash: vi.fn(),
  };
});

const ROOT = '/ws/demo';

const mockListTrash = vi.mocked(trashService.listTrash);
const mockRestoreTrashEntry = vi.mocked(trashService.restoreTrashEntry);
const mockDeleteTrashEntry = vi.mocked(trashService.deleteTrashEntry);
const mockEmptyTrash = vi.mocked(trashService.emptyTrash);

function entry(over: Partial<TrashEntry> = {}): TrashEntry {
  return {
    id: 'trash-1',
    original_path: 'notes/a.md',
    trash_path: '.trash/1700000000000-abcd1234-a.md',
    size: 1024,
    content_hash: 'hash',
    deleted_at: '2026-12-05T10:00:00Z',
    exists: true,
    is_dir: false,
    ...over,
  };
}

function result(over: Partial<TrashListResult> = {}): TrashListResult {
  const entries = over.entries ?? [entry()];
  return {
    entries,
    purged: 0,
    retention_days: 30,
    total_bytes: entries.reduce((s, e) => s + e.size, 0),
    count: entries.length,
    ...over,
  };
}

function mount(onChanged = vi.fn()) {
  render(<TrashPanel rootPath={ROOT} onClose={vi.fn()} onChanged={onChanged} />);
  return { onChanged };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListTrash.mockResolvedValue(result());
  mockRestoreTrashEntry.mockResolvedValue({ restored_path: 'notes/a.md' });
  mockDeleteTrashEntry.mockResolvedValue({ bytes: 1024 });
  mockEmptyTrash.mockResolvedValue({ count: 1, bytes: 1024 });
});

describe('TrashPanel —— 用户真正会看到的东西', () => {
  it('⭐ 保留期 / 占用 / 条数来自 sidecar，不写死 30', async () => {
    mockListTrash.mockResolvedValue(
      result({
        entries: [entry(), entry({ id: 'trash-2', original_path: 'docs', is_dir: true, size: 1024 })],
        retention_days: 45,
        total_bytes: 2048,
        count: 2,
      }),
    );
    mount();

    expect(await screen.findByTestId('trash-panel')).toBeTruthy();
    // 45 天是真的从 sidecar 来的 ⇒ 面板里不能出现写死的 30
    expect(within(screen.getByTestId('trash-panel')).getByText('45')).toBeTruthy();
    expect(screen.queryByText('30')).toBeNull();
    // 占用走 formatBytes 的真实实现
    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy(); // 共 2 项
    expect(mockListTrash).toHaveBeenCalledWith(ROOT);
  });

  it('本次顺手清掉了超期条目 ⇒ 如实显示', async () => {
    mockListTrash.mockResolvedValue(result({ purged: 3 }));
    mount();
    expect(await screen.findByText(/本次已清除 3 项超期条目/)).toBeTruthy();
  });

  it('条目显示原路径 / 大小 / 删除时间，目录与文件图标不同', async () => {
    mockListTrash.mockResolvedValue(
      result({ entries: [entry(), entry({ id: 'trash-2', original_path: 'docs', is_dir: true })] }),
    );
    mount();

    expect(await screen.findByText(/notes\/a\.md/)).toBeTruthy();
    expect(screen.getByText(/📄 notes\/a\.md/)).toBeTruthy();
    expect(screen.getByText(/📁 docs/)).toBeTruthy();
    expect(screen.getAllByText(/2026-12-05 10:00:00/).length).toBe(2);
  });

  it('⭐ 还原 ⇒ 调 mockRestoreTrashEntry(root, id) + 通知文件树刷新 + 重新加载', async () => {
    const onChanged = vi.fn();
    mount(onChanged);
    await screen.findByText(/notes\/a\.md/);

    await userEvent.click(screen.getByRole('button', { name: '还原' }));

    await waitFor(() => expect(mockRestoreTrashEntry).toHaveBeenCalledWith(ROOT, 'trash-1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    // 初次加载 + 还原后重载
    await waitFor(() => expect(mockListTrash).toHaveBeenCalledTimes(2));
  });

  it('彻底删除 ⇒ 调 mockDeleteTrashEntry(root, id)', async () => {
    mount();
    await screen.findByText(/notes\/a\.md/);

    await userEvent.click(screen.getByRole('button', { name: '彻底删除' }));

    await waitFor(() => expect(mockDeleteTrashEntry).toHaveBeenCalledWith(ROOT, 'trash-1'));
    expect(mockEmptyTrash).not.toHaveBeenCalled();
  });

  it('⭐ 一键清空必须二次确认（点一下不许真的清空）', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText(/notes\/a\.md/);

    await user.click(screen.getByRole('button', { name: '一键清空' }));
    // 只出确认，不动命令
    expect(mockEmptyTrash).not.toHaveBeenCalled();
    expect(screen.getByText('清空后不可恢复，确定？')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '确认清空' }));
    await waitFor(() => expect(mockEmptyTrash).toHaveBeenCalledWith(ROOT));
  });

  it('二次确认可取消 ⇒ 不清空', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByText(/notes\/a\.md/);

    await user.click(screen.getByRole('button', { name: '一键清空' }));
    await user.click(screen.getByRole('button', { name: '取消' }));

    expect(mockEmptyTrash).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '一键清空' })).toBeTruthy();
  });

  it('空垃圾箱 ⇒ 明确说「空的」，一键清空禁用', async () => {
    mockListTrash.mockResolvedValue(result({ entries: [], total_bytes: 0, count: 0 }));
    mount();

    expect(await screen.findByText('垃圾箱是空的')).toBeTruthy();
    expect(screen.getByRole('button', { name: '一键清空' })).toBeDisabled();
  });

  it('实体已丢失 ⇒ 标出来且还原按钮禁用（不让用户点了才报错）', async () => {
    mockListTrash.mockResolvedValue(result({ entries: [entry({ exists: false })] }));
    mount();
    await screen.findByText(/notes\/a\.md/);

    expect(screen.getByText(/实体已丢失/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '还原' })).toBeDisabled();
    // 彻底删除仍然可用（清掉僵尸记录）
    expect(screen.getByRole('button', { name: '彻底删除' })).not.toBeDisabled();
  });

  it('⭐ 加载失败 ⇒ 显示错误，不白屏', async () => {
    mockListTrash.mockRejectedValue(new Error('空间根不存在'));
    mount();

    expect(await screen.findByText('空间根不存在')).toBeTruthy();
    expect(screen.getByText('垃圾箱是空的')).toBeTruthy();
  });

  it('⭐ 还原被拒（原位置已存在）⇒ 显示错误，条目还在，不静默', async () => {
    mockRestoreTrashEntry.mockRejectedValue(
      new Error('trash_restore: 原位置已有同名条目，拒绝覆盖（notes/a.md）'),
    );
    mount();
    await screen.findByText(/notes\/a\.md/);

    await userEvent.click(screen.getByRole('button', { name: '还原' }));

    expect(await screen.findByText(/原位置已有同名条目，拒绝覆盖/)).toBeTruthy();
    // 条目行还在（错误文案里也含这个路径 ⇒ 不能用 getByText 判存在）
    expect(screen.getByRole('button', { name: '还原' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '彻底删除' })).toBeTruthy();
  });
});
