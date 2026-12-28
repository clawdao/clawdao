#!/usr/bin/env node
/**
 * plan 076 —— 「npm 包自包含」守卫（验收 A9 + A10 的可执行版）。
 *
 * ## 为什么要有它
 *
 * 目标形态是「`npm i -g @clawdao/clawdao` → `clawdao gateway start` → 浏览器可用」。
 * 这条链路上有**两个**只在消费者机器上才会暴露的失效：
 *
 *   **A9（包不完整）**：tarball 里缺 `bin/`、`src/`、`manifest.json`、`web/`
 *     ⇒ 装完了才发现「命令在，但跑不起来」。
 *   **A10（安装就炸）**：包里带了**仓库级**的生命周期脚本
 *     （例如根 `preinstall` 那种 `node scripts/check-build-env.mjs`）
 *     ⇒ 消费者的机器上没有 `scripts/` ⇒ `npm i -g` **直接失败**。
 *
 * 这两条在开发者机器上**永远看不出来**（仓库里 `scripts/` 就在那儿）⇒
 * 必须有一条**在仓库里就能跑**的守卫。
 *
 * 用法：
 *   node scripts/audit/npm-package-self-contained.mjs
 *   node scripts/audit/npm-package-self-contained.mjs --json
 *
 * 退出码：0 = 通过；1 = 有违例。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PKG_DIR = join(ROOT, 'packages', 'clawdao');
const ROOT_PKG = join(ROOT, 'package.json');

const AS_JSON = process.argv.includes('--json');
/**
 * ⭐ 逃生口：允许「tarball 里没有前端」只降级为提示。
 *
 * ⭐ 什么时候用：CI 里**不构建前端**的场景（构建慢且与本守卫无关）。
 * ⭐ 什么时候**不许**用：发布前 —— 那种包装到用户机器上，
 *   `clawdao gateway start` 只发 API、浏览器打开是一片白。
 */
const ALLOW_MISSING_WEB = process.argv.includes('--allow-missing-web');

/* --------------------------------------------------------------- 判据 */

/** tarball 里**必须**有的东西。 */
const REQUIRED_IN_TARBALL = [
  'package.json',
  'bin/clawdao.mjs',
  'manifest.json',
];

/** tarball 里**必须没有**的东西（仓库级路径 / 构建垃圾）。 */
const FORBIDDEN_PREFIXES = [
  'scripts/',
  'docs/',
  'apps/',
  'packages/',
  'node_modules/',
  'deps/',
  'lib/',
  'src-tauri/',
  '.git/',
];

/** ⭐ `files` 白名单里必须有的条目（`web/` 只有构建后才在磁盘上存在，
 *  所以白名单是它的**权威**判据）。 */
const REQUIRED_IN_FILES_WHITELIST = [
  'bin/clawdao.mjs',
  'src/',
  'migrations/',
  'manifest.json',
  'web/',
];

/** ⭐ 发布包里**不允许**出现的生命周期脚本 —— 它们是「仓库级脚本跑在消费者机器上」
 *  这类失效的入口（plan 076 R1）。 */
const FORBIDDEN_LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare'];

const problems = [];
const notes = [];

/* ------------------------------------------------------------- 执行 */

