/**
 * `resolvePath(root, path)` —— Rust `commands/fs.rs:29-88` 的**逐行移植**。
 *
 * ⭐ 为什么必须移植（plan 076 W0 的硬要求）：
 *   「扩 registry 时**必须同时**把 `commands/fs.rs:29-88` 的 `resolve_path`
 *   越界防护搬到 TS，否则是安全回归。」
 *
 *   背景：Rust 那边每一个 fs 命令都先过 `resolve_path(&root, &path)` ——
 *   它把 root 与 target 都**规范化**（canonicalize = 解析符号链接），
 *   再断言 target 落在 root 之内。少了这一步，命令就成了
 *   「读任意文件」的通道（`root` 是摆设）。
 *
 * ## 语义对齐（与 Rust 一一对应）
 *
 * | Rust | TS | 说明 |
 * |---|---|---|
 * | `std::fs::canonicalize(root)` | `realpathSync(root)` | 都**解析符号链接** |
 * | `target.exists()` | `existsSync(target)` | 存在 ⇒ 规范化（解析 symlink） |
 * | 不存在 ⇒ 按 `components()` 逐段归一，`..` 弹不出 base 就报错 | `resolve()` + 归一循环 | 词法归一，**同样拒绝 `..` 逃逸** |
 * | `target_canonical.starts_with(&root_canonical)` | 同 | 边界断言 |
 *
 * ⭐ 关键点：**「存在就 canonicalize」**。
 *   若只做词法归一（`path.resolve`），一个**指向 root 之外**的符号链接
 *   （如 `root/link → /etc`）会被判成「在 root 内」⇒ 越界。
 *   这正是 plan 076 W2.6 要在 `cwd.ts` 里修的同一类洞，这里一并对齐。
 *
 * ## 与 Rust 的**有意差异**
 *
 * Rust 的 `resolve_path` 对**不存在的绝对路径**用 `/` 作锚点做词法归一，
 * 于是 `/etc/passwd` 这种绝对路径会被判为「不在 root 内」⇒ 拒绝。
 * TS 侧同样处理（见下），**不放松**。
 */

import { existsSync, lstatSync, readlinkSync, realpathSync } from 'fs';
import { basename, dirname, isAbsolute, resolve as pathResolve, sep } from 'path';

/** 抛出的错误类型：调用方据此把「越界」与「IO 错误」区分开。 */
export class PathTraversalError extends Error {
  readonly path: string;
  readonly root: string;
  constructor(path: string, root: string) {
    super(`Path traversal denied: '${path}' resolves outside root '${root}'`);
    this.name = 'PathTraversalError';
    this.path = path;
    this.root = root;
  }
}

/**
 * 词法归一：把 `a/../b` 折叠成 `b`，但**不允许 `..` 弹空栈**
 * （弹空 ⇒ 逃出 base ⇒ 拒绝）。
 *
 * 与 Rust 的 `Component::ParentDir => if !normalized.pop() { return Err }`
 * 逐字对应。
 */
function normalizeLexically(base: string, target: string): string {
  const joined = pathResolve(base, target);
  const parts = joined.split(sep);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      if (out.length <= 1) {
        // 弹不出去了 ⇒ 逃出 base。
        throw new PathTraversalError(target, base);
      }
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join(sep);
}

/**
 * 目标**不存在**时（要新建的文件/目录）：把**最深的已存在祖先** canonicalize
 * （解符号链接），再把剩余段接回去。
 *
 * ## ⭐⭐ 为什么必须这样做（真机取证 2026-12-06，plan 166 §6 判据 13）
 *
 * 旧实现对不存在的目标只做**词法归一** ⇒
 * `root/link → /outside`（空间内指向空间外的软链）时，
 * `root/link/new.txt` 词法上「在 root 内」⇒ **写穿软链逃出 root**。
 * 真机实测：`space_write({ path: 'escape-link/evil2.md' })` **写成功了**，
 * 外部文件被真的创建出来 —— 而读 / 删同类路径都是被拒的（它们的目标已存在，
 * 走的是 `realpath` 分支）。**只有「新建文件」这条路能逃。**
 *
 * ## 判据
 *
 * - 祖先里有软链 ⇒ 解开后再比边界（指向 root 外 ⇒ 外层 `isWithin` 拒绝）。
 * - **broken 软链**（`lstat` 存在但 `realpath` 抛）⇒ 读出链接目标后**从那里继续走**
 *   （不能当成「不存在」放过去 —— `writeFileSync` 会顺着它把文件建到外面去）。
 * - 软链环 / 跳数过多 ⇒ 判不出来 ⇒ **拒绝**（fail-closed）。
 *
 * @param lexical 已经过 `normalizeLexically`（无 `..`）的绝对路径
 */
