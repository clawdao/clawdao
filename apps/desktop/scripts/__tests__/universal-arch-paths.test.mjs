#!/usr/bin/env node
/**
 * build-win-universal.mjs ↔ installer.nsh 的安装路径一致性。
 *
 * 为什么这条要单独立一个测试：NSIS 钩子和编排脚本分属两个世界——一个是
 * .nsh 文本（Tauri 编译期 include），一个是 .mjs（构建期生成资源目录）。
 * 它们之间没有类型、没有 import、没有任何编译期检查，只能靠**字符串
 * 逐字相同**来保证一致。
 *
 * 一旦漂移，后果极其难查：NSIS 的 `Rename` 在源文件不存在时**不报错**
 * （我们用 IfFileExists 做了防御），于是 ARM64 机器上会安安静静地拿到
 * x64 二进制 —— 用户看到"装成功了但好像没走原生"，而日志里一行错误
 * 都没有。路径漂移必须在这里被挡住，而不是等一个 ARM64 用户报障。
 *
 *   node --test apps/desktop/scripts/__tests__/universal-arch-paths.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/__tests__
//   → 1: apps/desktop/scripts      → 编排脚本在这
//   → 2: apps/desktop             → NSIS 钩子在这
const desktopRoot = path.resolve(__dirname, "..", "..");

const NSH_PATH = path.join(desktopRoot, "src-tauri", "scripts", "installer.nsh");
const UNIVERSAL_PATH = path.join(desktopRoot, "scripts", "ci", "build-win-universal.mjs");

/** 剥掉 NSIS 的 `;` 行注释，只留可执行代码。 */
function stripNshComments(source) {
  // ⚠ 结尾**不能**写 `/;.*$/`（2026-10-13 修）：JS 正则里 `.` 不匹配 `\r`
  // （`\r` 是行终止符之一），而 Windows checkout 的 installer.nsh 是 CRLF，
  // split("\n") 后每行都以 `\r` 结尾 ⇒ `$` 永远匹配不上 ⇒ 一行都没剥掉。
  // 后果：下面三条守卫在 Windows 上全部误报（把 installer.nsh 里"提醒
  // 别用 ${RunningX64}"的注释当成了真用它），而在 LF checkout 上全绿 ——
  // 典型的"只在 Windows 上坏、且坏得没有道理"。去掉 `$` 即可：单行里本来
  // 就没有换行，`.` 会一路吃到 `\r` 之前。
  return source
    .split("\n")
    .map((line) => line.replace(/;.*/, ""))
    .join("\n");
}

const nsh = fs.readFileSync(NSH_PATH, "utf8");
const universal = fs.readFileSync(UNIVERSAL_PATH, "utf8");

/** 从 build-win-universal.mjs 的 `const INSTALLED = {...}` 里取值。 */
function installedConst(key) {
  const block = universal.match(/const INSTALLED = \{([\s\S]*?)\n\};/);
  assert.ok(block, "build-win-universal.mjs 里找不到 `const INSTALLED = {...}` 块");
  const m = block[1].match(new RegExp(`^\\s*${key}:\\s*"([^"]+)"`, "m"));
  assert.ok(m, `build-win-universal.mjs 的 INSTALLED 里找不到键 ${key}`);
  // 源码里写的是 "embedded\\arch"（JS 字符串里的反斜杠要转义），正则抓到
  // 的是**源码文本**而不是运行时的值，所以要把 \\ 还原成 \ 才能跟
  // installer.nsh 里的 Windows 路径比对。
  return m[1].replace(/\\\\/g, "\\");
}

/** installer.nsh 里 `NSIS_HOOK_POSTINSTALL` 宏的代码（已剥注释）。 */
function postInstallCode() {
  const macro = nsh.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/);
  assert.ok(macro, "installer.nsh 里找不到 NSIS_HOOK_POSTINSTALL 宏");
  return stripNshComments(macro[1]);
}

/**
 * 从 `Rename "<from>" "<to>"` 里取路径。
 *
 * ⚠ 默认只看 `NSIS_HOOK_POSTINSTALL` 宏，不看整个文件：installer.nsh 里还有另一处
 * Rename —— NSIS_HOOK_PREINSTALL 走的 FreeInstallFile，它把被占用的旧文件改名
 * 让位（`Rename "$INSTDIR\…\bun.exe" "$INSTDIR\…\bun.exe.clawdao-old"`）。
 * 那条与 universal 打包无关，全文件扫描会把它算进 ARM64 的两条里。
 */
