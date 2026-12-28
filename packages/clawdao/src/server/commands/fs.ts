/**
 * fs 命令的 **sidecar 原生实现** —— plan 076 W0。
 *
 * ## 为什么在这里重新实现一遍（而不是继续转发给 Rust）
 *
 * 迁移前，`POST /api/tauri/:cmd` 会把命令转发到 `http://127.0.0.1:5292/tauri/<cmd>`，
 * 而 **Rust 侧从来没有这条路由**（`grep 'route("/tauri'` 零命中，5292 是 toolbox 端口）
 * ⇒ 这条转发**从来就不通**，web 形态下只有 7 条兜底命令能用。
 *
 * ⭐ 本模块把 fs 命令族**真的**实现出来，并**逐条对齐 Rust 的契约**：
 *   - 参数形状（`root` + `path`）
 *   - 返回形状（`FsEntry` 是 snake_case）
 *   - ⭐ **越界防护**（`resolvePath`，见 `fs-path.ts` 的移植说明）
 *
 * ## 两种参数形状
 *
 * | 形状 | 语义 | 越界防护 |
 * |---|---|---|
 * | `{ root, path }` | **Rust 契约**（绝大多数调用点用这个） | ✅ 有（`resolvePath`） |
 * | `{ path }`（无 root） | **旧 web 兜底形状**（历史遗留：迁移前 sidecar 的 web 兜底就是这么做的） | ❌ 无 —— 与迁移前的 web 行为**逐字一致**（不收紧也不放松） |
 *
 * ⚠️ 旧形状为什么还留着：前端有 5 处调用点用的是旧形状
 * （`services/package/importer.ts` / `exporter.ts` / `piRuntimeManager.ts` /
 * `services/skills/{grep,write_file}.ts`）⇒ 它们在 **Tauri 形态下本来就是坏的**
 * （Rust 侧 `root` 是必填 ⇒ serde 报 `missing field root`），
 * 在 **web 形态下又根本到不了 sidecar**（它们直接 import `@tauri-apps/api/core`）。
 * ⇒ 这条路是「两头都不通」的死路；plan 076 W1 会把前端收敛到集中抽象
 * （`@/services/tauri`），届时它们就会**带着正确的 root** 走到这里。
 *
 *   在 W1 落地前，这里保留旧形状 ⇒ **web 形态的行为与迁移前完全一致**（零回归）。
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { basename, dirname, extname, join, resolve as pathResolve } from 'path';

import { resolvePath } from './fs-path';
// ⭐ v1.0.38 / plan 166 W0-4 —— 删除进垃圾箱（`delete_entry` 有 root 时）
import { isInsideTrash, moveToTrash, removeTrashRowsUnder, TRASH_DIR_NAME } from './trash';
import { expandHomeDir, getHomeDirectory } from '../paths';

/** Rust `FsEntry` 的逐字镜像（snake_case，无 serde rename）。 */
export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: string;
  extension: string | null;
}

/** Rust `FsMetadata` 的逐字镜像。 */
export interface FsMetadata {
  size: number;
  is_dir: boolean;
  is_file: boolean;
  modified_at: string;
  created_at: string | null;
  extension: string | null;
}

/**
 * Rust `format_time` 的对齐实现：`%Y-%m-%dT%H:%M:%S%.3f%:z`（**本地时区** + 偏移）。
 *
 * ⭐ 不用 `toISOString()`：那是 UTC + `Z`，与 Rust 的本地时间 + `±HH:MM` 不同形
 *   ⇒ 前端拿到的字符串格式会变（看起来像 bug，但不是）。
 */
export function formatTime(date: Date): string {
  const p = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const offH = p(Math.floor(off / 60));
  const offM = p(Math.abs(off) % 60);
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
    `T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}` +
    `.${p(date.getMilliseconds(), 3)}${sign}${offH}:${offM}`
  );
}

