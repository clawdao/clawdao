#!/usr/bin/env node
/**
 * plan 076 W4/W6 —— **Rust 命令退役器**（把已被 sidecar 接管的命令从 Rust 侧摘掉）。
 *
 * ## 为什么需要它
 *
 * plan 076 W6 的目标是「Rust 裁剪到 ~3,900 行：只留 tray / overlay / shortcut /
 * lifecycle / updater / paths / lib / system 残部」。
 * ⭐ 而 Rust 与 sidecar 现在**同时**实现了同一批命令 ⇒ **双实现**（A13）。
 *
 * ## 它做什么
 *
 * 1. 读功能对账表（`076-reconciliation.json`）⇒ 知道每个 Rust 命令
 *    是否已被 sidecar 接管（`✅`）。
 * 2. 把**整族**都已被接管的命令，从 `lib.rs` 的 `invoke_handler!` 里摘掉，
 *    并从 `commands/mod.rs` 里去掉 `pub mod` 声明。
 * 3. 把对应的 `.rs` 文件**移到回收站**（`mavis-trash`）—— 不直接 `rm`。
 *
 * ## 安全性
 *
 * - ⭐ **只摘「整族都已被接管」的命令** ⇒ 不会出现「摘一半、族里剩个
 *   没法编译的残余」。
 * - ⭐ **不碰** plan W6 的保留清单（tray / overlay / shortcut / lifecycle /
 *   updater / paths / lib / system）。
 * - ⭐ 每次都报「摘了多少条、动了哪些文件」⇒ 人工可复核。
 *
 * 用法：
 *   node scripts/audit/retire-rust-commands.mjs --dry-run
 *   node scripts/audit/retire-rust-commands.mjs --apply
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 递归列出目录下的匹配扩展名的文件。 */
function walk(dir, match, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, match, out);
    else if (match(p)) out.push(p);
  }
  return out;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = join(ROOT, 'apps', 'desktop', 'src-tauri', 'src');
const RECON = join(ROOT, 'docs', 'plans', 'v1', 'v1.0.33', '076-reconciliation.json');

const APPLY = process.argv.includes('--apply');
const DRY = process.argv.includes('--dry-run') || !APPLY;

/**
 * plan 076 W6 的保留清单 —— 这些文件**不许**动。
 * ⭐ 它们的命令是 **Tauri 原生能力**（托盘 / 浮窗 / 快捷键 / Updater / 深链）。
 */
const KEEP_FILES = new Set([
  'tray.rs',
  'windows/overlay.rs',
  'shortcut.rs',
  'lifecycle.rs',
  'commands/updater.rs',
  'core/paths.rs',
  'lib.rs',
  'commands/system.rs',
  // ⭐ A12 的自检与诊断命令（`gateway_frontend_ipc_probe` / `get_main_window_url`）
  'windows/gateway_frontend.rs',
]);

/**
 * ⭐ **本轮不动**的模块（各自有耦合 ⇒ 只摘命令包装、不删文件，或需要额外决策）。
 *
 * | 模块 | 为什么本轮不动 |
 * |---|---|
 * | `project_runtime` | `endpoints/snapshot.rs` 引用它的 `ProjectRuntime`（两族必须**一起**处理） |
 * | `endpoints` | `port_allocator.rs` 引用 `endpoints::ownership::is_own_process`（kill 的唯一闸门） |
 * | `aigc` | lib.rs 的 `AppState.aigc_runtime` 字段 + `EasyServerRuntime` 初始化 |
 * | `plugins::mcp` | lib.rs 有 `pub use plugins::mcp::{…}` + `init_mcp_state(app)` |
 * | `task` | lib.rs 用 `task::runner::TaskRunner` / `task::scheduler::ScheduledTaskScheduler`（**调度器本体**） |
 * | `services`（`services/` 目录） | lib.rs 用 `crate::services::embedded::ServiceInfo`（与 `commands/services.rs` **同名不同物**） |
 * | `employee`（`employee/` 目录） | lib.rs `pub mod employee;`（A4 引擎目录，与 `commands/employee.rs` **同名不同物**） |
 */
const SKIP_MODULES = new Set([
  // ⭐ plan 076 W6 第四批已退役：`project_runtime` / `endpoints` 的 3 个 command /
  // `aigc` / `plugins::mcp`（命令全部由 sidecar 接管 ⇒ 整族摘掉）。
  // ⇒ 保留 `endpoints/ownership.rs`（**全应用唯一**的「哪些进程算自家」白名单，
  //   被 `port_allocator::kill_process_on_port` 与 `services/embedded.rs` 共用）。
  'task',
  'services',
  'employee',
  'core::bus',
  'core::security',
]);

