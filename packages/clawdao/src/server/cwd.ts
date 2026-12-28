/**
 * cwd.ts — cwd boundary validation, extracted from `pi-runtime.ts`.
 *
 * Why a separate file: the original `validateCwd` lived next to the
 * full Pi runtime, which means a test file trying to import it
 * transitively pulls in `@earendil-works/pi-coding-agent` and its
 * native bindings. This module only depends on Node built-ins
 * (`node:path`, `node:fs`, `process.env`), so it can be unit-tested
 * from a vitest file in the same package with no extra setup.
 *
 * Behaviour (unchanged from the original):
 *
 *   1. Empty/undefined → undefined (session uses SDK default cwd).
 *   2. CLAWDAO_CWD_ALLOW_ANY=1 → skip all checks (escape hatch).
 *   3. Must be absolute (per platform rules — see `path.isAbsolute`).
 *   4. Must resolve to an existing directory. If the path does not
 *      exist BUT its parent does, we auto-create it (`mkdirSync`
 *      recursive) — covers the common case where the user data root
 *      (`~/ClawDao`) hasn't been touched yet this session.
 *   5. Must be a real directory (not a file / dangling symlink).
 *   6. Optional allow-list via `CLAWDAO_CWD_ALLOW_ROOTS` (colon-
 *      separated). Empty list = any absolute path accepted.
 *
 * v1.0.31-pi fix: the previous implementation called
 * `path.isAbsolute(cwd)` directly. On Windows this returns false for
 * any string with leading whitespace, BOM, or other invisible byte
 * at offset 0 (because the drive-letter check needs the very first
 * char to be the letter). Frontends occasionally hand us strings with
 * leading whitespace (settings-store round-trips, accidental
 * concatenation, copy-paste with NBSP, etc.) and the resulting
 * "cwd must be absolute" error message points at a path that looks
 * perfectly valid in the user-visible text. We now:
 *   - strip a single leading BOM (U+FEFF) — `String.prototype.trim()`
 *     does NOT strip it per ECMA-262 spec table 32, so we pin the
 *     behaviour at the seam where this string entered our process;
 *   - `trim()` everything else (spaces, tabs, CRLF).
 * And we now embed `len=` + first/last char code in the error so the
 * next time this fires we can tell at a glance whether the path is a
 * relative path that just got through, a drive-relative `C:foo`, or
 * a string with an unexpected leading byte.
 */

import { isAbsolute, resolve, sep, delimiter } from 'path';
import { existsSync, mkdirSync, statSync, realpathSync } from 'fs';

function allowedCwdRoots(): string[] {
  const raw = process.env.CLAWDAO_CWD_ALLOW_ROOTS ?? '';
  // Split on the platform PATH list separator (';' on Windows, ':'
  // elsewhere). A hardcoded ':' would mangle Windows drive letters
  // (`C:\foo` → `C` + `\foo`) — see the cross-platform rules in
  // AGENTS.md (PATH 分隔符禁止 split(':')).
  return raw.split(delimiter).map((s) => s.trim()).filter(Boolean);
}

/**
 * 全局逃生舱 `CLAWDAO_CWD_ALLOW_ANY` 在**发布构建**里被**编译期剔除**。
 *
 * ⭐ plan 076 W2.6：它是一个「关掉全部 cwd 边界检查」的开关。
 *   在 dev 里它是必要的（临时把 cwd 指到别处调试）；在**发布**构建里它
 *   是一颗定时炸弹：任何能设环境变量的人（或任何被注入的环境）都能
 *   让 agent 的工具作用域变成任意目录。
 *
 * ⇒ 发布形态由 `CLAWDAO_RELEASE=1` 标记（Tauri 的 release 侧车启动时注入，
 *   见 `services/embedded.rs`）⇒ 逃生舱在 release 里**无效**。
 */
function releaseBuild(): boolean {
  return process.env.CLAWDAO_RELEASE === '1';
}

