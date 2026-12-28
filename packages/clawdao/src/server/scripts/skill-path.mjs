/**
 * src/server/scripts/skill-path.mjs —— v1.0.34 / plan 080
 *
 * 「脚本要加载的 .skill.md 到底在哪」的**唯一解析入口**（四个脚本共用一份，
 * 禁止各抄一份 —— 本仓在「同一逻辑多份副本」上栽过太多次）。
 *
 * ── 为什么需要它（真机 ENOENT ×744）──────────────────────────────────
 *
 * 真机报错（2026-11-01，控制台刷了 744 次）：
 *
 *   ENOENT .../agent-server/bin/memory-extract.skill.md
 *
 * 根因：`bin/launcher.js` 是 `bun build --target bun` 产出的**单文件 bundle**
 *   ⇒ 四个 `.mjs` 都被**内联**进 `launcher.js`
 *   ⇒ 它们里面的 `import.meta.url` 现在指向 **`bin/launcher.js`**
 *   ⇒ 旧写法 `dirname(fileURLToPath(import.meta.url))` = `.../bin`
 *   ⇒ 去 `.../bin/*.skill.md` 找 ⇒ **必然 ENOENT**
 *   （而 skill.md 实际躺在 `src/server/scripts/`，安装包里已确认存在）。
 *
 * ⚠️ 注意这条错误**不致命也不显眼**：脚本各自 catch 后降级/重试，
 *   于是控制台被同一条 ENOENT 刷屏 —— 用户看到的是「多处 error」。
 *
 * ── 解析顺序 ───────────────────────────────────────────────────────
 *
 *   ① `<pkgRoot>/src/server/scripts/<name>` —— **打包形态的正解**。
 *      pkgRoot = 从本模块所在目录**向上找**含 `manifest.json` 的目录
 *      （`packages/clawdao/manifest.json` / 安装包的 `agent-server/manifest.json`）。
 *   ② `<本模块所在目录>/<name>` —— **源码形态的正解**
 *      （直跑 `src/server/scripts/*.mjs` 时这里就是同一份目录）。
 *   ③ 都找不到 ⇒ **抛错**，并把**两个试过的绝对路径**都带上
 *      （缺了这个，下一个人还得再查一遍 ENOENT 到底在找什么）。
 *
 * ⚠️ 本文件是 `.mjs`（不是 `.ts`）：它被 `.mjs` 脚本 import，
 *   而 `.mjs` 脚本不能 import `.ts`（会要求 tsconfig/bundler 参与，
 *   且 `bun build` 的单文件 bundle 里也不需要多一层编译）。
 *   ⇒ 所以这里用 `node:fs` 自己走目录，**不** import 任何 `.ts` 模块。
 *
 * @module server/scripts/skill-path
 */

import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 本模块所在目录（源码形态下 = `src/server/scripts`；bundle 形态下 = `bin`）。 */
function moduleDir() {
  const dir = /** @type {{ dir?: string }} */ (import.meta).dir;
  if (typeof dir === 'string' && dir.length > 0) return dir;
  return dirname(fileURLToPath(import.meta.url));
}

/**
 * 从某个目录向上找「含 manifest.json 的目录」= 包根。
 * @param {string} startDir
 * @returns {string | null}
 */
function findPackageRoot(startDir) {
  let dir = resolvePath(startDir);
  for (;;) {
    const manifest = join(dir, 'manifest.json');
    try {
      if (existsSync(manifest) && statSync(manifest).isFile()) return dir;
    } catch {
      // 权限/竞态 ⇒ 当作不存在，继续向上。
    }
    const parent = dirname(dir);
    if (parent === dir) return null; // 到根了
    dir = parent;
  }
}

/**
 * 解析一个脚本同级 `.skill.md`（或任意同目录资源）的**绝对路径**。
 *
 * 解析顺序与为何如此，见文件头注。
 *
 * @param {string} name 文件名，如 `memory-extract.skill.md`
 * @returns {string} 存在且可读的绝对路径
 * @throws 两个候选路径都不存在时，错误信息里带上**两个绝对路径**
 */
export function resolveSkillPath(name) {
  if (typeof name !== 'string' || name.length === 0) {
    throw new Error('resolveSkillPath: name must be a non-empty string');
  }

  const here = moduleDir();

  /** @type {string[]} */
  const tried = [];

  // ① 打包形态：<pkgRoot>/src/server/scripts/<name>
  const pkgRoot = findPackageRoot(here);
  if (pkgRoot) {
    const bundled = join(pkgRoot, 'src', 'server', 'scripts', name);
    tried.push(bundled);
    try {
      if (existsSync(bundled) && statSync(bundled).isFile()) return bundled;
    } catch {
      // 落到下一个候选
    }
  }

  // ② 源码形态：<本模块所在目录>/<name>
  const sibling = join(here, name);
  tried.push(sibling);
  try {
    if (existsSync(sibling) && statSync(sibling).isFile()) return sibling;
  } catch {
    // 落到抛错
  }

  throw new Error(
    `resolveSkillPath: cannot find "${name}". Tried:\n` +
      tried.map((p) => `  - ${p}`).join('\n'),
  );
}
