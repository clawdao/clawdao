/**
 * batch-move.test.tsx — 批量「移动到…」。
 *
 * 多选早就有了（树 ctrl/cmd-click、列表 ctrl/shift），「删除所选」也已成立，
 * 缺的是把选中项**整体搬进某个文件夹**。这条链路的风险全在边界上：
 *
 *   1. 嵌套选择只搬最外层 —— 和 deleteFiles 同一条规则，否则子路径 NotFound。
 *   2. 不能把文件夹搬进它自己 / 子孙 —— 否则目录树成环。
 *   3. **绝不覆盖** —— `fs::rename` 在 POSIX 上目标存在时会静默覆盖；
 *      所以先 `get_metadata` 探测，只有它 **抛错**（目标不存在）才继续。
 *
 * ⚠️ mock 的关键口径：`get_metadata` 对**未知路径必须 throw**。默认返回
 *    null/resolve 的话，所有目标都会被误判成「已存在」，用例会以「一项都
 *    没搬」的方式全绿 —— 这正是这组守卫要防的假通过。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  /** path → 该目录下的条目。没配的路径返回空目录。 */
  listings: {} as Record<string, FsEntry[]>,
  /** 这些绝对相对路径「已存在」（get_metadata resolve）；其余一律 throw。 */
  existing: [] as string[],
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    mock.calls.push({ cmd, ...args });
    if (cmd === 'list_directory') {
      const path = typeof args?.path === 'string' ? args.path : '.';
      return mock.listings[path] ?? [];
    }
    if (cmd === 'get_metadata') {
      const path = typeof args?.path === 'string' ? args.path : '';
      if (mock.existing.includes(path)) return { size: 0 };
      // ⚠️ 目标不存在 = 抛错（真后端行为）。绝不能默认 resolve。
      throw new Error(`not found: ${path}`);
    }
    return null;
  }),
}));

vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));

vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
}));

function dir(name: string, path = name): FsEntry {
  return { name, path, is_dir: true, size: 0, modified_at: '2026-11-09T00:00:00Z', extension: null };
}

function file(name: string, path = name): FsEntry {
  return { name, path, is_dir: false, size: 3, modified_at: '2026-11-09T00:00:00Z', extension: 'md' };
}

function mountDock() {
  const store = configureStore({
    reducer: {
      file: fileReducer,
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
    },
  });
  store.dispatch(setRootPath({ scope: 'space', path: ROOT }));
  render(
    <Provider store={store}>
      <FileManager embedded scope="space" />
    </Provider>,
  );
  return store;
}

async function treeRow(path: string): Promise<HTMLElement> {
  let el: Element | null = null;
  await waitFor(() => {
    el = document.querySelector(`[data-tree-path="${path}"]`);
    expect(el).not.toBeNull();
  });
  return el as unknown as HTMLElement;
}

/** ctrl-click 一个文件行（整行有 onClick）。 */
async function selectFile(path: string) {
  fireEvent.click(await treeRow(path), { ctrlKey: true });
}

/** ctrl-click 一个文件夹 —— 只有名字 span 带 ctrl 选中分支。 */
async function selectDir(path: string) {
  const rowEl = await treeRow(path);
  const name = rowEl.querySelector('span.truncate.flex-1') as HTMLElement;
  fireEvent.click(name, { ctrlKey: true });
}

/** 不带修饰键点文件夹名 = 展开/收起。 */
async function toggleDir(path: string) {
  const rowEl = await treeRow(path);
  const name = rowEl.querySelector('span.truncate.flex-1') as HTMLElement;
  fireEvent.click(name);
}

async function openMoveDialog() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /^移动到…$/ }));
  await screen.findByTestId('move-current-dir');
  return user;
}

function renameCalls() {
  return mock.calls.filter((c) => c.cmd === 'rename_entry');
}

function metadataCalls() {
  return mock.calls.filter((c) => c.cmd === 'get_metadata');
}

