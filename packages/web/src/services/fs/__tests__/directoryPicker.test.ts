/**
 * services/fs/__tests__/directoryPicker.test.ts — v1.0.33 fix-15
 *
 * 盯的是「选文件夹」这个**能力**在两种形态下的契约：
 *
 * 1. **桌面形态**：走 Tauri 原生 dialog（保持既有行为）。
 * 2. **浏览器形态**：**不**走原生 dialog，而是派发请求给「目录浏览器宿主」
 *    （走 gateway 的 `list_directory` 逐级浏览本机目录 ⇒ 能拿到绝对路径）。
 * 3. ⭐ **失败绝不静默**：宿主没挂 / dialog 抛错 ⇒ 必须**弹 toast**，
 *    并且返回 `null`（而不是抛异常、也不是把 promise 挂死）。
 *    这正是用户实测「所有文件夹操作都没响应」的根因所在
 *    —— 旧实现把异常 `console.error` 掉，用户零反馈。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const openMock = vi.fn();
const invokeMock = vi.fn();

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (...args: unknown[]) => openMock(...args),
}));

vi.mock('../../tauri', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  isTauriMode: () => (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ !== false,
  isWebMode: () => (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ === false,
}));

import {
  DIRECTORY_PICKER_REQUEST_EVENT,
  getUserHomeDirectory,
  isAbsolutePath,
  joinDirectoryPath,
  listSubDirectories,
  parentDirectoryPath,
  pickDirectory,
  registerDirectoryPickerHost,
  resolveDirectoryPicker,
  resolveEntryPath,
} from '../directoryPicker';

type ToastDetail = { message: string; kind?: string };

let toasts: ToastDetail[] = [];
let toastListener: (e: Event) => void;

function setTauri(on: boolean) {
  (globalThis as { __TAURI_FOR_TEST__?: boolean }).__TAURI_FOR_TEST__ = on;
}

beforeEach(() => {
  openMock.mockReset();
  invokeMock.mockReset();
  toasts = [];
  toastListener = (e: Event) => toasts.push((e as CustomEvent<ToastDetail>).detail);
  window.addEventListener('app:showToast', toastListener);
  setTauri(true);
});

afterEach(() => {
  window.removeEventListener('app:showToast', toastListener);
  setTauri(true);
});

describe('pickDirectory —— 桌面形态（原生 dialog）', () => {
  it('调原生 dialog 并返回选中的目录', async () => {
    openMock.mockResolvedValue('C:\\Users\\devuser\\proj');
    const selected = await pickDirectory({ title: '选择文件夹' });
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock.mock.calls[0][0]).toMatchObject({ directory: true, multiple: false });
    expect(selected).toBe('C:\\Users\\devuser\\proj');
  });

  it('用户取消 ⇒ 返回 null 且**不**报错', async () => {
    openMock.mockResolvedValue(null);
    const selected = await pickDirectory();
    expect(selected).toBeNull();
    expect(toasts).toHaveLength(0);
  });

  it('⭐ dialog 抛错 ⇒ 弹 toast + 返回 null（**不抛异常、也不静默**）', async () => {
    openMock.mockRejectedValue(new Error('no native dialog'));
    const selected = await pickDirectory();
    expect(selected).toBeNull();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe('error');
    expect(toasts[0].message).toContain('no native dialog');
  });
});

describe('pickDirectory —— 浏览器形态（目录浏览器宿主）', () => {
  it('⭐ 宿主回话 ⇒ 返回选中的**绝对路径**', async () => {
    setTauri(false);
    const unregister = registerDirectoryPickerHost();
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<{ requestId: string }>).detail;
      resolveDirectoryPicker(detail.requestId, 'C:\\Users\\devuser\\proj');
    };
    window.addEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);

    const selected = await pickDirectory({ title: '选择应用目录' });

    window.removeEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
    unregister();
    expect(selected).toBe('C:\\Users\\devuser\\proj');
    expect(openMock).not.toHaveBeenCalled();
  });

  it('⭐ 宿主未挂载 ⇒ 弹 toast + 返回 null（**绝不把 promise 挂死**）', async () => {
    setTauri(false);
    const selected = await pickDirectory();
    expect(selected).toBeNull();
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe('error');
  });

  it('用户取消（宿主回 null）⇒ 返回 null 且不报错', async () => {
    setTauri(false);
    const unregister = registerDirectoryPickerHost();
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<{ requestId: string }>).detail;
      resolveDirectoryPicker(detail.requestId, null);
    };
    window.addEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);

    const selected = await pickDirectory();

    window.removeEventListener(DIRECTORY_PICKER_REQUEST_EVENT, onRequest);
    unregister();
    expect(selected).toBeNull();
    expect(toasts).toHaveLength(0);
  });
});

describe('listSubDirectories —— 走 gateway 的 list_directory', () => {
  it('只返回子目录（is_dir）', async () => {
    invokeMock.mockResolvedValue([
      { name: 'a', path: 'a', is_dir: true, size: 0, modified_at: '', extension: null },
      { name: 'b.txt', path: 'b.txt', is_dir: false, size: 1, modified_at: '', extension: 'txt' },
      { name: 'c', path: 'c', is_dir: true, size: 0, modified_at: '', extension: null },
    ]);
    const dirs = await listSubDirectories('C:\\Users\\devuser');
    expect(invokeMock).toHaveBeenCalledWith('list_directory', {
      root: 'C:\\Users\\devuser',
      path: '.',
    });
    expect(dirs.map((d) => d.name)).toEqual(['a', 'c']);
  });
});

describe('getUserHomeDirectory —— 两种形态各自的来源', () => {
  it('浏览器形态 ⇒ 问 gateway 的 home_directory（sidecar 与浏览器同机）', async () => {
    setTauri(false);
    invokeMock.mockResolvedValue('C:\\Users\\devuser');
    const home = await getUserHomeDirectory();
    expect(invokeMock).toHaveBeenCalledWith('home_directory');
    expect(home).toBe('C:\\Users\\devuser');
  });
});

describe('路径工具（跨平台，不依赖 Tauri 原生 path 插件）', () => {
  it('joinDirectoryPath：Windows 盘符路径用 `\\`', () => {
    expect(joinDirectoryPath('C:\\Users\\devuser', 'ClawDao', 'projects')).toBe(
      'C:\\Users\\devuser\\ClawDao\\projects',
    );
  });

  it('joinDirectoryPath：POSIX 路径用 `/`', () => {
    expect(joinDirectoryPath('/home/me', 'ClawDao', 'projects')).toBe('/home/me/ClawDao/projects');
  });

  it('⭐ v1.0.39：Windows root + POSIX 相对路径（FileManager 的 entry.path）不混用分隔符', () => {
    // sidecar 的 list_directory 恒产出 `/` 相对路径，Windows 上 root 却是 `C:\...`。
    expect(joinDirectoryPath('C:\\Users\\devuser\\proj', 'sub/dir/file.md')).toBe(
      'C:\\Users\\devuser\\proj\\sub\\dir\\file.md',
    );
    expect(resolveEntryPath('C:\\Users\\devuser\\proj', 'sub/dir/file.md')).toBe(
      'C:\\Users\\devuser\\proj\\sub\\dir\\file.md',
    );
  });

  it('⭐ resolveEntryPath：绝对路径按自身形态归一，不再二次拼 root', () => {
    expect(resolveEntryPath('/Users/me/proj', '/tmp/abs/file.md')).toBe('/tmp/abs/file.md');
    expect(resolveEntryPath('C:\\Users\\me\\proj', 'C:/tmp/abs/file.md')).toBe(
      'C:\\tmp\\abs\\file.md',
    );
    expect(resolveEntryPath('/Users/me/proj', 'a/b.md')).toBe('/Users/me/proj/a/b.md');
  });

  it('⭐ POSIX 段里的反斜杠是合法文件名字符，不被误替换', () => {
    expect(joinDirectoryPath('/home/me', 'a\\b.md')).toBe('/home/me/a\\b.md');
  });

  it('parentDirectoryPath：逐级上溯，到根为止', () => {
    expect(parentDirectoryPath('C:\\Users\\devuser\\proj')).toBe('C:\\Users\\devuser');
    expect(parentDirectoryPath('C:\\Users')).toBe('C:\\');
    expect(parentDirectoryPath('C:\\')).toBeNull();
    expect(parentDirectoryPath('/a/b')).toBe('/a');
    expect(parentDirectoryPath('/a')).toBeNull();
  });

  it('isAbsolutePath：认盘符 / UNC / POSIX 根', () => {
    expect(isAbsolutePath('C:\\Users')).toBe(true);
    expect(isAbsolutePath('C:/Users')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share')).toBe(true);
    expect(isAbsolutePath('/home/me')).toBe(true);
    expect(isAbsolutePath('relative/path')).toBe(false);
    expect(isAbsolutePath('')).toBe(false);
  });
});