function nshRenames(source = postInstallCode()) {
  return [...source.matchAll(/^\s*Rename\s+"([^"]+)"\s+"([^"]+)"/gm)].map((m) => ({
    from: m[1],
    to: m[2],
  }));
}

describe("universal Windows 安装路径", () => {
  it("build-win-universal.mjs 声明了 5 个安装路径", () => {
    for (const key of ["archDir", "clawdaoArm64", "bunArm64", "clawdao", "bun"]) {
      assert.equal(typeof installedConst(key), "string", `缺少 INSTALLED.${key}`);
    }
  });

  it("NSIS_HOOK_POSTINSTALL 恰好做两次 Rename（ARM64 双胞胎）", () => {
    const renames = nshRenames();
    assert.equal(renames.length, 2, `期望 2 次 Rename，实际 ${renames.length} 次`);
  });

  it("Rename 的源 = INSTALLED 的 ARM64 暂存路径", () => {
    // $INSTDIR 前缀是 NSIS 变量，拼的时候补上。
    const sources = nshRenames().map((r) => r.from.replace(/^\$INSTDIR\\/i, ""));
    assert.deepEqual(sources, [
      installedConst("clawdaoArm64"),
      installedConst("bunArm64"),
    ]);
  });

  it("Rename 的目标 = INSTALLED 的正式安装路径", () => {
    const targets = nshRenames().map((r) => r.to.replace(/^\$INSTDIR\\/i, ""));
    assert.deepEqual(targets, [installedConst("clawdao"), installedConst("bun")]);
  });

  it("ARM64 暂存路径都在 archDir 之下（否则 RMDir 清理不到）", () => {
    const archDir = installedConst("archDir");
    for (const key of ["clawdaoArm64", "bunArm64"]) {
      assert.ok(
        installedConst(key).startsWith(`${archDir}\\`),
        `INSTALLED.${key} 不在 archDir 下，卸载时会残留 ${archDir}`
      );
    }
  });

  it("NSIS_HOOK_POSTINSTALL 用 ReadEnvStr 读架构，而不是 ${RunningX64}", () => {
    // 曾经的写法是 `StrCmp $PROCESSOR_ARCHITECTURE "ARM64"`，但
    // $PROCESSOR_ARCHITECTURE **不是 NSIS 常量**：makensis 只会回一句
    //   warning 6000: unknown variable/constant "PROCESSOR_ARCHITECTURE"
    //               detected, ignoring
    // 然后把它当成空串展开 —— `StrCmp "" "ARM64"` 恒假，ARM64 分支在任何
    // 机器上都不会执行，x64 二进制被静默保留。这条测试以前断言的正是那个
    // 错误写法，等于把 bug 钉死在测试里。
    //
    // 现在读真正的环境变量，并且两个都要读：NSIS stub 是 32 位进程，在
    // x64 和 ARM64 上 PROCESSOR_ARCHITECTURE 都是 x86，真实架构藏在
    // PROCESSOR_ARCHITEW6432 里。${RunningX64} 读的是进程位深（同样恒答
    // x86），用它判 ARM64 会把 x64 机器误判成 ARM64。
    const macro = nsh.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/);
    assert.ok(macro, "installer.nsh 里找不到 NSIS_HOOK_POSTINSTALL 宏");
    const code = postInstallCode();

    assert.match(code, /ReadEnvStr\s+\$\d+\s+"PROCESSOR_ARCHITEW6432"/);
    assert.match(code, /StrCmp\s+\$\d+\s+"ARM64"/);
    assert.doesNotMatch(code, /StrCmp\s+\$PROCESSOR_ARCHITECTURE/);
    assert.doesNotMatch(code, /RunningX64/);
  });

  it("NSIS_HOOK_POSTINSTALL 不依赖 LogicLib（模板没有 !include LogicLib.nsh）", () => {
    // 写 ${If}/${EndIf} 会在安装器编译期报 undefined function。Tauri 的
    // NSIS 模板只 include 了 MultiUser / FileAssociation / StrFunc /
    // FileFunc / WordFunc / MUI2 / utils / x64 —— **没有 LogicLib**。
    const macro = nsh.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/);
    assert.ok(macro);
    const code = stripNshComments(macro[1]);
    assert.doesNotMatch(code, /\$\{(If|EndIf|Else)\b/, "NSIS_HOOK_POSTINSTALL 用了 LogicLib 语法");
    // 反向确认：这里用到的指令都是 NSIS 核心指令，不需要任何 include。
    for (const instr of ["StrCmp", "IfFileExists", "Rename", "RMDir", "Goto", "DetailPrint"]) {
      assert.match(code, new RegExp(`\\b${instr}\\b`), `NSIS_HOOK_POSTINSTALL 缺 ${instr}`);
    }
  });

  it("NSIS_HOOK_POSTINSTALL 的跳转标签成对定义且被引用", () => {
    // NSIS 的 label 是脚本文本级的：引用了但没定义 = 编译失败；定义了但
    // 没人跳 = 死代码，通常意味着重构时漏改了一处。
    const macro = nsh.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/);
    assert.ok(macro);
    const code = stripNshComments(macro[1]);
    const defined = [...code.matchAll(/^\s*(install_[a-z0-9_]+):/gm)].map((m) => m[1]);
    const referenced = [...code.matchAll(/Goto\s+([a-z0-9_]+)/g)].map((m) => m[1]);
    assert.ok(defined.length >= 3, `期望至少 3 个 label，实际 ${defined.length}`);
    for (const label of referenced) {
      assert.ok(defined.includes(label), `Goto ${label} 跳转到了未定义的 label`);
    }
  });

  it("NSIS_HOOK_POSTINSTALL 有 IfFileExists 兜底（x64-only 包不能被改坏）", () => {
    const macro = nsh.match(/!macro NSIS_HOOK_POSTINSTALL([\s\S]*?)!macroend/);
    assert.ok(macro);
    assert.match(
      macro[1],
      /IfFileExists\s+"\$INSTDIR\\embedded\\arch\\clawdao-arm64\.exe"/,
      "缺少 IfFileExists 守卫：对着不含 embedded/arch 的包跑 Rename 会静默失败"
    );
  });

  it("tauri config 片段把暂存目录映射到 archDir", () => {
    // 资源映射写错的话，ARM64 双胞胎根本不会进包，NSIS 宏找不到文件。
    //
    // 源路径 2026-10-15 从 `resources/embedded/arch` 迁到了
    // `.clawdao-staging/arch`：`resources/embedded/` 是
    // setup-embedded-services.cjs 的**服务发现根**，暂存目录躺在那里会让
    // 那个脚本把暂存目录当成服务、要求 manifest.json，然后**整个构建脚本
    // 自己跑不动**（而且坏在 main() 的第一步，任何包都打不出来）。
    // 目标路径（安装后 $INSTDIR 下的位置）不变，仍须与 INSTALLED.archDir 一致。
    const m = universal.match(/ARCH_RESOURCE_DIR_REL\s*=\s*"([^"]+)"/);
    assert.ok(m, "build-win-universal.mjs 里找不到 ARCH_RESOURCE_DIR_REL");
    const sourceRel = m[1];
    assert.ok(
      !sourceRel.startsWith("resources/embedded/"),
      `暂存目录不能放在 resources/embedded/ 下（服务发现根）：${sourceRel}`,
    );
    // 映射目标仍须是 embedded/arch（安装后路径，与 installer.nsh 对齐）。
    const mapping = universal.match(/\[ARCH_RESOURCE_DIR_REL\]:\s*"([^"]+)"/);
    assert.ok(mapping, "config 片段里没有用 ARCH_RESOURCE_DIR_REL 做资源映射");
    assert.equal(mapping[1], "embedded/arch");
    // 资源映射用正斜杠（跨平台 tauri 配置），安装路径用反斜杠（Windows）。
    assert.equal(installedConst("archDir"), mapping[1].replace(/\//g, "\\"));
  });
});

