#!/usr/bin/env node
/**
 * 「公证产物必须从已公证的 .app 派生」的守卫。
 *
 * ── 这条约束是怎么来的 ──────────────────────────────────────────────────
 *
 * 2026-10-27 的 arm64 构建在公证环节被 Apple 拒了：
 *
 *   submission f5f4bef7-2dc4-4d7c-b466-2c0bf825eeee → status: Invalid
 *     ClawDao.app/Contents/MacOS/clawdao
 *       "The signature of the binary is invalid."
 *       "The signature does not include a secure timestamp."
 *       "The executable does not have the hardened runtime enabled."
 *     ClawDao.app/Contents/Resources/embedded/agent-server/bin/bun
 *       "The binary is not signed with a valid Developer ID certificate."
 *
 * 而磁盘上的 .app 当时长这样：
 *
 *   codesign -dv ClawDao.app/Contents/MacOS/clawdao
 *     → Signature=adhoc  flags=0x20002(adhoc,linker-signed)  TeamIdentifier=not set
 *   ls ClawDao.app/Contents/          → 没有 _CodeSignature 目录
 *
 * 即：**提交的 .app 根本没被签过**。而 `notarize-macos.sh` 在提交前明明
 * 签过（Step 3.5 签嵌套 Mach-O + Step 4 重签外层），还跑过
 * `codesign --verify --strict --deep`。签名去哪了？
 *
 * 真凶是 Step 4.5 里的 `tauri bundle --bundles app dmg --ci --no-sign`。
 * tauri-bundler 的**每一次**运行都会从「编译产物 + bundle.resources 源」
 * 重新生成 `bundle/macos/<App>.app`：
 *
 *   - 主程序拿回的是 **linker 自带的 ad-hoc 签名**（无 Developer ID、
 *     无 hardened runtime、无 secure timestamp）；
 *   - 嵌套 Mach-O（bun / python / *.node / esbuild）拿回的是**工作区
 *     源文件的逐字节副本** ⇒ 未签名。
 *
 * 实测证据：app 里的 `embedded/agent-server/bin/bun` 与工作区的
 * `packages/clawdao/bin/bun` sha256 完全相同（b809c66d…），即 tauri
 * bundler 原样拷贝了未签名的源文件。
 *
 * 旧注释里那句「listing `app` makes Tauri treat the on-disk
 * bundle/macos/ClawDao.app as the source」只对 dmg 步骤内部的查找成立；
 * `app` 这个 package type **同时**触发了 CLI 层的 app 打包，于是把
 * 我们刚签好的 .app 覆盖掉了。
 *
 * 同一个 `tauri bundle` 还顺手干了两件坏事：
 *   1. 重新生成了 `ClawDao.app.tar.gz`（bundle.createUpdaterArtifacts
 *      为 true）却**没有**重新签 `.sig` ⇒ updater 签名当场失效；
 *   2. 生成的 .dmg 里装的是那个未签名的 app ⇒ .dmg 同样会被 Apple 拒。
 *
 * ── 所以本测试钉死的是「派生关系」，不是某一行代码 ────────────────────
 *
 * 要守的不变量：
 *   G1  脚本里不得再出现任何 tauri-bundler 调用（代码行，注释不算）；
 *   G2  .app 必须先公证+staple，之后才允许派生 .dmg / tarball；
 *   G3  .dmg 必须「先重建、后签名、再提交」；
 *   G4  .dmg 重建必须把**给定的** app 塞进 donor 卷（ditto 保签名），
 *       并且不再 newfs 任何新设备（`hdiutil create` 已禁用，见 G7）；
 *   G5  updater tarball 必须从 app 重建并用 minisign 重签；
 *   G6  行为级（仅 macOS）：把脚本里**真正的那份** `rebuild_dmg_from_signed_app`
 *       抠出来跑一遍，断言重建出来的 .dmg 里装的是我们给的那个 app，
 *       且 donor .dmg 的 Finder 布局（.DS_Store）没丢；
 *   G7  失败必须可诊断：不许 `hdiutil create`（2026-12-14 事故：它要 newfs
 *       新设备，受限环境里必炸），也不许把 hdiutil 的输出丢进 /dev/null
 *       ——那次事故唯一的现象就是「只有一行 failed to rebuild」。
 *
 * G6 是关键的那条：前 6 条都是静态断言，只有 G6 真的执行了产物逻辑。
 * 它直接从脚本原文抽取函数体（不是抄一份），所以函数改了测试就跟着变。
 *
 *   node --test apps/desktop/scripts/__tests__/notarize-macos.derived-artifacts.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const scriptPath = path.join(desktopRoot, "scripts", "ci", "notarize-macos.sh");
const scriptSrc = fs.readFileSync(scriptPath, "utf8");

/** 去掉整行注释（只处理行首 `#`），得到「真正会被执行的代码」。 */
function codeOnly(src) {
  return src
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

/** 从脚本原文抠出一个 shell 函数体（从 `name() {` 到行首的 `}`）。 */
function extractShellFunction(src, name) {
  const start = src.indexOf(`${name}() {`);
  assert.notEqual(start, -1, `脚本里找不到函数 ${name}`);
  const end = src.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `脚本里找不到函数 ${name} 的结尾`);
  return src.slice(start, end + 3);
}