export function statOf(abs: string) {
  try {
    return statSync(abs);
  } catch {
    return null;
  }
}

/**
 * 从入参里取「root + path」；旧形状（无 root）时 root 缺省为 `undefined`。
 */
function rootAndPath(args: Record<string, unknown>): { root?: string; path: string } {
  const path = String(args.path ?? '');
  // ⭐ `root` 是**可选**的（不传 = 用绝对路径 / 家目录展开，见 `absoluteTarget`）。
  //   ⚠️ 写法必须是 `args.root !== undefined` —— 命令参数契约守卫
  //     （`__tests__/command-arg-contract.test.ts`）靠这个形状识别「内联可选键」；
  //     改成 `=== undefined || === null` 会被它读成「必填」⇒ 误报
  //     「sidecar 读 args.root，但前端没传这个键」（plan 078 的
  //     `useLocalMedia` 调 `invoke('get_metadata', { path })` 不传 root ⇒ 触发）。
  const root = args.root !== undefined && args.root !== null ? String(args.root) : undefined;
  return { root, path };
}

/**
 * 只要 `root` 的命令（`rename_entry` / `search_files`）。
 *
 * ⭐ 分出来是为了**契约清晰**：这两个命令的前端**不传** `path`
 *   （`invoke('rename_entry', { root, oldPath, newPath })`），
 *   若用 `rootAndPath` 就等于「读了一个前端不传的键」——
 *   不会出错，但会让「参数契约对账」误报，也让人以为它需要 path。
 */
export function rootOnly(args: Record<string, unknown>): string | undefined {
  return args.root === undefined || args.root === null ? undefined : String(args.root);
}

/**
 * ⭐ v1.0.39 跨平台口径（coding-standards §13）：列目录返回的 `path` 必须**与入参
 * `path` 同形态**，不能一律硬拼 `/`：
 *
 * - FileManager 传的是相对路径（`docs/sub`）⇒ 输出 POSIX `/`（web 的树 / 高亮 /
 *   `previewTabs` 都按 `/` 分段）。
 * - `services/skills/glob.ts` 传的是**绝对路径**；Windows 上 `path` 是 `C:\...`
 *   ⇒ 旧实现产出 `C:\...\sub/file` 混合串，`toRelative()` 认不出 root ⇒ agent 的
 *   glob 在 Windows 上恒返回空。
 */
function joinListedPath(base: string, name: string): string {
  const trimmed = base.replace(/[\\/]+$/, '');
  const windowsBase = /^[A-Za-z]:/.test(base) || base.startsWith('\\\\');
  const sep = windowsBase ? '\\' : '/';
  return trimmed ? trimmed + sep + name : name;
}

/**
 * 把用户给的 path 变成一个**绝对路径**。
 *
 * - 有 root ⇒ 走 `resolvePath`（**有越界防护**）。
 * - 无 root（旧形状）⇒ 展开 `~` 后按绝对路径处理（**无防护**，与迁移前的 web 兜底一致）。
 */
function absoluteTarget(root: string | undefined, path: string): string {
  if (root !== undefined) return resolvePath(root, path);
  const expanded = expandHomeDir(path);
  return pathResolve(expanded);
}

/* ─────────────────────────────────────────────────────────── 命令实现 ── */

