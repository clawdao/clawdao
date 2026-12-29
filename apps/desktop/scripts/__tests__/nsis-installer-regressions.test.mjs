#!/usr/bin/env node
/**
 * 把 2026-10 那次真实升级事故钉死在测试里。
 *
 * 用户实测 1.0.32 升级，三个问题全在这一层（Windows NSIS 安装器），
 * 而且三个都不会让任何现有测试变红：
 *
 *   1. `Error opening file for writing: …\embedded\agent-server\bin\bun.exe`
 *   2. 安装界面全程英文、右上角是 NSIS 的默认图标
 *   3. 火绒把安装包判成「敲诈病毒」，点到
 *      `…\deps\node_modules\thread-stream\test\ts-commonjs-default-export.zip`
 *
 * 它们静默的共同原因：这一层既没有类型、也没有 import，更没有编译期检查，
 * 只有等下一次 Windows 打包（半小时起）才会暴露。所以这里用文本断言守住
 * 形状，真正的语法保证交给 `yarn check:nsis-hooks`（真跑 makensis）。
 *
 *   node --test apps/desktop/scripts/__tests__/nsis-installer-regressions.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import pruneModule from "../lib/prune-embedded-deps.cjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const SRC_TAURI = path.join(desktopRoot, "src-tauri");

const nshPath = path.join(SRC_TAURI, "scripts", "installer.nsh");
const confPath = path.join(SRC_TAURI, "tauri.conf.json");

const nshBytes = fs.readFileSync(nshPath);
const nsh = nshBytes.toString("utf8");
const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));
const nsis = conf.bundle?.windows?.nsis ?? {};

/** 剥掉 `;` 行注释，只留可执行代码。 */
function stripNshComments(source) {
  return source
    .split("\n")
    .map((line) => line.replace(/;.*/, ""))
    .join("\n");
}

const code = stripNshComments(nsh);

describe("问题 1：被占用的文件让安装中止（Error opening file for writing）", () => {
  it("installer.nsh 带 UTF-8 BOM", () => {
    // 没有 BOM 时 NSIS 用构建机的 ANSI 代码页读脚本 —— 中文全是乱码，
    // 这次加的中文文案就是这么坏的。ASCII 时代没人踩到。
    assert.deepEqual(
      [...nshBytes.subarray(0, 3)],
      [0xef, 0xbb, 0xbf],
      "installer.nsh 必须保存为 UTF-8 with BOM",
    );
  });

  it("杀 clawdao.exe 不带 /T（否则会连带杀掉自己）", () => {
    // 升级时这个安装器就是 clawdao.exe 的子进程，taskkill /T 会把正在替换
    // 自己的安装器一起杀掉。EnsureProcessGone 的第三个参数就是 KillTree。
    const call = code.match(/!insertmacro EnsureProcessGone "clawdao\.exe"\s+"[A-Za-z0-9_]+"\s+(\d)/);
    assert.ok(call, "找不到对 clawdao.exe 的 EnsureProcessGone 调用");
    assert.equal(call[1], "0", "对 clawdao.exe 必须传 KillTree=0（不带 /T）");

    // 双保险：宏体里带 /T 的那条分支必须由这个开关把守。
    const macro = code.match(/!macro EnsureProcessGone([\s\S]*?)!macroend/);
    assert.ok(macro, "找不到 EnsureProcessGone 宏");
    assert.match(stripNshComments(macro[1]), /StrCmp "\$\{KillTree\}" "1"/);
  });

  it("杀 bun.exe 带 /T（sidecar 是叶子进程）", () => {
    const call = code.match(/!insertmacro EnsureProcessGone "bun\.exe"\s+"[A-Za-z0-9_]+"\s+(\d)/);
    assert.ok(call, "找不到对 bun.exe 的 EnsureProcessGone 调用");
    assert.equal(call[1], "1", "对 bun.exe 必须传 KillTree=1（带 /T，级联掉孙进程）");
  });

  it("taskkill 之后会用 tasklist 复核（不再是 fire-and-forget）", () => {
    // 旧写法是 nsExec::ExecToLog —— 发完就不管了。taskkill 在内核侧是
    // 异步的，bun.exe 可能还没被回收，句柄仍然在。
    assert.match(code, /tasklist[^\n]*IMAGENAME eq \$\{ImageName\}/);
    assert.match(code, /EnsureProcessGone/);
  });

  it("占用的关键文件用 Rename 挪走，而不是干等", () => {
    // Windows 不允许覆盖/删除被打开的文件，但允许给已映射的镜像改名 ——
    // 这既是"这里到底能不能写"的探针，也是修复本身。
    assert.match(code, /!macro FreeInstallFile/);
    assert.match(code, /Rename "\$INSTDIR\\\$\{RelativePath\}" "\$INSTDIR\\\$\{RelativePath\}\.clawdao-old"/);
  });

  it("挪不走的旧文件排到下次启动删除（Delete /REBOOTOK）", () => {
    assert.match(code, /Delete \/REBOOTOK/);
  });

  it("customPreInstall 先跑预检，再让 NSIS 开始拷文件", () => {
    const hook = code.match(/!macro NSIS_HOOK_PREINSTALL([\s\S]*?)!macroend/);
    assert.ok(hook, "找不到 NSIS_HOOK_PREINSTALL 宏");
    assert.match(stripNshComments(hook[1]), /Call ClawDaoPreflight/);
  });

  it("实在腾不出空间时给中文对话框，点名两种真实原因", () => {
    // 原来的 "Error opening file for writing" 是 NSIS 的英文原文，
    // 既没说是进程还是杀软，也没告诉用户该做什么。
    assert.match(code, /MessageBox MB_RETRYCANCEL\|MB_ICONEXCLAMATION/);
    assert.match(code, /重试/);
    assert.match(code, /白名单/);
  });
});

