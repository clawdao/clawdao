/**
 * drag-to-chat.test.tsx — 2026-09-10
 *
 * 「把文件 / 文件夹拖到左侧输入框」的回归锁。
 *
 * W3 那条链路两端其实早就写好了:`FileList` 写 `application/x-clawdao-file`
 * 的 JSON payload,`ChatShell.handleDrop` 认这个 MIME 并解成
 * `ClawDaoDragPayload[]`,`useAttachmentPicker.addInternalAttachments` 负责
 * 落成 attachment(文件夹还带递归展开)。
 *
 * 断在两处:
 *
 *   1. **没有任何调用方传 `onDropInternalEntries`**。ceo-chat / SessionPanel
 *      都只传了 `onDropFiles={addAttachments}`,于是 ChatShell 走到
 *      `if (!onDropInternalEntries) return` 就把内部拖拽静默丢了。prop 是
 *      optional 的,TypeScript 不会提醒 —— 这就是"功能全写完了但没接线"。
 *   2. `DirectoryTree`(阅读视图,默认)的节点压根没有 `draggable`,
 *      拖拽源只有 `FileList`(文件视图)。
 *
 * (1) 没法靠渲染组件测出来(`CeoChat` / `SessionPanel` 太重),所以下面用
 * 一个针对调用点的源码断言守住;这个坑在本项目已经复发过好几次,值得一条
 * 便宜的保险。
 */
/// <reference types="vite/client" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import fileReducer, { setRootPath, type FsEntry } from '../../../store/slices/file.slice';
import {
  CLAWDAO_FILE_MIME,
  decodeDragPayload,
  encodeDragPayload,
} from '../../../services/appDock/dragPayload';
import { ChatInput } from '../../common/ChatShell';
import FileManager from '../index';

const ROOT = '/ws/demo';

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

function entry(name: string, isDir: boolean): FsEntry {
  return {
    name,
    path: name,
    is_dir: isDir,
    size: isDir ? 0 : 3,
    modified_at: '2026-09-10T00:00:00Z',
    extension: isDir ? null : 'md',
  };
}

/** Minimal DataTransfer stand-in — jsdom does not implement one. */
function makeDataTransfer() {
  const store = new Map<string, string>();
  const types: string[] = [];
  return {
    types,
    files: [] as unknown as FileList,
    dropEffect: 'none',
    effectAllowed: 'none',
    setData(type: string, value: string) {
      store.set(type, value);
      if (!types.includes(type)) types.push(type);
    },
    getData(type: string) {
      return store.get(type) ?? '';
    },
  };
}

function mountTree() {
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
}

describe('tree → chat input drag', () => {
  beforeEach(() => {
    mock.listing = [entry('docs', true), entry('notes.md', false)];
    vi.clearAllMocks();
  });

  it.each([
    ['a file', 'notes.md', false],
    ['a folder', 'docs', true],
  ])('dragging %s from the tree emits the W3 payload', async (_label, name, isDir) => {
    mountTree();
    const row = await waitFor(() => {
      const el = document.querySelector(`[data-tree-path="${name}"]`);
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // `fireEvent.dragStart` 即使在没有 `draggable` 属性的元素上也会触发
    // React 的 handler(jsdom 不拦),所以必须单独把属性本身钉死 ——
    // 「行不可拖」正是这次的症状。
    expect((row as HTMLElement).draggable).toBe(true);

    const dt = makeDataTransfer();
    fireEvent.dragStart(row, { dataTransfer: dt });

    const decoded = decodeDragPayload(dt.getData(CLAWDAO_FILE_MIME));
    expect(decoded).toEqual([
      { version: 1, source: 'space', rootPath: ROOT, path: name, name, isDir },
    ]);
  });

  /**
   * 2026-09-14（v1.0.32 @ 选择器）—— 落点规则：
   *   图片 → 附件 chip（vision 直传要 base64，只给路径模型看不见图）
   *   其余（文本 / 二进制 / 文件夹）→ 输入框里落 `@路径` 文本链接
   *
   * 2026-10-01 用户反馈：图片只落 chip、没有链接，拖完输入框空着，
   * 看不出拖的是哪个文件。改成 **两者都要** —— chip 是「模型怎么读」，
   * 链接是「拖了什么」的可见回执。
   */
  function dropIntoChat(payloads: Array<Record<string, unknown>>) {
    const dt = makeDataTransfer();
    dt.setData(CLAWDAO_FILE_MIME, encodeDragPayload(payloads as never));
    const onDropInternalEntries = vi.fn();
    const onChange = vi.fn();
    const { container } = render(
      <ChatInput
        value=""
        onChange={onChange}
        onSubmit={() => {}}
        isProcessing={false}
        onDropFiles={vi.fn()}
        onDropInternalEntries={onDropInternalEntries}
      />,
    );
    fireEvent.drop(container.firstElementChild as HTMLElement, { dataTransfer: dt });
    return { onDropInternalEntries, onChange };
  }

  const payload = (name: string, isDir = false) => ({
    version: 1,
    source: 'space',
    rootPath: ROOT,
    path: name,
    name,
    isDir,
  });

  it('图片 payload 既落 attachment 链路，也插 @路径 链接', async () => {
    const { onDropInternalEntries, onChange } = dropIntoChat([payload('pic.png')]);
    await waitFor(() => expect(onDropInternalEntries).toHaveBeenCalledTimes(1));
    expect(onDropInternalEntries.mock.calls[0][0]).toEqual([payload('pic.png')]);
    // 2026-10-01 回归锁：链接不能少，否则用户看不到「拖的是哪个文件」。
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('@/ws/demo/pic.png '));
  });

  it('非图片 payload 落成输入框里的 @路径 文本', async () => {
    const { onDropInternalEntries, onChange } = dropIntoChat([payload('notes.md')]);
    // 解码是动态 import 的,handler 是异步的。
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('@/ws/demo/notes.md '));
    expect(onDropInternalEntries).not.toHaveBeenCalled();
  });

  it('文件夹走文本链接（没有「图片文件夹」这回事）', async () => {
    const { onDropInternalEntries, onChange } = dropIntoChat([payload('docs', true)]);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('@/ws/demo/docs '));
    expect(onDropInternalEntries).not.toHaveBeenCalled();
  });
});