export function listDirectory(args: Record<string, unknown>): FsEntry[] {
  const { root, path } = rootAndPath(args);
  const dirPath = absoluteTarget(root, path);
  // ⭐ plan 166 W0-4 —— **顶层**的 `.trash` 不进文件树（它由垃圾箱 UI 管理）。
  //   只在列 root 自身时隐藏：嵌套目录里用户自己叫 `.trash` 的照常显示。
  const isRootListing = path === '' || path === '.';

  let entries: FsEntry[] = [];
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (isRootListing && entry.name === TRASH_DIR_NAME) continue;
      const stat = statOf(join(dirPath, entry.name));
      const fileName = entry.name;
      const relPath = path === '' || path === '.' ? fileName : joinListedPath(path, fileName);
      entries.push({
        name: fileName,
        path: relPath,
        is_dir: entry.isDirectory(),
        size: stat?.size ?? 0,
        modified_at: stat ? formatTime(stat.mtime) : '',
        extension: entry.isDirectory() ? null : extname(fileName).replace(/^\./, '') || null,
      });
    }
  } catch {
    // Rust 版在 read_dir 失败时返回 Err ⇒ 这里抛出去，由路由转成错误响应。
    throw new Error(`Failed to read directory '${path}'`);
  }

  // 目录优先，其次按名称（大小写不敏感）—— 与 Rust 的 sort_by 一致。
  entries.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return entries;
}

/** 文本文件读取上限 50MB（与 Rust 一致）。 */
const MAX_TEXT_BYTES = 50 * 1024 * 1024;
/** 二进制文件读取上限 100MB（与 Rust 一致）。 */
const MAX_BINARY_BYTES = 100 * 1024 * 1024;

/**
 * ⭐⭐ v1.0.37 / plan 148 —— **限量读**（可选参数 `maxBytes`）。
 *
 * ## 为什么需要它
 *
 * 大文件预览的**卡死发生在渲染**（WebKit 排版超长单行），
 * 但"只看开头"这条退路需要**只读文件的前一段** ⇒ 不能只靠前端截字符串
 * （那等于把整份文件都读进了内存）。
 *
 * ⇒ `maxBytes` 让服务端**只读前 N 字节**：大文件也只付 64KB 的 I/O。
 *
 * ## 契约
 *
 * | `maxBytes` | 行为 |
 * |---|---|
 * | 不传 | **行为完全不变**（全读，仍受 50MB 上限约束） |
 * | `N` 且文件 ≤ N | 全读（等价于不传） |
 * | `N` 且文件 > N | 只读前 N 字节 |
 * | `N` > 50MB | 报错（限量读也不能突破内存上限） |
 *
 * ⚠️ **截断会切在多字节字符中间** ⇒ 用 `TextDecoder` 解码后
 *   去掉末尾的替换字符（U+FFFD），避免把半个汉字糊在预览里。
 */
function readMaxBytesArg(args: Record<string, unknown>): number | undefined {
  const raw = args.maxBytes;
  if (raw === undefined || raw === null) return undefined;
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (!Number.isInteger(n)) return undefined;
  return n;
}

/** 读文件的前 `maxBytes` 字节并解码成 UTF-8 文本（切在多字节中间时去掉残尾）。 */
function readFileHead(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const read = readSync(fd, buf, 0, maxBytes, 0);
    const text = new TextDecoder('utf-8').decode(buf.subarray(0, read));
    // 末尾若是「被切断的多字节字符」，解码器会吐一个 U+FFFD（0xFFFD）⇒ 去掉它。
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === 0xfffd) end -= 1;
    return text.slice(0, end);
  } finally {
    closeSync(fd);
  }
}

export function readTextFile(args: Record<string, unknown>): string {
  const { root, path } = rootAndPath(args);
  const filePath = absoluteTarget(root, path);
  const stat = statOf(filePath);
  // ⭐ v1.0.34 / plan 080 —— 两种「读不到」给**能看懂**的文案。
  //
  //   旧实现统一抛 `Failed to read metadata: '<path>'`（不存在时）
  //   而目录则是底层 EISDIR 直接冒出来 ⇒ 前端只能把一句
  //   「Failed to read metadata」原样弹给用户，且**状态码仍是 400**
  //   （这里**不改** 400 这个映射 —— 改它会让前端的错误分支全变）。
  if (!stat) throw new Error(`File not found: ${path}`);
  if (stat.isDirectory()) throw new Error(`Path is a directory: ${path}`);

  // ⭐ plan 148 —— 限量读分支（不传 `maxBytes` 时**行为与从前完全一致**）。
  const maxBytes = readMaxBytesArg(args);
  if (maxBytes !== undefined) {
    if (maxBytes > MAX_TEXT_BYTES) throw new Error('maxBytes too large (max 50MB)');
    if (stat.size > maxBytes) return readFileHead(filePath, maxBytes);
    return readFileSync(filePath, 'utf-8');
  }

  if (stat.size > MAX_TEXT_BYTES) {
    throw new Error('File too large for text preview (max 50MB)');
  }
  return readFileSync(filePath, 'utf-8');
}

