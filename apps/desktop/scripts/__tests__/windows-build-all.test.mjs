#!/usr/bin/env node
/**
 * Windows「默认打全部包」的守卫测试（2026-10-15 引入）。
 *
 * 背景：`yarn build` / `yarn release` 在 macOS 上一直默认产出三个 arch，
 * Windows 上却只产出一个包 —— 在 ARM64 构建宿主上等于把原生能力扔掉。
 * 改成默认打三个包（universal + arm64 + x64）之后，有三件事**必须**成立，
 * 且它们都不是"跑一次构建看看"能长期守住的东西：
 *
 *   1. **包集合的解析**：默认三个、显式指定仍然只打一个、坏值必须报错。
 *      这一层是纯函数，直接断言。
 *   2. **universal 与 x64 不同名**：universal 的外层二进制就是 x64，Tauri 默认的
 *      `{productName}_{version}_{arch}` 模板会让两个不同的二进制抢同一个文件名，
 *      `release/<version>/` 里最后只活下来一个，而没有人知道自己拿到的是哪个。
 *      这条钉死"产物名里没有 {arch} 占位"。
 *   3. **universal 不进自动更新通道**：外层是 x64，开着 createUpdaterArtifacts
 *      会让 universal 抢走 `latest-windows-x86_64.json`，把 Intel 用户的更新
 *      全换成 universal 包。这条钉死 generate-manifest 对 universal 行的丢弃。
 *
 * 另外钉死两条**顺序 / 委派**约束 —— 它们是纯文本可判的，跑一次要 40 分钟：
 *   - build-desktop.mjs 的 win32 分支必须委托 build-win-all.mjs，且不再自己
 *     拼 `tauri build --target`（否则三包路径会被悄悄绕过）
 *   - universal 必须排在 x64 之前：universal 的 ARM64 双胞胎暂存在
 *     `resources/embedded/arch/`，而 build-win.mjs 的 per-triple 清理会在
 *     构建前清 bundle 目录，顺序反了会互相踩
 *
 *   node --test apps/desktop/scripts/__tests__/windows-build-all.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  WIN_PACKAGES,
  WIN_PACKAGE_ORDER,
  resolveWindowsBuildSet,
  resolveWindowsTargetPlan,
} from "../lib/win-target.mjs";
import { archLabelsForTriple, matchesArch, winPackageFiles } from "../lib/release-artifacts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(desktopRoot, rel), "utf8");

const ARM64_HOST = { arch: "arm64", triple: "aarch64-pc-windows-msvc" };
const X64_HOST = { arch: "x64", triple: "x86_64-pc-windows-msvc" };
const VERSION = "1.0.32";

describe("Windows 默认包集合", () => {
  it("两种宿主架构下默认都是三个包", () => {
    for (const host of [ARM64_HOST, X64_HOST]) {
      const set = resolveWindowsBuildSet({ host, env: {} });
      assert.equal(set.kind, "all");
      assert.deepEqual(
        set.packages.map((p) => p.kind),
        ["universal", "arm64", "x64"],
        `host=${host.arch} 的默认包集合不对`,
      );
    }
  });

  it("universal 排在最前：它要吃掉 arm64 的编译产物做包内资源", () => {
    assert.equal(WIN_PACKAGE_ORDER[0], "universal");
    assert.equal(WIN_PACKAGE_ORDER.at(-1), "x64");
  });

  it("每个包的依赖架构声明正确", () => {
    assert.deepEqual(WIN_PACKAGES.universal.needs, ["x64", "arm64"]);
    assert.deepEqual(WIN_PACKAGES.x64.needs, ["x64"]);
    assert.deepEqual(WIN_PACKAGES.arm64.needs, ["arm64"]);
    // universal 的外层只能是 x64：Tauri 只会为外层 target 产出 NSIS。
    assert.equal(WIN_PACKAGES.universal.outerTriple, "x86_64-pc-windows-msvc");
    assert.equal(WIN_PACKAGES.arm64.outerTriple, "aarch64-pc-windows-msvc");
  });

  it("CLAWDAO_BUILD_WIN_TARGET 仍然钉死单个架构（显式优先于默认三包）", () => {
    for (const arch of ["x64", "arm64"]) {
      const set = resolveWindowsBuildSet({
        host: ARM64_HOST,
        env: { CLAWDAO_BUILD_WIN_TARGET: arch },
      });
      assert.equal(set.kind, "explicit");
      assert.deepEqual(set.packages.map((p) => p.kind), [arch]);
    }
  });

  it("未知的 CLAWDAO_BUILD_WIN_TARGET 报错而不是静默回退", () => {
    const set = resolveWindowsBuildSet({
      host: ARM64_HOST,
      env: { CLAWDAO_BUILD_WIN_TARGET: "mips64" },
    });
    assert.equal(set.badArch, "mips64");
    assert.deepEqual(set.packages, []);
  });

  it("CLAWDAO_BUILD_WIN_HOST_ONLY=1 只打宿主架构", () => {
    assert.deepEqual(
      resolveWindowsBuildSet({ host: ARM64_HOST, env: { CLAWDAO_BUILD_WIN_HOST_ONLY: "1" } })
        .packages.map((p) => p.kind),
      ["arm64"],
    );
    assert.deepEqual(
      resolveWindowsBuildSet({ host: X64_HOST, env: { CLAWDAO_BUILD_WIN_HOST_ONLY: "1" } })
        .packages.map((p) => p.kind),
      ["x64"],
    );
  });

  it("STRICT 模式只在 ARM64 宿主上拒绝自动决定（x64 宿主不受影响）", () => {
    const strict = { CLAWDAO_BUILD_WIN_STRICT: "1" };
    const onArm = resolveWindowsBuildSet({ host: ARM64_HOST, env: strict });
    assert.equal(onArm.kind, "ambiguous-arm64");
    assert.deepEqual(onArm.packages, [], "STRICT 下不能悄悄替人选一个包");

    const onX64 = resolveWindowsBuildSet({ host: X64_HOST, env: strict });
    assert.equal(onX64.kind, "all", "x64 宿主上没有歧义，STRICT 不该拦下默认三包");
  });

  it("resolveWindowsTargetPlan 的单 triple 语义没被破坏（预检仍依赖它）", () => {
    // 两份判定服务于两类调用方：plan → "用哪个 triple"（预检 / consolidate
    // 的兜底路径），buildSet → "打哪几个包"（编排器）。改后者不能碰到前者。
    const plan = resolveWindowsTargetPlan({ host: ARM64_HOST, env: {} });
    assert.equal(plan.kind, "universal");
    assert.equal(plan.triple, "x86_64-pc-windows-msvc");
  });
});

describe("Windows 产物命名：universal 不能与 x64 撞名", () => {
  it("config 片段里的每个字段都是 Tauri 真 schema 认的（fileName 不存在！）", () => {
    // 2026-10-15 实测翻车：`bundle.fileName` 在 Tauri 2.11 里**根本不存在**
    // （整个 config.schema.json 里出现 0 次），CLI 在配置校验阶段就拒收：
    //   Error `"tauri.conf.json"` error on `bundle`:
    //   Additional properties are not valid ('fileName' was unexpected)
    // 而错误发生在**编译之前**，所以每次 universal 构建都立刻死在这里。
    //
    // 教训：字段名不能靠记忆/类比（Tauri v1 有 `bundle.fileName`，v2 没有）。
    // 唯一可靠依据是 schema 本身 —— 所以这条测试对着 schema 断言。
    const universal = read(path.join("scripts", "ci", "build-win-universal.mjs"));
    const literal = universal.match(/const fragment = (\{[\s\S]*?\n {2}\});/);
    assert.ok(literal, "找不到 writeConfigFragment() 里的 fragment 字面量");
    // 片段里用了计算属性键 `[ARCH_RESOURCE_DIR_REL]`（暂存目录位置改过两次，
    // 字面量分散两处时第二次迁移必然漏改一处），所以求值时必须把它喂进去。
    const staging = universal.match(/ARCH_RESOURCE_DIR_REL\s*=\s*"([^"]+)"/);
    assert.ok(staging, "找不到 ARCH_RESOURCE_DIR_REL");
    const fragment = new Function(
      "ARCH_RESOURCE_DIR_REL",
      `return ${literal[1]}`,
    )(staging[1]);
    const bundleKeys = Object.keys(fragment.bundle);
    assert.ok(bundleKeys.length > 0, "fragment.bundle 是空的 —— 解析失败？");

    const schemaPath = path.resolve(
      desktopRoot,
      "..",
      "..",
      "node_modules",
      "@tauri-apps",
      "cli",
      "config.schema.json",
    );
    if (!fs.existsSync(schemaPath)) {
      // 没装依赖时优雅跳过 —— 与 tauri-config-schema.test.mjs 同一取舍：
      // 不能因为缺 node_modules 就把整组测试变红。
      return;
    }
    const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    const allowed = schema.definitions.BundleConfig.properties;
    for (const key of bundleKeys) {
      assert.ok(
        Object.hasOwn(allowed, key),
        `bundle.${key} 不是 Tauri ${schema.definitions.BundleConfig.title ?? ""} 的合法字段。` +
          `合法字段: ${Object.keys(allowed).join(", ")}`,
      );
    }
  });

  it("改名靠 --rename-installer，而不是配置面（Tauri 2 不给这个面）", () => {
    const universal = read(path.join("scripts", "ci", "build-win-universal.mjs"));
    assert.doesNotMatch(
      universal.slice(universal.indexOf("function writeConfigFragment")),
      /fileName\s*:/,
      "writeConfigFragment 里不能再出现 fileName —— Tauri 2.11 会拒收整个配置。",
    );
    assert.match(
      universal,
      /"--rename-installer",\s*UNIVERSAL_INSTALLER_NAME/,
      "Phase 3 必须传 --rename-installer：安装包名只能事后改。",
    );
    assert.match(
      universal,
      /UNIVERSAL_INSTALLER_NAME\s*=\s*"\{productName\}_\{version\}_universal"/,
      "universal 的目标名必须是 {productName}_{version}_universal —— 不含 {arch}，" +
        "否则与 x64 包逐字同名。",
    );
  });

  it("改名发生在 consolidate 之前（否则会把已有的真 x64 包覆盖掉再改名）", () => {
    const buildWin = read(path.join("scripts", "ci", "build-win.mjs"));
    const iRename = buildWin.indexOf("renameBuiltInstaller(cfg.triple");
    const iConsolidate = buildWin.indexOf("await runConsolidate()");
    assert.ok(iRename > 0 && iConsolidate > 0);
    assert.ok(
      iRename < iConsolidate,
      "改名必须在 consolidate 之前：consolidate 是复制，等复制进 release/ 再改名，" +
        "就会先用 universal 的内容覆盖掉那里已有的真 x64 包。",
    );
  });

  it("renameBuiltInstaller 对 0 个 / 多个 .exe 都硬失败，不猜", () => {
    // 猜错一次就是改名了一个不相干的文件，比失败糟糕得多。
    const buildWin = read(path.join("scripts", "ci", "build-win.mjs"));
    const fn = buildWin.match(/function renameBuiltInstaller\([\s\S]*?\n\}/);
    assert.ok(fn, "找不到 renameBuiltInstaller()");
    assert.match(fn[0], /installers\.length === 0/);
    assert.match(fn[0], /installers\.length > 1/);
    assert.match(fn[0], /Refusing to guess/);
  });

  it("改名后 universal 不进 updater manifest（只进首装）", () => {
    const universal = read(path.join("scripts", "ci", "build-win-universal.mjs"));
    assert.match(
      universal,
      /createUpdaterArtifacts:\s*false/,
      "universal 外层是 x64；开着 updater 产物会让 latest-windows-x86_64.json 指向它，" +
        "等于把 Intel 用户的自动更新全部换成体积更大的 universal 包。",
    );
  });

  it("generate-manifest 会把 universal 的 .exe 丢掉（只进首装，不进更新）", () => {
    const manifest = read(path.join("scripts", "generate-manifest.mjs"));
    // detectPlatformFromName 会给 `*_universal-setup.exe` 打上 arch="universal"，
    // 而 expandUniversalMac 只展开 .app.tar.gz / .AppImage，其余 universal 行被丢弃。
    // 这正是我们要的行为：universal 不生成任何 manifest 条目。
    const expandsOnlyPrimary = /if\s*\(\s*f\.ext\s*===\s*"\.app\.tar\.gz"\s*\|\|\s*f\.ext\s*===\s*"\.AppImage"\s*\)/;
    assert.match(
      manifest,
      expandsOnlyPrimary,
      "expandUniversalMac 的白名单变了 —— 确认 .exe 仍然被丢弃。",
    );
    // windows 的 .exe 模式里 arch 列表不含 universal，确保不会被误判成 x86_64
    // （那会让 universal 以 primaries[0] 的身份抢走 x64 的槽位）。
    const winExePattern = manifest.match(/\{ ext: "\.exe",[^\n]*arch: \[([^\]]*)\]/);
    assert.ok(winExePattern, "找不到 windows .exe 的 PLATFORM_PATTERNS 条目");
    assert.ok(
      !winExePattern[1].includes("universal"),
      "windows .exe 的 arch 白名单里不该出现 universal —— 那会让 universal 包被当成" +
        "某个具体架构的首装包。",
    );
  });

  it("universal 的文件名不会被 x64 / arm64 的 per-arch 清理误删", () => {
    const universalFile = winPackageFiles(VERSION, "universal")[0];
    // clean-and-rebuild / build-win 的 per-arch 清理按 [._-] 边界匹配文件名。
    // 只要 universal 的名字不含 x64 / x86_64 / amd64 / aarch64 / arm64 这些段，
    // 清 x64 包时就不会把它顺手删掉 —— 三个包才能同时留在 release/<version>/ 里。
    assert.equal(archLabelsForTriple("x86_64-pc-windows-msvc").some((l) => matchesArch(universalFile, [l])), false);
    assert.equal(archLabelsForTriple("aarch64-pc-windows-msvc").some((l) => matchesArch(universalFile, [l])), false);
    assert.ok(matchesArch(universalFile, ["universal"]), "universal 包必须能被自己的 label 匹配到，否则清不掉");
  });

  it("三个包的产物名互不相同", () => {
    const names = ["universal", "x64", "arm64"].map((k) => winPackageFiles(VERSION, k)[0]);
    assert.equal(new Set(names).size, 3, `产物名撞车：${names.join(" / ")}`);
    for (const n of names) assert.ok(n.endsWith(`-${"-setup.exe"}`) || n.endsWith("-setup.exe"), n);
  });
});

describe("build-desktop.mjs 的 win32 分支", () => {
  const raw = read(path.join("scripts", "ci", "build-desktop.mjs"));
  // 只看可执行代码：这个文件的头部注释里会保留 `resolveWindowsTargetTriple`
  // 这个名字（记录它为什么被删），全文匹配会把注释当代码。
  // 两种注释都要剥：`//` 行注释，和记录这段历史的那段 `/* ... */` 块注释。
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");

  it("委托 build-win-all.mjs，而不是自己拼 tauri build --target", () => {
    assert.match(
      src,
      /build-win-all\.mjs/,
      "Windows 分支必须委托 build-win-all.mjs —— 三包编排、探测、跳过逻辑都在那里。",
    );
    assert.doesNotMatch(
      src,
      /resolveWindowsTargetTriple/,
      "旧的单 triple 解析函数已被删除；它只能产出一个包，会让三包路径被悄悄绕过。",
    );
    // win 分支里不应再有自己拼的 --target（linux 分支不带 --target，仍应保留）
    assert.doesNotMatch(
      src,
      /\["tauri",\s*"build",\s*"--target"/,
      "Windows 不应再由 build-desktop 直接调用 tauri build --target。",
    );
  });

  it("build-win-all.mjs 也在发布前体检的脚本清单里", () => {
    const verify = fs.readFileSync(
      path.resolve(desktopRoot, "..", "..", "scripts", "verify-release-flow.mjs"),
      "utf8",
    );
    assert.match(
      verify,
      /apps\/desktop\/scripts\/ci\/build-win-all\.mjs/,
      "build-win-all.mjs 在 yarn release 的执行路径上，必须进 verify-release-flow 的清单。",
    );
  });
});

describe("build-win-all.mjs 的编排与跳过策略", () => {
  const src = read(path.join("scripts", "ci", "build-win-all.mjs"));

  it("universal 在 x64 之前构建（避免 per-triple 清理互相踩）", () => {
    const iUniversal = src.indexOf('build-win-universal.mjs"');
    const iX64 = src.indexOf('"--arch", kind');
    assert.ok(iUniversal > 0 && iX64 > 0);
    // 顺序由 WIN_PACKAGE_ORDER 决定，这里断言它确实是 universal → arm64 → x64
    assert.deepEqual(WIN_PACKAGE_ORDER, ["universal", "arm64", "x64"]);
  });

  it("零个包可构建时硬失败，而不是静默产出空目录", () => {
    assert.match(
      src,
      /runnable\.length === 0/,
      "一个包都打不出来时必须退出非零 —— 让上传步骤去传一个空目录，历史上出过 1.0.26 → 1.0.27 错版上传事故。",
    );
    assert.match(src, /process\.exit\(1\)/);
  });

  it("缺工具是跳过 + 提示，不是中止", () => {
    assert.match(src, /SKIP \$\{pkg\.kind\}/, "跳过的包必须打出来，不能静默");
    assert.match(src, /补装:/, "跳过时必须给出补装提示");
    assert.match(src, /probes\[a\]\.hint/);
  });

  it("用 MSVC 能力探测（而不是泛泛地检查装没装 VS）判断某架构能不能编", () => {
    assert.match(
      src,
      /resolveMsvcEnv\(\{\s*arch\s*\}\)/,
      "build-win-all 必须复用 lib/msvc-env.mjs 的探测 —— 它是真的跑一遍 vcvarsall 并检查 INCLUDE/LIB。",
    );
  });
});

describe("发布前的清理与 skip 判定在 Windows 上按包走", () => {
  const clean = read(path.join("scripts", "ci", "clean-and-rebuild.mjs"));
  const buildWin = read(path.join("scripts", "ci", "build-win.mjs"));

  it("clean-and-rebuild 不再对 Windows 整目录清", () => {
    assert.match(clean, /alreadyBuiltWin/);
    assert.match(clean, /platformFlag === "win"/);
    // 整目录清只应留给 linux 分支
    const winBranch = clean.slice(clean.indexOf('platformFlag === "win"'));
    assert.ok(
      !winBranch.slice(0, winBranch.indexOf('platformFlag !== "darwin"')).includes("recursive: true"),
      "Windows 分支里不允许出现整目录递归删除（会连带删掉另外两个包）。",
    );
  });

  it("clean-and-rebuild 的全 skip early-return 覆盖 Windows", () => {
    assert.match(clean, /allWindowsPackagesBuilt/);
  });

  it("build-win.mjs 支持 skip-if-already-built，且判定在清理之前", () => {
    assert.match(buildWin, /reuseExistingBuilt/);
    const iSkip = buildWin.indexOf("if (reuseExistingBuilt(arch, args)) return;");
    const iClean = buildWin.indexOf("cleanBeforeBuild({");
    assert.ok(iSkip > 0 && iClean > 0);
    assert.ok(iSkip < iClean, "清理会删掉正要复用的产物 —— skip 判定必须在清理之前。");
  });

  it("--no-bundle 的调用方（universal Phase 1）不参与 skip 判定", () => {
    // 那一趟要的是 target/<triple>/release/clawdao.exe，不是 release/ 里的安装包。
    // 误判成"已构建"会让 universal 拿到上一轮的旧 ARM64 二进制。
    assert.match(
      buildWin,
      /if \(args\.noBundle\) return false;/,
      "reuseExistingBuilt 必须对 --no-bundle 直接返回 false。",
    );
  });
});

describe("universal 的 Phase 3 必须强制重建", () => {
  const universal = read(path.join("scripts", "ci", "build-win-universal.mjs"));

  it("Phase 3 带 CLAWDAO_FORCE_BUILD=1", () => {
    // build-win.mjs 的 skip-if-already-built 会看到一个现成的新鲜
    // `ClawDao_<v>_x64-setup.exe` 就直接返回 —— 而 Phase 3 要产出的其实是
    // universal（fileName 被 config 片段改了）。不强制重建的症状极其隐蔽：
    // universal 包静默不产出，旧包因为没被覆盖而"看起来还是好的"，
    // 用户拿到一个内嵌着上一次编译的 ARM64 二进制的包。
    const phase3 = universal.slice(universal.indexOf("Phase 3"));
    assert.match(
      phase3,
      /CLAWDAO_FORCE_BUILD:\s*"1"/,
      "universal 的 Phase 3 必须强制重建，否则会被 x64 包的 skip 判定静默拦掉。",
    );
  });

  it("Phase 1 仍用 --no-bundle（只要编译产物，不白压一次 400MB NSIS）", () => {
    // 锚在**代码区**的分隔注释上，而不是头部说明里那三行 Phase 1/2/3 ——
    // 后者会让切片从一个说明行开始、紧接着就到 Phase 3，等于什么都没取到。
    const phase1Idx = universal.indexOf("── Phase 1");
    const phase3Idx = universal.indexOf("── Phase 3");
    assert.ok(phase1Idx > 0 && phase3Idx > phase1Idx, "找不到代码区的 Phase 1 / Phase 3 分隔注释");
    assert.match(
      universal.slice(phase1Idx, phase3Idx),
      /"--arch",\s*"arm64",\s*"--no-bundle"/,
      "Phase 1 必须 --no-bundle：这一趟的产物是要被打进包的 ARM64 双胞胎，" +
        "NSIS 压完 400MB 直接丢掉不值得。",
    );
  });
});