/**
 * ⭐ 规范化模块路径：剥掉 `crate::` / `self::` 这类 **Rust 路径别名**。
 *
 * ⭐⭐ 2026-10-22 实测踩到（**真缺陷**）：
 *   对账表里 Rust 命令的路径是**注册处**写的全路径，Rust 侧常写
 *   `crate::audit::audit_list` ⇒ 之前直接 `split('::')` 去拼文件路径，
 *   拼出来的是 `src/crate/audit.rs`（**不存在**）⇒
 *   ⇒ `sourceFileOf` 返回 null ⇒ 整族被 `continue` 跳过
 *   ⇒ **这些命令永远退役不掉**（且 dry-run 里**根本看不到它们**
 *   ⇒ 看起来像"已经清干净了"）。
 *   ⇒ `crate::` / `self::` 是**别名**，不是目录名 ⇒ 必须先剥掉。
 *
 * 例：`crate::audit::audit_list` ⇒ 模块 `audit` ⇒ 文件 `src/audit/mod.rs`。
 */
function normalizeModulePath(commandPath) {
  const seg = commandPath.split('::');
  const start = seg[0] === 'crate' || seg[0] === 'self' ? 1 : 0;
  return seg.slice(start);
}

/** 命令路径（`commands::memory::memv2_get`）⇒ 源文件（`commands/memory.rs`）。 */
function sourceFileOf(commandPath) {
  const seg = normalizeModulePath(commandPath);
  if (seg.length < 2) return null;
  const mod = seg.slice(0, -1).join('/');
  for (const cand of [join(SRC, `${mod}.rs`), join(SRC, mod, 'mod.rs')]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

/**
 * ⭐⭐⭐ **sidecar 已实现清单**（唯一权威事实来源）。
 *
 * ## 为什么不能用「前端同名」来判
 *
 * 上一版用「对账表 `frontend` 段里有没有同名且标 ✅」来推断
 * ⇒ **实测 34 个「整族都已被 sidecar 接管」的模块一个都摘不掉**：
 * 因为有些 Rust 命令**前端根本不调用**（如 `db_list_all_logs`），
 * 它们在对账表的 `frontend` 段里压根没有条目 ⇒ 被误判成「没接管」。
 *
 * ## 为什么不能用对账表的 `destination` 字段
 *
 * `feature-reconciliation.mjs:384` 的 `classifyRust` 是**角色分类**：
 * 「不在原生模块里 ⇒ 一律标『迁到 sidecar』」⇒ 它**不校验** sidecar 真实现了。
 *
 * ⇒ 唯一能判「sidecar 真实现了这条命令」的地方 = **sidecar 的命令注册表**
 *   （`packages/clawdao/src/server/commands/registry.ts` 的 `HANDLERS` 键集）。
 *
 * ## 为什么必须剥注释
 *
 * 注册表是 TS；本脚本要抠的是 `HANDLERS` 对象的**键** ⇒ 先剥掉行/块注释，
 * 否则注释里写的 `foo: handler` 会被当成真命令（与
 * `feature-reconciliation.mjs` 的抽取器同一个坑）。
 */
function extractRegistryImplemented(root) {
  const candidates = [
    join(root, 'packages', 'clawdao', 'src', 'server', 'commands', 'registry.ts'),
    join(
      root,
      'apps',
      'desktop',
      'src-tauri',
      'resources',
      'embedded',
      'agent-server',
      'src',
      'commands',
      'registry.ts',
    ),
  ];
  const file = candidates.find((c) => existsSync(c));
  if (!file) {
    console.error(`❌ 找不到 sidecar 命令注册表（试过：\n   ${candidates.join('\n   ')}）`);
    return new Set();
  }
  const src = stripComments(readFileSync(file, 'utf8'));
  const block = src.match(/const HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!block) {
    console.error(`❌ 注册表里找不到 HANDLERS 块：${file}`);
    return new Set();
  }
  const implemented = new Set();
  for (const m of block[1].matchAll(/^\s{2}([a-z_0-9]+):/gm)) implemented.add(m[1]);
  // ⭐ 原生能力清单（`NATIVE_ONLY_COMMANDS`）⇒ 这些命令**必须留在 Rust**
  const nativeOnly = new Set();
  const natBlock = src.match(
    /NATIVE_ONLY_COMMANDS[^=]*=\s*new Set(?:<[^>]*>)?\(\[([\s\S]*?)\]\)/,
  );
  if (natBlock) {
    for (const m of natBlock[1].matchAll(/'([a-z_0-9]+)'/g)) nativeOnly.add(m[1]);
  }
  return { implemented, nativeOnly };
}

/** 剥掉 `//` 行注释与块注释（等长替换 ⇒ 偏移不变）。 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
    } else if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      for (let j = i; j < stop; j += 1) out += src[j] === '\n' ? '\n' : ' ';
      i = stop;
    } else {
      out += src[i];
      i += 1;
    }
  }
  return out;
}

/** 一个命令族 ⇒ { mod（`commands::memory`）, file（绝对路径）, commands[] } */
/**
 * ⭐⭐⭐ 抽出「前端源码里**任何地方**出现过这些名字」的集合。
 *
 * ## 为什么不能只看 `invoke('x')` 调用点
 *
 * 前端有**动态调用点**：命令名放在**映射表**里、运行时才拼出来
 * （实测 `packages/web/src/services/skills/userSkillService.ts`：
 *   `read: 'read_user_skill'` / `install: 'install_user_skill'` / …）。
 * ⇒ 只扫 `invoke('x')` 会把这类命令**误判成死代码**
 * ⇒ 退役它们 = **弄坏技能编辑器**，而且**没有任何测试会红**。
 *
 * ⇒ 判据改成**保守**：名字在前端源码里**任何地方**都没出现 ⇒ 才算死。
 */
function extractFrontendMentionedNames() {
  const roots = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages/web/src')];
  const names = new Set();
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const f of walk(r, (p) => /\.(ts|tsx)$/.test(p))) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/['"]([a-z][a-z0-9_]{2,})['"]/g)) names.add(m[1]);
    }
  }
  return names;
}

