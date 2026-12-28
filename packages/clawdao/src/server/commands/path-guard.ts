/**
 * path-guard —— renderer/gateway 传入的「高危绝对路径」统一校验。
 *
 * 与 Rust 侧 `apps/desktop/src-tauri/src/core/security/path_guard.rs`
 * 的 `check_scope_only(PathScope::UserHome, ...)` **判据同源**：
 *   - 必须落在 $HOME 内（项目目录可被用户选在 home 任意位置）；
 *   - 敏感目录恒定拒绝（.ssh / .aws / .gnupg / .config/gh / .kube /
 *     .docker / .npmrc / .netrc）；
 *   - 词法消解 `..` 后再判，挡住 `$HOME/.clawdao/../../.ssh/evil` 这类绕过；
 *   - 符号链接解析后判（realpath 对现存部分）。
 *
 * ⭐ 只用于「无 root 语义」的写侧高危命令（ensure_directory /
 * remove_directory）。只读的 path_exists 走同一守卫保持一致口径。
 *
 * fail-closed：任何校验失败都抛错，绝不降级放行。
 */

import { existsSync, realpathSync } from 'fs';
import { isAbsolute, normalize, sep } from 'path';

import { getHomeDirectory } from '../paths';

/** 敏感目录片段 —— 命中即拒（与 Rust blocklist 对齐）。
 * ⭐ Windows 路径分隔符是 `\` ⇒ 不能把 `.config/gh` 写死成单个带 `/` 的片段，
 *   改成逐段比较；同时 Windows 文件系统大小写不敏感（`.SSH` 就是 `.ssh`），
 *   统一小写后再比，堵住大小写绕过。 */
const BLOCKED_SEGMENTS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.npmrc',
  '.netrc',
] as const;

/**
 * 校验路径：必须绝对、在 $HOME 内、不命中敏感目录黑名单。
 * 返回归一化后的绝对路径；不合法时抛 Error（含原因，便于前端定位）。
 */
export function guardUserHomePath(raw: string): string {
  if (!raw || typeof raw !== 'string') {
    throw new Error('path-guard: path must be a non-empty string');
  }
  if (raw.includes('\0')) {
    throw new Error('path-guard: path contains null byte');
  }
  if (!isAbsolute(raw)) {
    throw new Error(`path-guard: path must be absolute: ${raw}`);
  }

  // 1) 词法消解 . / .. —— normalize 不会触碰文件系统，纯字符串层面。
  const normalized = normalize(raw);

  // 2) 对「最深现存祖先」做 realpath，解析符号链接，再拼回剩余尾部。
  const resolved = resolveSymlinkPrefix(normalized);

  const home = normalize(getHomeDirectory());

  // 3) 必须在 $HOME 内（用 sep 边界，避免 /home/u2 误命中 /home/u）。
  //    Windows 文件系统大小写不敏感且 realpath 可能改大小写 ⇒ 按平台归一化比较。
  const cmp = process.platform === 'win32'
    ? (s: string) => s.toLowerCase()
    : (s: string) => s;
  if (cmp(resolved) !== cmp(home) && !cmp(resolved).startsWith(cmp(home) + cmp(sep))) {
    throw new Error(`path-guard: path outside home: ${raw}`);
  }

  // 4) 敏感目录黑名单（相对 $HOME 的路径片段）。
  //    按分隔符切段 + 小写 ⇒ 同时兼容 POSIX `/` 与 Windows `\`，并堵大小写绕过。
  const rel = resolved.slice(home.length).replace(/^[/\\]/, '');
  const segments = rel.split(/[/\\]/).filter(Boolean).map((s) => s.toLowerCase());
  const first = segments[0];
  const second = segments[1];
  for (const seg of BLOCKED_SEGMENTS) {
    if (first === seg) {
      throw new Error(`path-guard: blocked sensitive path (${seg}): ${raw}`);
    }
  }
  // 两段式黑名单：`~/.config/gh`（GitHub CLI 凭据）。
  if (first === '.config' && second === 'gh') {
    throw new Error('path-guard: blocked sensitive path (.config/gh): ' + raw);
  }

  return normalized;
}

/** realpath 最深现存祖先 + 拼回不存在尾部。 */
function resolveSymlinkPrefix(path: string): string {
  let cursor = path;
  const tail: string[] = [];
  for (;;) {
    if (existsSync(cursor)) {
      try {
        const real = realpathSync(cursor);
        return tail.length ? normalize([real, ...tail.reverse()].join('/')) : real;
      } catch {
        // realpath 竞态 ⇒ fail-closed
        throw new Error(`path-guard: cannot resolve path: ${cursor}`);
      }
    }
    const idx = cursor.lastIndexOf(sep);
    if (idx <= 0) {
      throw new Error(`path-guard: cannot resolve any ancestor of ${path}`);
    }
    tail.push(cursor.slice(idx + 1));
    cursor = cursor.slice(0, idx) || sep;
  }
}