/**
 * Windows 跨架构构建的判据 —— 2026-10-14 用一次真实 x64 构建证伪过。
 *
 * 背景：ARM64 Windows 宿主上跑默认的 `yarn build:win`（fix-03 起默认打
 * x86_64 通用包）连续撞上两道闸：
 *   1. preflight 报缺 `x86_64-pc-windows-msvc` rustup target；
 *   2. build-win.mjs 进一步**无条件拒绝**跨架构，并断言
 *      "Tauri cannot cross-compile Windows without cargo-zigbuild"。
 *
 * 第 2 条的前提是错的。实测：ARM64 Windows VM 上不装 zig，只用 MSVC 的
 * Hostx64 交叉工具集，881 秒编出 ClawDao_1.0.32_x64-setup.exe，
 * 417+ crate、0 错误，clawdao.exe 的 PE machine = 0x8664。
 *
 * 所以本组钉死两件事：判据改成"目标架构的 MSVC 工具在不在"，
 * 以及那句错误断言不许被写回去（它在 check-toolchain.mjs 里也有一份）。
 */
describe("Windows 跨架构构建判据（ARM64 宿主打 x64 已被实测证伪过一次）", () => {
  const buildWin = fs.readFileSync(
    path.join(desktopRoot, "scripts", "ci", "build-win.mjs"),
    "utf8",
  );
  const toolchain = fs.readFileSync(
    path.resolve(desktopRoot, "..", "..", "scripts", "check-toolchain.mjs"),
    "utf8",
  );

  // 只看可执行代码：注释里为了记录这段历史，正文里会保留"cargo-zigbuild"
  // 这些词，直接全文匹配会误报。
  const code = (src) =>
    src
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");

  it("build-win.mjs 判据改成探测目标架构的 MSVC 工具", () => {
    // 断言**赋值形态**而不只是"出现过 resolveMsvcEnv"：本条测试最初写成
    // 只匹配 /resolveMsvcEnv\(\{\s*arch\s*\}\)/，结果第一版实现里的
    // `const { msvc } = resolveMsvcEnv({ arch })` 也照样通过 ——
    // 而 resolveMsvcEnv 直接返回结果对象，解构出来的 msvc 恒为 undefined，
    // 运行时炸 "Cannot read properties of undefined (reading 'ok')"。
    // 形状错误必须在这里挡住。
    assert.match(
      buildWin,
      /const\s+msvc\s*=\s*resolveMsvcEnv\(\{\s*arch\s*\}\)/,
      "build-win.mjs 必须写 `const msvc = resolveMsvcEnv({ arch })` —— " +
        "resolveMsvcEnv 直接返回 {ok, vars, ...}，解构成 {msvc} 会得到 undefined。",
    );
    assert.doesNotMatch(
      code(buildWin),
      /const\s*\{\s*msvc\s*\}\s*=\s*resolveMsvcEnv/,
      "别把 resolveMsvcEnv 的返回值解构成 { msvc } —— 只有 msvcEnvForChild 才是那个形状。",
    );
  });

  it("跨架构不再被无条件拒绝：msvc.ok 就放行", () => {
    // 关键是 `arch !== hostArch && !CLAWDAO_ALLOW_WIN_CROSS` 之后走的是
    // msvc.ok 分支，而不是无条件 process.exit(2)。
    assert.match(
      buildWin,
      /if \(msvc\.ok\)\s*\{/,
      "build-win.mjs 缺少「工具齐备就放行」的分支 —— 那等于退回无条件拒绝。",
    );
  });

  it("那条被证伪的 cargo-zigbuild 断言不在可执行代码里", () => {
    // ⚠ 两条约束要分开写，不能图省事合成一个正则：
    //
    // build-win.mjs —— Windows 专用脚本，可执行代码里**完全不该**再提 zigbuild。
    //
    // check-toolchain.mjs —— 它有正当的 zigbuild 工具条目（id / name / install /
    // hasCommand），macOS universal 仍然需要。禁掉整个词会把正确的东西也删了。
    // 所以这里只禁「把 Windows 跨架构和 zigbuild 挂钩」的那半句。
    //
    // 另外别写成裸的 /cannot cross-compile/：build-win.mjs 里还有一条**正确**的
    // 消息 —— 非 Windows 宿主不许跑本脚本（"use a native Windows runner"），
    // 那是跨 OS 而非跨架构，与本条结论无关。
    const cases = [
      ["build-win.mjs", buildWin, /cargo-?zigbuild|cannot cross-compile Windows without/gi],
      ["check-toolchain.mjs", toolchain, /cannot cross-compile|Windows 反向交叉/gi],
    ];
    for (const [name, src, pattern] of cases) {
      const hits = code(src).match(pattern) ?? [];
      assert.deepEqual(
        hits,
        [],
        `${name} 的可执行代码里仍出现 ${JSON.stringify(hits)} —— ` +
          "2026-10-14 已实测 Windows 的 ARM64↔x64 交叉不需要 zigbuild。",
      );
    }
  });

  it("跨架构失败时给出的是 MSVC 组件名（而不是让用户去装 zig）", () => {
    assert.match(
      buildWin,
      /ARCHS\[arch\]\.msvcComponent/,
      "build-win.mjs 的跨架构报错应指向目标架构的 MSVC 组件。",
    );
  });

  it("check-toolchain.mjs 的 zigbuild 提示不再提 Windows 反向交叉", () => {
    const hint = toolchain.match(/"[^"]*build:mac:universal[^"]*"/);
    assert.ok(hint, "找不到 zigbuild 的 hint 文案");
    assert.doesNotMatch(
      hint[0],
      /Windows/,
      "zigbuild 的 hint 仍声称 Windows 反向交叉需要它 —— 与实测矛盾。",
    );
  });
});