describe('批量移动', () => {
  beforeEach(() => {
    mock.listings = {
      '.': [dir('docs'), dir('assets'), file('a.md'), file('b.md')],
      docs: [],
      assets: [],
    };
    mock.existing = [];
    mock.calls = [];
    vi.clearAllMocks();
  });

  it('工具条在多选后出现「移动到…」入口', async () => {
    mountDock();
    await selectFile('a.md');

    expect(await screen.findByText('已选择 1 项')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^移动到…$/ })).toBeTruthy();
  });

  it('打开对话框只列子文件夹，不列文件', async () => {
    mountDock();
    await selectFile('a.md');
    await openMoveDialog();

    // 当前位置从文件列表的 currentPath（根）开始
    expect(screen.getByTestId('move-current-dir').textContent).toContain('根目录');
    expect(screen.getByTestId('move-dir-docs')).toBeTruthy();
    expect(screen.getByTestId('move-dir-assets')).toBeTruthy();
    // 文件不是目的地
    expect(screen.queryByTestId('move-dir-a.md')).toBeNull();

    // 列目录用的是同一个 root 口径
    expect(mock.calls).toContainEqual({ cmd: 'list_directory', root: ROOT, path: '.' });
  });

  it('逐项调用 rename_entry：导航进子目录后确认，每一项都用正确的 root/oldPath/newPath', async () => {
    mountDock();
    await selectFile('a.md');
    await selectFile('b.md');
    expect(await screen.findByText('已选择 2 项')).toBeTruthy();

    const user = await openMoveDialog();
    await user.click(screen.getByTestId('move-dir-assets'));
    expect(screen.getByTestId('move-current-dir').textContent).toContain('assets');

    await user.click(screen.getByRole('button', { name: '移动到此处' }));

    await waitFor(() => {
      expect(renameCalls()).toHaveLength(2);
    });
    expect(renameCalls()).toContainEqual({
      cmd: 'rename_entry',
      root: ROOT,
      oldPath: 'a.md',
      newPath: 'assets/a.md',
    });
    expect(renameCalls()).toContainEqual({
      cmd: 'rename_entry',
      root: ROOT,
      oldPath: 'b.md',
      newPath: 'assets/b.md',
    });

    // 成功之后：选择清空、对话框关闭
    await waitFor(() => {
      expect(screen.queryByText('已选择 2 项')).toBeNull();
    });
    expect(screen.queryByRole('button', { name: '移动到此处' })).toBeNull();
  });

  it('嵌套选择只搬最外层', async () => {
    mountDock();
    mock.listings.docs = [dir('sub', 'docs/sub'), file('c.md', 'docs/c.md')];

    await selectDir('docs');
    await toggleDir('docs'); // 展开
    await selectDir('docs/sub');
    expect(await screen.findByText('已选择 2 项')).toBeTruthy();

    const user = await openMoveDialog();
    await user.click(screen.getByTestId('move-dir-assets'));
    await user.click(screen.getByRole('button', { name: '移动到此处' }));

    await waitFor(() => {
      expect(renameCalls()).toHaveLength(1);
    });
    expect(renameCalls()[0]).toEqual({
      cmd: 'rename_entry',
      root: ROOT,
      oldPath: 'docs',
      newPath: 'assets/docs',
    });
    // 子路径一次都没出现 —— 它随父目录一起走了
    expect(renameCalls().some((c) => String(c.oldPath).startsWith('docs/'))).toBe(false);
  });

  it('拒绝把选中的文件夹移动到它自己 / 它的内部', async () => {
    mountDock();
    mock.listings.docs = [dir('sub', 'docs/sub')];

    await selectDir('docs');
    const user = await openMoveDialog();

    // 进入选中的文件夹本身 —— 允许浏览，但确认必须被禁用
    await user.click(screen.getByTestId('move-dir-docs'));
    expect(screen.getByTestId('move-current-dir').textContent).toContain('docs');
    expect(screen.getByText('不能移动到选中的文件夹或其内部')).toBeTruthy();

    const confirmBtn = screen.getByRole('button', { name: '移动到此处' }) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // 再点一次也发不出请求
    fireEvent.click(confirmBtn);
    expect(renameCalls()).toHaveLength(0);
  });

  it('目标已存在时拒绝并**不覆盖**（不再调用 rename_entry）', async () => {
    mountDock();
    mock.existing = ['docs/a.md'];

    await selectFile('a.md');
    const user = await openMoveDialog();
    await user.click(screen.getByTestId('move-dir-docs'));
    await user.click(screen.getByRole('button', { name: '移动到此处' }));

    expect(await screen.findByText(/目标已存在，未覆盖/)).toBeTruthy();

    // 探测用的是 root + 相对目标路径
    expect(metadataCalls()).toContainEqual({
      cmd: 'get_metadata',
      root: ROOT,
      path: 'docs/a.md',
    });
    // 最要紧的一条：目标已存在时，rename_entry 一次都不能发
    // （POSIX 的 rename 会静默覆盖别人同名的文件）
    expect(renameCalls()).toHaveLength(0);
    // 失败时对话框留着，用户能换个目录再试
    expect(screen.getByRole('button', { name: '移动到此处' })).toBeTruthy();
  });

  it('Esc 关闭对话框', async () => {
    mountDock();
    await selectFile('a.md');
    await openMoveDialog();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('move-current-dir')).toBeNull();
    });
    // 对话框关掉但选择还在：用户只是反悔了，不是要取消选择
    expect(screen.getByText('已选择 1 项')).toBeTruthy();
  });
});
