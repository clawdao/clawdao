#!/usr/bin/env node
/**
 * release-artifacts.mjs — `release/<version>/` 里每个 arch 产物叫什么、
 * 什么算"已构建"、怎么只删某一个 arch 的——唯一出处。
 *
 * 为什么单独抽出来：build-mac.mjs（本 arch 构建前清自己的旧包 + 命中已构建
 * 就跳过）和 clean-and-rebuild.mjs（release 前置清理，只在"要重建"时才删旧包）
 * 必须用**同一套**判定。两边各写一份的话，会出现"前置清理按 A 规则删了产物、
 * build-mac 按 B 规则又判定可复用"这种自相矛盾的状态。
 *
 * 命名（与 consolidate-bundles.mjs 的 PLATFORM_LAYOUT 对齐，改那边记得改这里）：
 *   ClawDao_<version>_<label>.dmg        tauri 自己产出的 dmg
 *   ClawDao_<label>.app.tar.gz[.sig]     我们 flatten 出来的更新包
 *   mac-<label>/                         解包后的 .app（仅供本地调试）
 * label 是 tauri 的 arch token：arm64 → "aarch64"（不是 "arm64"！）、
 * x86_64 → "x64"、universal → "universal"。
 *
 * ponytail: 已覆盖 macOS（.dmg + app.tar.gz）与 Windows（三个 NSIS 包）。
 * Linux 仍是单 arch 且照旧整目录清 —— 等真需要按 arch 清再加
 * （CI 上 workspace 全新建，不受影响）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./tauri-paths.mjs";
import { rmRfSync } from "./rm-rf.mjs";

/** macOS 三个 arch 标签，即 release/<version>/ 文件名里的 arch 段。 */
export const MAC_ARCH_LABELS = ["aarch64", "x64", "universal"];

/**
 * 非 mac 平台的 arch 段。同一个 arch 在 tauri 各安装包格式里写法不统一：
 * Windows NSIS 是 `x64` / `aarch64`；Linux deb 与 AppImage 是 `amd64` / `arm64`，
 * rpm 又是 `x86_64` / `aarch64`。三个都列上，少一个就会漏删、留下上一轮的旧包。
 * （对齐 consolidate-bundles.mjs 的 PLATFORM_LAYOUT.archLabels。）
 */
const TRIPLE_ARCH_LABELS = {
  aarch64: ["aarch64", "arm64"],
  x86_64: ["x86_64", "x64", "amd64"],
  universal: ["universal"],
};

/** triple → 该 arch 在 release/<version>/ 文件名里可能出现的全部 token。 */
export function archLabelsForTriple(triple) {
  return TRIPLE_ARCH_LABELS[String(triple).split("-")[0]] || [];
}

/**
 * 文件名是否属于这个 arch。
 *
 * 用"边界 + 字面量"而不是拆段相等：`x86_64`（rpm）自己含下划线，拆成段就再也
 * 匹配不上了 —— 那会让 rpm 的旧包永远删不掉（`clawdao-1.0.29-1.x86_64.rpm`）。
 * 边界仍限定在 `[._-]`，所以 x64 / aarch64 / x86_64 之间不会互相误伤。
 *
 * @param {string} name
 * @param {string|string[]} labels
 */
export function matchesArch(name, labels) {
  const list = Array.isArray(labels) ? labels : [labels];
  if (list.length === 0) return false;
  return new RegExp(`(^|[._-])(${list.join("|")})([._-]|$)`).test(name);
}

/** 版本号，读的是 consolidate-bundles.mjs 省略 --version 时用的同一个文件。 */
export function readConfigVersion() {
  const cfgPath = path.join(
    REPO_ROOT,
    "apps/desktop/src-tauri/tauri.conf.json"
  );
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf8")).version || null;
  } catch {
    return null;
  }
}

/**
 * `release/<version>/` 的绝对路径。
 * 注意它在**仓库根**，不在 apps/desktop 下——build-desktop.mjs 以前的
 * skip-if-exists 就是拿 workspaceRoot 拼的，指向一个永不存在的目录。
 */
export function releaseVersionDir(version) {
  return path.join(REPO_ROOT, "release", version);
}