export function readFileBinary(args: Record<string, unknown>): string {
  const { root, path } = rootAndPath(args);
  const filePath = absoluteTarget(root, path);
  const stat = statOf(filePath);
  if (!stat) throw new Error(`Failed to read metadata: '${path}'`);
  if (stat.size > MAX_BINARY_BYTES) throw new Error('File too large (max 100MB)');
  return readFileSync(filePath).toString('base64');
}

/** 不带 root 的读取（对应 Rust `read_file_bytes_unrestricted`）。 */
export function readFileBytesUnrestricted(args: Record<string, unknown>): string {
  const path = String(args.path ?? '');
  const filePath = pathResolve(expandHomeDir(path));
  const stat = statOf(filePath);
  if (!stat) throw new Error(`Failed to read metadata for '${path}'`);
  if (!stat.isFile()) throw new Error(`Path is not a file: ${path}`);
  return readFileSync(filePath).toString('base64');
}

export function writeTextFile(args: Record<string, unknown>): void {
  const { root, path } = rootAndPath(args);
  // Rust 侧的参数名是 `content`；旧 web 兜底用的是 `contents`。
  const content = String(args.content ?? args.contents ?? '');
  const filePath = absoluteTarget(root, path);
  const parent = dirname(filePath);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  writeFileSync(filePath, content, 'utf-8');
}

export function createDirectory(args: Record<string, unknown>): void {
  const { root, path } = rootAndPath(args);
  const full = absoluteTarget(root, path);
  mkdirSync(full, { recursive: true });
}

/**
 * `delete_entry` —— 删除（**移入垃圾箱**，plan 166 W0-4）。
 *
 * ⭐ v1.0.34 / plan 080 —— **删除必须幂等**。
 *
 *   真机事故（2026-11-01）：启动阶段前端按时清理陈旧临时项，目标早就不在了
 *   ⇒ 旧实现抛 `Failed to read metadata: '<path>'` ⇒ 路由映射成 **400**
 *   ⇒ 浏览器网络层打红字，启动即 4 条 400。
 *
 *   语义上也该如此：以前两个分支本来就是 `rmSync(..., { force: true })`
 *   （`force: true` 的含义正是「不存在也不报错」）⇒ 旧的前置 stat 检查
 *   反而**与自己的实现相矛盾**：图存不存在已经判断过了，存在则删，不存在也删。
 *   ⇒ 目标不存在 ⇒ 直接返回（不抛）。
 *
 * ⚠️ 依据（故意写在代码里，防以后有人「两头都补」）：Rust 侧的 `delete_entry`
 * 已随 plan 076 W6 **退役** ⇒ sidecar 是**唯一**实现，不存在双端分叉。
 *
 * ## ⭐ plan 166 W0-4 —— 不再是永久删除
 *
 * - **有 `root`**（Rust 契约形状，有 `resolvePath` 边界）⇒ 移入 `root` 内的
 *   `.trash/` + 记 `trash_entries`（30 天内可还原；见 `commands/trash.ts`）。
 *   删**垃圾箱里**的东西 ⇒ 永久删除（用户已经确认要丢掉）。
 * - **无 `root`**（旧 web 兜底形状，**没有边界防护**）⇒ 仍是永久删除：
 *   不给一个没有边界的形状配「无边界的垃圾箱」（零回归）。
 */
