/**
 * services/fs/directoryPicker.ts — 「选一个文件夹」的**单一出口**。
 *
 * ⭐⭐⭐ 为什么需要它（v1.0.33 fix-15）：
 *
 *   用户实测：**浏览器形态下所有「文件夹相关操作」都没响应**。
 *   根因不是「浏览器没有原生文件夹选择器」这一条，而是三件事叠在一起：
 *
 *   ① **能力前提**：`@tauri-apps/plugin-dialog` 是 Tauri 原生插件，
 *      浏览器里调用会抛 `TypeError`（`window.__TAURI_INTERNALS__` 不存在）。
 *      —— 这一条是真的兼容性问题。
 *
 *   ② **逻辑缺陷（真 bug）**：三个入口（`CreateProjectMenu` /
 *      `NewProjectMenu` / `ProjectCreateModal`）**没有任何 web 分支**，
 *      异常被 `console.error` 吞掉 ⇒ 用户点下去**零反馈** ⇒ 「没响应」。
 *      只有 `useAttachmentPicker.pickFolder` 有 web 分支，但它给出的结论
 *      （「浏览器暂不支持选文件夹」）**是错的**。
 *
 *   ③ **被误判的平台限制**：gateway / sidecar 就跑在**同一台机器**上，
 *      而 `list_directory` / `create_directory` / `read_text_file` /
 *      `read_file_binary` 全是 **gateway 托管命令**（浏览器形态可达），
 *      并且 `list_directory` 在无 root 时**接受绝对路径** ⇒
 *      浏览器形态**完全能拿到本机目录的绝对路径**。
 *      实测：`POST /api/tauri/list_directory {path:'C:\\Users\\devuser'}` → 200，
 *      返回 48 个子目录（绝对路径）。
 *
 *   ⇒ 所以本文件给 web 形态补一个**真的能用的目录浏览器**
 *     （走 gateway 的 `list_directory` 逐级浏览），
 *     而不是一句「浏览器不支持」就把用户挡在门外。
 *
 * ## 契约
 *
 * - `pickDirectory()` **永不抛异常**：失败会弹 toast 并返回 `null`。
 *   （「用户取消」与「出错了」对调用方来说都是「没选中」⇒ 不必区分。）
 * - 宿主未挂载时也会 toast 报错并返回 `null` ⇒ **绝不静默挂起**。
 */

import { invoke } from '../tauri';
import { isTauriMode } from '../tauri';
import { showAppToast } from '../toast';

/** `list_directory` 的返回项（sidecar `FsEntry`，snake_case）。 */
export interface FsDirectoryEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  extension: string | null;
}

export interface DirectoryPickerOptions {
  /** 弹窗标题（默认「选择文件夹」）。 */
  title?: string;
  /** 起始目录（默认用户家目录）。 */
  startPath?: string;
}

/** 宿主监听的事件名。 */
export const DIRECTORY_PICKER_REQUEST_EVENT = 'app:pickDirectory';

/** 宿主发给服务端的请求详情。 */
export interface DirectoryPickerRequestDetail {
  requestId: string;
  title: string;
  startPath?: string;
}

/** 等待宿主回话的 promise 登记表（requestId → resolve）。 */
const pending = new Map<string, (path: string | null) => void>();

/** 已挂载的宿主数量（0 ⇒ 没人能回话 ⇒ 别把 promise 挂死）。 */
let hostCount = 0;
let requestSeq = 0;

/**
 * 宿主挂载时调用，返回注销函数。
 *
 * ⭐ 存在的理由：`pickDirectory()` 是**服务层**函数（组件和 hook 都能调），
 *   而弹窗是 React 组件 ⇒ 用「事件 + 登记表」把两者接起来
 *   （与仓库既有的 `app:showToast` 范式一致）。
 */
export function registerDirectoryPickerHost(): () => void {
  hostCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hostCount = Math.max(0, hostCount - 1);
  };
}

