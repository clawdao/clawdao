#!/usr/bin/env node
/**
 * 钉死 2026-10-24 的 Windows 打包事故：
 *
 *   error: invalid value '{bundle:{homepage:https://limschain.com}}' for '--config <CONFIG>':
 *   failed to parse config `{bundle:{homepage:https://limschain.com}}` as JSON:
 *   key must be a string at line 1 column 2
 *   → [build-win] tauri build failed: tauri build exited with code 2
 *
 * ── 根因 ──────────────────────────────────────────────────────────────────
 *   官网覆盖片段是**内联 JSON**（`{"bundle":{"homepage":"…"}}`），直接塞进
 *   `tauri build --config` 的命令行。Windows 上参数要走：
 *
 *     build-win.mjs (node)
 *       → spawn('yarn', […], { shell: true })      ← win32 上 Node 起 cmd.exe
 *         → cmd.exe /d /s /c "yarn tauri build --config {…}"
 *           → yarn（node）用 CommandLineToArgvW 解析自己的 argv
 *             → **所有双引号都被吃掉**（CRT 规则：引号只做分组，不保留）
 *
 *   ⇒ tauri 收到的是 `{bundle:{homepage:https://limschain.com}}` ⇒ JSON 解析失败。
 *   ⭐ 不是 JSON 写错了，是**传输层**吃掉了引号 —— 所以 macOS/Linux 一路绿灯
 *     （那边不走 cmd.exe），只有 Windows 构建炸。
 *
 * ── 修法 ──────────────────────────────────────────────────────────────────
 *   片段**以文件**形式传给 `--config`（tauri CLI 本来就支持 `--config <路径>`：
 *   读文件 → 解析 → 合并，与内联 JSON 等价）。路径里没有 `"` 也没有空格 ⇒
 *   cmd.exe 不会碰它。同仓 build-win-universal.mjs 的 `arch-resources.json`
 *   就是这么传的（Windows 上一直好用）。
 *
 * ── 本守卫锁住什么 ─────────────────────────────────────────────────────────
 *   ① **对照组（仅 Windows）**：真跑 cmd.exe，证明内联 JSON 的引号确实会被吃
 *      掉（= bug 的机制本身）；非 Windows 没有 cmd，这条自动跳过。
 *   ② **修复载体（跨平台）**：片段以**相对路径**落盘，内容是合法 JSON，
 *      路径里没有引号/空格（相对路径 ⇒ 仓库放在带空格的路径下也不会被切碎）。
 *   ③ **接线（跨平台）**：两个构建脚本都走 `homepageConfigFile()`，
 *      命令行里**不再出现内联 JSON**（否则 Linux CI 上也是红的）。
 *   ④ **真 CLI（仅装了 tauri CLI 的机器）**：`--config <文件>` 真的被读到并合并。
 *
 *   node --test apps/desktop/scripts/__tests__/homepage-config-fragment.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  HOMEPAGE_CONFIG_REL_PATH,
  homepageConfigFile,
  homepageConfigFragment,
  resolveHomepage,
} from "../lib/homepage.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const isWindows = process.platform === "win32";

/**
 * 复刻 Node 在 Windows 上 `spawn(cmd, args, { shell: true })` 的**真实**链路：
 * Node 把 command+args 用空格拼起来、**不做任何转义**，再交给
 * `cmd.exe /d /s /c "<拼出来的那一串>"`。
 *
 * ⚠ 必须用 `windowsVerbatimArguments: true` —— 否则 libuv 会自己给参数加
 *   反斜杠转义（`\"`），那反而把引号**保住**了，量具就抓不住 bug 了
 *   （这正是第一版探针踩的坑）。
 *
 * @param {string} argText 一个参数的原样文本
 * @returns {string} 被 cmd + CRT argv 解析**之后**，程序真正收到的那个参数
 */
function argThroughCmdChain(argText) {
  const probe = path.join(os.tmpdir(), "clawdao-argv-probe.cjs");
  fs.writeFileSync(
    probe,
    "console.log(JSON.stringify(process.argv.slice(2)));\n",
    "utf8",
  );
  try {
    const r = spawnSync(
      "cmd.exe",
      ["/d", "/s", "/c", `"node ${probe} ${argText}"`],
      { windowsVerbatimArguments: true, encoding: "utf8" },
    );
    const out = (r.stdout || "").trim();
    assert.ok(out, `探针没有输出（stderr: ${r.stderr}）`);
    const argv = JSON.parse(out);
    assert.equal(argv.length, 1, "探针应当只收到一个参数");
    return argv[0];
  } finally {
    fs.rmSync(probe, { force: true });
  }
}