describe("问题 2：安装器全程英文 + 右上角 NSIS 默认图标", () => {
  it("languages 把 SimpChinese 排在第一位，English 兜底", () => {
    // tauri 的默认 languages 是 ["English"] —— 这就是界面只有英文的原因。
    // MUI 先挑系统语言，不在列表里才用第一项，所以中文系统拿 SimpChinese，
    // 其余系统仍是 English。
    assert.deepEqual(nsis.languages, ["SimpChinese", "English"]);
  });

  it("不做语言选择弹窗（系统语言已经决定了）", () => {
    assert.equal(nsis.displayLanguageSelector, false);
  });

  it("安装器 / 卸载器图标换成 ClawDao 自己的", () => {
    assert.equal(nsis.installerIcon, "icons/icon.ico");
    assert.equal(nsis.uninstallerIcon, "icons/icon.ico");
    assert.ok(fs.existsSync(path.join(SRC_TAURI, "icons", "icon.ico")));
  });

  it("header / sidebar 位图存在且是 BMP（MUI 只吃 BMP）", () => {
    for (const field of ["headerImage", "sidebarImage"]) {
      const rel = nsis[field];
      assert.ok(rel, `bundle.windows.nsis.${field} 没配`);
      const abs = path.join(SRC_TAURI, rel);
      assert.ok(fs.existsSync(abs), `${rel} 不存在：${abs}`);
      assert.equal(path.extname(abs).toLowerCase(), ".bmp");
      // BMP magic
      const head = fs.readFileSync(abs).subarray(0, 2).toString("ascii");
      assert.equal(head, "BM", `${rel} 不是合法 BMP`);
    }
  });

  it("欢迎页 / 完成页文案是中文", () => {
    assert.match(nsh, /!define MUI_WELCOMEPAGE_TITLE "欢迎安装 ClawDao/);
    assert.match(nsh, /!define MUI_FINISHPAGE_TITLE "ClawDao 安装完成"/);
  });
});

describe("问题 3：杀毒软件把安装包判成病毒", () => {
  it("打包前会裁掉 node_modules 里的 npm 测试产物", () => {
    const setup = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "setup-embedded-services.cjs"),
      "utf8",
    );
    assert.match(setup, /pruneDepsForBundle\(service\)/);
  });

  // 2026-10-14 真踩过：就地裁剪（删 test/docs/benchmark/.zip/.map）会**破坏
  // 下一次构建**。prebuild-clean.mjs 每次发版都删掉 bin/launcher.js 强制
  // 重新 `bun build`，而 bun build 需要完整的 deps/node_modules。裁剪把
  // doc/ 等目录删掉之后，目录仍然"存在"，于是下次 `bun install` 认为已就绪
  // 而跳过，紧接着 bun build 就炸：
  //     error: Could not resolve: "./doc/Document.js"
  // 生产模式下它更是纯浪费 —— 紧接着的整树删除会把 deps/node_modules 全删。
  it("流水线不做就地裁剪（会破坏下一次 bun build）", () => {
    const setup = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "setup-embedded-services.cjs"),
      "utf8",
    );
    // 断言前必须剥 `//` 注释 —— 否则这段说明"这里曾经调过 pruneDepsForBundle"
    // 的注释本身就会被判成"又调了"。切分必须用 /\r?\n/：JS 正则里的点号
    // 不匹配行终止符 \r，/\/\/.*$/ 在 CRLF 文件上一行都剥不掉。
    const code = setup
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");
    assert.ok(
      !/pruneDepsForBundle\s*\(\s*service/.test(code),
      "setupService 又开始就地裁剪 deps/node_modules 了 —— " +
        "这会让下一次 bun build 因缺文件失败（prebuild-clean 每次都强制重建入口）。",
    );
    assert.ok(
      !/pruneNodeModulesForBundle\s*\(/.test(code),
      "setup-embedded-services 直接调用了 pruneNodeModulesForBundle —— " +
        "唯一允许进流水线的是整树删除 dropDepsForProductionBundle。",
    );
  });

  // 2026-10-14 真踩过：真正的大头。`bin/launcher.js` 由 `bun build` 生成、已把
  // 整个模块图（3,049 个模块）内联，所以 `deps/node_modules` 那 ~1.16 万个
  // 文件在发布产物里**从来没人读过**。实测：只留 manifest.json + bin/launcher.js
  // 的隔离目录里，`bun run bin/launcher.js` 的 health / runtimes / scripts/run
  // 全部正常。砍掉它把发布载荷从 ~10,200 文件降到 ~140 —— 这才是 WiX 32 位
  // light.exe OOM 的真正解药（见 docs/guides/windows-installer-strategy.md §3）。
  it("发布构建会整体丢弃 deps/node_modules（launcher.js 已内联全图）", () => {
    const setup = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "setup-embedded-services.cjs"),
      "utf8",
    );
    assert.match(
      setup,
      /require\([^)]*prune-embedded-deps\.cjs['"]\)/,
      "setup-embedded-services 没有引入 prune-embedded-deps.cjs",
    );
    assert.match(
      setup,
      /dropDepsForProductionBundleStep\(service\)/,
      "setup-embedded-services 没有调用生产裁剪步骤",
    );
  });

  it("四个发布构建脚本都打开了 CLAWDAO_BUNDLE_PRUNE_DEPS", () => {
    // 漏一个 = 那个平台的产物照旧塞进 1 万多个文件，而且没有任何报错。
    for (const rel of [
      ["scripts", "ci", "build-desktop.mjs"],
      ["scripts", "ci", "build-win.mjs"],
      ["scripts", "ci", "build-mac.mjs"],
      ["scripts", "ci", "build-linux.mjs"],
    ]) {
      const src = fs.readFileSync(path.join(desktopRoot, ...rel), "utf8");
      assert.match(
        src,
        /process\.env\.CLAWDAO_BUNDLE_PRUNE_DEPS\s*=\s*"1"/,
        `${rel.join("/")} 没打开生产裁剪开关`,
      );
    }
  });

  it("构建脚本把本次目标架构告诉 preflight（v1.0.32 fix-03 回归守卫）", () => {
    // 2026-10-14 真踩过：fix-03 把默认改成"永远 x86_64"之后，
    // `yarn build:win:arm64` 会被自己的 preflight 拦下并报
    // 「请安装 x86_64-pc-windows-msvc」——为一个明确不要的架构装 target。
    //
    // 根因：check-toolchain.mjs 是 beforeBuildCommand 的第一步，它读
    // CLAWDAO_BUILD_WIN_TARGET env，**读不到 CLI 的 `--target`**。构建脚本
    // 算出 triple 传给 tauri 之后，必须把同一个架构写回 env，两条路径才会
    // 对齐。此前这条是多余的（preflight 重新算的 plan 恰好同值），所以
    // 缺陷一直没暴露。
    for (const rel of [
      ["scripts", "ci", "build-win.mjs"],
      ["scripts", "ci", "build-desktop.mjs"],
    ]) {
      const src = fs.readFileSync(path.join(desktopRoot, ...rel), "utf8");
      assert.match(
        src,
        /CLAWDAO_BUILD_WIN_TARGET/,
        `${rel.join("/")} 没有把目标架构传给 preflight —— ` +
          "preflight 只看 env 读不到 CLI --target，--arch arm64 会被误拦",
      );
    }
  });

  it("dev 路径不会打开这个开关（dev 的 bundle 构建需要那棵树）", () => {
    // `yarn dev:desktop` 直连 `tauri dev`，不经过上面四个脚本；
    // dev 与 release 现在共用 `bin/launcher.js`，而它由
    // `bun build --target bun` 产出 —— 需要完整的 deps/node_modules
    // 才能把整张图 inline 进去，所以开关绝不能落到 dev 上。
    const pkg = JSON.parse(
      fs.readFileSync(path.join(desktopRoot, "package.json"), "utf8"),
    );
    assert.match(
      pkg.scripts["dev:desktop"],
      /tauri dev/,
      "dev:desktop 不再直连 tauri dev —— 需要重新确认裁剪开关不会影响 dev",
    );
    assert.doesNotMatch(
      pkg.scripts["dev:desktop"],
      /CLAWDAO_BUNDLE_PRUNE_DEPS/,
      "dev:desktop 不该设置生产裁剪开关",
    );
    for (const rel of [
      ["scripts", "ci", "build-desktop.mjs"],
      ["scripts", "ci", "build-win.mjs"],
    ]) {
      const src = fs.readFileSync(path.join(desktopRoot, ...rel), "utf8");
      assert.doesNotMatch(
        src,
        /process\.env\.CLAWDAO_BUNDLE_PRUNE_DEPS\s*=\s*["']1["']\s*;\s*\n\s*(?:if|const)\s*\(?[\s\S]{0,40}dev:desktop/,
        `${rel.join("/")} 里裁剪开关的位置看起来会影响 dev 分支`,
      );
    }
  });

  it("裁剪规则包含被点名的那类文件（.zip / test 目录）", () => {
    const { PRUNED_DIRS, PRUNED_EXTENSIONS } = pruneModule;
    assert.ok(PRUNED_DIRS.has("test"), "要裁掉 test/ 目录");
    assert.ok(PRUNED_EXTENSIONS.has(".zip"), "要裁掉 .zip 夹具");
  });

  it("签名钩子已接线，且没证书时放行而不是把构建搞挂", () => {
    const sign = conf.bundle?.windows?.signCommand;
    assert.ok(sign, "bundle.windows.signCommand 没配");
    // 字段名是 `cmd` 不是 `command` —— 见 tauri-config-schema.test.mjs
    // 里对这个 2026-10-13 P0 的完整复盘。本断言只做形状检查，
    // 真正的 schema 校验在 tauri-config-schema.test.mjs。
    assert.equal(sign.cmd, "node");
    assert.ok(sign.args.some((a) => a.includes("sign-windows-artifact.mjs")));
    // %1 是 Tauri 约定的二进制路径占位符，缺了签名根本不会发生。
    assert.ok(sign.args.includes("%1"));

    // ⚠ 这个相对路径是相对 **src-tauri**（Tauri 项目目录）解析的，不是相对
    // apps/desktop。Tauri 打包阶段的 cwd 是 src-tauri，而它的
    // sign_command_custom() 只在 `path.exists()` 为真时才把相对路径转绝对；
    // 否则原样透传给 node，由 node 自己去解析 —— 于是失败表现成一句
    // 毫无线索的 `failed to run node`。2026-10-14 实测踩过。
    // 权威守卫（含为什么）在 tauri-config-schema.test.mjs 的
    // 「signCommand 的脚本路径按 tauri 项目目录（src-tauri）解析」那一组。
    const script = path.resolve(SRC_TAURI, sign.args[0]);
    assert.ok(fs.existsSync(script), `签名脚本不存在：${script}`);
  });

  it("签名脚本支持 pfx / 证书库指纹 / CSP 三种交付形态", () => {
    // 这不是可有可无的宽泛性：CA/B 自 2023-06 起要求新 OV 私钥留在 HSM 或
    // 硬件令牌里，新证书根本不会以 .pfx 形式交付。只认 pfx 的脚本在真实
    // 证书到手当天就是废的 —— 云签名与 UKey 最终都表现为"证书在 Windows
    // 证书库"，走 /sha1 指纹。
    const script = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "sign-windows-artifact.mjs"),
      "utf8",
    );
    for (const env of [
      "TAURI_WINDOWS_CERT_PFX",
      "TAURI_WINDOWS_CERT_SHA1",
      "TAURI_WINDOWS_CERT_CSP",
      "TAURI_WINDOWS_CERT_KEY_CONTAINER",
      "TAURI_WINDOWS_CERT_PASSWORD",
      "TAURI_WINDOWS_TIMESTAMP_URL",
    ]) {
      assert.ok(script.includes(env), `签名脚本不支持 ${env}`);
    }
    assert.match(script, /\/sha1/, "证书库模式必须用 /sha1 指纹选择证书");
    assert.match(script, /\/tr/, "必须支持 RFC-3161 时间戳");
  });

  it("签名后立即自检，验证不过就让构建失败", () => {
    // 一份"签了名但链不到受信根"的产物比不签更糟：它只会训练用户无视警告。
    const script = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "sign-windows-artifact.mjs"),
      "utf8",
    );
    assert.match(script, /'verify',\s*'\/pa'/);
    assert.match(script, /does not verify against a trusted root/);
  });

  it("私钥材料被 .gitignore 挡住", () => {
    const ignore = fs.readFileSync(path.resolve(desktopRoot, "..", "..", ".gitignore"), "utf8");
    for (const pattern of ["*.pfx", "*.p12", "*.key"]) {
      assert.ok(
        ignore.includes(pattern),
        `.gitignore 缺 ${pattern} —— 签名私钥一旦入库就必须吊销重发`,
      );
    }
  });

  it("采购与入库 SOP 有文档可循", () => {
    const guide = path.resolve(desktopRoot, "..", "..", "docs", "guides", "windows-code-signing.md");
    assert.ok(fs.existsSync(guide), `缺少 docs/guides/windows-code-signing.md`);
    const text = fs.readFileSync(guide, "utf8");
    // 文档里出现的环境变量必须与脚本实际读取的一致，否则照着文档配会静默不生效。
    for (const env of ["TAURI_WINDOWS_CERT_SHA1", "TAURI_WINDOWS_CERT_PFX", "TAURI_WINDOWS_CERT_PASSWORD"]) {
      assert.ok(text.includes(env), `SOP 未说明 ${env}`);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// 2026-10-24：安装器 UI 的三处真问题（版本写死 / 没有安全提示页 / 钩子宏名
// 对不上导致整个钩子文件是死代码）。
// ─────────────────────────────────────────────────────────────────────────

describe("问题 4：钩子宏名对不上，整个 installer.nsh 在已发布安装器里是死代码", () => {
  it("用的是 Tauri 2.11 真正会调用的四个宏名", () => {
    // tauri 2.11 生成的 installer.nsi 每个调用点都是 `!ifmacrodef
    // NSIS_HOOK_*` + `!insertmacro NSIS_HOOK_*`。旧文件用的是 Tauri v1 的
    // customPreInstall / customInstall / customUnInstall —— 模板从不调用它们，
    // 于是"关键文件被占用"的预检、ARM64 二进制替换、中文报错对话框全都没跑。
    for (const macro of [
      "NSIS_HOOK_PREINSTALL",
      "NSIS_HOOK_POSTINSTALL",
      "NSIS_HOOK_PREUNINSTALL",
      "NSIS_HOOK_POSTUNINSTALL",
    ]) {
      assert.match(code, new RegExp(`!macro ${macro}\\b`), `installer.nsh 缺少 !macro ${macro}`);
    }
  });

  it("不再出现 Tauri v1 的 custom* 宏名", () => {
    for (const legacy of ["customPreInstall", "customInstall", "customUnInstall"]) {
      assert.doesNotMatch(code, new RegExp(`!macro ${legacy}\\b`), `installer.nsh 又定义了 ${legacy}`);
    }
  });

  it("编译 harness 复刻模板的调用方式（否则它会继续掩盖这个 bug）", () => {
    const harness = fs.readFileSync(path.join(SRC_TAURI, "scripts", "nsis-hooks-harness.nsi"), "utf8");
    // 剥掉注释再断言 —— 否则"历史上曾经直接调用 v1 宏名"这句说明本身
    // 就会被判成"又调了"。
    const harnessCode = stripNshComments(harness);
    assert.match(
      harnessCode,
      /!ifmacrodef NSIS_HOOK_PREINSTALL[\s\S]*?!insertmacro NSIS_HOOK_PREINSTALL/,
      "harness 必须像模板一样用 !ifmacrodef + !insertmacro 调用钩子",
    );
    assert.doesNotMatch(harnessCode, /!insertmacro customPreInstall/);
  });

  it("harness 的页面顺序与模板一致（钩子文件先 include，页面后声明）", () => {
    // 真实模板：第 28 行 include 钩子文件，页面声明在第 162 行 —— 所以钩子
    // 文件里声明的 PageEx 会成为向导的**第一**页。harness 必须保持同样顺序，
    // 否则它验证的是另一种安装器。
    const harness = fs.readFileSync(path.join(SRC_TAURI, "scripts", "nsis-hooks-harness.nsi"), "utf8");
    const includeAt = harness.indexOf('!include "installer.nsh"');
    const welcomeAt = harness.indexOf("!insertmacro MUI_PAGE_WELCOME");
    assert.ok(includeAt > 0, "harness 没有 include installer.nsh");
    assert.ok(welcomeAt > includeAt, "harness 的页面顺序与 tauri 模板不一致");
  });
});

describe("问题 5：欢迎页的版本号与网址是写死的（1.0.32 一直显示）", () => {
  it("完成页的文案用 ${VERSION}", () => {
    assert.match(nsh, /!define MUI_FINISHPAGE_TEXT[^\n]*\$\{VERSION\}/);
  });

  it("官网只出现在欢迎页左侧位图下面，别处不再重复", () => {
    // 2026-10-24 用户要求：版本/网址已经在欢迎页图片下面了，
    // 其他页面（安装前必读页、完成页）不要再出现官网地址。
    assert.doesNotMatch(nsh, /!define MUI_WELCOMEPAGE_TEXT[^\n]*\$\{HOMEPAGE\}/);
    assert.doesNotMatch(nsh, /!define MUI_FINISHPAGE_TEXT[^\n]*\$\{HOMEPAGE\}/);
    assert.doesNotMatch(code, /ClawDaoHomepage/, "安装前必读页里不该再出现官网");
  });

  it("欢迎页的版本/官网画在左侧位图下面（运行时叠上去，不是烤进位图）", () => {
    // 位图控件由 MUI 创建，我们的标签必须后创建 + 提到顶层，否则会被盖住。
    assert.match(code, /CreateControl "STATIC" "[^"]*\$\{SS_CENTER\}" "0" 0u 146u 109u 11u "\$6"/);
    assert.match(code, /CreateControl "STATIC" "[^"]*\$\{SS_CENTER\}" "0" 0u 158u 109u 11u "\$\{HOMEPAGE\}"/);
    assert.match(code, /StrCpy \$6 "版本 \$ClawDaoVersion"/);
    // 右侧文案里不再重复一遍版本/官网（它们只出现在图片下面）。
    assert.doesNotMatch(nsh, /!define MUI_WELCOMEPAGE_TEXT[^\n]*\$\{VERSION\}/);
  });

  it("提到顶层用的是 System 插件的 r0 形式（v+Pop 会静默失败）", () => {
    // 2026-10-24 实测：写成 `...SetWindowPos(...)` 不带返回值目的地时，
    // 调用不生效 ⇒ 标签一直压在 MUI 的位图控件下面 ⇒ 用户完全看不到版本号。
    assert.match(code, /SetWindowPos\(i \$7, i 0,[^)]*\)r0'/);
    assert.doesNotMatch(code, /SetWindowPos\([^)]*\)v'/);
  });

  it("文案里没有写死任何版本号", () => {
    // 注释里可以解释历史（例如"1.0.32 烤在位图里"），真正会被显示的是
    // 去掉注释后的代码。
    assert.doesNotMatch(code, /1\.0\.\d\d/, "installer.nsh 的可执行部分出现了写死的版本号");
  });

  it("tauri.conf.json 配了 bundle.homepage（${HOMEPAGE} 的兜底来源）", () => {
    // 不写死具体域名（2026-10-24 用户自己把它改成了 https://limschain.com）：
    // 只要求"配了、且是个 http(s) URL"。
    assert.match(conf.bundle?.homepage ?? "", /^https?:\/\/\S+$/);
  });

  it("安装器里不写死任何域名（官网只有一个来源）", () => {
    // 2026-10-24 用户要求：官网未来会变，安装器里不能有第二份写死的值。
    // ⚠️ 域名换过（ddn.net → limschain.com，2026-11-03）⇒ 两个都要盯：
    //   旧域名残留**和**新域名被写死，都是同一种违规。
    assert.doesNotMatch(code, /ddn\.net|limschain\.com/, "installer.nsh 的可执行部分出现了写死的域名");
    // 注释里可以引用历史（"1.0.32 烤在位图里"），真正会被显示的是去掉注释后的代码。
    // 侧栏那一行直接用模板的 ${HOMEPAGE}（= tauri.conf.json 的 bundle.homepage）。
    assert.match(
      code,
      /CreateControl "STATIC" "[^"]*\$\{SS_CENTER\}" "0" 0u 158u 109u 11u "\$\{HOMEPAGE\}"/,
    );
  });

  it("官网的来源是 CLAWDAO_HOMEPAGE（env）> 全局配置 > 代码默认值", () => {
    // scripts/lib/homepage.mjs：CLAWDAO_HOMEPAGE（**产品官网**，与前端的
    // VITE_DDN_HUB_ADMIN_BASE_URL（管理台地址）是两回事）> tauri.conf.json 的
    // bundle.homepage > DEFAULT_HOMEPAGE。env 命中时注入 --config 片段（tauri
    // build --config 支持多次且按顺序合并 ⇒ 只覆盖 bundle.homepage）。
    //
    // ⚠ 片段必须**以文件**的形式注入：内联 JSON 在 Windows 上会被 cmd.exe
    //   吃掉双引号（2026-10-24 实测的打包事故）。详见
    //   scripts/__tests__/homepage-config-fragment.test.mjs。
    const helper = path.join(desktopRoot, "scripts", "lib", "homepage.mjs");
    assert.ok(fs.existsSync(helper), "缺少 scripts/lib/homepage.mjs");
    const src = fs.readFileSync(helper, "utf8");
    assert.match(src, /HOMEPAGE_ENV_VAR = 'CLAWDAO_HOMEPAGE'/);
    assert.match(src, /bundle\?\.homepage/);
    assert.match(src, /bundle: \{ homepage: value \}/);
    // 代码兜底值与全局配置必须是同一个域名（不许漂移）
    const d = src.match(/DEFAULT_HOMEPAGE\s*=\s*['"]([^'"]+)['"]/);
    assert.ok(d, "homepage.mjs 找不到 DEFAULT_HOMEPAGE");
    assert.equal(
      d[1],
      conf.bundle.homepage,
      "代码兜底值与 tauri.conf.json 的 bundle.homepage 不一致",
    );
    // 构建脚本真的把它接上了（且是**文件**形式，不是内联 JSON）
    const buildWin = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "build-win.mjs"),
      "utf8",
    );
    assert.match(buildWin, /homepageConfigFile\(\{\s*cwd:\s*workspaceRoot\s*\}\)/);
    assert.match(buildWin, /tauriArgs\.push\("--config", homepageConfigPath\)/);
    // 预览脚本也必须加载 .env —— 否则 .env 里的值"根本不起作用"（2026-10-24 实测）
    const preview = fs.readFileSync(
      path.join(SRC_TAURI, "scripts", "preview-nsis-pages.mjs"),
      "utf8",
    );
    assert.match(preview, /load-build-env\.mjs/);
  });

  it("官网与管理台地址是两个变量（不能合并）", () => {
    // VITE_DDN_HUB_ADMIN_BASE_URL = 管理台/应用市场（前端用）
    // CLAWDAO_HOMEPAGE              = 产品官网（安装器 + 官网链接用）
    // 合并会让安装器指向管理台 ⇒ 明确禁止。
    // （注释里可以解释这件事，所以只看**去掉块注释**后的代码。）
    const helper = fs.readFileSync(
      path.join(desktopRoot, "scripts", "lib", "homepage.mjs"),
      "utf8",
    );
    const codeOnly = helper.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(codeOnly, /VITE_DDN_HUB_ADMIN_BASE_URL/);
  });

  it("版本号在运行时从安装器自身的版本资源读（永远等于本次安装的版本）", () => {
    // tauri 模板把 tauri.conf.json 的 version 写进安装器的 FileVersion，
    // 所以运行时读它就是"本次安装的版本"，不可能停在旧版本。
    assert.match(code, /\$\{GetFileVersion\} "\$EXEPATH" \$ClawDaoVersion/);
    assert.match(code, /Var ClawDaoVersion/);
  });

  it("品牌位图不再烤版本号和官网（烤进去就等于写死）", () => {
    const gen = fs.readFileSync(
      path.join(SRC_TAURI, "scripts", "generate-installer-branding.ps1"),
      "utf8",
    );
    assert.doesNotMatch(gen, /DrawString\('版本 /, "侧栏位图里又画上了写死的版本号");
    assert.doesNotMatch(gen, /DrawString\('www\./, "侧栏位图里又画上了写死的官网");
  });
});

describe("问题 6：没有一页告诉用户杀毒软件会拦截什么、该怎么放行", () => {
  it("声明了『安装前必读』页，并画出常见的拦截画面", () => {
    assert.match(code, /!macro ClawDaoAvNoticePage[\s\S]*?PageCallbacks ClawDaoAvPageCreate ClawDaoAvPageLeave/);
    assert.match(nsh, /安装前请读/);
    assert.match(nsh, /Microsoft Defender/);
    assert.match(nsh, /SmartScreen/);
    assert.match(nsh, /火绒/);
    assert.match(nsh, /仍要运行/);
  });

  it("静默（/S）与被动（/P）安装会跳过这一页", () => {
    assert.match(code, /IfSilent ClawDaoAvPageSkip/);
    assert.match(code, /GetOptions\} \$CMDLINE "\/P"/);
  });

  it("导语是只读可滚动的多行框（文案再长也不会把下面的内容顶出页面）", () => {
    // 2026-10-24 用户实测：文案写死在一个 STATIC 上，页面上直接溢出、
    // 底部的卡片和按钮被挤出可视区。
    assert.match(code, /CreateControl "EDIT"/, "导语应该用 EDIT 控件");
    for (const flag of ["ES_MULTILINE", "ES_READONLY", "WS_VSCROLL"]) {
      assert.match(code, new RegExp(`CreateControl "EDIT"[^\\n]*${flag}`), `导语缺少 ${flag}`);
    }
  });

  it("「继续安装」按钮的文案带 STR: 前缀（否则按钮是空白的）", () => {
    // NSIS 的 SendMessage 传字符串必须带 "STR:"，否则会把中文当成变量名，
    // 结果是按钮上一个字都没有（2026-10-24 实测）。
    assert.match(code, /SendMessage \$mui\.Button\.Next \$\{WM_SETTEXT\} 0 "STR:继续安装"/);
  });

  it("欢迎页的版本/官网是运行时叠在位图预留空位上的（不是烤进位图）", () => {
    assert.match(code, /0u 158u 109u 11u "\$\{HOMEPAGE\}"/);
    assert.match(nsh, /!define MUI_PAGE_CUSTOMFUNCTION_SHOW ClawDaoWelcomeShow/);
    // 位图控件先创建，叠上去的标签必须提到最上层，否则会被位图盖住。
    assert.match(code, /SetWindowPos\(i \$7, i 0,[^)]*\)r0'/);
  });
});

describe("问题 7：安全提示页的位置不对（用户要求它在第二页）", () => {
  it("tauri.conf.json 指向我们自己的 NSIS 模板", () => {
    // Tauri 的模板把 installerHooks include 在所有页面声明之前，所以钩子
    // 文件里的 PageEx 永远是第 1 页；要决定"第几页"只能自己拥有模板。
    assert.equal(nsis.template, "scripts/installer.nsi.template");
    assert.ok(
      fs.existsSync(path.join(SRC_TAURI, "scripts", "installer.nsi.template")),
      "缺少 scripts/installer.nsi.template",
    );
  });

  it("模板把『安装前必读』插在欢迎页之后", () => {
    const tpl = fs.readFileSync(path.join(SRC_TAURI, "scripts", "installer.nsi.template"), "utf8");
    const welcomeAt = tpl.indexOf("!insertmacro MUI_PAGE_WELCOME");
    const avAt = tpl.indexOf("!insertmacro ClawDaoAvNoticePage");
    assert.ok(welcomeAt > 0, "模板里找不到欢迎页");
    assert.ok(avAt > welcomeAt, "『安装前必读』页必须排在欢迎页之后");
    // 而且必须在目录页之前。
    assert.ok(avAt < tpl.indexOf("!insertmacro MUI_PAGE_DIRECTORY"), "顺序不对：它跑到了目录页后面");
  });

  it("模板在页面声明之前展开侧栏叠加层宏（${HOMEPAGE} 才拿得到值）", () => {
    // NSIS 的变量是编译期展开的：钩子文件在模板第 28 行被 include，
    // 而 HOMEPAGE 在第 38 行才定义 ⇒ 函数体必须由模板在**页面声明之前**生成。
    const tpl = fs.readFileSync(path.join(SRC_TAURI, "scripts", "installer.nsi.template"), "utf8");
    const overlayAt = tpl.indexOf("!insertmacro ClawDaoWelcomeOverlayImpl");
    const welcomeAt = tpl.indexOf("!insertmacro MUI_PAGE_WELCOME");
    const homepageAt = tpl.indexOf('!define HOMEPAGE');
    assert.ok(overlayAt > 0, "模板里找不到侧栏叠加层的宏展开");
    assert.ok(overlayAt < welcomeAt, "叠加层宏必须在欢迎页之前展开（否则函数体拿不到 ${HOMEPAGE}）");
    assert.ok(homepageAt > 0 && homepageAt < overlayAt, "HOMEPAGE 必须先于叠加层宏定义");
  });

  it("vendored 模板与上游一致（升级 tauri CLI 时会变红）", () => {
    // scripts/sync-nsis-template.mjs 从 @tauri-apps/cli 的二进制里抽出上游
    // 模板并逐字节比对；模板变了却没同步 = 安装器与预期不符。
    const script = path.join(SRC_TAURI, "scripts", "sync-nsis-template.mjs");
    assert.ok(fs.existsSync(script), "缺少 scripts/sync-nsis-template.mjs");
    const result = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
    assert.equal(
      result.status,
      0,
      `vendored NSIS 模板与上游不一致：\n${result.stdout || ""}${result.stderr || ""}`,
    );
  });

  it("编译 harness 的页面顺序与模板一致（欢迎 → 安全提示 → 目录）", () => {
    const harness = fs.readFileSync(path.join(SRC_TAURI, "scripts", "nsis-hooks-harness.nsi"), "utf8");
    const welcomeAt = harness.indexOf("!insertmacro MUI_PAGE_WELCOME");
    const avAt = harness.indexOf("!insertmacro ClawDaoAvNoticePage");
    const dirAt = harness.indexOf("!insertmacro MUI_PAGE_DIRECTORY");
    assert.ok(welcomeAt > 0 && avAt > welcomeAt && dirAt > avAt, "harness 的页面顺序与模板不一致");
  });
});

/**
 * 问题 4：升级时选「先卸载」报 "Error launching installer"（2026-12-29）
 *
 * 现场（本机实测）：
 *   - 旧装 1.0.40 的安装目录记在 `HKCU\Software\<publisher>\ClawDao` 的默认值里；
 *     本机历史上有三个 publisher（ddn / DDN Team / 利姆斯科技），当前 publisher
 *     是 "ClawDao Labs" ⇒ 当前安装器按自己的 publisher 去查，**查不到**。
 *   - 查不到 ⇒ 模板拼给卸载器的命令行是 `"…\uninstall.exe" _?=`，`_?=` 后面
 *     是**空串** ⇒ 卸载器拿不到要删的目录 ⇒ 退出码非 0 ⇒ 弹
 *     `$(unableToUninstall)`（Tauri 的中文翻译字面就是 "Error launching installer"）。
 *
 * 为什么不能靠「把 publisher 改回去」解决：publisher 是产品标识，改回去会
 * 让所有新装机的注册表键也跟着变；而**卸载路径要读的是安装目录**，那条信息
 * 本来就另有一份与 publisher 无关的副本 —— Uninstall 键的 InstallLocation。
 */
describe("问题 4：publisher 改名后，「先卸载」仍能拿到旧装的安装目录", () => {
  const template = fs.readFileSync(path.join(SRC_TAURI, "scripts", "installer.nsi.template"), "utf8");

  it("模板里有解析安装目录的函数", () => {
    assert.match(template, /Function ClawDaoResolveInstallDir/);
    assert.match(template, /FunctionEnd/);
  });

  it("兜底读的是 Uninstall 键的 InstallLocation（与 publisher 无关）", () => {
    // ⭐ 这条是整个修复的核心：兜底源必须**不含 publisher**。
    // ${UNINSTKEY} = Software\Microsoft\Windows\CurrentVersion\Uninstall\<产品名>
    const fn = template.slice(
      template.indexOf("Function ClawDaoResolveInstallDir"),
      template.indexOf("; <<< CLAWDAO-INSTALLDIR-RESOLVE <<<"),
    );
    assert.match(fn, /ReadRegStr \$4 SHCTX "\$\{UNINSTKEY\}" "InstallLocation"/);
    assert.doesNotMatch(
      fn,
      /ReadRegStr \$4 SHCTX "\$\{MANUPRODUCTKEY\}" "InstallLocation"/,
      "兜底不能从 publisher 拼出来的键里读 —— 那正是失效的那把钥匙",
    );
  });

  it("只有 MANUPRODUCTKEY 为空时才走兜底（正常升级不受影响）", () => {
    const fn = template.slice(
      template.indexOf("Function ClawDaoResolveInstallDir"),
      template.indexOf("; <<< CLAWDAO-INSTALLDIR-RESOLVE <<<"),
    );
    assert.match(fn, /ReadRegStr \$4 SHCTX "\$\{MANUPRODUCTKEY\}" ""/);
    assert.match(fn, /\$\{If\} \$4 != ""\s*\r?\n\s*Return/);
  });

  it("剥掉 NSIS 写入时的字面引号（模板写的是 \"$\"$INSTDIR$\"\"）", () => {
    const fn = template.slice(
      template.indexOf("Function ClawDaoResolveInstallDir"),
      template.indexOf("; <<< CLAWDAO-INSTALLDIR-RESOLVE <<<"),
    );
    // ⭐ 用 StrFunc 的 ${StrRep}（把引号替换成空串），**不是** StrCpy。
    //   NSIS 的 StrCpy 第三参是**长度**（负数＝从尾部数）、第四参才是偏移，
    //   压根没有"取子串"语义 —— 之前用 StrCpy 削引号削错了位置（实测残留引号）。
    assert.match(fn, /\$\{StrRep\} \$4 \$4 "\$\\"" ""/);
    // ${StrRep} 必须在**全局作用域**声明一次（StrFunc 的"人工函数"机制要求宏在
    // Function 内首次使用；放在 Function 里编译直接报 "You forgot ${Using:StrFunc}"）。
    // 模板里 ${StrCase} / ${StrLoc} 就是这么用的（见第 24~26 行）。
    const declareMatch = /^\$\{StrRep\}\r?$/m.exec(template);
    assert.ok(declareMatch, "模板里找不到 ${StrRep} 的全局声明");
    const declareAt = declareMatch.index;
    const fnAt = template.indexOf("Function ClawDaoResolveInstallDir");
    assert.ok(declareAt < fnAt, "${StrRep} 必须在函数定义之前声明，否则编译不过");
  });

  it("解析结果写回 MANUPRODUCTKEY（自愈），上游那行 ReadRegStr 就能读到", () => {
    // 不自愈的话，模板里紧跟其后的 ReadRegStr 会把 $4 覆盖回空串。
    const fn = template.slice(
      template.indexOf("Function ClawDaoResolveInstallDir"),
      template.indexOf("; <<< CLAWDAO-INSTALLDIR-RESOLVE <<<"),
    );
    assert.match(fn, /WriteRegStr SHCTX "\$\{MANUPRODUCTKEY\}" "" \$4/);
  });

  it("两个调用点都在：卸载分支 + 沿用旧安装目录", () => {
    // 少一个就有一半场景照旧坏：
    //   - 卸载分支没调用 ⇒ 「先卸载」拿到空目录（用户撞到的那个）；
    //   - 沿用旧目录没调用 ⇒ 装到自定义目录的用户，新版会装到 %LOCALAPPDATA%。
    const uninstallAt = template.indexOf("; >>> CLAWDAO-INSTALLDIR-RESOLVE-CALL-UNINSTALL >>>");
    const restoreAt = template.indexOf("; >>> CLAWDAO-INSTALLDIR-RESOLVE-CALL-RESTORE >>>");
    assert.ok(uninstallAt > 0, "模板里找不到卸载分支的调用点");
    assert.ok(restoreAt > 0, "模板里找不到 RestorePreviousInstallLocation 的调用点");

    // 卸载分支的调用点必须紧跟在上游那行 ReadRegStr 之后（否则 $4 会被覆盖）。
    const readAt = template.indexOf('      ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""');
    assert.ok(readAt > 0 && readAt < uninstallAt, "卸载分支的调用点位置不对");
    assert.match(
      template.slice(uninstallAt, template.indexOf("; <<< CLAWDAO-INSTALLDIR-RESOLVE-CALL-UNINSTALL <<<")),
      /Call ClawDaoResolveInstallDir/,
    );

    // RestorePreviousInstallLocation 的调用点必须在上游 ReadRegStr **之前** ——
    // 它靠自愈写回让上游那行读到值。
    // ⚠ 找这行 ReadRegStr 必须**从 restoreFnAt 之后开始找**：6 空格缩进的那行
    // （卸载分支里的）包含 2 空格缩进版本，indexOf 从头找会命中它。
    const restoreFnAt = template.indexOf("Function RestorePreviousInstallLocation");
    const restoreReadAt = template.indexOf(
      '  ReadRegStr $4 SHCTX "${MANUPRODUCTKEY}" ""',
      restoreFnAt,
    );
    assert.ok(restoreFnAt > 0 && restoreAt > restoreFnAt && restoreAt < restoreReadAt);
  });
});
