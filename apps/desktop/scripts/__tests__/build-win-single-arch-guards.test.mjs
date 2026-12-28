#!/usr/bin/env node
/**
 * ⭐⭐⭐ **单架构 Windows 打包入口的两条守卫**（2026-10-22 实测踩出来的）。
 *
 * ## 背景
 *
 * 2026-10-22 在 Windows（ARM64 Parallels）上跑 plan 076 的出包线，两次撞坑：
 *
 * ### ① `--no-bundle` 阶段把**别的**架构的安装包删了
 *
 * `build-win-universal.mjs` 的 arm64 段跑的是
 * `build-win.mjs --arch arm64 --no-bundle --no-consolidate` ——
 * 它**只**要编译出来的 exe（拿去当 universal 包里的 `embedded/arch/` 资源），
 * **根本不产出安装包**。
 *
 * ⇒ 但 `build-win.mjs` 的打包前清理照样跑 ⇒ 把 `release/<version>/` 里
 *   **真正的 arm64 安装包**删了 ⇒ 然后 universal 那一段还可能失败 ⇒
 *   净效果 =「arm64 的产物没了，自己也没产出」。
 *
 * 实测：21:12 打好的 arm64 NSIS + MSI，21:39 跑完 universal 之后
 * `release/1.0.33/` 里**只剩 x64**。
 *
 * ### ② 单架构入口**没有**构建输出锁预检 ⇒ 半小时后才报一条指向错误方向的错
 *
 * 桌面端还开着的时候跑 `yarn build:win:universal` ⇒ 几十分钟后以
 * `另一个程序正在使用此文件，进程无法访问。 (os error 32)` 收场。
 *
 * 真因：跑着的桌面端 sidecar 执行着
 * `target/<triple>/release/embedded/agent-server/bin/bun.exe`，它与仓库暂存的
 * `packages/clawdao/bin/bun.exe` 是**同一个文件**（硬链接）⇒ 构建要覆盖那个
 * 暂存文件时撞上 ERROR_SHARING_VIOLATION。
 *
 * ⭐ `build-win-all.mjs` **早就有**这道预检（它的 step 0，注释里写的就是
 *   这条 os error 32），但**单架构入口**没有 ⇒ 这条坑只在单架构路线上踩得到。
 *
 *   node --test apps/desktop/scripts/__tests__/build-win-single-arch-guards.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// ESM 里没有 require，用 createRequire 取。
const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

describe("⭐ 单架构入口 build-win.mjs —— `--no-bundle` 阶段不许删别人的安装包", () => {
  const buildWin = read(path.join("apps/desktop/scripts/ci/build-win.mjs"));

  it("⭐⭐ cleanBeforeBuild 必须带 skipReleaseClean: args.noBundle", () => {
    assert.match(
      buildWin,
      /cleanBeforeBuild\(\{[\s\S]{0,400}?skipReleaseClean:\s*args\.noBundle[\s\S]{0,40}?\}\)/,
      "build-win.mjs 的 cleanBeforeBuild 必须传 skipReleaseClean: args.noBundle —— " +
        "universal 的 arm64 段（--no-bundle）不产出安装包，却会去删 release/<version>/ 里" +
        "真正的 arm64 安装包。",
    );
  });

  it("⭐⭐ build-clean.mjs 必须真的支持 skipReleaseClean（且在删之前就 return）", () => {
    const clean = read(path.join("apps/desktop/scripts/lib/build-clean.mjs"));
    assert.match(clean, /skipReleaseClean\s*=\s*false/, "cleanBeforeBuild 必须接受这个开关。");
    const iSwitch = clean.indexOf("if (skipReleaseClean)");
    const iWipe = clean.indexOf("wipeArchArtifacts(");
    assert.ok(iSwitch > 0, "build-clean.mjs 里必须有 if (skipReleaseClean) 的早退分支。");
    assert.ok(iWipe > iSwitch, "早退分支必须在 wipeArchArtifacts 之前 —— 否则开关没用。");
  });

  it("⭐⭐⭐ 行为断言：skipReleaseClean=true 时 release/<version>/ 的旧安装包**必须还在**", () => {
    // ⭐ 真跑一次 cleanBeforeBuild（不是只看源码）——
    //   源码断言挡不住「开关传了但函数没读」这种形状错误。
    //
    //   用一个**临时版本号**当夹具（release/ 是构建产物目录，gitignore 掉），
    //   里面放一个「本 arch 的旧安装包」和一个「别的 arch 的旧安装包」：
    //   · skipReleaseClean=true  ⇒ 两个都还在；
    //   · skipReleaseClean=false ⇒ 只有本 arch 的那个被删（对照组）。
    const { cleanBeforeBuild } = require("../lib/build-clean.mjs");
    const VERSION = "9.9.9-abab-skip-release-clean";
    const dir = path.join(REPO_ROOT, "release", VERSION);
    const own = path.join(dir, "ClawDao_9.9.9_x64-setup.exe");
    const other = path.join(dir, "ClawDao_9.9.9_arm64-setup.exe");
    const fakeTriple = "abab-nonexistent-triple";
    // ⭐ workspaceRoot 给一个**空临时目录** ⇒ `prebuild-clean.mjs` 在那里不存在
    //   ⇒ 清理步骤整体跳过（否则这个测试会去删真仓库的 embedded 暂存与 dist！）
    const fakeWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-abab-ws-"));

    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(own, "x");
      fs.writeFileSync(other, "x");

      cleanBeforeBuild({
        workspaceRoot: fakeWorkspace,
        tag: "abab",
        triple: fakeTriple, // 不存在的 triple ⇒ wipeStaleBundle 只会打印「absent」
        labels: ["x64"],
        version: VERSION,
        skipReleaseClean: true,
      });
      assert.ok(fs.existsSync(own), "skipReleaseClean=true ⇒ 本 arch 的旧安装包必须还在。");
      assert.ok(fs.existsSync(other), "skipReleaseClean=true ⇒ 别的 arch 的旧安装包必须还在。");

      // 对照组：不跳过 ⇒ 本 arch 的旧安装包被删（这正是它「正常工作」的样子）
      cleanBeforeBuild({
        workspaceRoot: fakeWorkspace,
        tag: "abab",
        triple: fakeTriple,
        labels: ["x64"],
        version: VERSION,
        skipReleaseClean: false,
      });
      assert.ok(!fs.existsSync(own), "对照组：不跳过时本 arch 的旧安装包应该被删。");
      assert.ok(fs.existsSync(other), "对照组：别的 arch 的旧安装包不该被删。");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(fakeWorkspace, { recursive: true, force: true });
    }
  });
});

describe("⭐ build-win-universal.mjs —— ARM64 bun 的解析路径必须跟着目录迁移走", () => {
  const universal = read(path.join("apps/desktop/scripts/ci/build-win-universal.mjs"));

  it("⭐⭐ 候选列表必须含**新家** packages/clawdao/bin/bun.exe", () => {
    // plan 076 S1.1：内嵌服务源码搬到了 workspace 的 packages/clawdao/
    // （= npm 包 @clawdao/clawdao）⇒ setup-embedded-services.cjs 把 bun 下到那儿。
    assert.match(
      universal,
      /path\.join\(repoRoot,\s*"packages",\s*"clawdao",\s*"bin",\s*"bun\.exe"\)/,
      "resolveArm64Bun 的候选列表必须包含 packages/clawdao/bin/bun.exe —— " +
        "那是内嵌服务现在的家，bun 就下载在那个位置。",
    );
  });

  it("⭐⭐⭐ repoRoot 必须**真的被声明**（不是只被用到）", () => {
    // ⭐ 2026-10-22 实测踩到：上一行的 `//` 注释把 `const repoRoot = ...`
    //   **吞进了同一行** ⇒ 它变成了注释 ⇒ 运行时直接
    //   `ReferenceError: repoRoot is not defined` ⇒ 而**编译期完全看不出来**
    //   （node --check 只查语法，不查未定义标识符）。
    //   ⇒ 光断言「用到了 repoRoot」不够，必须断言**声明存在**。
    assert.match(
      universal,
      /^const repoRoot = path\.resolve\(workspaceRoot, "\.\.", "\.\."\);$/m,
      "build-win-universal.mjs 里必须有独立成行的 `const repoRoot = ...` —— " +
        "它曾经被上一行的 // 注释吞掉，运行时才炸。",
    );
  });

  it("⭐⭐ 候选列表不许再指向**迁移前**的旧路径", () => {
    // 旧路径里躺着**历史遗留的 x64 bun**；`--no-bundle` 阶段不做 resources 拷贝
    // ⇒ 一旦落到那个候选，就会拿到 x64 的 bun ⇒ Phase 2 断言炸掉，
    // 而且报错还写着「Phase 1 produced a non-ARM64 bun」（指向错误的阶段）。
    const fn = universal.slice(
      universal.indexOf("function resolveArm64Bun()"),
      universal.indexOf("function stageArm64Resources()"),
    );
    assert.ok(fn.length > 0, "没找到 resolveArm64Bun 函数体。");
    assert.ok(
      !fn.includes('"resources"') || !fn.includes('"embedded"'),
      "resolveArm64Bun 里不该再出现迁移前的 resources/embedded 候选路径。",
    );
  });

  it("⭐⭐ 命中的候选必须**当场验架构**（不能只靠后面的 PE 断言）", () => {
    const fn = universal.slice(
      universal.indexOf("function resolveArm64Bun()"),
      universal.indexOf("function stageArm64Resources()"),
    );
    assert.match(
      fn,
      /assertPeArch\(\s*c\s*,/,
      "resolveArm64Bun 必须对候选**当场**做架构判定 —— 错架构的 bun 要在这里被指名。",
    );
  });
});

describe("⭐⭐ 清理标签必须按「产出叫什么」，不按「用什么 arch 编」", () => {
  const buildWin = read(path.join("apps/desktop/scripts/ci/build-win.mjs"));

  it("⭐⭐⭐ cleanBeforeBuild 的 labels 必须来自 outputLabelsFor(...)", () => {
    // universal 的 Phase 3 用 --arch x64 编，但产出的是 `_universal` 包
    // ⇒ 按 x64 标签清理会把**真正的 x64 安装包**删掉（2026-10-22 实测：
    //   21:35 打好的 x64 NSIS+MSI，22:40 跑 universal 时被删）。
    assert.match(
      buildWin,
      /cleanBeforeBuild\(\{[\s\S]{0,400}?labels:\s*outputLabelsFor\(args,\s*cfg\.triple\)/,
      "cleanBeforeBuild 的 labels 必须来自 outputLabelsFor(args, triple) —— " +
        "按编译 arch 清理会在 universal 那趟删掉真正的 x64 产物。",
    );
  });

  it("⭐⭐ outputLabelsFor 必须按 --rename-installer 的 arch 段取标签", () => {
    const fn = buildWin.slice(
      buildWin.indexOf("function outputLabelsFor("),
      buildWin.indexOf("async function main("),
    );
    assert.ok(fn.length > 0, "没找到 outputLabelsFor。");
    assert.match(fn, /renameInstaller/, "outputLabelsFor 必须读 args.renameInstaller。");
    assert.match(
      fn,
      /archLabelsForTriple\(token\)/,
      "outputLabelsFor 必须用改名模板里的 arch 段去查标签表。",
    );
    // ⭐ 认不出的 token ⇒ 宁可**不删**（返回空数组）
    assert.match(
      fn,
      /renamed\.length\s*\?\s*renamed\s*:\s*\[\]/,
      "认不出改名模板里的 arch 段时必须返回空数组（不删任何东西）—— " +
        "误删别人的产物比留个旧包更糟。",
    );
  });

  it("⭐⭐ universal 的 Phase 3 确实带 --rename-installer universal", () => {
    const universal = read(path.join("apps/desktop/scripts/ci/build-win-universal.mjs"));
    assert.match(
      universal,
      /--rename-installer["',\s,]+UNIVERSAL_INSTALLER_NAME/,
      "universal 的 Phase 3 必须带 --rename-installer（否则它的产物会跟真 x64 抢文件名）。",
    );
    assert.match(universal, /UNIVERSAL_INSTALLER_NAME\s*=\s*"\{productName\}_\{version\}_universal"/);
  });
});

describe("⭐ 单架构入口 build-win.mjs —— 必须有构建输出锁预检", () => {
  const buildWin = read(path.join("apps/desktop/scripts/ci/build-win.mjs"));

  it("⭐⭐ 必须调用 findBuildOutputLocks（os error 32 的那道预检）", () => {
    assert.match(
      buildWin,
      /findBuildOutputLocks\(\{/,
      "build-win.mjs 必须有构建输出锁检查 —— 否则用户要等半小时才看到一条指向错误方向的 os error 32。",
    );
    assert.match(buildWin, /formatBuildLockWarning/);
  });

  it("⭐⭐ 预检必须在 tauri build **之前**（否则等于没有）", () => {
    const iLock = buildWin.indexOf("findBuildOutputLocks({");
    const iBuild = buildWin.indexOf("runTauriBuild(arch, args)");
    assert.ok(iLock > 0, "没找到锁检查的调用点。");
    assert.ok(iBuild > 0, "没找到 tauri build 的调用点。");
    assert.ok(iLock < iBuild, "锁检查必须排在 tauri build 之前 —— 排后面就等于没有。");
  });

  it("⭐ build-win-all.mjs 里已有的那道预检不许被删掉（那是原始出处）", () => {
    const all = read(path.join("apps/desktop/scripts/ci/build-win-all.mjs"));
    assert.match(all, /findBuildOutputLocks/);
  });
});
