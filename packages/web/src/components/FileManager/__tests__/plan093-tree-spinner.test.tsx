/**
 * plan093-tree-spinner.test.tsx —— v1.0.34 / plan 093
 *
 * ## 守什么
 *
 * 用户 2026-11-06 截图：「执行之后，对应的**文件夹始终无法打开**了，可能是挂了」
 * ⇒ 右栏「当前应用」面板里那个文件夹名**左侧的 spinner 永远在转**。
 *
 * ⭐ spinner 属于 `DirectoryTree` 的 `DirNode`（`DirectoryTree.tsx` 里的
 * `animate-spin` 圆环）⇒ 症状就是「点了文件夹，圈一直转，目录永远不出来」。
 *
 * ## 旧实现的「永久转圈」入口（两个，**互相叠加**）
 *
 * | # | 入口 | 后果 |
 * |---|---|---|
 * | ① | `finally` 里 `if (cancelled) return;` | 被取消的那次请求**不复位** loading ⇒ 只要**最后一次**请求也被取消（节点被折叠时正是如此）⇒ **永远转** |
 * | ② | `if (!isExpanded) return;` 早退 | 折叠时**既不发请求也不复位** ⇒ 收起后圈还在转 |
 *
 * ⭐ 修法 = **请求代号**（`requestIdRef`）：`loading` 的语义是
 * 「这个节点还有请求在飞」⇒ 只有**最新那次**请求有权复位它。
 * ⇒ 在途请求不会被旧请求误关，而最后一次请求回来时 spinner **一定**停。
 *
 * ## ABAB
 *
 * 把 `finally` 里的 `if (requestIdRef.current !== myRequestId) return;`
 * 放回旧的 `if (cancelled) return;`（并把折叠分支的复位删掉）
 * ⇒ ② 那条测试必须转红。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, {
  loadDirectory,
  setRootPath,
  type FsEntry,
} from '../../../store/slices/file.slice';
import FileManager from '../index';

const ROOT = '/ws/demo';

/**
 * 可控的 `invoke`：每个测试自己决定「resolve / reject / 永不 settle」。
 * `vi.hoisted` 是因为 mock 工厂会被提升到模块体之前。
 */
const mock = vi.hoisted(() => ({
  listDirectory: vi.fn(async (_cmd: string, _args?: unknown): Promise<FsEntry[]> => []),
  /** 根目录（`.`）的子项独立给定：根行已隐藏，测试改盯可见的子文件夹。 */
  rootListing: [] as FsEntry[],
}));

vi.mock('../../../services/tauri', () => ({
  invoke: (cmd: string, args?: { path?: string }) =>
    cmd === 'list_directory' && args?.path === '.'
      ? Promise.resolve(mock.rootListing)
      : mock.listDirectory(cmd, args),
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
    modified_at: '2026-11-06T00:00:00.000Z',
    extension: 'md',
  };
}
function dir(name: string): FsEntry {
  return {
    name,
    path: name,
    is_dir: true,
    size: 0,
    modified_at: '2026-11-06T00:00:00.000Z',
    extension: null,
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

/** spinner 的判定：树节点里那个 `animate-spin` 圆环（不是工具条的刷新图标）。 */
function treeSpinnerCount(): number {
  const panel = document.querySelector('[data-testid="file-tree-panel"]');
  if (!panel) return 0;
  return panel.querySelectorAll('.animate-spin').length;
}

/** 根目录行已隐藏 ⇒ 改盯可见的子文件夹 docs 的展开/折叠按钮。 */
async function toggleDocs() {
  // docs 行是根列表异步加载出来的，先等它出现再点。
  let btn: HTMLButtonElement | null = null;
  await waitFor(() => {
    btn = document.querySelector('[data-tree-path="docs"]')?.querySelector('button') as HTMLButtonElement;
    expect(btn).toBeTruthy();
  });
  await act(async () => {
    (btn as HTMLButtonElement).click();
  });
}

beforeEach(() => {
  mock.rootListing = [dir('docs')];
  mock.listDirectory.mockReset();
  mock.listDirectory.mockResolvedValue([file('a.md')]);
});

describe('plan 093 —— 文件夹树的 spinner 必须能消失', () => {
  it('⭐ 请求失败 ⇒ spinner 必须消失（不能空转一辈子）', async () => {
    mock.listDirectory.mockRejectedValue(new Error('sidecar 无响应'));
    mountFileManager();

    await toggleDocs();

    await waitFor(() => {
      expect(treeSpinnerCount()).toBe(0);
    });
  });

  it('⭐⭐ 请求在飞时**折叠**节点 ⇒ spinner 必须消失（旧代码在这里永久卡死）', async () => {
    // ⭐ 这条是**真正的回归锁**：旧实现里
    //   ① `finally` 被 `cancelled` 拦住（折叠 ⇒ cleanup ⇒ cancelled=true）
    //   ② `if (!isExpanded) return;` 早退，**不复位**
    // ⇒ 两者叠加 ⇒ loading 永远 true ⇒ **圈永远转**。
    mock.listDirectory.mockImplementation(
      () => new Promise<FsEntry[]>(() => { /* 永不 settle —— 模拟连接池被占满 */ }),
    );
    mountFileManager();

    // 根目录行已隐藏 ⇒ 手动展开可见的 docs ⇒ 请求在飞 ⇒ spinner 在转
    await toggleDocs();
    await waitFor(() => {
      expect(treeSpinnerCount()).toBeGreaterThan(0);
    });

    // ⭐ 折叠
    await toggleDocs();

    // ⭐ 折叠后圈必须收掉
    await waitFor(() => {
      expect(treeSpinnerCount()).toBe(0);
    });
  });

  it('⭐ 重新展开 ⇒ spinner 回来；请求回来 ⇒ spinner 再收掉', async () => {
    let resolveList: ((v: FsEntry[]) => void) | null = null;
    mock.listDirectory.mockImplementation(
      () =>
        new Promise<FsEntry[]>((res) => {
          resolveList = res;
        }),
    );
    mountFileManager();

    // 展开 docs 触发请求
    await toggleDocs();
    await waitFor(() => {
      expect(treeSpinnerCount()).toBeGreaterThan(0);
    });

    // 折叠 → 圈收掉
    await toggleDocs();
    await waitFor(() => {
      expect(treeSpinnerCount()).toBe(0);
    });

    // 再展开 ⇒ 请求重发 ⇒ 圈回来
    await toggleDocs();
    await waitFor(() => {
      expect(treeSpinnerCount()).toBeGreaterThan(0);
    });

    // 请求回来 ⇒ 圈收掉
    await act(async () => {
      resolveList?.([file('a.md')]);
    });
    await waitFor(() => {
      expect(treeSpinnerCount()).toBe(0);
    });
  });
});