function canonicalizeThroughAncestors(lexical: string, originalTarget: string, root: string): string {
  const rest: string[] = [];
  let cur = lexical;
  for (let hops = 0; hops < 64; hops++) {
    let stat: { isSymbolicLink(): boolean } | null = null;
    try {
      stat = lstatSync(cur);
    } catch {
      stat = null;
    }
    if (!stat) {
      const parent = dirname(cur);
      if (parent === cur) return lexical; // 一路到根都不存在 ⇒ 交给外层 isWithin 判
      rest.unshift(basename(cur));
      cur = parent;
      continue;
    }
    if (stat.isSymbolicLink()) {
      let real: string;
      try {
        real = realpathSync(cur);
      } catch {
        // broken 软链：realpath 抛 ⇒ 读链接目标，词法解析后继续走
        const link = readlinkSync(cur);
        real = isAbsolute(link) ? link : pathResolve(dirname(cur), link);
      }
      cur = rest.length > 0 ? pathResolve(real, ...rest) : real;
      rest.length = 0;
      continue;
    }
    // 存在的普通文件 / 目录 ⇒ realpath（顺带解掉它自己路径上的软链）后接回剩余段
    const real = realpathSync(cur);
    return rest.length > 0 ? pathResolve(real, ...rest) : real;
  }
  // 软链环 / 跳数过多 ⇒ 判不出边界 ⇒ 拒绝（fail-closed）
  throw new PathTraversalError(originalTarget, root);
}

/**
 * 把 `path` 解析成 root 之内的绝对路径；越界则抛 `PathTraversalError`。
 *
 * @param root 允许的根目录（会被 canonicalize）
 * @param path 相对 root 的路径，或绝对路径（仍必须在 root 内）
 */
export function resolvePath(root: string, path: string): string {
  let rootCanonical: string;
  try {
    rootCanonical = realpathSync(root);
  } catch (err) {
    throw new Error(
      `Invalid root directory '${root}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const target = path ?? '';
  const isAbs = isAbsolute(target);

  // Rust 特例：「.」或空串 + 非绝对路径 ⇒ 解析成 root 自身
  //（而不是进程 CWD）。
  if (!isAbs && (target === '.' || target === '')) {
    return rootCanonical;
  }

  // ⭐⭐ **比 Rust 更严的一处**（2026-10-21 实测发现）：
  //
  //   Rust 版是 `let target = PathBuf::from(path); if target.exists()` ——
  //   而**相对路径的 `exists()` 是相对进程 CWD 的**，不是相对 root。
  //   ⇒ 对 `root/link → /etc` 这种「root 内指向 root 外」的符号链接，
  //     Rust 走的是「不存在 ⇒ 词法归一」那条分支 ⇒ **symlink 逃逸不会被发现**。
  //
  //   实测（本次移植时写的守卫复现）：`resolvePath(root, 'link/secret.txt')`
  //   在 Rust 语义下**不报错**。
  //
  //   ⇒ 这里改成：**先把 target 解析到 root 之下，再判存在性**。
  //     这样「存在 ⇒ realpath（解 symlink）」那条分支才真的覆盖到相对路径。
  //   这是**收紧**（只多拦，不放行），不与 Rust 冲突。
  const candidate = isAbs ? target : pathResolve(rootCanonical, target);

  let targetCanonical: string;
  if (existsSync(candidate)) {
    // 存在 ⇒ canonicalize（解析 `..` 与 symlink，越界的 symlink 会被拒）。
    try {
      targetCanonical = realpathSync(candidate);
    } catch (err) {
      throw new Error(
        `Invalid path '${target}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    // 不存在（要新建的文件/目录）⇒ 词法归一 + **解最深的已存在祖先**。
    // 绝对路径以 `/` 为锚点（与 Rust 的 `PathBuf::from("/")` 一致），
    // 相对路径以 root 为锚点。
    const base = isAbs ? sep : rootCanonical;
    targetCanonical = canonicalizeThroughAncestors(
      normalizeLexically(base, target),
      target,
      root,
    );
  }

  if (!isWithin(rootCanonical, targetCanonical)) {
    throw new PathTraversalError(target, root);
  }
  return targetCanonical;
}

/**
 * `target` 是否在 `root` 之内？
 *
 * ⚠️ 必须**按路径段**比（`startsWith` 的字符串前缀会把
 * `/a/root-evil` 判成在 `/a/root` 内）。
 */
export function isWithin(root: string, target: string): boolean {
  if (target === root) return true;
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  return target.startsWith(rootWithSep);
}