export function deleteEntry(args: Record<string, unknown>): void {
  const { root, path } = rootAndPath(args);
  const full = absoluteTarget(root, path);
  if (!statOf(full)) return;

  if (root === undefined) {
    // 旧形状：保持迁移前的永久删除语义。
    if (statOf(full)!.isDirectory()) rmSync(full, { recursive: true, force: true });
    else rmSync(full, { force: true });
    return;
  }

  // ⭐ 删垃圾箱里的东西 = 彻底删除（并清掉它的记录行）。
  if (isInsideTrash(root, full)) {
    rmSync(full, { recursive: true, force: true });
    removeTrashRowsUnder(root, full);
    return;
  }

  moveToTrash(root, full);
}

export function renameEntry(args: Record<string, unknown>): void {
  const root = rootOnly(args);
  const oldPath = String(args.oldPath ?? args.old_path ?? '');
  const newPath = String(args.newPath ?? args.new_path ?? '');
  const oldFull = absoluteTarget(root, oldPath);
  const newFull = absoluteTarget(root, newPath);
  try {
    renameSync(oldFull, newFull);
  } catch (err) {
    throw new Error(
      `Failed to rename '${oldPath}' to '${newPath}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function getMetadata(args: Record<string, unknown>): FsMetadata {
  const { root, path } = rootAndPath(args);
  const full = absoluteTarget(root, path);
  const stat = statOf(full);
  if (!stat) throw new Error(`Failed to read metadata: '${path}'`);
  return {
    size: stat.size,
    is_dir: stat.isDirectory(),
    is_file: stat.isFile(),
    modified_at: formatTime(stat.mtime),
    created_at: stat.birthtime ? formatTime(stat.birthtime) : null,
    extension: stat.isDirectory() ? null : extname(path).replace(/^\./, '') || null,
  };
}

/** Rust `resolve_relative_path`：返回相对 root 的干净相对路径。 */
export function resolveRelativePath(args: Record<string, unknown>): string {
  const { root, path } = rootAndPath(args);
  if (root === undefined) {
    throw new Error('resolve_relative_path requires a root');
  }
  const canonical = resolvePath(root, path);
  const rootCanonical = resolvePath(root, '.');
  if (!canonical.startsWith(rootCanonical)) throw new Error('Path is outside root');
  const rel = canonical.slice(rootCanonical.length).replace(/^[/\\]/, '');
  return rel === '' ? '.' : rel;
}

/** Rust `save_data_url_file`：把 `data:image/...;base64,...` 落盘。 */
export function saveDataUrlFile(args: Record<string, unknown>): void {
  const { root, path } = rootAndPath(args);
  const dataUrl = String(args.dataUrl ?? args.data_url ?? '');
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('Invalid data URL: no comma separator');
  const meta = dataUrl.slice(0, comma);
  if (!meta.includes(';base64')) {
    throw new Error(`Only base64 data URLs are supported (got: ${meta})`);
  }
  const payload = dataUrl.slice(comma + 1).trim();
  const bytes = Buffer.from(payload, 'base64');
  const filePath = absoluteTarget(root, path);
  const parent = dirname(filePath);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
  writeFileSync(filePath, bytes);
}

/** 搜索时跳过的重目录（与 Rust 一致）。 */
export const SEARCH_SKIPPED = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'build',
  '.DS_Store',
  '.clawdao-cache',
  '__pycache__',
  // ⭐ plan 166 W0-4 —— 垃圾箱里的东西**不该被搜到**（用户已经删了）。
  TRASH_DIR_NAME,
]);
const SEARCH_MAX_DIRS = 2000;

/** Rust `search_files`：在 root 里递归找名字含 query 的文件/目录。 */
export function searchFiles(args: Record<string, unknown>): FsEntry[] {
  const root = rootOnly(args);
  if (root === undefined) throw new Error('search_files requires a root');
  const rootPath = resolvePath(root, '.');
  const q = String(args.query ?? '').trim().toLowerCase();
  const limit = Math.min(Math.max(Number(args.limit ?? 200) || 200, 1), 500);
  if (!q) return [];

  const results: FsEntry[] = [];
  let dirsVisited = 0;
  const stack: Array<{ dir: string; rel: string }> = [{ dir: rootPath, rel: '' }];

  while (stack.length && results.length < limit && dirsVisited < SEARCH_MAX_DIRS) {
    const current = stack.pop()!;
    dirsVisited++;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (SEARCH_SKIPPED.has(entry.name)) continue;
      const abs = join(current.dir, entry.name);
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.name.toLowerCase().includes(q)) {
        const stat = statOf(abs);
        results.push({
          name: entry.name,
          path: rel,
          is_dir: entry.isDirectory(),
          size: stat?.size ?? 0,
          modified_at: stat ? formatTime(stat.mtime) : '',
          extension: entry.isDirectory() ? null : extname(entry.name).replace(/^\./, '') || null,
        });
        if (results.length >= limit) break;
      }
      if (entry.isDirectory()) stack.push({ dir: abs, rel });
    }
  }
  return results;
}


/* ── 来自 `commands/system.rs` 的两条（无 root 语义，与 Rust 一致）──────── */

// ⭐⭐ 安全审计 2026-12-07：这三条「无 root 语义」命令的 path 来自 renderer，
//   此前**零校验** ⇒ sidecar 形态下可任意路径写/删（与 Rust 侧同款漏洞）。
//   现在统一走 path-guard（与 Rust path_guard.rs 判据同源，fail-closed）。
import { guardUserHomePath } from './path-guard';

/** Rust `ensure_directory`：绝对路径 + path-guard 校验。 */
export function ensureDirectory(args: Record<string, unknown>): void {
  const expanded = expandHomeDir(String(args.path ?? ''));
  const p = guardUserHomePath(expanded);
  mkdirSync(p, { recursive: true });
}

/** Rust `remove_directory`：绝对路径 + path-guard 校验，不存在视为成功。 */
export function removeDirectory(args: Record<string, unknown>): void {
  const expanded = expandHomeDir(String(args.path ?? ''));
  const p = guardUserHomePath(expanded);
  if (!existsSync(p)) return;
  rmSync(p, { recursive: true, force: true });
}

/** Rust `path_exists`：绝对路径 + path-guard 校验。 */
export function pathExists(args: Record<string, unknown>): boolean {
  const expanded = expandHomeDir(String(args.path ?? ''));
  return existsSync(guardUserHomePath(expanded));
}

/**
 * `home_directory` —— 用户家目录的**绝对路径**。
 *
 * ⭐ 浏览器形态为什么需要它（v1.0.33 fix-15）：
 *   前端要算「默认项目目录」（`~/ClawDao/projects`），而浏览器形态没有
 *   Tauri 的 `@tauri-apps/api/path` ⇒ `homeDir()` 抛错 ⇒ 默认路径恒为空
 *   ⇒「创建应用」弹窗打开即残废（路径框显示 `/应用名称`）。
 *   sidecar 与浏览器**同机** ⇒ 这里返回的就是用户真正的家目录。
 *
 * 返回值口径与 `expandHomeDir()` 取家目录的表达式**完全一致**。
 */
export function homeDirectory(): string {
  return getHomeDirectory();
}

/**
 * Rust `allow_fs_scope_directory`。
 *
 * ⭐ web 形态下**没有** Tauri 的 capability scope 体系（那是 webview 侧的事），
 *   而 sidecar 本身就能访问文件系统 ⇒ 这里是**语义上的空操作**，
 *   但必须**成功返回**（前端拿它当「这一步成功了」用）。
 */
export function allowFsScopeDirectory(): void {
  /* web 形态无 scope 概念 —— 空操作，但返回成功。 */
}

export { basename, dirname, join };