const code = codeOnly(scriptSrc);

describe("notarize-macos.sh — 公证产物的派生关系", () => {
  it("G1: 不得再调用任何 tauri-bundler（tauri bundle / tauri-bundle）", () => {
    // 注释里可以（而且应该）解释「为什么不用」，所以只看代码行。
    assert.ok(
      !/\btauri[\s-]bundle\b/.test(code),
      "notarize-macos.sh 的代码里又出现了 tauri bundle —— 它会重新生成 .app，" +
        "把 Developer ID 签名和嵌套二进制签名一起丢掉（Apple 会以 " +
        "\"The signature of the binary is invalid\" 拒掉）。" +
        "派生 .dmg 必须走 rebuild_dmg_from_signed_app。",
    );
  });

  it("G2: .app 先公证+staple，之后才派生 .dmg / tarball", () => {
    const submitApp = code.indexOf('submit_and_staple "${APP}"');
    const deriveDmg = code.indexOf('rebuild_dmg_from_signed_app "${DMG}"');
    const deriveTarball = code.indexOf('rebuild_updater_tarball "${PRIMARY_APP}"');
    assert.notEqual(submitApp, -1, "找不到 .app 的提交点");
    assert.notEqual(deriveDmg, -1, "找不到 .dmg 的派生点");
    assert.notEqual(deriveTarball, -1, "找不到 updater tarball 的派生点");
    assert.ok(
      submitApp < deriveDmg,
      "必须在 .app 公证+staple之后才重建 .dmg —— 否则 .dmg 里装的是未公证的 app",
    );
    assert.ok(
      submitApp < deriveTarball,
      "必须在 .app 公证+staple之后才重建 updater tarball —— 否则自动更新装的是未公证的 app",
    );
  });

  it("G3: .dmg 的顺序是「重建 → 签名 → 提交」", () => {
    const deriveDmg = code.indexOf('rebuild_dmg_from_signed_app "${DMG}"');
    const signDmg = code.indexOf('log "Signing rebuilt .dmg with Developer ID + hardened runtime"');
    const submitDmg = code.indexOf('submit_and_staple "${DMG}"');
    assert.notEqual(deriveDmg, -1);
    assert.notEqual(signDmg, -1, "找不到 .dmg 的签名点");
    assert.notEqual(submitDmg, -1, "找不到 .dmg 的提交点");
    assert.ok(deriveDmg < signDmg, ".dmg 必须先重建再签名（先签名会被重建覆盖掉）");
    assert.ok(signDmg < submitDmg, ".dmg 必须签完名才提交");
  });

  it("G4: .dmg 重建把给定的 app 用 ditto 塞进 donor 卷，再重新压成 UDZO", () => {
    // ⭐ 用**剥掉整行注释后**的代码提取函数体 —— 断言跑在含注释的原文上会
    //    「注释里写着 ditto 就算通过」⇒ 真删了代码也照样绿。本仓踩过同款坑。
    const fn = extractShellFunction(code, "rebuild_dmg_from_signed_app");
    assert.match(fn, /ditto "\$\{APP_PATH\}"/, "必须用 ditto 拷贝 app（保签名 + stapled ticket）");
    assert.match(fn, /hdiutil convert -format UDRW/, "必须先把 donor 解成可写副本（不是 newfs 一个新设备）");
    assert.match(fn, /hdiutil attach[^\n]*-readwrite/, "必须**可写**挂载 donor 卷，才能把 app 换进去");
    assert.match(fn, /hdiutil convert -format UDZO/, "换完 app 必须重新压成 UDZO");
    assert.match(fn, /mv -f "\$\{TMP_DMG\}" "\$\{DMG\}"/, "产物必须原地替换 donor .dmg");
    assert.ok(
      !/\btauri[\s-]bundle\b/.test(fn),
      "重建函数里不得调用 tauri bundler —— 它会重新生成 .app",
    );
  });

  it("G7: 不许 hdiutil create（newfs 新设备在受限环境必炸），也不许吞掉诊断", () => {
    // ── 2026-12-14 事故（v1.0.39 x64 公证构建） ─────────────────────────
    //   [notarize-macos] ERROR: 3 failed to rebuild
    //     .../ClawDao_1.0.39_x64.dmg from the signed .app
    // 只有这一行 —— 旧实现的 `hdiutil create ... >/dev/null 2>&1` 把
    // hdiutil 的原文吞了，而原文才是唯一能说明真因的东西。
    // 本机复现：`hdiutil create -srcfolder` 内部要 newfs 一个新设备，
    // 受限环境里 `newfs_apfs/newfs_hfs: /dev/rdiskXsY: Operation not permitted`
    // ⇒ 只能用 convert/attach/detach 这条不格式化任何设备的链路。
    assert.ok(
      !/\bhdiutil\s+create\b/.test(code),
      "notarize-macos.sh 的代码里又出现 `hdiutil create` —— 它要先 newfs 一个新设备，" +
        "在沙箱化 / CI 构建里会以 \"Operation not permitted\" 失败。" +
        "重建 .dmg 必须走「convert UDRW → attach -readwrite 换 app → convert UDZO」。",
    );

    const fn = extractShellFunction(code, "rebuild_dmg_from_signed_app");
    // 每条 hdiutil convert / attach 都不许把输出丢进 /dev/null：失败时必须
    // 把捕获到的原文打到 stderr（否则又回到「只有一行 failed to rebuild」）。
    const critical = fn
      .split("\n")
      .filter((line) => /hdiutil (convert|attach)/.test(line));
    assert.ok(critical.length >= 3, `convert/attach 调用太少，抽取是否失效？${critical.length}`);
    for (const line of critical) {
      assert.ok(
        !/dev\/null/.test(line),
        `这条 hdiutil 调用把诊断吞了（2026-12-14 事故原样重现）: ${line.trim()}`,
      );
    }
    // ⚠️ 上面那条按行匹配挡不住「调用跨行、重定向写在续行上」的变异
    //    （ABAB 实测：把 `2>&1)` 改成 `>/dev/null 2>&1)` 落在
    //    `-mountpoint` 那一行，按行过滤直接漏过）。所以再加一条**整函数**级的
    //    硬规矩：函数里唯一允许静默的 hdiutil 是 detach（它的输出没有信息量，
    //    而且本来就在重试循环里）。
    const silenced = fn.split("\n").filter((line) => /dev\/null/.test(line));
    for (const line of silenced) {
      assert.match(
        line,
        /hdiutil detach/,
        `重建函数里只有 detach 允许静默，这条把诊断吞了: ${line.trim()}`,
      );
    }
    const echoed = (fn.match(/echo "\$\{OUT\}" >&2/g) || []).length;
    assert.ok(
      echoed >= 3,
      `每个 hdiutil 失败点都要把捕获到的原文打到 stderr（现在只有 ${echoed} 处）`,
    );
  });

  it("G5: updater tarball 从 app 重建并用 minisign 重签", () => {
    // ⭐ 用**剥掉整行注释后**的代码提取函数体 —— 下面的「不得再 base64」
    //    判据若跑在含注释的原文上，会命中注释里举的反例 ⇒ 恒红。
    //    （本仓教训：读源码的守卫必须先剥注释再匹配，已踩多次。）
    const fn = extractShellFunction(code, "rebuild_updater_tarball");
    assert.match(fn, /tar -czf/, "必须重新打 tarball（否则里面是公证前的 app）");
    // ⚠️ 不能只断言「函数里出现过 minisign / base64」——那是弱断言：
    //   ABAB 变异 M4 把「base64 编码 + 写回 .sig」那两行删掉，旧的 G5 照样
    //   全绿（函数里还有 `base64 --decode` 和 minisign 的调用行）。
    //   所以这里逐条钉住**动作**：签名调用 → 原样写回 .sig。
    assert.match(
      fn,
      /"\$\{MINISIGN_BIN\}" -S -s "\$\{KEY_FILE\}" -m "\$\{TARBALL\}" \\\n\s+-t "file:\$\{APP_NAME\}\.app\.tar\.gz" -x "\$\{SIG_RAW\}"/,
      "必须真的调用 minisign 签名并输出到 ${SIG_RAW}",
    );
    // ⭐⭐⭐ 2026-11-13 —— 这里曾断言「必须把 minisign 原始文件 base64 成
    //   单行、无换行的 .sig」，理由是「与 tauri bundler 的输出逐格式对齐」。
    //   **那个前提是错的**，已改判（实证三条，见下）：
    //     ① generate-manifest.mjs 的 signBundle() 用 `minisign -S -x` 写 .sig
    //        ⇒ minisign 写出的是**明文** 4~5 行文件；
    //     ② 同一脚本的 readSignature() 读 .sig 的**内容**再 base64 进清单
    //        ⇒ 它的输入必须是明文；
    //     ③ 线上清单的 `signature` 字段解码**一次**即明文 minisig（实测）。
    //   ⇒ .sig 写成 base64 单行 ⇒ 清单里成**双重 base64**
    //     ⇒ tauri-plugin-updater 验签必然失败 ⇒ 自动更新全挂。
    assert.match(
      fn,
      /cp -f "\$\{SIG_RAW\}" "\$\{SIG\}\.new"/,
      "必须把 minisign 原始文件**原样**写成 .sig（明文 minisig 文件，" +
        "与 tauri bundler 一致）⇒ 清单里的 signature 才是单次 base64",
    );
    assert.ok(
      !/base64[^\n]*SIG_RAW/.test(fn),
      "不得把 .sig 再 base64 编码一次 —— generate-manifest 的 readSignature() " +
        "读的是 .sig 的内容再 base64 ⇒ base64 单行会让清单变成双重 base64 " +
        "⇒ 客户端验签失败",
    );
    assert.match(
      fn,
      /mv -f "\$\{SIG\}\.new" "\$\{SIG\}"/,
      "必须把重签好的 .sig 写回原位（否则 .sig 与 tarball 对不上）",
    );
  });
});