/** 本 arch 在 release/<version>/ 里应有的文件/目录名。 */
export function archArtifacts(version, label) {
  return {
    dmg: `ClawDao_${version}_${label}.dmg`,
    tar: `ClawDao_${label}.app.tar.gz`,
    sig: `ClawDao_${label}.app.tar.gz.sig`,
    subdir: `mac-${label}`,
  };
}

/**
 * "进包的源头"——这些路径下有任何一个文件比 release/<version>/ 里的产物新，
 * 产物就算过期，必须重打。只看存在性会出事：源码改了、包还在，skip 一命中
 * 就把旧包当成"已构建"留着，`yarn build` 走完一遍 release/ 里还是上一次的
 * dmg（2026-09-12：改完 tauri.conf.json 的 CSP 再 build，arm64 的 dmg 停在
 * 改动之前，日志只说"✓ 完成"）。
 *
 * 生成物一律不在列（apps/desktop/dist、node_modules/.vite、内嵌服务的 bin/ 与
 * deps/）：它们每次 build 都被重写，mtime 永远比 dmg 新，纳进来 skip 就永不
 * 生效。同理，改了内嵌服务源码后要保证进包，用 --force。
 */
/**
 * `resources/embedded/` 下**不是源码**的目录（构建期产物 / 暂存区）。
 *
 * `arch` 是 build-win-universal.mjs 的 Phase 2 暂存 ARM64 双胞胎的地方
 * （`clawdao-arm64.exe` / `bun-arm64.exe`），它**只在双架构构建时存在**，
 * 不在版本控制里，也不是任何东西的源码。
 *
 * 为什么必须显式排除：上面那个循环是"目录里有什么就列什么 src/"的通配写法，
 * 2026-10-15 真跑一次 universal 构建之后，`arch` 出现在磁盘上，
 * 于是被当成内嵌服务加了 `arch/src` 这条**根本不存在的根**。
 * 后果不是崩溃（`newestMtimeUnder` 对不存在的路径静默跳过），
 * 而是 `release-artifacts.stale.test.mjs` 的"所有列出的根都必须真实存在"
 * 守卫开始报一个看起来毫不相关的失败 —— 让真正的回归更难被看见。
 *
 * 同类目录还有 `agent-server/bin`（bun + launcher.js 落点），
 * 但那个目录名本来就不匹配 `<name>/src` 的形态，所以不受影响。
 */
const NON_SOURCE_EMBEDDED_DIRS = new Set(["arch"]);

export function shippedInputRoots() {
  const roots = [
    // ⭐ plan 076 S1.3：前端源码搬到 `packages/web/`（`apps/desktop/src` 已不存在）。
    //   注意下面的 packages 通配**也会**把 `packages/web/src` 加进来 ——
    //   重复无害（newestMtimeUnder 取最大值），但显式写出来是为了让
    //   「列出的根都真实存在」这条守卫能盯住它。
    "packages/web/src",
    "apps/desktop/src-tauri/src",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop/src-tauri/Cargo.toml",
    "apps/desktop/package.json",
  ];
  // 每个 workspace 包的 src/。
  // ⭐ plan 076 S1.1：内嵌服务（核心主程序）也搬进了 `packages/`（`packages/clawdao`）
  //   ⇒ 不再需要单独扫 `apps/desktop/src-tauri/resources/embedded`。
  //
  // ⚠️⚠️ 2026-10-23：这条通配**只能收真实存在的 `src/` 目录**。
  //   起因：`packages/` 下除了 workspace 包，还可能有**普通文件**
  //   （`packages/README.md` 就是 plan 076 新加的工作区说明）。
  //   旧写法「目录里有什么就列什么 src/」会把它变成
  //   `packages/README.md/src` —— 一条**根本不存在的根**。
  //   后果不是崩溃（`newestMtimeUnder` 对不存在的路径静默跳过），
  //   而是 `release-artifacts.stale.test.mjs` 的「所有列出的根都必须真实存在」
  //   守卫报一个看起来毫不相关的失败 —— 让真正的回归更难被看见。
  //   ⭐ 与上面 `NON_SOURCE_EMBEDDED_DIRS`（`arch` 暂存区）是**同一类**问题：
  //     通配扫描必须自己保证不制造假根，而不是靠一个黑名单兜。
  for (const group of ["packages"]) {
    let names;
    try {
      names = fs.readdirSync(path.join(REPO_ROOT, group));
    } catch {
      continue;
    }
    for (const name of names) {
      if (NON_SOURCE_EMBEDDED_DIRS.has(name)) continue;
      const srcRel = path.join(group, name, "src");
      // 只收**真实存在且是目录**的 src/。
      let isDir = false;
      try {
        isDir = fs.statSync(path.join(REPO_ROOT, srcRel)).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) continue;
      roots.push(srcRel);
    }
  }
  return roots;
}