describe('tauri config', () => {
  it('keeps dragDropEnabled off, or every in-app drag dies silently', () => {
    // `import.meta.url` 在 jsdom 下是 http:// 拿不了路径 ⇒ 用 __dirname。
    // ⭐ plan 076 S1.3：Tauri 壳留在 `apps/desktop/`，前端在 `packages/web/` ⇒
    //   从 `packages/web/src/components/FileManager/__tests__` 上溯 6 级到仓库根。
    const confPath = resolve(__dirname, '../../../../../../apps/desktop/src-tauri/tauri.conf.json');
    const conf = JSON.parse(readFileSync(confPath, 'utf8'));
    const [mainWindow] = conf.app.windows;

    // 开着的话 wry 会吞掉**所有**进入 webview 的拖拽,不只是从 Finder 拖进来的:
    // `drag_drop.rs` 的 `perform_drag_operation` 只在 listener 返回 false 时
    // fallback 给 WebKit,而 Tauri 的 listener 写死 `true` —— 于是 WebKit 拿不到,
    // DOM 的 dragenter/drop 全不触发,文件和文件夹拖到输入框没有任何反应。
    // 这个坑没有任何报错,只会表现成"点了没反应"。
    expect(
      mainWindow.dragDropEnabled,
      'dragDropEnabled 必须是 false(见 tauri.conf.json 该字段旁的注释)',
    ).toBe(false);
  });

  it('静态 fs:scope 不含 $HOME/**,所以项目目录必须在运行时补 scope', () => {
    // 2026-10-01 回归锁。v1.0.30 W3-1 把 `$HOME/**` 从 allow 里删掉
    // (让 .ssh/.aws/.gnupg 的 deny 生效),代价是**用户自己的项目目录
    // 全落在白名单外** —— 项目在 `~/projects/...` 时,拖图片进输入框的
    // plugin-fs 读盘被 ACL 静默拒绝,用户看到的是「拖进去啥也没有」。
    //
    // 修法是运行时 `allow_fs_scope_directory`(deny list 优先判定,所以
    // .ssh/.aws/.gnupg 依旧不可达)。这里钉住「白名单是窄的」这个前提:
    // 哪天有人手滑把 `$HOME/**` 加回 allow,deny 就形同虚设了。
    const capPath = resolve(__dirname, '../../../../../../apps/desktop/src-tauri/capabilities/default.json');
    const cap = JSON.parse(readFileSync(capPath, 'utf8'));
    const scope = cap.permissions.find(
      (p: unknown) => typeof p === 'object' && p !== null && (p as { identifier?: string }).identifier === 'fs:scope',
    ) as { allow: string[]; deny: string[] };

    expect(scope.allow).not.toContain('$HOME/**');
    // deny 三条必须在,否则 v1.0.30 W3-1 的安全意图就丢了。
    expect(scope.deny).toEqual(
      expect.arrayContaining(['$HOME/.ssh/**', '$HOME/.aws/**', '$HOME/.gnupg/**']),
    );
  });
});

describe('host wiring', () => {
  // 把 `src` 下所有 tsx 以源码形式收进来 —— 这条断言守的是「调用点有没有
  // 传 prop」,只能看源码,渲染测不出来。
  const SOURCES = import.meta.glob('/src/**/*.tsx', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;

  it('every <ChatInput> host that accepts external drops also accepts internal ones', () => {
    const hosts = Object.entries(SOURCES).filter(
      ([path, code]) =>
        // 测试文件自己也会渲染 <ChatInput onDropFiles={...}> 当夹具,不算宿主
        !path.includes('__tests__') &&
        !path.includes('.test.') &&
        // 必须是真的 JSX 元素:`React.FC<ChatInputProps>` 里也有这个子串
        // (就在 ChatShell.tsx 里),拿 includes 匹配会把定义处当成调用处。
        /<ChatInput[\s>]/.test(code) &&
        code.includes('onDropFiles'),
    );

    expect(hosts.length).toBeGreaterThan(0);
    for (const [path, code] of hosts) {
      // 匹配 `prop={` 而不是裸字符串 —— 注释里提到这个 prop 名字是很自然的
      // 事(见 ceo-chat 与 SessionPanel 的注释),裸匹配会把它们当成已接线。
      expect(
        code.includes('onDropInternalEntries={'),
        `${path} 传了 onDropFiles 却没传 onDropInternalEntries —— 从文件树/列表拖进来的东西会被 ChatShell 静默丢掉`,
      ).toBe(true);
    }
  });
});
