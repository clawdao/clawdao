// @vitest-environment jsdom
/**
 * `components/FileManager/__tests__/plan124TreeIndent.test.tsx` —— plan 124 守卫（目录树）
 *
 * ⭐ 用户 2026-11-17 截图批注（图2「空间 › 目录」）：
 *   「1. **文件夹里的文件再往右排列，层级要明显**
 *      2. **前面的多选按钮去掉吧**」
 *
 * | ID | 断言 | 变异 |
 * |---|---|---|
 * | **G49** | 目录树里**不再渲染勾选框**（且不再 import `SelectionCheckbox`） | M49 |
 * | **G50** | **同深度**的文件行缩进 **>** 文件夹行缩进（渲染级实测 `padding-left`） | M50 |
 * | **G51** | 每深一层，缩进**至少 +20px**（层级要明显） | M51 |
 *
 * ⚠️ 为什么缩进判据要**渲染级实测**而不是源码级：
 *   缩进是「文件夹行 vs 文件行」**相对**关系 —— 只看某个常量断言不到
 *   「文件比同层文件夹更靠右」这件事 ⇒ 必须量真实 DOM 的 `padding-left`。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, within, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, {
  setRootPath,
  type FsEntry,
} from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  listing: [] as FsEntry[],
  docsChildren: [] as FsEntry[],
  calls: [] as Array<{ cmd: string; path?: string }>,
}));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string, args?: { path?: string }) => {
    mock.calls.push({ cmd, path: args?.path });
    if (cmd === 'list_directory') {
      if (args?.path === 'docs') return mock.docsChildren;
      return mock.listing;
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
  return { name, path, is_dir: true, size: 0, modified_at: '2026-11-17T00:00:00Z', extension: null };
}

function file(name: string, path = name): FsEntry {
  return { name, path, is_dir: false, size: 3, modified_at: '2026-11-17T00:00:00Z', extension: 'md' };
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
    <Provider store={store as any}>
      <FileManager embedded scope="space" />
    </Provider>,
  );
  return store;
}

/** 取树里某一行（`data-tree-path`）。 */
async function treeRow(path: string): Promise<HTMLElement> {
  let el: Element | null = null;
  await waitFor(() => {
    el = document.querySelector(`[data-tree-path="${path}"]`);
    expect(el).not.toBeNull();
  });
  return el as unknown as HTMLElement;
}

/** 实测缩进（px）—— 渲染后的真实 `padding-left`。 */
function indentOf(el: HTMLElement): number {
  return Number.parseFloat(el.style.paddingLeft || '0');
}

beforeEach(() => {
  mock.listing = [dir('docs'), file('a.md')];
  mock.docsChildren = [];
  mock.calls = [];
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

// ─────────────────────────────────────────────────────────────────────────────
// G49 · 树里没有勾选框
// ─────────────────────────────────────────────────────────────────────────────

describe('G49 —— 目录树里不再有勾选框', () => {
  it('⭐⭐ 文件行与文件夹行都不得渲染 checkbox', async () => {
    mountDock();

    const docs = await treeRow('docs');
    const a = await treeRow('a.md');

    expect(within(docs).queryByRole('checkbox')).toBeNull();
    expect(within(a).queryByRole('checkbox')).toBeNull();
  });

  it('⭐ 源码级：`DirectoryTree` 不再 import `SelectionCheckbox`', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { stripSourceComments } = await import('../../../test-utils/stripSourceComments');
    const src = stripSourceComments(
      readFileSync(join(__dirname, '..', 'DirectoryTree.tsx'), 'utf-8'),
    );
    expect(src).not.toContain('SelectionCheckbox');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G50 · 同深度的文件比文件夹更靠右
// ─────────────────────────────────────────────────────────────────────────────

describe('G50 —— 文件比同层文件夹再往右错开', () => {
  it('⭐⭐ 同深度的文件行缩进 > 文件夹行缩进（渲染级实测）', async () => {
    mountDock();

    const docs = await treeRow('docs');   // depth 1 · 文件夹
    const a = await treeRow('a.md');      // depth 1 · 文件

    const dirIndent = indentOf(docs);
    const fileIndent = indentOf(a);

    expect(dirIndent).toBeGreaterThan(0);
    expect(fileIndent).toBeGreaterThan(dirIndent);
  });

  it('⭐ 错开幅度要**看得出来**（≥ 16px，不是 1~2px 的摆设）', async () => {
    mountDock();

    const docs = await treeRow('docs');
    const a = await treeRow('a.md');

    expect(indentOf(a) - indentOf(docs)).toBeGreaterThanOrEqual(16);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G51 · 每层缩进至少 +20px
// ─────────────────────────────────────────────────────────────────────────────

describe('G51 —— 每深一层缩进至少 +20px（层级要明显）', () => {
  // ⭐ **同类比同类**：拿「depth2 的文件夹」比「depth1 的文件夹」，
  //   拿「depth2 的文件」比「depth1 的文件」。
  // ⚠️ 教训（ABAB M51 实测）：第一版拿 **depth2 的文件**去比 **depth1 的文件夹**
  //   ⇒ 差值里混进了「文件额外缩进 32px」⇒ 步进退化成 4px 时**量具照样绿**
  //   ⇒ 量具只证明它声称的那件事，这条判据必须**剥掉另一个变量**。
  beforeEach(() => {
    mock.docsChildren = [dir('sub', 'docs/sub'), file('inner.md', 'docs/inner.md')];
  });

  it('⭐⭐ 同为文件夹：depth2 比 depth1 至少多 20px', async () => {
    mountDock();

    const docs = await treeRow('docs');              // depth 1 · 文件夹
    fireEvent.click(within(docs).getByRole('button'));
    const sub = await treeRow('docs/sub');           // depth 2 · 文件夹

    expect(indentOf(sub) - indentOf(docs)).toBeGreaterThanOrEqual(20);
  });

  it('⭐⭐ 同为文件：depth2 比 depth1 至少多 20px', async () => {
    mountDock();

    const a = await treeRow('a.md');                 // depth 1 · 文件
    const docs = await treeRow('docs');
    fireEvent.click(within(docs).getByRole('button'));
    const inner = await treeRow('docs/inner.md');    // depth 2 · 文件

    expect(indentOf(inner) - indentOf(a)).toBeGreaterThanOrEqual(20);
  });
});