/** 递归取最新 mtime；不存在的路径静默跳过（不是所有包都有 src/）。 */
export function newestMtimeUnder(abs, acc = { mtimeMs: 0, path: null }) {
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    return acc;
  }
  if (st.isDirectory()) {
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const e of entries) {
      if (e.isDirectory() && (e.name === "node_modules" || e.name.startsWith(".")))
        continue;
      newestMtimeUnder(path.join(abs, e.name), acc);
    }
  } else if (st.mtimeMs > acc.mtimeMs) {
    acc.mtimeMs = st.mtimeMs;
    acc.path = abs;
  }
  return acc;
}

// 一次进程内只扫一遍：源文件不会在脚本运行中途变新。
let _newestInput;
/** @returns {{mtimeMs: number, mtime: Date, rel: string}|null} */
export function newestShippedInput() {
  if (_newestInput !== undefined) return _newestInput;
  let acc = { mtimeMs: 0, path: null };
  for (const rel of shippedInputRoots()) {
    acc = newestMtimeUnder(path.join(REPO_ROOT, rel), acc);
  }
  _newestInput = acc.path
    ? {
        mtimeMs: acc.mtimeMs,
        mtime: new Date(acc.mtimeMs),
        rel: path.relative(REPO_ROOT, acc.path),
      }
    : null;
  return _newestInput;
}

/**
 * 产物是否已经被源头追上。相等不算过期——同一次构建里 consolidate 拷完文件、
 * preflight 又摸了一下源文件的 mtime 是常态，卡死秒级差只会天天误判重打。
 */
export function artifactIsStale(artifactMtimeMs, newestInput = newestShippedInput()) {
  return !!newestInput && newestInput.mtimeMs > artifactMtimeMs;
}

/**
 * dmg 上有没有公证票据（`xcrun stapler validate`）。
 *
 * "这个包能不能发"在本地唯一可查的信号：公证跑过 → 票钉在 dmg 上；没跑过 →
 * 没有票。2026-09-12：手动 `yarn build --force`（没带 --notarization）产出三个
 * 新鲜但**未公证**的 dmg，`yarn release` 只看新鲜度就当成"已构建"直接上传了。
 *
 * 只有 requireNotarized 的调用路径会用到（每个包 ~0.5s，按路径缓存）。查不了
 * （非 mac / 没 xcrun / 超时）一律返回 true：查不到不等于没公证，不能因此把
 * 每次 build 都变成全量重打。
 */
const _notarizedCache = new Map();
export function isNotarized(dmgPath) {
  if (process.platform !== "darwin") return true;
  if (_notarizedCache.has(dmgPath)) return _notarizedCache.get(dmgPath);
  const r = spawnSync("xcrun", ["stapler", "validate", dmgPath], {
    stdio: "ignore",
    timeout: 30_000,
  });
  const ok = r.status === 0;
  _notarizedCache.set(dmgPath, ok);
  return ok;
}

/**
 * 本 arch 是否已经构建过**且不过期**——skip-if-already-built 的判定。
 *
 * 两个条件都得满足：dmg + 更新包都在（存在性），且都比最新的进包源文件新
 * （新鲜度）。旧的那条只看存在性，源码改了也照样 skip。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.requireNotarized] 这次构建要求产物带公证票据（`--notarization`
 *   的那条路径）。新鲜但没票 → 不算已构建，得重打。
 * @returns {{built: boolean, exists: boolean, stale: boolean, unnotarized: boolean,
 *            items: Array<{name: string, mtime: Date, sizeMB: string}>,
 *            newest: {mtimeMs: number, mtime: Date, rel: string}|null,
 *            oldestMtimeMs: number|null}}
 */
