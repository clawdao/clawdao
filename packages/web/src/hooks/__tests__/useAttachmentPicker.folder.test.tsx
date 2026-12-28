/**
 * hooks/__tests__/useAttachmentPicker.folder.test.tsx — v1.0.30 onion
 * + v1.0.33 fix-15（浏览器形态不再是「不支持选文件夹」）。
 *
 * 验证 pickFolder() 的**两种形态**：
 * - 桌面形态：Tauri 端 `open({ directory: true })` + 递归 `readDir()`，
 *   sub-file 落到 `Attachment` 数组，**所有路径**（含 folder 入口）都最终过
 *   onion L2 翻译点 `attachmentToContentBlock()`。
 * - 浏览器形态（v1.0.33 fix-15）：**同一个** `pickDirectory()` 单一出口
 *   ⇒ 目录浏览器（gateway `list_directory`）+ gateway 递归读
 *   （`read_text_file` / `read_file_binary`）⇒ 产出的 Attachment 完全一致。
 *
 * ⭐ 旧版本这里断言「浏览器形态必须拒绝 pickFolder」—— **那个前提是错的**
 *   （gateway 与浏览器同机 ⇒ 能拿到绝对路径）⇒ 本轮按真值重写。
 *
 * 桌面 fs / dialog 在 Node 测试环境不可用,所有 Tauri 模块都 mock,
 * 验证 hook 的状态机/调用顺序,而不是真实 IO。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAttachmentPicker } from '../useAttachmentPicker';
import {
  DIRECTORY_PICKER_REQUEST_EVENT,
  registerDirectoryPickerHost,
  resolveDirectoryPicker,
} from '../../services/fs/directoryPicker';

const openMock = vi.fn();
const readDirMock = vi.fn();
const readFileMock = vi.fn();
const statMock = vi.fn();
const invokeMock = vi.fn();

vi.mock('../../services/tauri', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  isTauriMode: () => (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ !== false,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openMock(...args),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: (...args: unknown[]) => readDirMock(...args),
  readFile: (...args: unknown[]) => readFileMock(...args),
  stat: (...args: unknown[]) => statMock(...args),
}));

beforeEach(() => {
  openMock.mockReset();
  readDirMock.mockReset();
  readFileMock.mockReset();
  statMock.mockReset();
  invokeMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useAttachmentPicker.pickFolder — v1.0.30 onion', () => {
  it('recurses readDir, attaches every readable file (image + text + binary)', async () => {
    openMock.mockResolvedValue('/tmp/my-folder');

    // Two levels:
    //   /tmp/my-folder/shot.png        (image)
    //   /tmp/my-folder/notes.md        (text)
    //   /tmp/my-folder/src/index.ts    (text — known extension)
    //   /tmp/my-folder/.git/...        (skipped via FOLDER_SKIP_NAMES)
    //   /tmp/my-folder/sub/file.txt    (image-like data URL)
    readDirMock.mockImplementation(async (p: string) => {
      if (p === '/tmp/my-folder') {
        return [
          { name: 'shot.png', isDirectory: false, isFile: true, isSymlink: false },
          { name: 'notes.md', isDirectory: false, isFile: true, isSymlink: false },
          { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
          { name: '.git', isDirectory: true, isFile: false, isSymlink: false }, // skipped
        ];
      }
      if (p === '/tmp/my-folder/src') {
        return [
          { name: 'index.ts', isDirectory: false, isFile: true, isSymlink: false },
        ];
      }
      return [];
    });

    // readFile returns bytes for each file (decoded as utf-8 by the hook
    // unless extension matches an image pattern).
    readFileMock.mockImplementation(async (p: string) => {
      if (p.endsWith('.png')) {
        // Minimal PNG-ish bytes
        return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      }
      if (p.endsWith('.md') || p.endsWith('.ts')) {
        return new TextEncoder().encode('# hello\nworld');
      }
      return new Uint8Array();
    });

    const onError = vi.fn();
    const { result } = renderHook(() => useAttachmentPicker({ onError }));

    await act(async () => {
      await result.current.pickFolder();
    });

    // 3 files attached (.git skipped, no binary file in this fixture)
    expect(result.current.attachments).toHaveLength(3);
    const names = result.current.attachments.map((a) => a.name).sort();
    expect(names).toEqual(['index.ts', 'notes.md', 'shot.png']);

    // Image got data URL, text files got raw text — both shapes
    // re-enter the same `attachmentToContentBlock` onion L2 translator
    // downstream (verified by services/llm/__tests__/contentBlock.test.ts).
    const png = result.current.attachments.find((a) => a.name === 'shot.png')!;
    expect(png.isImage).toBe(true);
    expect(png.data.startsWith('data:image/png;base64,')).toBe(true);

    const md = result.current.attachments.find((a) => a.name === 'notes.md')!;
    expect(md.isImage).toBe(false);
    expect(md.data).toBe('# hello\nworld');

    expect(onError).not.toHaveBeenCalled();
  });

  // ⭐ v1.0.33 fix-15 —— 旧断言（浏览器形态必须拒绝）的前提是**错的**：
  //   gateway 与浏览器**同机** ⇒ `list_directory` 能拿到绝对路径
  //   （实测 200 / 48 个子目录）⇒ 浏览器形态**完全能**选文件夹。
  //   这里**不 mock** 单一出口（用真实的 `pickDirectory()` + 真实的宿主事件），
  //   这样测的是**真链路**：hook → pickDirectory → 宿主 → 目录 → gateway 读文件。
  it('浏览器形态：走目录浏览器 + gateway 递归读（**不是**「不支持」）', async () => {
    (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ = false;

    // 真实的「目录浏览器宿主」：收到请求就回一个目录。
    const unregister = registerDirectoryPickerHost();
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<{ requestId: string }>).detail;
      resolveDirectoryPicker(detail.requestId, '/tmp/my-folder');
    };
    window.addEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);

    invokeMock.mockImplementation(async (cmd: string, args: { root?: string; path?: string }) => {
      if (cmd === 'list_directory') {
        // ⭐ fs 族契约形状：`{ root, path: '.' }`（root = 被列的目录）
        if (args.root === '/tmp/my-folder') {
          return [
            { name: 'shot.png', path: 'shot.png', is_dir: false, size: 3, modified_at: '', extension: 'png' },
            { name: 'notes.md', path: 'notes.md', is_dir: false, size: 5, modified_at: '', extension: 'md' },
            { name: 'sub', path: 'sub', is_dir: true, size: 0, modified_at: '', extension: null },
          ];
        }
        if (args.root === '/tmp/my-folder/sub') {
          return [
            { name: 'index.ts', path: 'index.ts', is_dir: false, size: 2, modified_at: '', extension: 'ts' },
          ];
        }
        return [];
      }
      if (cmd === 'read_file_binary') return 'aGVsbG8=';
      if (cmd === 'read_text_file') return '# hello\nworld';
      return null;
    });

    const onError = vi.fn();
    const { result } = renderHook(() => useAttachmentPicker({ onError }));

    await act(async () => {
      await result.current.pickFolder();
    });

    window.removeEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
    unregister();

    // 浏览器形态**不碰**原生 dialog
    expect(openMock).not.toHaveBeenCalled();
    // 3 个文件被挂上（图片走 base64，文本走 UTF-8）—— 与桌面形态**同一种形状**
    expect(result.current.attachments.map((a) => a.name).sort()).toEqual([
      'index.ts',
      'notes.md',
      'shot.png',
    ]);
    const png = result.current.attachments.find((a) => a.name === 'shot.png')!;
    expect(png.isImage).toBe(true);
    expect(png.data.startsWith('data:image/png;base64,')).toBe(true);
    const md = result.current.attachments.find((a) => a.name === 'notes.md')!;
    expect(md.data).toBe('# hello\nworld');
    expect(onError).not.toHaveBeenCalled();

    (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ = undefined;
  });

  it('⭐ 调用方没传 onError 时，失败**必须**弹 toast（不许静默）', async () => {
    (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ = false;

    const unregister = registerDirectoryPickerHost();
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<{ requestId: string }>).detail;
      resolveDirectoryPicker(detail.requestId, '/tmp/empty-folder');
    };
    window.addEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);

    // 空目录 ⇒ 没有任何可识别的文件 ⇒ 必须报错给用户
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_directory') return [];
      return null;
    });

    const toasts: Array<{ message: string; kind?: string }> = [];
    const toastListener = (e: Event) => toasts.push((e as CustomEvent<{ message: string; kind?: string }>).detail);
    window.addEventListener('app:showToast', toastListener);

    // ⭐ 注意：**不传 onError**（两个真实调用点都没传 ⇒ 以前整条失败路径是哑的）
    const { result } = renderHook(() => useAttachmentPicker());

    await act(async () => {
      await result.current.pickFolder();
    });

    window.removeEventListener('app:showToast', toastListener);
    window.removeEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
    unregister();

    expect(result.current.attachments).toHaveLength(0);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].message).toContain('文件夹');
    expect(toasts[0].kind).toBe('error');

    (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ = undefined;
  });

  it('respects maxFiles cap: truncates and warns (does not throw)', async () => {
    openMock.mockResolvedValue('/tmp/big');
    // 5 shallow files
    readDirMock.mockImplementation(async (p: string) => {
      if (p === '/tmp/big') {
        return Array.from({ length: 5 }, (_, i) => ({
          name: `f${i}.txt`,
          isDirectory: false,
          isFile: true,
          isSymlink: false,
        }));
      }
      return [];
    });
    readFileMock.mockImplementation(async () => new TextEncoder().encode('x'));

    const onError = vi.fn();
    const { result } = renderHook(() =>
      useAttachmentPicker({ onError, folderMaxFiles: 2, folderMaxDepth: 1 }),
    );

    await act(async () => {
      await result.current.pickFolder();
    });

    // Hard cap: only 2 files attached despite 5 being available
    expect(result.current.attachments).toHaveLength(2);
    // No error toast — truncation is logged to console, not surfaced
    expect(onError).not.toHaveBeenCalled();
  });

  it('returns silently when user cancels the folder dialog', async () => {
    openMock.mockResolvedValue(null); // user pressed Cancel

    const onError = vi.fn();
    const { result } = renderHook(() => useAttachmentPicker({ onError }));

    await act(async () => {
      await result.current.pickFolder();
    });

    expect(result.current.attachments).toHaveLength(0);
    expect(readDirMock).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});
