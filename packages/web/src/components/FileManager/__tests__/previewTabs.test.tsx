/**
 * previewTabs.test.tsx —— 文件预览多标签页的**行为级**守卫（v1.0.33 / fix-51）。
 *
 * 用户反馈（2026-10-31 截图）：「右侧栏的文件预览管理器一次性只能查看一个文件，
 * 期望添加 Tab 页功能，每点击一个文件都能新建 Tab 页面，方便用户在多个文件之间切换。」
 *
 * 这里走真实组件链路：文件树节点点击 → `useFileActions().setPreviewFile`
 * （读取 settings 里的偏好）→ reducer 维护标签 → PreviewTabs 渲染 → 点标签/
 * 关闭按钮 → 预览内容跟着换。
 *
 * 与 `store/slices/file.previewTabs.test.ts` 的分工：
 *   - reducer 测试钉住「状态怎么变」；
 *   - 这里钉住「用户点的东西真的接到了那套状态上」（含设置开关的接线）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

import fileReducer, {
  setCurrentPath,
  loadDirectory,
  setRootPath,
  setPreviewFile,
  type FsEntry,
} from '../../../store/slices/file.slice';
import settingsReducer, { updateSettings } from '../../../store/settingsSlice';
import FileManager from '../index';

const ROOT = '/ws/app';

// `vi.mock` 工厂会被提升到模块体上面 ⇒ 可变数据必须一起 hoist。
const mock = vi.hoisted(() => ({ listing: [] as FsEntry[] }));

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'list_directory' ? mock.listing : null)),
}));
vi.mock('../../../services/agentRouter', () => ({
  agentRouter: { startFileWatcher: vi.fn(), sendEvent: vi.fn() },
}));
vi.mock('../../../services/openFile', () => ({
  openInFolder: vi.fn(),
  openWithDefaultApp: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-shell', () => ({
  open: vi.fn(async () => undefined),
}));
// 预览组件改用 opener 插件（本地文件打开走 opener:allow-open-path）
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn(async () => undefined),
  revealItemInDir: vi.fn(async () => undefined),
}));

function file(name: string): FsEntry {
  return {
    name,
    path: name,
    is_dir: false,
    size: 12,
    modified_at: '2026-10-31T00:00:00.000Z',
    extension: name.split('.').pop() ?? null,
  };
}

function makeStore() {
  const store = configureStore({
    reducer: {
      file: fileReducer,
      // `selectFilteredEntriesFor` / BatchToolbar 读 artifact；
      // `usePreviewTabPrefs` 读 settings ⇒ 两个都要挂。
      artifact: (
        s = { entries: [], selectedAgentFilter: null, selectedSessionFilter: null },
      ) => s,
      settings: settingsReducer,
    },
  });
  store.dispatch(setRootPath({ scope: 'space', path: ROOT }));
  // 2026-12-06 起只有阅读视图：左树（可点）+ 右预览
  return store;
}

function mountFileManager() {
  mock.listing = [file('a.bin'), file('b.bin'), file('c.bin')];
  const store = makeStore();
  const utils = render(
    <Provider store={store}>
      <div style={{ height: 640 }}>
        <FileManager embedded scope="space" />
      </div>
    </Provider>,
  );
  return { store, ...utils };
}

async function openRow(container: HTMLElement, name: string) {
  const row = await waitFor(() => {
    const el = container.querySelector(`[data-tree-path="${name}"]`);
    if (!el) throw new Error(`row not rendered yet: ${name}`);
    return el as HTMLElement;
  });
  fireEvent.click(row);
}

function tabNames(): string[] {
  return screen.queryAllByTestId('preview-tab').map((el) => el.getAttribute('data-path') ?? '');
}

function activeTabName(): string | null {
  const active = screen
    .queryAllByTestId('preview-tab')
    .find((el) => el.getAttribute('data-active') === 'true');
  return active?.getAttribute('data-path') ?? null;
}

function tabFor(name: string): HTMLElement {
  const el = screen.getAllByTestId('preview-tab').find((t) => t.getAttribute('data-path') === name);
  if (!el) throw new Error(`tab not found: ${name}`);
  return el as HTMLElement;
}

function dispatch(store: ReturnType<typeof makeStore>, action: any) {
  act(() => {
    store.dispatch(action);
  });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mock.listing = [];
  // jsdom 没有实现 scrollIntoView（DirectoryTree 在 previewFile 命中时会调它）
  Element.prototype.scrollIntoView = vi.fn();
});

describe('文件预览多标签页（fix-51）', () => {
  it('G1 ⭐ 点两个不同文件 ⇒ 两个标签并存，后点的成为当前标签', async () => {
    const { store, container } = mountFileManager();
    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');

    await waitFor(() => expect(tabNames()).toEqual(['a.bin', 'b.bin']));
    expect(activeTabName()).toBe('b.bin');
    // 预览内容 = 当前标签（FallbackPreview 显示完整路径）
    expect(screen.getByText(`${ROOT}/b.bin`)).toBeTruthy();
    // 状态层面也确认：不是「一个 tab 被替换」
    expect(store.getState().file.scopes.space.previewTabs).toHaveLength(2);
  });

  it('G2 ⭐ 点标签 ⇒ 预览切回那个文件，标签顺序不变', async () => {
    const { container } = mountFileManager();
    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');
    await waitFor(() => expect(tabNames()).toHaveLength(2));

    fireEvent.click(
      tabFor('a.bin').querySelector('[data-testid="preview-tab-activate"]') as HTMLElement,
    );

    await waitFor(() => expect(activeTabName()).toBe('a.bin'));
    expect(tabNames()).toEqual(['a.bin', 'b.bin']);
    expect(screen.getByText(`${ROOT}/a.bin`)).toBeTruthy();
  });

  it('G3 关闭当前标签 ⇒ 预览落到相邻标签（不会把预览一起关掉）', async () => {
    const { container } = mountFileManager();
    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');
    await waitFor(() => expect(tabNames()).toEqual(['a.bin', 'b.bin']));

    fireEvent.click(
      tabFor('b.bin').querySelector('[data-testid="preview-tab-close"]') as HTMLElement,
    );

    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));
    expect(activeTabName()).toBe('a.bin');
    expect(screen.getByText(`${ROOT}/a.bin`)).toBeTruthy();
  });

  it('G4 关闭最后一个标签 ⇒ 回到「选择一个文件以预览」', async () => {
    const { container } = mountFileManager();
    await openRow(container, 'a.bin');
    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));

    fireEvent.click(
      tabFor('a.bin').querySelector('[data-testid="preview-tab-close"]') as HTMLElement,
    );

    await waitFor(() => expect(screen.getByText('选择一个文件以预览')).toBeTruthy());
    expect(screen.queryAllByTestId('preview-tab')).toHaveLength(0);
  });

  it('G5 右键菜单：关闭其他 / 关闭全部', async () => {
    const { container } = mountFileManager();
    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');
    await openRow(container, 'c.bin');
    await waitFor(() => expect(tabNames()).toHaveLength(3));

    fireEvent.contextMenu(tabFor('a.bin'));
    fireEvent.click(screen.getByText('关闭其他'));
    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));

    fireEvent.contextMenu(tabFor('a.bin'));
    fireEvent.click(screen.getByText('关闭全部'));
    await waitFor(() => expect(screen.getByText('选择一个文件以预览')).toBeTruthy());
  });

  it('G6 ⭐ 设置里关掉「多文件标签页」⇒ 不渲染标签栏，且只保留当前文件', async () => {
    const { store, container } = mountFileManager();
    dispatch(store, updateSettings({ filePreview: { tabsEnabled: false, maxTabs: 10 } }));

    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');

    await waitFor(() => expect(screen.getByText(`${ROOT}/b.bin`)).toBeTruthy());
    expect(screen.queryByTestId('preview-tabs')).toBeNull();
    expect(store.getState().file.scopes.space.previewTabs.map((t) => t.path)).toEqual(['b.bin']);
  });

  it('G7 设置上限生效：第 4 个文件打开后最久的一个被关掉', async () => {
    const { store, container } = mountFileManager();
    dispatch(store, updateSettings({ filePreview: { tabsEnabled: true, maxTabs: 3 } }));

    await openRow(container, 'a.bin');
    await openRow(container, 'b.bin');
    await openRow(container, 'c.bin');
    await waitFor(() => expect(tabNames()).toHaveLength(3));

    // 目录里多了一个 d.bin（真实场景 = 刷新后列表变了）。
    // 阅读视图的树自己调 list_directory ⇒ mock 的返回值也要跟着变，
    // 否则树拿不到新条目（列表视图当年是直接读 redux 的）。
    mock.listing = [file('a.bin'), file('b.bin'), file('c.bin'), file('d.bin')];
    dispatch(
      store,
      loadDirectory.fulfilled(
        { entries: [file('a.bin'), file('b.bin'), file('c.bin'), file('d.bin')], path: '.', scope: 'space' },
        'req',
        { rootPath: ROOT, path: '.', scope: 'space' },
      ),
    );
    await openRow(container, 'd.bin');

    await waitFor(() => expect(tabNames()).toEqual(['b.bin', 'c.bin', 'd.bin']));
  });

  it('G8 从别处（绝对路径）打开同一个文件 ⇒ 复用已有标签，不产生重复', async () => {
    const { store, container } = mountFileManager();
    await openRow(container, 'a.bin');
    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));

    // 模拟聊天产物跳转（fsEntryFromPath 给的是绝对路径）
    dispatch(
      store,
      setPreviewFile({
        scope: 'space',
        file: { ...file('a.bin'), path: `${ROOT}/a.bin` },
        prefs: { tabsEnabled: true, maxTabs: 10 },
      }),
    );

    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));
    expect(store.getState().file.scopes.space.previewFile?.path).toBe('a.bin');
  });

  it('G9 在目录间导航不会把标签（和正在看的文件）关掉', async () => {
    const { store, container } = mountFileManager();
    await openRow(container, 'a.bin');
    await waitFor(() => expect(tabNames()).toEqual(['a.bin']));

    dispatch(store, setCurrentPath({ scope: 'space', path: 'docs' }));
    // DirectoryTree 会按新的目录懒加载子节点 ⇒ 等它把本轮微任务跑完，避免 act 警告
    await act(async () => {
      await Promise.resolve();
    });

    expect(tabNames()).toEqual(['a.bin']);
    expect(store.getState().file.scopes.space.previewFile?.path).toBe('a.bin');
  });
});