export function alreadyBuilt(version, label, { requireNotarized = false } = {}) {
  const dir = releaseVersionDir(version);
  const { dmg, tar } = archArtifacts(version, label);
  const statOf = (name) => {
    try {
      return fs.statSync(path.join(dir, name));
    } catch {
      return null;
    }
  };
  const found = [dmg, tar].map((name) => ({ name, st: statOf(name) })).filter((x) => x.st);
  const items = found.map((x) => ({
    name: x.name,
    mtime: x.st.mtime,
    sizeMB: (x.st.size / 1048576).toFixed(1),
  }));
  const exists = found.length === 2;
  let stale = false;
  let unnotarized = false;
  let oldestMtimeMs = null;
  let newest = null;
  if (exists) {
    // 取两个产物里更旧的那个比：dmg 是 tauri 最后写的，通常最新，
    // 用 min 更保守（宁可多打一次，不可漏一次）。
    oldestMtimeMs = Math.min(...found.map((x) => x.st.mtimeMs));
    newest = newestShippedInput();
    stale = artifactIsStale(oldestMtimeMs, newest);
    // 只在"看起来能复用"时才去验票：验一次 ~0.5s，没必要为注定要重打的包付这个钱。
    if (!stale && requireNotarized) unnotarized = !isNotarized(path.join(dir, dmg));
  }
  return {
    built: exists && !stale && !unnotarized,
    exists,
    stale,
    unnotarized,
    items,
    newest,
    oldestMtimeMs,
  };
}

/**
 * Windows 三个包在 release/<version>/ 里可能出现的文件名。
 *
 * 为什么是候选列表而不是单个文件名：Tauri 的 `bundle.fileName` 默认模板是
 * `"{productName}_{version}_{arch}"`，而 `{arch}` 这个 token 在不同 bundle
 * 格式上写法并不统一（本仓库的历史记录里 `aarch64` 和 `arm64` 都出现过：
 * consolidate 的 PLATFORM_LAYOUT 写 `aarch64`，而 2026-10-14 的 MSI 实测产物
 * 是 `ClawDao_1.0.32_arm64_zh-CN.msi`）。所以"这个包在不在"必须容忍两种写法，
 * 否则换一种命名就误判成"没构建过"，进而把用户已有的包重打一遍。
 *
 * NSIS 的 `-setup` 段由 Tauri 固定追加；universal 包的 arch 段由
 * build-win-universal.mjs 的 `bundle.fileName` 覆盖显式写成 `universal`。
 */
const WIN_PACKAGE_FILES = {
  universal: ["ClawDao_{v}_universal-setup.exe"],
  x64: ["ClawDao_{v}_x64-setup.exe", "ClawDao_{v}_x86_64-setup.exe"],
  arm64: ["ClawDao_{v}_arm64-setup.exe", "ClawDao_{v}_aarch64-setup.exe"],
};

/**
 * 本 Windows 包在 release/<version>/ 里应有的文件名（按版本展开）。
 * @param {string} version
 * @param {"universal"|"x64"|"arm64"} kind
 * @returns {string[]} 候选名，第一个是首选
 */
export function winPackageFiles(version, kind) {
  const list = WIN_PACKAGE_FILES[kind];
  if (!list) return [];
  return list.map((f) => f.replace("{v}", version));
}

