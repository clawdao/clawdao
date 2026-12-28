/**
 * services/fs/pathUtils.ts —— **纯路径工具**（零依赖、零副作用）。
 *
 * ⭐ 为什么要单独一个模块（v1.0.33 fix-17）：
 *   这些函数被**到处**用 —— redux slice、持久化层、弹窗组件、目录浏览器。
 *   如果它们住在 `directoryPicker.ts` 里，那个文件会连带 import
 *   `services/tauri` / `services/toast` ⇒ **redux slice 也会被拖进
 *   Tauri IPC 与 toast 依赖**（纯数据层不该有这些）。
 *   ⇒ 纯工具单独成文件，任何层都能安全引用。
 *
 * ## 为什么不用 `@tauri-apps/api/path` 的 `join`
 *
 * ① 那是 **Tauri 原生插件** ⇒ 浏览器形态直接抛错
 *    （实测：「新建空白应用」「应用市场 → 更改安装目录」在浏览器里必挂）。
 * ② 它按**运行平台**选分隔符，而我们要按**基路径的形态**选 ——
 *    因为 sidecar 与浏览器**同机**，基路径的形态就是真实磁盘的形态。
 *
 * ## 分隔符规则（v1.0.33 fix-17 的核心）
 *
 * Windows 盘符 / UNC 基路径 ⇒ 一律用 `\`；
 * POSIX 基路径 ⇒ 一律用 `/`。
 * ⇒ **绝不出现** `C:\Users\devuser\ClawDao\projects/测试应用` 这种混合串
 *   （用户实测 2026-10-23：弹窗里显示成 `projects/测试应用`，
 *   而且这个混合串被**存进了应用卡片**）。
 */

/** 路径看起来是不是 Windows 盘符路径（`C:\...` / `C:/...`）或 UNC（`\\server\share`）。 */
export function isWindowsStylePath(path: string): boolean {
  if (!path) return false;
  // UNC：`\\server\share`（两个反斜杠开头）
  if (path.startsWith('\\\\')) return true;
  return /^[A-Za-z]:[\\/]?/.test(path);
}

/** 判断是不是「绝对路径」（Windows 盘符 / UNC / POSIX 根）。 */
export function isAbsolutePath(path: string): boolean {
  if (!path) return false;
  if (isWindowsStylePath(path)) return true;
  if (path.startsWith('/')) return true;
  return false;
}

/**
 * 拼路径（跨平台）。
 *
 * ⭐ 按**基路径的形态**选分隔符：Windows 盘符 / UNC ⇒ `\`；POSIX ⇒ `/`。
 */
export function joinDirectoryPath(base: string, ...segments: string[]): string {
  let out = base;
  for (const seg of segments) {
    if (!seg) continue;
    const windows = isWindowsStylePath(out);
    const sep = windows ? '\\' : '/';
    // ⭐ v1.0.39 路径兼容：段内部也可能带着**另一种**分隔符。
    //   FileManager 的 `entry.path` / `previewFile.path` 由 sidecar 统一产出 POSIX `/`，
    //   而 Windows 上 `rootPath` 是 `C:\...` ⇒ 旧实现只截段首，拼出 `C:\a/b/c` 混合串
    //   （「复制路径」对话框里的 `C:\.../sub/file.md`）。Windows 上 `/` 与 `\` 指向
    //   同一路径，归一成 `\` 零风险；POSIX 上 `\` 是**合法文件名字符**，绝不能替换。
    const normalizedSeg = windows ? seg.replace(/\//g, '\\') : seg;
    out = out.replace(/[\\/]+$/, '') + sep + normalizedSeg.replace(/^[\\/]+/, '');
  }
  return out;
}

/**
 * FileManager「完整路径」唯一入口（复制路径 / 在文件管理器中显示 / 默认应用打开）。
 *
 * - 相对路径（`entry.path` / `previewFile.path`）：按 `rootPath` 的形态拼，避免
 *   `C:\Users\me\proj/sub/file.md` 这种 `C:\` + `/` 混用。
 * - 绝对路径（`revealInDock` 合成的那种）：按**自身**形态归一，避免二次拼 root。
 */
export function resolveEntryPath(rootPath: string, entryPath: string): string {
  return isAbsolutePath(entryPath)
    ? normalizeDirectoryPath(entryPath)
    : joinDirectoryPath(rootPath, entryPath);
}

/**
 * 把**已经存下来的**路径归一成平台一致的分隔符。
 *
 * ⭐⭐⭐ v1.0.33 fix-17 —— 修「历史数据里的混合分隔符」。
 *   旧实现硬拼 `'/'` ⇒ Windows 上存下来的是
 *   `C:\Users\devuser\ClawDao\projects/测试应用`
 *   ⇒ 卡片显示难看，而且这种路径被当成**字面目录名**传给
 *   `git clone` / 解压时**会多出一层目录**。
 *
 * ⇒ 读存量数据时归一（`C:\a/b` → `C:\a\b`）——
 *   Windows 上两者指向**同一个目录**，所以归一是**零风险**的。
 *   POSIX 路径**原样返回**（那里的 `/` 是对的）。
 */
export function normalizeDirectoryPath(path: string): string {
  if (!path) return path;
  if (!isWindowsStylePath(path)) return path;
  return path.replace(/\//g, '\\');
}

/**
 * 父目录；已经在根则返回 `null`。
 *
 * `C:\Users\devuser` → `C:\Users` → `C:\` → `null`（根）
 * `/a/b` → `/a` → `/` → `null`
 */
export function parentDirectoryPath(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (!trimmed) return null;
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (idx < 0) return null;
  const parent = trimmed.slice(0, idx);
  if (!parent) return null;
  // `C:` → `C:\`（盘符根）
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  return parent;
}
