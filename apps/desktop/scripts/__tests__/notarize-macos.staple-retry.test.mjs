#!/usr/bin/env node
/**
 * 「装订失败必须分清两种原因」的守卫（plan 192 §7）。
 *
 * ── 这条约束是怎么来的 ──────────────────────────────────────────────────
 *
 * 2026-12-14 我的 x64 公证构建：dmg 提交成功后，**另一个并发构建的 clean**
 * 把 `target/x86_64-apple-darwin/release/bundle/` 整个删掉 ⇒ 轮到装订时
 * 文件已经不存在。旧实现有两个毛病：
 *
 *   1. `xcrun stapler staple ... 2>/dev/null` —— 把唯一能说明真因的输出丢了；
 *   2. 把「文件不存在」和「Apple ticket 还没同步」当成同一种失败，一路重试
 *      15 × 20s ⇒ 5 分钟后报 **「Apple has no ticket for this bundle」**，
 *      这个结论是**错的**（ticket 有，是文件没了）。
 *
 * ⇒ 现在：捕获输出；一旦 `[[ ! -e "${ARTIFACT}" ]]` 立刻 `fail 4`，并把
 * 「大概是并发构建删了 bundle」写进报错。
 *
 * ── 守什么 ──────────────────────────────────────────────────────────────
 *   S1  stapler 的输出必须被捕获（不许 `2>/dev/null`）
 *   S2  ENOENT 判据必须排在「重试计数」之前（否则第一轮就白睡）
 *   H1  行为级：stapler 删掉产物 ⇒ 立刻 exit 4，且**一次重试都不许有**
 *   H2  行为级：ticket 延迟（stapler 一直说没记录）⇒ 按
 *       STAPLE_MAX_ATTEMPTS / STAPLE_RETRY_SLEEP_SECONDS 重试，最后 spctl 兜底通过
 *
 * H1/H2 跑的是脚本里**真正的那份** `submit_and_staple`（从原文抽取，不是抄），
 * 外部命令用假 `xcrun` / `spctl` 顶掉 ⇒ 秒级、不联网、不碰真产物。
 *
 *   node --test apps/desktop/scripts/__tests__/notarize-macos.staple-retry.test.mjs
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

describe("notarize-macos.sh —— 装订失败必须分清原因", () => {
  it("S1: stapler 的输出必须捕获，不许 2>/dev/null", () => {
    const fn = extractShellFunction(code, "submit_and_staple");
    assert.match(
      fn,
      /STAPLE_OUT="\$\(xcrun stapler staple "\$\{ARTIFACT\}" 2>&1\)"/,
      "装订输出必须捕获到 STAPLE_OUT（2>&1）—— 丢掉它就没法区分「ticket 没同步」和「文件没了」",
    );
    assert.ok(
      !/stapler staple[^\n]*dev\/null/.test(fn),
      "不许再把 stapler 的输出丢进 /dev/null（2026-12-14 事故：真因就是这么被埋掉的）",
    );
  });

  it("S2: ENOENT 判据必须排在重试计数之前", () => {
    const fn = extractShellFunction(code, "submit_and_staple");
    const enoent = fn.indexOf('[[ ! -e "${ARTIFACT}" ]]');
    const bump = fn.indexOf("STAPLE_ATTEMPTS=$((STAPLE_ATTEMPTS + 1))");
    assert.notEqual(enoent, -1, "找不到「产物已消失」的判据");
    assert.notEqual(bump, -1, "找不到重试计数");
    assert.ok(
      enoent < bump,
      "ENOENT 判据必须在「+1 并 sleep」之前，否则文件没了也要先白睡一轮",
    );
  });
});

describe("submit_and_staple —— 行为级（假 xcrun / spctl）", () => {
  /**
   * 造一份 harness：把脚本里真正的 submit_and_staple 抠出来，配上
   * 假 `xcrun`（notarytool / stapler）与假 `spctl`。
   */
  function makeHarness(tmp, { stapleMode }) {
    const bin = path.join(tmp, "bin");
    fs.mkdirSync(bin, { recursive: true });

    const fakeXcrun = path.join(bin, "xcrun");
    fs.writeFileSync(
      fakeXcrun,
      [
        "#!/bin/bash",
        'if [[ "$1" == "notarytool" && "$2" == "submit" ]]; then',
        '  echo "Conducting pre-submission checks for $3 and initiating connection to the Apple notary service..."',
        '  echo "Submission ID received"',
        '  echo "  id: 0123abcd-0000-1111-2222-333344445555"',
        '  echo "Successfully uploaded file"',
        "  exit 0",
        "fi",
        'if [[ "$1" == "notarytool" && "$2" == "info" ]]; then',
        '  echo "  status: Accepted"',
        "  exit 0",
        "fi",
        'if [[ "$1" == "stapler" && "$2" == "staple" ]]; then',
        '  if [[ "${FAKE_STAPLE_MODE}" == "delete-artifact" ]]; then',
        '    rm -f "$3"',
        '    echo "File $3 does not exist. Error Domain=NSCocoaErrorDomain Code=260" >&2',
        "    exit 1",
        "  fi",
        '  echo "CloudKit query returned no record for the given artifact." >&2',
        "  exit 1",
        "fi",
        'if [[ "$1" == "stapler" && "$2" == "validate" ]]; then exit 0; fi',
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const fakeSpctl = path.join(bin, "spctl");
    fs.writeFileSync(
      fakeSpctl,
      ["#!/bin/bash", 'echo "$3: accepted"', 'echo "source=Notarized Developer ID"', "exit 0", ""].join("\n"),
      { mode: 0o755 },
    );

    const harness = path.join(tmp, "harness.sh");
    fs.writeFileSync(
      harness,
      [
        "set -euo pipefail",
        'log() { echo "[log] $*"; }',
        // 与真脚本同签名：fail <exit-code> <message>
        'fail() { echo "[fail] $1 $2" >&2; exit "$1"; }',
        'TEMP_DIR="${TMPDIR:-/tmp}"',
        'TEMP_KEYCHAIN="fake.keychain-db"',
        'NOTARY_PROFILE="notary-FAKETEAMID"',
        extractShellFunction(scriptSrc, "submit_and_staple"),
        'submit_and_staple "$1"',
        "",
      ].join("\n"),
    );

    return { harness, bin, stapleMode };
  }

  function runHarness(tmp, artifactName, env = {}) {
    const artifact = path.join(tmp, artifactName);
    fs.writeFileSync(artifact, "fake-dmg-bytes");
    const { harness, bin } = makeHarness(tmp, {
      stapleMode: env.FAKE_STAPLE_MODE || "ticket-pending",
    });
    const startedAt = Date.now();
    const res = spawnSync("bash", [harness, artifact], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        ...env,
      },
    });
    return { ...res, elapsedMs: Date.now() - startedAt, artifact };
  }

  it("H1: 提交后产物被删 ⇒ 立刻 fail 4，一次重试都不许有", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-staple-guard-"));
    try {
      const res = runHarness(tmp, "ClawDao_9.9.9_x64.dmg", {
        FAKE_STAPLE_MODE: "delete-artifact",
      });
      assert.equal(
        res.status,
        4,
        `产物消失必须以 exit 4 收场（实际 ${res.status}）:\n${res.stdout}\n${res.stderr}`,
      );
      assert.match(
        res.stderr,
        /提交成功后消失了/,
        "报错必须点明「产物在提交后消失」，不能再说成「Apple 没 ticket」",
      );
      assert.ok(
        !/stapler retry/.test(res.stdout),
        `产物已消失时不许再走重试链（白等 15×20s）:\n${res.stdout}`,
      );
      // 秒级：ENOENT 分支在 sleep 之前，正常情况下 < 5s。
      assert.ok(
        res.elapsedMs < 10_000,
        `ENOENT 必须立刻失败，实测耗时 ${res.elapsedMs}ms`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("H2: ticket 还没同步 ⇒ 按旋钮重试，最后 spctl 兜底通过", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-staple-guard-"));
    try {
      const res = runHarness(tmp, "ClawDao_9.9.9_x64.dmg", {
        FAKE_STAPLE_MODE: "ticket-pending",
        STAPLE_MAX_ATTEMPTS: "2",
        STAPLE_RETRY_SLEEP_SECONDS: "0",
      });
      assert.equal(
        res.status,
        0,
        `ticket 延迟 + spctl 通过时必须继续（实际 ${res.status}）:\n${res.stdout}\n${res.stderr}`,
      );
      assert.match(res.stdout, /stapler retry 1\/2/, "必须真的重试（旋钮被读到了吗？）");
      assert.match(res.stdout, /spctl ACCEPTED/, "重试耗尽后必须走 spctl 兜底");
      assert.ok(
        res.elapsedMs < 10_000,
        `旋钮生效时不该真的睡 20s，实测 ${res.elapsedMs}ms`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