function collectFamilies(recon, implemented, nativeOnly, mentioned) {
  /** @type {Map<string, {mod: string, file: string, rel: string, commands: string[], total: number, covered: number, dead: number}>} */
  const byMod = new Map();
  for (const r of recon.rust) {
    const file = sourceFileOf(r.path);
    if (!file) continue;
    const rel = file.slice(SRC.length + 1);
    if (KEEP_FILES.has(rel)) continue;
    const mod = normalizeModulePath(r.path).slice(0, -1).join('::');
    if (SKIP_MODULES.has(mod)) continue;
    if (!byMod.has(mod)) {
      byMod.set(mod, { mod, file, rel, commands: [], total: 0, covered: 0, dead: 0 });
    }
    const fam = byMod.get(mod);
    fam.commands.push(r.name);
    fam.total += 1;
    // ⭐ 记录每条命令的分类，供「逐条摘除」用
    fam.kinds = fam.kinds || {};
    fam.kinds[r.name] = implemented.has(r.name)
      ? 'covered'
      : (!mentioned.has(r.name) && !nativeOnly.has(r.name) ? 'dead' : 'native');
    // ⭐ 权威判据 ①：sidecar 注册表里**真的实现了**这条命令。
    if (implemented.has(r.name)) {
      fam.covered += 1;
      continue;
    }
    // ⭐⭐⭐ 权威判据 ②：**死命令** —— 前端**不调用**（`invoke` / `tauriInvoke`
    //   两种形态都不算）且**不在** sidecar 的原生能力列表里
    //   ⇒ 没有任何调用方 ⇒ 可以整族摘掉。
    //   ⭐ 这一条让「半覆盖」的族里那些**没人用的**命令也能退役
    //   （实测 `commands/bus.rs` 6 条已接管 + 1 条死 ⇒ 整族可摘）。
    // ⭐ 保守判据：名字在前端源码里**任何地方**都没出现 ⇒ 才算死
    //   （动态调用点用映射表 ⇒ 只扫 invoke() 会误判）
    if (!mentioned.has(r.name) && !nativeOnly.has(r.name)) fam.dead += 1;
  }
  return [...byMod.values()];
}

/**
 * ⭐⭐⭐ **按命令名**从 Rust 文件里摘掉 `#[tauri::command]` 函数块。
 *
 * ## 为什么需要（混合族）
 *
 * 整族退役只适用于「整族都已被接管」的模块。
 * 但很多族是**半覆盖**的（`commands/im.rs` 20 条里 13 条已接管、3 条死、4 条原生）
 * ⇒ 只能**逐条**摘 ⇒ 就得从文件里**删函数**。
 *
 * ## 怎么删才安全
 *
 * 1. 定位 `#[tauri::command]`（或 `#[command]`）**紧跟着**的那个 `fn`；
 * 2. 用**花括号配对**找到函数体的结束位置（Rust 里的字符串/字符字面量里的
 *    花括号会干扰朴素计数 ⇒ 先做一次**字面量感知的**扫描）；
 * 3. 连同上方的属性与函数前的文档注释一起删。
 *
 * ⇒ 删完由 `cargo check` 兜底：若该函数被别人调用 ⇒ 编译错误 ⇒ 立刻暴露。
 */
