/**
 * useAttachmentPicker.internal.test.tsx — 2026-09-10
 *
 * 「把文件 / 文件夹从文件树拖进输入框」这条路的回归锁。
 *
 * 之前这条路**静默失效**，根因是参数位置错了：
 *
 *   const abs = (await tryCanonicalize(p.path)) ? p.path : p.path;  // 两个分支一样
 *   walk(abs, '.', 0)   →   list_directory({ root: 'docs', path: 'docs' })
 *
 * payload 里的 `path` 是**相对**工作区根的（`fs.rs::list_directory` 就返回
 * 相对路径），却被塞进了 `root` 参数，`resolve_path` 于是去 canonicalize
 * 进程 CWD 下的 `docs` → 失败 → 被 `.catch(() => [])` 吞成空数组 →
 * 拖文件夹进来「什么都没发生」，连报错都没有。文件那条则拿到相对路径去喂
 * `plugin-fs` 的 `readFile`（只认绝对路径），同样读不到。
 *
 * 这里把「传出去的参数长什么样」钉死：root 必须是工作区根、给 fs 的必须
 * 是绝对路径。只测返回值测不出这类错误 —— 错的参数照样能返回一个空数组。
 *
 * 2026-09-10 追加：文件夹**只出一条句柄附件**，不再递归把子文件正文摊进来。
 * 之前拖一个多层的文件夹进来会同时出现「文件夹 + 它底下每个文件」的附件，
 * 满屏都是；而且 AI 真读文件时本来也还是自己去拿。所以还钉一条「只调一次
 * list_directory、一次 readFile 都不发」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAttachmentPicker } from '../useAttachmentPicker';

const ROOT = '/Users/me/ClawDao/workspace';

const listDirectoryMock = vi.fn();
const readFileMock = vi.fn();

vi.mock('../../services/tauri', () => ({
  isTauriMode: () => true,
  invoke: (...args: unknown[]) => listDirectoryMock(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => listDirectoryMock(...args),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: (...args: unknown[]) => readFileMock(...args),
  readTextFile: (...args: unknown[]) => readFileMock(...args),
  readDir: vi.fn(async () => []),
  stat: vi.fn(async () => ({ isDirectory: false })),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null) }));

/** `list_directory` 的返回值：注意 `path` 是**相对**路径（同 Rust 侧）。 */
function dirEntry(name: string, relPrefix: string) {
  return { name, is_dir: true, path: relPrefix ? `${relPrefix}/${name}` : name };
}
function fileEntry(name: string, relPrefix: string) {
  return { name, is_dir: false, path: relPrefix ? `${relPrefix}/${name}` : name };
}

beforeEach(() => {
  listDirectoryMock.mockReset();
  readFileMock.mockReset();
  readFileMock.mockImplementation(async () => new TextEncoder().encode('body'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const folderPayload = {
  version: 1 as const,
  source: 'space' as const,
  rootPath: ROOT,
  path: 'docs',
  name: 'docs',
  isDir: true,
};

const filePayload = {
  version: 1 as const,
  source: 'space' as const,
  rootPath: ROOT,
  path: 'docs/a.md',
  name: 'a.md',
  isDir: false,
};

describe('addInternalAttachments — drag from the file tree', () => {
  it('queries the folder with the WORKSPACE ROOT as root, not the folder path', async () => {
    listDirectoryMock.mockImplementation(async (cmd: string, args: { path: string }) => {
      if (cmd !== 'list_directory') return null;
      return args.path === 'docs' ? [fileEntry('a.md', 'docs'), dirEntry('sub', 'docs')] : [];
    });

    const { result } = renderHook(() => useAttachmentPicker({}));
    await act(async () => {
      await result.current.addInternalAttachments([folderPayload]);
    });

    // root 是工作区根、path 才是相对路径。反过来的话 resolve_path 会去
    // canonicalize 进程 CWD 下的 'docs'，失败后被 catch 吞成空数组。
    expect(listDirectoryMock.mock.calls).toEqual([
      ['list_directory', { root: ROOT, path: 'docs' }],
    ]);
  });

  it('a folder becomes exactly ONE attachment — no child files pulled in', async () => {
    // 多层嵌套 + 一堆子文件：这正是用户报告「满屏都是文件」的形状。
    listDirectoryMock.mockImplementation(async (cmd: string, args: { path: string }) => {
      if (cmd !== 'list_directory') return null;
      if (args.path === 'docs') {
        return [fileEntry('a.md', 'docs'), dirEntry('sub', 'docs'), fileEntry('c.md', 'docs')];
      }
      if (args.path === 'docs/sub') return [fileEntry('b.md', 'docs/sub')];
      return [];
    });

    const { result } = renderHook(() => useAttachmentPicker({}));
    await act(async () => {
      await result.current.addInternalAttachments([folderPayload]);
    });

    expect(result.current.attachments.map((a) => a.name)).toEqual(['docs（文件夹）']);
    // 不递归：子目录根本没去读，子文件正文也没去取。
    expect(listDirectoryMock.mock.calls.map((c) => c[1].path)).toEqual(['docs']);
    expect(readFileMock).not.toHaveBeenCalled();
  });

  it('the folder handle carries the absolute path the AI needs to act on it', async () => {
    listDirectoryMock.mockImplementation(async (cmd: string, args: { path: string }) => {
      if (cmd !== 'list_directory') return null;
      return args.path === 'docs' ? [fileEntry('a.md', 'docs')] : [];
    });

    const { result } = renderHook(() => useAttachmentPicker({}));
    await act(async () => {
      await result.current.addInternalAttachments([folderPayload]);
    });

    // payload 里的 path 是相对的，AI 拿相对路径没法用文件工具 —— 句柄里
    // 必须已经拼成绝对路径，这是「让 AI 操作文件夹」的全部抓手。
    const handle = result.current.attachments[0];
    expect(handle.name).toBe('docs（文件夹）');
    expect(handle.mime).toBe('text/plain');
    expect(handle.data).toContain(`${ROOT}/docs`);
    expect(handle.data).toContain('顶层条目: 1');
  });

  it('reads a dragged FILE by its absolute path', async () => {
    const { result } = renderHook(() => useAttachmentPicker({}));
    await act(async () => {
      await result.current.addInternalAttachments([filePayload]);
    });

    // readFile 只认绝对路径 —— 相对路径会在运行时读不到东西。
    expect(readFileMock.mock.calls.map((c) => c[0])).toEqual([`${ROOT}/docs/a.md`]);
    expect(result.current.attachments.map((a) => a.name)).toEqual(['a.md']);
  });
});