export function validateCwd(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined;
  if (process.env.CLAWDAO_CWD_ALLOW_ANY === '1') {
    if (!releaseBuild()) return cwd;
    throw new Error(
      'CLAWDAO_CWD_ALLOW_ANY is disabled in release builds ' +
        '(cwd boundary checks are mandatory).',
    );
  }

  // Defensive trim — see the file header note. We strip leading BOM
  // first (U+FEFF), then whitespace from both ends. The original
  // string is discarded; no caller needs it.
  const trimmed = cwd.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return undefined;

  if (!isAbsolute(trimmed)) {
    // Surface enough diagnostic info to debug the next occurrence
    // without a debugger. Hex char codes are easier to read than
    // glyphs for invisible characters (BOM = 0xfeff, NBSP = 0xa0,
    // ZWSP = 0x200b, etc.).
    const first = trimmed.charCodeAt(0);
    const last = trimmed.charCodeAt(trimmed.length - 1);
    throw new Error(
      `cwd must be absolute, got: ${trimmed} ` +
        `(len=${trimmed.length}, first=0x${first.toString(16)}, last=0x${last.toString(16)})`,
    );
  }

  const resolved = resolve(trimmed);

  // Path doesn't exist yet — try to auto-create the leaf only when
  // its parent exists. This keeps a typo (`C:\Users\devuser\ClawDaO`
  // instead of `…\ClawDao`) loud (parent exists → mkdir succeeds →
  // wrong dir gets created with a clear, debuggable error downstream)
  // while still being friendly to the bootstrap case where the
  // app's data root hasn't been materialized yet.
  if (!existsSync(resolved)) {
    const parent = resolve(resolved, '..');
    if (existsSync(parent)) {
      try {
        mkdirSync(resolved, { recursive: true, mode: 0o700 });
        console.log(`[cwd] validateCwd auto-created cwd: ${resolved}`);
      } catch (err) {
        throw new Error(
          `cwd does not exist and could not be created: ${resolved} (${
            err instanceof Error ? err.message : String(err)
          })`,
        );
      }
    } else {
      throw new Error(`cwd does not exist: ${resolved}`);
    }
  }

  // statSync check: must be a directory, not a file/symlink-to-file.
  try {
    const stat = statSync(resolved);
    if (!stat.isDirectory()) {
      throw new Error(`cwd is not a directory: ${resolved}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('cwd ')) throw err;
    throw new Error(
      `cwd not accessible: ${resolved} (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  // ⭐ plan 076 W2.6：**符号链接逃逸**。
  //
  //   上面全是**词法**判断（`resolve` / `startsWith`）⇒ 一个
  //   「允许根内的软链指向根外」的路径会**蒙混过关**：
  //       allowedRoot/link → /etc      （link 在允许根内，/etc 在外）
  //   词法上 `allowedRoot/link/passwd` 看着在根内 ⇒ 放行 ⇒ 读到了 /etc/passwd。
  //
  //   ⇒ 这里用 `realpath`（**解析符号链接**）拿到**真实路径**再做边界判断。
  //     允许根也一并 realpath（否则根本身是软链时，两边形态不一致，
  //     会把合法的 cwd 误判成越界 —— 宁可误报也不误放）。
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch (err) {
    throw new Error(
      `cwd not resolvable (realpath failed): ${resolved} (${
        err instanceof Error ? err.message : String(err)
      })`,
    );
  }

  const roots = allowedCwdRoots();
  if (roots.length > 0) {
    const ok = roots.some((root) => {
      let realRoot: string;
      try {
        realRoot = realpathSync(resolve(root));
      } catch {
        // 允许根不存在 ⇒ 没法比较 ⇒ 视为不匹配（不放行）。
        return false;
      }
      return real === realRoot || real.startsWith(realRoot + sep);
    });
    if (!ok) {
      throw new Error(
        `cwd ${real} is not under an allowed root (CLAWDAO_CWD_ALLOW_ROOTS)`,
      );
    }
  }
  return real;
}