if (!existsSync(PKG_DIR)) {
  console.error(`❌ 找不到发布包目录：${PKG_DIR}`);
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
const rootPkg = JSON.parse(readFileSync(ROOT_PKG, 'utf8'));

// ── 判据 1：根包必须 private（否则它才是「会被误发布」的那个）─────────────
if (rootPkg.private !== true) {
  problems.push(
    `根 package.json 的 private 不是 true —— 根包是 private 才轮到 packages/clawdao 当发布包` +
      `（yarn v1 要求 workspaces 根必须 private；npm 也拒发 private 包）。`,
  );
}

// ── 判据 2：发布清单的形状 ──────────────────────────────────────────────
if (pkg.name !== '@clawdao/clawdao') {
  problems.push(`发布包名不是 @clawdao/clawdao（现在是 ${pkg.name}）`);
}
if (pkg.private === true) {
  problems.push('发布包被标成了 private:true —— npm 会拒发');
}
if (!pkg.bin || !pkg.bin.clawdao) {
  problems.push('发布包没有 bin.clawdao —— `npm i -g` 之后不会有 clawdao 命令');
}
if (!pkg.files || !Array.isArray(pkg.files)) {
  problems.push('发布包没有 files 白名单 —— 会把整个仓库打进去');
} else {
  for (const entry of REQUIRED_IN_FILES_WHITELIST) {
    if (!pkg.files.includes(entry)) {
      problems.push(`files 白名单少了 ${entry} —— 装出来的东西不完整`);
    }
  }
}
if (!pkg.engines || !pkg.engines.node) {
  problems.push('发布包没有 engines.node —— 消费者装到不支持的 node 上会跑不起来');
}

// ── 判据 3：⭐ 不许带仓库级生命周期脚本（A10 的核心）────────────────────
const lifecycle = Object.keys(pkg.scripts || {}).filter((k) => FORBIDDEN_LIFECYCLE.includes(k));
if (lifecycle.length) {
  problems.push(
    `发布包带了生命周期脚本 ${lifecycle.join(', ')} —— 它们会在**消费者机器**上执行，` +
      `而仓库级脚本（scripts/ 等）根本不在 tarball 里 ⇒ 安装直接失败（plan 076 R1）。`,
  );
}

// ── 判据 4：⭐ tarball 实际内容（A9 的核心）────────────────────────────
let tarballFiles = [];
try {
  const out = execFileSync(
    'npm',
    ['pack', '--dry-run', '--json', '--ignore-scripts'],
    { cwd: PKG_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const parsed = JSON.parse(out);
  tarballFiles = (parsed[0]?.files ?? []).map((f) => f.path);
} catch (err) {
  problems.push(
    `npm pack --dry-run 失败：${err.stderr || err.message}\n` +
      `（无法验证 A9「包自包含」—— 这一条不能靠推断。）`,
  );
}

if (tarballFiles.length) {
  for (const need of REQUIRED_IN_TARBALL) {
    if (!tarballFiles.includes(need)) {
      problems.push(`tarball 里没有 ${need} —— 装出来的东西不完整`);
    }
  }
  for (const f of tarballFiles) {
    for (const bad of FORBIDDEN_PREFIXES) {
      if (f === bad || f.startsWith(bad)) {
        problems.push(`tarball 里混进了仓库级路径 ${f}（前缀 ${bad}）`);
        break;
      }
    }
  }
  // src/ 至少要有一批文件（不是空目录）
  if (!tarballFiles.some((f) => f.startsWith('src/') && f.endsWith('.ts'))) {
    problems.push('tarball 的 src/ 里没有 .ts 源码 —— 核心代码没进包');
  }
  // ⭐⭐ `migrations/`：**sidecar 建库要读的 schema**（plan 076 W3）。
  //
  //   实测踩过：白名单里只有 `src/`，`migrations/` **没进包**
  //   ⇒ 消费者机器上 `migrationsDir()` 指向不存在的目录 ⇒ `loadMigrations()` 返回空
  //   ⇒ **一张表都建不出来** ⇒ 每条 DB 命令都报「no such table」。
  //   而当时的守卫**放行**了（它根本不知道 migrations 的存在）⇒
  //   ⇒ 这里不仅要查「有没有」，还要查「**条数对不对**」（防「只进了一半」）。
  const migrationsDir = join(PKG_DIR, 'migrations');
  if (existsSync(migrationsDir)) {
    const onDisk = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
    const inTarball = tarballFiles.filter((f) => f.startsWith('migrations/') && f.endsWith('.sql'));
    if (inTarball.length === 0) {
      problems.push(
        `tarball 里没有 migrations/*.sql —— sidecar 在消费者机器上**建不出任何表**` +
          `（plan 076 W3：schema 必须随包走）。`,
      );
    } else if (inTarball.length !== onDisk.length) {
      problems.push(
        `tarball 里的 migrations/*.sql 只有 ${inTarball.length} 个，磁盘上有 ${onDisk.length} 个` +
          `⇒ **只进了一半** ⇒ 两端 schema 会漂移。`,
      );
    }
  } else {
    problems.push('packages/clawdao/migrations 目录不存在 —— sidecar 没有 schema 可用');
  }

  // web/：构建后才存在
  // ⭐⭐ 2026-10-22：这条从「提示」升级为**判负** —— 目标形态是
  //   「`npm i -g` → `clawdao gateway start` → 浏览器可用」，
  //   而**没有前端**的包 = gateway 只发 API、浏览器打开是一片白
  //   （实测：tarball 642KB / 无 web/ ⇒ `GET /` 返回 **503**）。
  //   ⇒ 缺前端 ⇒ **不可发布**。
  //   逃生口：`--allow-missing-web`（CI 里不构建前端的场景必须显式声明）。
  const webInTarball = tarballFiles.some((f) => f.startsWith('web/'));
  const webOnDisk = existsSync(join(PKG_DIR, 'web'));
  const hasIndexHtml = tarballFiles.includes('web/index.html');
  if (webOnDisk && !webInTarball) {
    problems.push('磁盘上有 packages/clawdao/web（前端产物）但 tarball 里没有 ⇒ files 白名单漏了');
  }
  if (!hasIndexHtml) {
    const msg =
      'tarball 里没有 web/index.html ⇒ gateway 托管不出前端（`GET /` 会返回 503）' +
      '⇒ 「npm i -g → clawdao gateway start → 浏览器可用」这条链是断的。' +
      '发布前请先 `yarn run build:web`。';
    if (ALLOW_MISSING_WEB) {
      notes.push(`${msg}（本次带 --allow-missing-web ⇒ 降级为提示）`);
    } else {
      problems.push(msg);
    }
  } else {
    // ⭐⭐ 资源自洽：index.html 引用的每个 ./assets/* 必须在 tarball 里。
    //   （同类事故：浏览器报 "Failed to fetch dynamically imported module"
    //    ⇒ 页面壳在、懒加载 chunk 缺 ⇒ 整个功能区白屏。）
    // ⭐ 读**磁盘上**的那份（npm pack 就是把 `packages/clawdao/` 原样打包
    //   ⇒ 磁盘上的 index.html 与 tarball 里的是同一份）
    const indexHtml = existsSync(join(PKG_DIR, 'web', 'index.html'))
      ? readFileSync(join(PKG_DIR, 'web', 'index.html'), 'utf8')
      : '';
    const refs = new Set(
      [...indexHtml.matchAll(/(?:src|href)="\.?\/?([^"]+\.(?:js|css|svg|woff2?|png|jpg|webp))"/g)].map(
        (m) => `web/${m[1].replace(/^\.?\//, '')}`,
      ),
    );
    const missing = [...refs].filter((r) => !tarballFiles.includes(r));
    if (missing.length > 0) {
      problems.push(
        `web/index.html 引用了 ${missing.length} 个 tarball 里**不存在**的资源` +
          `（⇒ 浏览器会懒加载失败 ⇒ 白屏）：${missing.slice(0, 5).join('、')}`,
      );
    }
  }
}

/* ------------------------------------------------------------- 输出 */

const report = {
  package: pkg.name,
  version: pkg.version,
  tarballFileCount: tarballFiles.length,
  problems,
  notes,
};

if (AS_JSON) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  console.log(`📦 ${report.package}@${report.version}`);
  console.log(`   tarball 文件数：${report.tarballFileCount}`);
  for (const n of notes) console.log(`   ℹ️  ${n}`);
  if (problems.length) {
    console.error(`\n❌ ${problems.length} 条违例：`);
    for (const p of problems) console.error(`   - ${p}`);
  } else {
    console.log('\n✅ npm 包自包含（A9 + A10）全部通过');
  }
}

process.exit(problems.length ? 1 : 0);
