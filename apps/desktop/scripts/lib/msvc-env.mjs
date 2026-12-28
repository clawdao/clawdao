#!/usr/bin/env node
/**
 * msvc-env.mjs — 「Windows 上 cargo 要编 C 依赖，需要什么环境」的唯一判定点。
 *
 * ── 为什么需要它（2026-10-13 实测） ────────────────────────────────────
 *
 * 这台机器上 `yarn build` 在 cargo 阶段炸在一个很莫名其妙的地方：
 *
 *   error occurred in cc-rs: command did not execute successfully:
 *   "clang" "-Os" "--target=aarch64-pc-windows-msvc" ... -c curve25519.c
 *   fatal error: 'assert.h' file not found
 *
 * 读起来像"MSVC 头文件没装"，但 MSVC 装得好好的（`cl.exe` 在
 * `VC/Tools/MSVC/14.44.35207/bin/Hostx64/arm64/`，vswhere 也查得到）。
 * 真正的因果链有**两跳**，少看一跳就会得出错误的修法：
 *
 *   1. `ring-0.17.14/build.rs:562` 写死了 win-arm64 必须用 clang：
 *
 *        // FIXME: On Windows AArch64 we currently must use Clang to compile C code
 *        if target.os == WINDOWS && target.arch == AARCH64 && !compiler.is_like_clang() {
 *            let _ = c.compiler("clang");
 *        }
 *
 *      ⇒ 所以 PATH 上第一个 `clang` 说了算，`CC_aarch64_pc_windows_msvc=cl.exe`
 *        这类常规手段**会被 build.rs 直接覆盖**（实测：设了也没用）。
 *
 *   2. PATH 上第一个 clang 是 llvm-mingw 的 **UCRT** clang
 *      （`AppData\Local/llvm-mingw/llvm-mingw-<版本>/bin/clang.exe`）。UCRT clang
 *      自带的是 MinGW/UCRT 头文件树，**不认识 MSVC 的 include/lib 布局**，
 *      于是 `--target=aarch64-pc-windows-msvc` 也找不到 `assert.h`。
 *
 * 修法不是"再装个 clang"，而是**把 MSVC 的 INCLUDE/LIB/PATH 喂给那个 clang**
 * —— 这正是 `vcvarsall.bat` 做的事。已用只依赖 `ring = "0.17"` 的空 probe
 * crate 实测：普通 shell 失败、`vcvarsall` 之后同一个 crate 成功。
 *
 * ── 为什么放在 lib 而不是各脚本自己 spawn ─────────────────────────────
 *
 * `build-desktop.mjs`（yarn build）和 `build-win.mjs`（yarn build:win:*）
 * 都要这个环境；`check-toolchain.mjs` 还要**提前**跑它做预检
 * （AGENTS.md「缺工具必须在 preflight 暴露，不能拖到 beforeBuildCommand
 * 末尾」—— 这个失败要等 20~40 分钟编译后才炸，正是那条规则要防的）。
 * 三处各判一次就会漂，所以抽成一份。
 *
 * 参见：AGENTS.md「Windows 打包架构硬约束」第 8 条。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** 环境里出现这三个变量，就认为 MSVC 开发环境已经初始化过了。 */
const READY_MARKERS = ["INCLUDE", "LIB", "VCToolsInstallDir"];

/** Visual Studio 2022 的常见 edition 名，用于 vswhere 缺席时兜底找安装路径。 */
const VS_EDITIONS = ["BuildTools", "Community", "Professional", "Enterprise"];

/**
 * 解析 `set` 的输出（每行 `KEY=VALUE`）成对象。
 *
 * 注意值里可以含 `=`（路径、命令行都可能），所以按**第一个** `=` 切，
 * 不能用 `split("=")` 再 join 回去。
 *
 * @param {string} stdout
 * @returns {Record<string,string>}
 */
export function parseSetOutput(stdout) {
  const out = {};
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue; // 没有 `=`（空行 / 残留提示）就跳过
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    out[key] = line.slice(eq + 1);
  }
  return out;
}

/**
 * 目标架构 → `vcvarsall.bat` 的第一个参数。
 *
 * `x64_arm64` 表示"x64 host 工具 + ARM64 交叉工具"。这里**故意不用裸
 * `arm64`**：ARM64 Windows 上的 VS Build Tools 同时提供 Hostx64 和
 * Hostarm64 两套 host 工具，用 x64-hosted 那套最稳（clang 也是 x64 的
 * llvm-mingw，混用 host 架构只会让 MSVC 自己也找不到 lib）。
 *
 * @param {"x64"|"arm64"} arch
 * @returns {string}
 */