/** 宿主回话：把选中的路径（或 null = 取消）交回给等待方。 */
export function resolveDirectoryPicker(requestId: string, path: string | null): void {
  const resolve = pending.get(requestId);
  if (!resolve) return;
  pending.delete(requestId);
  resolve(path);
}

/**
 * 路径工具（`joinDirectoryPath` / `isWindowsStylePath` / `isAbsolutePath` /
 * `parentDirectoryPath`）现在住在 **`./pathUtils`** ——
 * 那是**零依赖**的纯模块 ⇒ redux slice / 持久化层也能安全引用它，
 * 而不必把 `services/tauri`（Tauri IPC）一起拖进来。
 *
 * 这里原样转出，**保持既有 import 路径不变**。
 */
export {
  isWindowsStylePath,
  isAbsolutePath,
  joinDirectoryPath,
  parentDirectoryPath,
  normalizeDirectoryPath,
  resolveEntryPath,
} from './pathUtils';

/**
 * 用户家目录。
 *
 * - Tauri 形态：`@tauri-apps/api/path` 的 `homeDir()`（原生，最准）。
 * - Web 形态：gateway 的 `home_directory` 命令 —— sidecar 与浏览器**同机**，
 *   由它回答家目录在哪，前端不用猜分隔符。
 */
export async function getUserHomeDirectory(): Promise<string> {
  if (isTauriMode()) {
    const { homeDir } = await import('@tauri-apps/api/path');
    return homeDir();
  }
  return invoke<string>('home_directory');
}

/**
 * 列出某个目录下的**子目录**（绝对路径）。
 *
 * 走 `list_directory`（gateway 托管命令）⇒ 两种形态都可用：
 * 桌面端走同一个 gateway，浏览器端靠会话 cookie。
 *
 * ⭐ 传的是 **`{ root, path: '.' }`** 而不是 `{ path: 绝对路径 }`：
 *   - sidecar 的 fs 族契约是 `{ root, path }`（`root` = 边界根），
 *     前端不传 `root` 会被「参数契约守卫」判红（sidecar 读了 args.root）；
 *   - 带 root 还能白拿**越界防护**（`resolvePath` 断言目标落在 root 之内）。
 *   - `path: '.'` 是 Rust 侧的特例 ⇒ 解析成 root 自身（即「列这个目录」）。
 */
export async function listSubDirectories(path: string): Promise<FsDirectoryEntry[]> {
  const entries = await invoke<FsDirectoryEntry[]>('list_directory', { root: path, path: '.' });
  return (Array.isArray(entries) ? entries : []).filter((entry) => entry?.is_dir);
}

/** 把异常变成一句人能看懂的话。 */
function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

/**
 * 选一个文件夹 → 返回**绝对路径**；用户取消 / 出错 → `null`。
 *
 * ⭐ 永不抛异常 ⇒ 调用方不必写 try/catch，也不会出现「点了没反应」。
 */
export async function pickDirectory(options: DirectoryPickerOptions = {}): Promise<string | null> {
  const title = options.title ?? '选择文件夹';

  if (isTauriMode()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({ directory: true, multiple: false, title });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      console.warn('[directoryPicker] tauri dialog failed:', err);
      showAppToast(`打开文件夹选择器失败：${errorText(err)}`, 'error');
      return null;
    }
  }

  // ── Web 形态 ──────────────────────────────────────────────────────────
  if (hostCount === 0) {
    showAppToast('文件夹选择器未就绪（目录浏览器宿主缺失）', 'error');
    return null;
  }

  return new Promise<string | null>((resolve) => {
    const requestId = `dir-picker-${++requestSeq}`;
    pending.set(requestId, resolve);
    window.dispatchEvent(
      new CustomEvent<DirectoryPickerRequestDetail>(DIRECTORY_PICKER_REQUEST_EVENT, {
        detail: { requestId, title, startPath: options.startPath },
      }),
    );
  });
}
