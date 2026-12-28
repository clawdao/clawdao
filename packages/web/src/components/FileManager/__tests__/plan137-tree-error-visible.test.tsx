/**
 * plan137-tree-error-visible.test.tsx —— v1.0.36 / plan 137
 *
 * ## 守什么
 *
 * 旧实现（`DirectoryTree.tsx` 的 catch）只做两件事：
 *
 * ```ts
 * console.error('[DirectoryTree] list_directory 失败:', err);
 * setChildren([]);          // ⭐ 失败被渲染成「空目录」
 * ```
 *
 * ⇒ 用户看到的「空文件夹」其实可能是「**读不出来**」（路径不存在 / 权限拒绝 /
 *   请求超时）⇒ **故障是无声的**。
 *   （真机 2026-11-06：「执行之后，对应的文件夹始终无法打开了」——
 *    当时的修复只让 spinner 停下来，**错误依然看不见**。）
 *
 * ## 新契约
 *
 * | 情况 | 渲染 |
 * |---|---|
 * | 成功且非空 | 文件列表 |
 * | 成功但为空 | 「空目录」 |
 * | **失败** | **⚠️ 原因 + 「重试」按钮**（**不再**显示「空目录」） |
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, act, waitFor, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

const mock = vi.hoisted(() => ({
  listDirectory: vi.fn(async (_cmd: string, _args?: unknown): Promise<FsEntry[]> => []),
}));

vi.mock('../../../services/tauri', () => ({
  invoke: mock.listDirectory,
}));

vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));

vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
}));

function file(name: string): FsEntry {
  return {
    name,
    path: `${ROOT}/${name}`,
    is_dir: false,
    size: 3,
    modified_at: '2026-11-21T00:00:00.000Z',
    extension: 'md',
  };
}

function mountFileManager() {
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

function treePanel(): HTMLElement {
  const panel = document.querySelector('[data-testid="file-tree-panel"]');
  if (!panel) throw new Error('找不到文件树面板');
  return panel as HTMLElement;
}

/** 根节点的展开/折叠按钮（根默认展开）。 */
function rootToggleButton(): HTMLButtonElement {
  const row = document.querySelector('[data-tree-path]');
  const btn = row?.querySelector('button');
  if (!btn) throw new Error('找不到树节点的展开按钮');
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  mock.listDirectory.mockReset();
  mock.listDirectory.mockResolvedValue([file('a.md')]);
  // 失败路径会 `console.error` ⇒ 静音，免得污染测试输出。
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plan 137 —— 目录树的失败必须**可见**', () => {
  it('⭐⭐ 请求失败 ⇒ 显示**原因 + 重试**，且**不**显示「空目录」', async () => {
    mock.listDirectory.mockRejectedValue(new Error('sidecar 无响应'));
    mountFileManager();

    await waitFor(() => {
      expect(treePanel().textContent).toContain('sidecar 无响应');
    });
    // ⭐ 失败**不能**被渲染成「空目录」——那会把「读不出来」说成「这里没东西」。
    expect(treePanel().textContent).not.toContain('空目录');
    // ⭐ 重试入口必须在。
    expect(treePanel().textContent).toContain('重试');
  });

  it('⭐⭐ 点「重试」⇒ 重新发请求；这次成功 ⇒ 错误消失、文件出现', async () => {
    // ⚠️ 失败要**持续**到我们主动解除为止。
    //   （只失败一次的话，redux 的 `loadDirectory` fulfilled 会换掉
    //     `scopeEntries` ⇒ 树的 effect 自动重跑 ⇒ 第二次成功 ⇒ 错误自己消失了
    //     ⇒ 那测的就不是「重试」而是「自动重跑」了。）
    let failList = true;
    mock.listDirectory.mockImplementation(async (cmd: string): Promise<FsEntry[]> => {
      if (cmd !== 'list_directory') return [];
      if (failList) throw new Error('sidecar 无响应');
      return [file('a.md')];
    });
    mountFileManager();

    await waitFor(() => {
      expect(treePanel().textContent).toContain('sidecar 无响应');
    });

    // 重试这次成功
    failList = false;
    const retryBtn = Array.from(treePanel().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '重试',
    );
    expect(retryBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(retryBtn!);
    });

    await waitFor(() => {
      expect(treePanel().textContent).not.toContain('sidecar 无响应');
    });
    expect(treePanel().textContent).toContain('a.md');
  });

  it('⭐ 成功但**真的**为空 ⇒ 仍然显示「空目录」（不是错误）', async () => {
    mock.listDirectory.mockResolvedValue([]);
    mountFileManager();

    await waitFor(() => {
      expect(treePanel().textContent).toContain('空目录');
    });
    expect(treePanel().textContent).not.toContain('重试');
  });
});