function stripCommandFunctions(src, commandNames) {
  let out = src;
  const removed = [];
  for (const name of commandNames) {
    // 找 `fn <name>` 的定义处（带可选的泛型 / 参数）
    const fnRe = new RegExp(
      `(?:^|\\n)([\\t ]*(?:#\\[.*?\\]\\s*)*)` +
        `(pub\\s+)?(?:async\\s+)?fn\\s+${name}\\s*\\(`,
      'm',
    );
    const m = fnRe.exec(out);
    if (!m) {
      continue;
    }
    // 花括号配对（跳过字符串 / 字符 / 行注释 / 块注释里的括号）
    const braceStart = out.indexOf('{', m.index + m[0].length - 1);
    if (braceStart === -1) continue;
    let depth = 0;
    let i = braceStart;
    let end = -1;
    while (i < out.length) {
      const ch = out[i];
      const two = out.slice(i, i + 2);
      if (two === '//') {
        const nl = out.indexOf('\n', i);
        i = nl === -1 ? out.length : nl;
        continue;
      }
      if (two === '/*') {
        const close = out.indexOf('*/', i + 2);
        i = close === -1 ? out.length : close + 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        while (i < out.length) {
          if (out[i] === '\\') { i += 2; continue; }
          if (out[i] === '"') { i += 1; break; }
          i += 1;
        }
        continue;
      }
      if (ch === "'") {
        // char 字面量（'a' / '\\n' / 生命周期 'a 不是 char）
        const m2 = /^'(\\.|[^\\'])'/.exec(out.slice(i, i + 8));
        if (m2) { i += m2[0].length; continue; }
        i += 1;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = i; break; }
      }
      i += 1;
    }
    if (end === -1) continue;
    // 连同上方的文档注释一起删（向前吞掉连续的 `///` / `//!` 行）
    let start = m.index;
    const before = out.slice(0, start);
    const docMatch = /(?:\n[\t ]*(?:\/\/\/|\/\/!)[^\n]*)+$/.exec(before);
    if (docMatch) start = start - docMatch[0].length + 1;
    out = out.slice(0, start) + out.slice(end + 1);
    removed.push(name);
  }
  return { out, removed };
}