/**
 * Windows 某个包是否已经构建过**且不过期**。
 *
 * 与 mac 的 `alreadyBuilt` 共用同一套新鲜度判定（`artifactIsStale` vs
 * `newestShippedInput`），差别只在"产物是哪几个文件"和"没有公证概念"。
 *
 * 为什么 Windows 需要它：三个包全打意味着一次完整发布是 ~3 倍编译时间。
 * 没有这道判定，`yarn release` 的第二次运行（哪怕源码一个字没改）也会把
 * 三个包全部重打一遍 —— 而 release 的语义是"没有变化就别重打"。
 *
 * @param {string} version
 * @param {"universal"|"x64"|"arm64"} kind
 * @param {null|{mtimeMs:number,path:string|null}} newestInput
 *   新鲜度**基准**。默认取「当前」的 newestShippedInput()。
 *
 *   ⭐ 为什么允许传基准进来（2026-10-22 实测踩到）：
 *   构建过程本身会**改写**输入树 —— `beforeBuildCommand` 里的
 *   `scripts/gen-gateway-commands.mjs` 会重写 `packages/web/src/services/gatewayCommands.ts`
 *   （它是**生成物**，却住在 `packages/web/src` 里面 ⇒ 被 shippedInputRoots 扫到）。
 *   ⇒ 一次「三个包连打」的构建里：
 *     · universal  15:22 产出
 *     · gen 改写输入 ⇒ 输入最新 mtime = 15:31
 *     · arm64      15:29 产出   ← 比输入还早 ⇒ 被判「过期」
 *     · x64        15:40 产出
 *   ⇒ 最后的自检说「universal / arm64 报告构建完成但产物不可用」⇒ **整条命令 FATAL**，
 *     而那两个包其实**刚打出来、完好的**。
 *
 *   ⇒ 正确的基准是「**构建开始时**的源码状态」：这一轮产出的任何包都比它新 ⇒ 一定新鲜。
 *   调用方（build-win-all.mjs）在 main() 开头取一次快照，整轮都用它。
 *
 * @returns {{built: boolean, exists: boolean, stale: boolean,
 *            items: Array<{name:string,sizeMB:string}>, found: string|null,
 *            oldestMtimeMs: number|null}}
 */
export function alreadyBuiltWin(version, kind, newestInput = newestShippedInput()) {
  const dir = releaseVersionDir(version);
  const candidates = winPackageFiles(version, kind);
  const found = candidates
    .map((name) => {
      try {
        return { name, st: fs.statSync(path.join(dir, name)) };
      } catch {
        return null;
      }
    })
    .find((x) => x && x.st.isFile());

  const items = found
    ? [{ name: found.name, sizeMB: (found.st.size / 1048576).toFixed(1) }]
    : [];
  const exists = !!found;
  let stale = false;
  let oldestMtimeMs = null;
  if (exists) {
    oldestMtimeMs = found.st.mtimeMs;
    stale = artifactIsStale(oldestMtimeMs, newestInput);
  }
  return {
    built: exists && !stale,
    exists,
    stale,
    items,
    found: found?.name ?? null,
    oldestMtimeMs,
  };
}

/**
 * 只删本 arch 在 release/<version>/ 里的产物，其他 arch 原样保留。
 *
 * 按 arch **段**匹配（`[._-]` 分隔）而不是写死文件名，这样 tauri 的
 * `_aarch64.dmg` 和我们 flatten 的 `_aarch64.app.tar.gz(.sig)` 都覆盖得到，
 * 上一轮构建遗留、这次不再产出的同名变体也会被清掉。段匹配不会误伤别的
 * arch："aarch64" 拆开不含 "x64"。
 *
 * @param {string|string[]} labels 本 arch 的文件名 token（见 archLabelsForTriple）
 * @param {string|null} subdir     解包目录名（mac 是 `mac-<label>`）；win/linux 的
 *                                 consolidate 只有安装包、没有解包目录，传 null
 * @returns {string[]} 被删掉的条目名（用于日志）
 */
export function wipeArchArtifacts(version, labels, subdir = null) {
  const list = Array.isArray(labels) ? labels : [labels];
  const dir = releaseVersionDir(version);
  const removed = [];
  if (!fs.existsSync(dir)) return removed;

  if (subdir && fs.existsSync(path.join(dir, subdir))) {
    // rmRfSync 而不是裸 rmSync：Finder 开着这个目录时会在这里 ENOTEMPTY（见 rm-rf.mjs）。
    rmRfSync(path.join(dir, subdir));
    removed.push(`${subdir}/`);
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // 只处理文件：子目录一律走上面的 per-arch 分支或留给别的 arch。
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    if (!matchesArch(entry.name, list)) continue;
    fs.rmSync(path.join(dir, entry.name), { force: true });
    removed.push(entry.name);
  }
  return removed;
}