describe("rebuild_dmg_from_signed_app — 行为级（仅 macOS）", () => {
  const darwinOnly = process.platform !== "darwin" && "只依赖 hdiutil / ditto";
  const fnBody = extractShellFunction(scriptSrc, "rebuild_dmg_from_signed_app");

  it("G6: 重建出来的 .dmg 里装的是「给定的」app，且 donor 的布局没丢", { skip: darwinOnly }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-dmg-guard-"));
    const donorDmg = path.join(tmp, "donor.dmg");
    const rebuiltDmg = path.join(tmp, "rebuilt.dmg");
    const signedApp = path.join(tmp, "signed", "ClawDao.app");
    const donorStage = path.join(tmp, "donor-stage");

    try {
      // ── 造一个 donor .dmg（带 .DS_Store 布局 + 一个「旧的」app） ──
      //
      // ⚠️ 不能用 `hdiutil create -srcfolder` 造这个 fixture —— 它要 newfs
      // 新设备，受限环境（沙箱化构建 / CI）里直接报 "Operation not permitted"
      // （2026-12-14 实测，也就是 G7 要防的那件事）。改用
      // `makehybrid -hfs`（纯用户态建 FS）+ `convert -format UDZO`，
      // 形状与 tauri 产出的 donor 一致（HFS+ / UDZO）。
      //
      // `.DS_Store` 仍然写成真正的 Buddy 分配器头（真实 donor 的就是
      // 4 字节偏移前缀 + "Bud1" 魔数）：它必须原样穿过重建，丢了就说明
      // Finder 窗口布局没了。
      fs.mkdirSync(path.join(donorStage, "ClawDao.app", "Contents", "MacOS"), { recursive: true });
      fs.writeFileSync(path.join(donorStage, "ClawDao.app", "Contents", "MacOS", "clawdao"), "OLD-APP");
      fs.writeFileSync(
        path.join(donorStage, ".DS_Store"),
        Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x01]), Buffer.from("Bud1"), Buffer.alloc(8188)]),
      );
      fs.symlinkSync("/Applications", path.join(donorStage, "Applications"));
      const donorRw = path.join(tmp, "donor-rw.dmg");
      const mk = spawnSync(
        "hdiutil",
        ["makehybrid", "-hfs", "-default-volume-name", "ClawDao", "-o", donorRw, donorStage],
        { encoding: "utf8" },
      );
      assert.equal(mk.status, 0, `造 donor 卷失败: ${mk.stderr}`);
      // ⚠️ makehybrid 把卷建到「刚好装下内容」⇒ 0 空闲块。HFS+ 连**删文件**
      //    都需要空闲块去更新目录（实测 rm 报 "No space left on device"），
      //    所以 fixture 必须像真 donor 那样留出余量（真 donor 实测 30 MB）。
      const grow = spawnSync("hdiutil", ["resize", "-size", "16m", donorRw], { encoding: "utf8" });
      assert.equal(grow.status, 0, `给 donor 卷留余量失败: ${grow.stderr}`);
      const zip = spawnSync(
        "hdiutil",
        ["convert", "-format", "UDZO", "-ov", "-o", donorDmg, donorRw],
        { encoding: "utf8" },
      );
      assert.equal(zip.status, 0, `压缩 donor .dmg 失败: ${zip.stderr}`);

      // ── 造一个「已签名」的 app（用标记文件代替签名内容） ──
      fs.mkdirSync(path.join(signedApp, "Contents", "MacOS"), { recursive: true });
      fs.writeFileSync(path.join(signedApp, "Contents", "MacOS", "clawdao"), "SIGNED-APP");

      // The function rebuilds the .dmg IN PLACE: the file it is given is
      // both the layout donor and the output (that's how the script uses
      // it — the .dmg `tauri build` produced is replaced by a .dmg holding
      // the notarized app). So copy the donor and rebuild the copy.
      fs.copyFileSync(donorDmg, rebuiltDmg);

      // ── 抠出函数体 + 最小 harness，跑一遍 ──
      const harness = path.join(tmp, "harness.sh");
      fs.writeFileSync(
        harness,
        [
          "set -euo pipefail",
          'log() { echo "[log] $*"; }',
          'fail() { echo "[fail] $*" >&2; exit 9; }',
          fnBody,
          'rebuild_dmg_from_signed_app "$1" "$2" "$3"',
        ].join("\n"),
      );
      const run = spawnSync("bash", [harness, rebuiltDmg, signedApp, "ClawDao"], { encoding: "utf8" });
      assert.equal(run.status, 0, `重建函数执行失败:\n${run.stdout}\n${run.stderr}`);

      // ── 挂载重建结果，检查里面的 app + 布局 ──
      // NOTE: `hdiutil attach` 没有 `-mountrandom`（它会报 "missing image
      // argument"），要用 `-mountpoint <dir>` 指定挂载点。
      const mountDir = path.join(tmp, "mount");
      fs.mkdirSync(mountDir, { recursive: true });
      const mount = spawnSync(
        "hdiutil",
        ["attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mountDir, rebuiltDmg],
        { encoding: "utf8" },
      );
      assert.equal(mount.status, 0, `挂载重建后的 .dmg 失败: ${mount.stderr}`);
      const mountPoint = mountDir;
      try {
        assert.ok(mountPoint, `找不到挂载点:\n${mount.stdout}`);
        const inner = fs.readFileSync(
          path.join(mountPoint, "ClawDao.app", "Contents", "MacOS", "clawdao"),
          "utf8",
        );
        assert.equal(
          inner,
          "SIGNED-APP",
          "重建出来的 .dmg 里装的还是 donor 的旧 app —— 签名没被带进去",
        );
        assert.ok(
          fs.existsSync(path.join(mountPoint, ".DS_Store")),
          "donor 的 .DS_Store 丢了 ⇒ Finder 窗口布局没了",
        );
        assert.ok(
          fs.lstatSync(path.join(mountPoint, "Applications")).isSymbolicLink(),
          "Applications 软链丢了",
        );
        // 可写挂载会在卷根落下 .fseventsd；tauri 自己的卷里没有，
        // 重建函数必须把它扫掉（否则每发一版都会多一个隐藏目录）。
        assert.ok(
          !fs.existsSync(path.join(mountPoint, ".fseventsd")),
          "重建函数没清掉可写挂载带出来的 .fseventsd",
        );
      } finally {
        spawnSync("hdiutil", ["detach", mountPoint], { encoding: "utf8" });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