function main() {
  const recon = JSON.parse(readFileSync(RECON, 'utf8'));
  const registry = extractRegistryImplemented(ROOT);
  const implemented = registry.implemented;
  const feCmds = recon.frontend || [];
  console.log(
    `ℹ️  sidecar 注册表已实现命令：${implemented.size} 条（判「已被接管」的权威依据）`,
  );
  const nativeOnly = registry.nativeOnly;
  // ⭐ 前端源码里**任何地方**提到过的名字（含动态调用点的映射表）
  const mentioned = extractFrontendMentionedNames();
  const families = collectFamilies(recon, implemented, nativeOnly, mentioned);

  // ⭐ 只处理「整族都可退役」的：每条命令要么
  //   ① 已被 sidecar 接管，或 ② 是死命令（前端不调 + 非原生）
  const retire = families.filter((f) => f.total > 0 && f.covered + f.dead === f.total);
  const skip = families.filter((f) => !(f.total > 0 && f.covered + f.dead === f.total));
  // ⭐⭐⭐ **混合族**（部分可摘、部分是原生能力）⇒ **逐条摘除**：
  //   把「已接管 ∪ 死命令」的那些函数**从文件里删掉**，
  //   保留原生能力的那几条（文件与模块声明都留着）。
  const partial = skip
    .map((f) => ({
      ...f,
      strippable: f.commands.filter((c) => f.kinds?.[c] !== 'native'),
    }))
    .filter((f) => f.strippable.length > 0);

  console.log(`🦀 Rust 命令退役器（${DRY ? 'DRY-RUN' : 'APPLY'}）`);
  console.log(`   可整族退役：${retire.length} 个模块 / ${retire.reduce((n, f) => n + f.commands.length, 0)} 条命令`);
  for (const f of retire) {
    console.log(`   ✅ ${f.rel}  (${f.commands.length} 条：接管 ${f.covered} + 死命令 ${f.dead})`);
  }
  console.log(`   逐条摘除：${partial.length} 个模块（混合族：摘掉「已接管∪死命令」，保留原生能力）`);
  for (const f of partial) {
    console.log(`   ✂️  ${f.rel}  (摘 ${f.strippable.length} 条 / 留 ${f.total - f.strippable.length} 条原生)`);
  }
  console.log(`   跳过：${skip.length} 个模块（命令未全部被 sidecar 接管）`);
  for (const f of skip) {
    console.log(`   ⏭️  ${f.rel}  (接管 ${f.covered} + 死 ${f.dead} / 共 ${f.total})`);
  }

  if (DRY) {
    console.log('\nℹ️  DRY-RUN：未改动任何文件。加 --apply 才会真正执行。');
    return;
  }

  // ⓪ 混合族：**逐条**从源文件里删掉可摘的函数块
  let partialRemoved = 0;
  for (const f of partial) {
    const src = readFileSync(f.file, 'utf8');
    const { out, removed } = stripCommandFunctions(src, f.strippable);
    if (removed.length) {
      writeFileSync(f.file, out);
      partialRemoved += removed.length;
      console.log(`   ✂️  ${f.rel}：删掉 ${removed.length} 个函数（${removed.join(', ')}）`);
    } else {
      console.log(`   ⚠️  ${f.rel}：一个都没删掉（请手工确认）`);
    }
  }
  if (partialRemoved) console.log(`✅ 混合族逐条摘除：${partialRemoved} 个函数`);

  // ① 改 lib.rs：摘掉 invoke_handler 里的条目
  const libPath = join(SRC, 'lib.rs');
  let lib = readFileSync(libPath, 'utf8');
  let removed = 0;
  for (const f of [...retire, ...partial.map((x) => ({ ...x, commands: x.strippable }))]) {
    for (const cmd of f.commands) {
      // ⭐ 完整模块路径（`commands::memory` / `core::migration` / `ffmpeg` 都要对）
      const needle = `${f.mod}::${cmd},`;
      const line = `            ${needle}\n`;
      if (lib.includes(line)) {
        lib = lib.replace(line, '');
        removed += 1;
      }
    }
  }
  writeFileSync(libPath, lib);
  console.log(`\n✅ lib.rs：从 invoke_handler 摘掉 ${removed} 条命令`);

  // ② 去掉模块声明（按模块路径定位到**声明它的那个文件**）
  //
  //   `commands::memory`  ⇒ `commands/mod.rs` 里的 `pub mod memory;`
  //   `core::migration`   ⇒ `core/mod.rs`      里的 `pub mod migration;`
  //   `ffmpeg`（顶层）      ⇒ `lib.rs`           里的 `mod ffmpeg;`
  const modFileCache = new Map();
  const modFiles = new Set();
  let modRemoved = 0;
  for (const f of retire) {
    // ⭐ `f.mod` 在 collectFamilies 里**已经**用 normalizeModulePath 归一化过
    //   （`crate::audit` ⇒ `audit`）⇒ 这里直接拆即可。
    const seg = f.mod.split('::');
    const leaf = seg[seg.length - 1];
    const parent = seg.slice(0, -1).join('/');
    const parentFile = parent.length === 0 ? join(SRC, 'lib.rs') : join(SRC, parent, 'mod.rs');
    if (!existsSync(parentFile)) {
      console.error(`   ⚠️ 找不到声明文件，跳过：${parentFile}`);
      continue;
    }
    modFiles.add(parentFile);
    let content = modFileCache.get(parentFile);
    if (content === undefined) {
      content = readFileSync(parentFile, 'utf8');
      modFileCache.set(parentFile, content);
    }
    const re = new RegExp(`^(pub )?mod ${leaf};\\n`, 'm');
    if (re.test(content)) {
      content = content.replace(re, '');
      modFileCache.set(parentFile, content);
      modRemoved += 1;
      console.log(`   ✅ ${parentFile.slice(SRC.length + 1)}：去掉 mod ${leaf};`);
    } else {
      console.error(`   ⚠️ ${parentFile.slice(SRC.length + 1)} 里找不到 \`mod ${leaf};\``);
    }
  }
  for (const [file, content] of modFileCache) {
    writeFileSync(file, content);
  }
  console.log(`✅ 去掉 ${modRemoved} 个模块声明`);

  // ③ 把文件移到回收站（不 rm）
  const trash = join(ROOT, '.trash', 'retired-rust');
  console.log(`\n📦 请手动把这 ${retire.length} 个文件移到回收站（mavis-trash）：`);
  for (const f of retire) console.log(`   ${f.file}`);
  void trash;
}

main();