describe("官网片段：必须以文件形式传给 tauri build --config", () => {
  it("【对照组·仅 Windows】内联 JSON 经过 cmd.exe 后引号被吃掉（= 本次事故的机制）", { skip: !isWindows }, () => {
    const inline = homepageConfigFragmentForTest();
    const survived = argThroughCmdChain(inline);

    // cmd + CRT 解析后双引号消失 ⇒ 这就是 tauri 收到的东西
    assert.ok(!survived.includes('"'), `引号竟然还在？那这个量具抓不住 bug：${survived}`);
    assert.throws(
      () => JSON.parse(survived),
      (err) => {
        // tauri CLI（Rust/serde）的原话是「key must be a string at line 1 column 2」；
        // Node 的 JSON.parse 说的是同一件事的另一种措辞。两边都认。
        assert.ok(
          /key must be a string|Expected property name/.test(err.message),
          `被 cmd 吃干净的参数必须解析失败（用户看到的原话：key must be a string）：${err.message}`,
        );
        assert.match(err.message, /column 2|position 1/, "报错位置应在第一个键上");
        return true;
      },
    );
  });

  it("【修复载体】片段以相对路径落盘，内容是合法 JSON", () => {
    // ⚠⭐ 本条测试**必须自备环境变量**：这条断言验的是「有覆盖时产出文件」，
    //   而 `homepageConfigFragment()` 在 `CLAWDAO_HOMEPAGE` **没设**时返回 null
    //   （配置里已经是最终值 ⇒ 不必重复注入）。
    //   ⇒ 此前本条直接依赖**环境里恰好有** `CLAWDAO_HOMEPAGE`（CI 上有、
    //     本地没有）⇒ 在任何没配该变量的机器上 `yarn test` **恒红**，
    //     而红的理由跟它要守的东西毫无关系。
    //   ⇒ 现在显式设好再测（与下面「【接线】没有覆盖时返回 null」那条
    //     同样的 save/delete/restore 手法），让本条**只**测它声称的那件事。
    const saved = process.env.CLAWDAO_HOMEPAGE;
    process.env.CLAWDAO_HOMEPAGE = "https://limschain.com";
    try {
      const rel = homepageConfigFile({ cwd: desktopRoot });
      assert.ok(rel, "有 CLAWDAO_HOMEPAGE 时必须产出片段路径");
      assert.equal(rel, HOMEPAGE_CONFIG_REL_PATH);
      assert.equal(path.isAbsolute(rel), false, "必须用相对路径（绝对路径可能带空格 ⇒ cmd 会切碎）");

      // cmd.exe 不碰它：没有引号、没有空格
      assert.ok(!/["\s]/.test(rel), `片段路径不能含引号或空白：${rel}`);

      const abs = path.join(desktopRoot, ...rel.split("/"));
      assert.ok(fs.existsSync(abs), `片段文件必须真的落盘：${abs}`);
      const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
      assert.deepEqual(parsed, { bundle: { homepage: resolveHomepage().value } });
    } finally {
      if (saved === undefined) delete process.env.CLAWDAO_HOMEPAGE;
      else process.env.CLAWDAO_HOMEPAGE = saved;
    }
  });

  it("【修复载体】相对路径经过 cmd.exe 后原样送达（对照组）", { skip: !isWindows }, () => {
    const rel = homepageConfigFile({ cwd: desktopRoot });
    assert.equal(argThroughCmdChain(rel), rel, "相对路径必须逐字节穿过 cmd.exe");
  });

  it("【接线】两个构建脚本都不再把内联 JSON 塞进 --config", () => {
    for (const rel of [
      path.join("scripts", "ci", "build-win.mjs"),
      path.join("scripts", "ci", "build-desktop.mjs"),
    ]) {
      const src = fs.readFileSync(path.join(desktopRoot, rel), "utf8");
      assert.match(
        src,
        /homepageConfigFile\(\{\s*cwd:\s*workspaceRoot\s*\}\)/,
        `${rel} 必须用 homepageConfigFile()（相对路径）`,
      );
      assert.match(src, /push\("--config",\s*homepageConfigPath\)/, `${rel} 必须把路径传给 --config`);
      assert.doesNotMatch(
        src,
        /push\("--config",\s*homepageConfigFragment\(/,
        `${rel} 不得把内联 JSON 传给 --config（cmd.exe 会吃掉引号）`,
      );
    }
  });

  it("【接线】homepageConfigFile() 在没有覆盖时返回 null（不产出多余的 --config）", () => {
    const saved = process.env.CLAWDAO_HOMEPAGE;
    delete process.env.CLAWDAO_HOMEPAGE;
    try {
      assert.equal(homepageConfigFile({ cwd: desktopRoot }), null);
    } finally {
      if (saved !== undefined) process.env.CLAWDAO_HOMEPAGE = saved;
    }
  });

  it("【真 CLI】--config 指向文件时，tauri CLI 真的读到了并合并了它", () => {
    const tauriJs = findTauriCliJs();
    if (!tauriJs) return; // 没装 CLI（本仓外的环境）→ 不判失败

    // 用一个**非法字段**做探针：CLI 读到了文件并合并 ⇒ 必然在 schema 校验
    // 阶段报出这个字段名（读不到文件就不会报）。
    const probeRel = "src-tauri/.clawdao-homepage.probe.json";
    const probeAbs = path.join(desktopRoot, ...probeRel.split("/"));
    fs.writeFileSync(
      probeAbs,
      JSON.stringify({ bundle: { homepage: "https://probe.invalid", clawdaoProbeField: 1 } }),
      "utf8",
    );
    try {
      const r = spawnSync(process.execPath, [tauriJs, "build", "--config", probeRel], {
        cwd: desktopRoot,
        encoding: "utf8",
        timeout: 180_000,
      });
      const output = `${r.stdout || ""}\n${r.stderr || ""}`;
      assert.notEqual(r.status, 0, "探针配置是故意非法的，CLI 必须报错");
      assert.match(
        output,
        /clawdaoProbeField/,
        `CLI 没读到 --config 指向的文件（那说明文件形式不被支持）：\n${output.slice(0, 800)}`,
      );
    } finally {
      fs.rmSync(probeAbs, { force: true });
    }
  });
});

/** 一个确定带引号的片段（不依赖环境变量）。 */
function homepageConfigFragmentForTest() {
  return JSON.stringify({ bundle: { homepage: "https://limschain.com" } });
}

/** 找 tauri CLI 的入口脚本（node_modules 可能在仓库根，也可能在本包下）。 */
function findTauriCliJs() {
  for (const base of [desktopRoot, path.resolve(desktopRoot, "..", "..")]) {
    const candidate = path.join(base, "node_modules", "@tauri-apps", "cli", "tauri.js");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