export function vcvarsArchArg(arch) {
  return arch === "arm64" ? "x64_arm64" : "x64";
}

/**
 * 环境是否已经是 MSVC 开发环境（在 Developer Command Prompt 里跑就是）。
 * 已初始化时**不再**跑 vcvarsall —— 省掉 2~5 秒，也避免覆盖用户刻意设的值。
 *
 * @param {Record<string,string|undefined>} env
 * @returns {boolean}
 */
export function isMsvcEnvReady(env = process.env) {
  return READY_MARKERS.every((k) => {
    const v = getEnvVar(env, k);
    return typeof v === "string" && v.trim() !== "";
  });
}

/** 找 vswhere。返回可执行文件路径，找不到返回 null。 */
function findVswhere(env, exists = (p) => fs.existsSync(p)) {
  const pf86 = env["ProgramFiles(x86)"];
  if (!pf86) return null;
  const p = path.join(pf86, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  return exists(p) ? p : null;
}

/**
 * 用 vswhere 找 VS 安装路径（优先），否则按常见路径兜底扫一遍。
 *
 * 兜底不是摆设：**本机的 BuildTools 装在 `C:\Program Files (x86)\` 下**
 * （不是常见的 `C:\Program Files\`），任何只认 64 位 ProgramFiles 的
 * 逻辑都会在这里扑空。
 *
 * @param {{ arch: "x64"|"arm64", env?: NodeJS.ProcessEnv, run?: Function }} opts
 * @returns {string|null} installationPath
 */
export function findVsInstallPath({ arch, env = process.env, run, exists } = {}) {
  const fileExists = exists ?? ((p) => fs.existsSync(p));
  const vswhere = findVswhere(env, fileExists);
  if (vswhere) {
    const exec = run ?? defaultRun;
    const args = ["-latest", "-products", "*", "-property", "installationPath"];
    // 只有 ARM64 目标才要求装了 ARM64 编译工具；x64 目标不额外要求，
    // 否则在一台没装 ARM64 组件的机器上会把 x64 构建也判死。
    if (arch === "arm64") args.push("-requires", "Microsoft.VisualStudio.Component.VC.Tools.ARM64");
    const found = exec(vswhere, args);
    const first = String(found || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fileExists(first)) return first;
  }

  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"]].filter(Boolean);
  for (const root of roots) {
    for (const edition of VS_EDITIONS) {
      const dir = path.join(root, "Microsoft Visual Studio", "2022", edition);
      if (fileExists(dir)) return dir;
    }
  }
  return null;
}

/**
 * 大小写不敏感地读一个环境变量。
 *
 * 存在的理由很具体：`cmd` 的 `set` 输出里是 **`Path`**（不是 `PATH`），
 * 而 Node 自己进程里通常也是 `Path`。谁按大写去索引谁就拿到 undefined ——
 * 表现为「MSVC 环境解析成功但 PATH 是空的」这种极难自查的现象。
 *
 * @param {Record<string,string|undefined>} env
 * @param {string} name
 * @returns {string|undefined}
 */
export function getEnvVar(env, name) {
  if (env?.[name] !== undefined) return env[name];
  const lower = String(name).toLowerCase();
  for (const k of Object.keys(env || {})) {
    if (k.toLowerCase() === lower) return env[k];
  }
  return undefined;
}

/**
 * 把 overlay 叠到 base 上，**同名不同大小写视为同一个键**。
 *
 * 直接 `{...base, ...overlay}` 在 Windows 上有坑：若 base 里是 `PATH` 而
 * overlay 里是 `Path`，结果对象会同时存在两个键，子进程按大小写不敏感查找时
 * 拿到哪个是不确定的 —— 表现为「环境变量偶尔不生效」，极难复现。
 *
 * @param {Record<string,string|undefined>} base
 * @param {Record<string,string|undefined>} overlay
 * @returns {Record<string,string|undefined>}
 */
export function mergeEnv(base, overlay) {
  const out = { ...base };
  const lowerToKey = new Map();
  for (const k of Object.keys(out)) lowerToKey.set(k.toLowerCase(), k);
  for (const [k, v] of Object.entries(overlay || {})) {
    if (v === undefined) continue;
    const existing = lowerToKey.get(k.toLowerCase());
    if (existing !== undefined && existing !== k) delete out[existing];
    out[k] = v;
  }
  return out;
}

/** 默认执行器：跑一次命令并返回 stdout（失败返回 null）。注入点：测试用假 run。 */
function defaultRun(command, args, opts = {}) {
  try {
    const r = spawnSync(command, args, {
      encoding: "utf8",
      timeout: 180000,
      windowsHide: true,
      ...opts,
    });
    if (r.error || r.status !== 0) return null;
    return r.stdout ?? "";
  } catch {
    return null;
  }
}

/**
 * 解析出本次构建要注入的 MSVC 环境变量。
 *
 * **不抛异常**：调用方按 `ok` / `reason` 自己决定是硬失败还是降级。
 *
 * @param {{
 *   arch?: "x64"|"arm64",
 *   env?: NodeJS.ProcessEnv,
 *   run?: (cmd:string,args:string[],opts?:object)=>string|null,
 *   exists?: (p:string)=>boolean,
 * }} [opts]
 * @returns {{ ok: boolean, vars: Record<string,string>, vcvars: string|null,
 *             installPath: string|null, skipped?: string, reason?: string }}
 */
export function resolveMsvcEnv(opts = {}) {
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? ((p) => fs.existsSync(p));
  const run = opts.run ?? defaultRun;

  // ── 非 Windows：什么都不做 ──────────────────────────────────────
  // 平台判定留注入点（CLAWDAO_PLATFORM），测试不必真跑在 win32 上。
  const platform = env.CLAWDAO_PLATFORM ?? process.platform;
  if (platform !== "win32") {
    return { ok: true, vars: {}, vcvars: null, installPath: null, skipped: "not-windows" };
  }

  // ── 已经在 MSVC 环境里（Developer Command Prompt）── 别覆盖 ────────
  if (isMsvcEnvReady(env)) {
    return { ok: true, vars: {}, vcvars: null, installPath: null, skipped: "already-initialized" };
  }

  const arch = opts.arch ?? "x64";
  const installPath = findVsInstallPath({ arch, env, run, exists });
  if (!installPath) {
    return {
      ok: false,
      vars: {},
      vcvars: null,
      installPath: null,
      reason: "找不到 Visual Studio 安装（vswhere 与常见路径都没命中）",
    };
  }

  const vcvars = path.join(installPath, "VC", "Auxiliary", "Build", "vcvarsall.bat");
  if (!exists(vcvars)) {
    return {
      ok: false,
      vars: {},
      vcvars: null,
      installPath,
      reason: `VS 安装在 ${installPath}，但里面没有 vcvarsall.bat（可能只装了部分组件）`,
    };
  }

  // ⚠ `windowsVerbatimArguments: true` 是**必需**的，不是优化：
  // vcvarsall 路径里有空格（`C:\Program Files (x86)\...`），Node 默认会把参数
  // 里的引号转义成 `\"`，而 cmd.exe 不认反斜杠转义 —— 实测不加这个参数时
  // 直接 `系统找不到指定的路径` / `'\"...bat\"' 不是内部或外部命令`。
  //
  // 用 `call` 而不是直接执行 .bat：vcvarsall 是批处理，直接跑在 `&&` 链里
  // 有时不把控制权交回，导致后面的 `set` 取不到环境。
  const cmdLine = `call "${vcvars}" ${vcvarsArchArg(arch)} >nul 2>&1 && set`;
  const stdout = run("cmd.exe", ["/d", "/c", cmdLine], { windowsVerbatimArguments: true });
  const vars = parseSetOutput(stdout ?? "");

  const missing = READY_MARKERS.filter((k) => {
    const v = getEnvVar(vars, k);
    return !(v && v.trim());
  });
  if (missing.length > 0) {
    return {
      ok: false,
      vars: {},
      vcvars,
      installPath,
      reason: `vcvarsall 执行后仍缺 ${missing.join(" / ")}（VS 的 C++ 组件可能没装全）`,
    };
  }

  return { ok: true, vars, vcvars, installPath };
}

/**
 * 给子进程用的完整环境：process.env 叠加 MSVC 变量。
 * 解析失败时**原样返回 process.env**（不阻断）—— 由调用方决定要不要硬失败。
 *
 * @param {{ arch?: "x64"|"arm64", baseEnv?: NodeJS.ProcessEnv }} [opts]
 * @returns {{ env: NodeJS.ProcessEnv, msvc: ReturnType<typeof resolveMsvcEnv> }}
 */
export function msvcEnvForChild(opts = {}) {
  const base = opts.baseEnv ?? process.env;
  const msvc = resolveMsvcEnv({ arch: opts.arch });
  return {
    env: msvc.ok ? mergeEnv(base, msvc.vars) : { ...base },
    msvc,
  };
}
