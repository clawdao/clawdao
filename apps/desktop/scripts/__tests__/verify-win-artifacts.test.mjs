#!/usr/bin/env node
/**
 * Windows 产物断言的守卫（plan 076 A14）。
 *
 * ⭐ 断言逻辑**平台无关**（只读目录 + 比文件名）⇒ **本地就能单测** ⇒
 *   「判据本身是错的」这件事在 macOS 上就能发现，不用等 CI。
 *   （真正的构建仍需 Windows ⇒ CI 的 `windows-build-check.yml`。）
 *
 *   node --test apps/desktop/scripts/__tests__/verify-win-artifacts.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { checkWinArtifacts } from "../ci/verify-win-artifacts.mjs";

/** 造一个只含指定文件名的临时目录。 */
function makeDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clawdao-win-artifacts-"));
  for (const f of files) fs.writeFileSync(path.join(dir, f), "x");
  return dir;
}

describe("Windows 产物断言（A14：.msi 仍可出包）", () => {
  it("① ⭐ x64 齐全（.exe + .msi）⇒ 通过", () => {
    const dir = makeDir(["ClawDao_1.0.33_x64-setup.exe", "ClawDao_1.0.33_x64_zh-CN.msi"]);
    const r = checkWinArtifacts(dir, "1.0.33", "x64");
    assert.equal(r.ok, true);
    assert.deepEqual(r.missing, []);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("② ⭐ 只出 .exe、缺 .msi ⇒ **判负**（A14 的核心口径）", () => {
    const dir = makeDir(["ClawDao_1.0.33_x64-setup.exe"]);
    const r = checkWinArtifacts(dir, "1.0.33", "x64");
    assert.equal(r.ok, false);
    assert.match(r.missing.join(" "), /msi/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("③ 只出 .msi、缺 .exe ⇒ 判负", () => {
    const dir = makeDir(["ClawDao_1.0.33_x64_zh-CN.msi"]);
    const r = checkWinArtifacts(dir, "1.0.33", "x64");
    assert.equal(r.ok, false);
    assert.match(r.missing.join(" "), /exe/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("④ ⭐ 容忍两种命名（x64 / x86_64；带不带语言段）", () => {
    const a = makeDir(["ClawDao_1.0.33_x86_64-setup.exe", "ClawDao_1.0.33_x64.msi"]);
    assert.equal(checkWinArtifacts(a, "1.0.33", "x64").ok, true);
    const b = makeDir(["ClawDao_1.0.33_arm64-setup.exe", "ClawDao_1.0.33_arm64_zh-CN.msi"]);
    assert.equal(checkWinArtifacts(b, "1.0.33", "arm64").ok, true);
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  });

  it("⑤ universal 的名字固定（NSIS 的 universal + WiX 的 universal）", () => {
    const dir = makeDir([
      "ClawDao_1.0.33_universal-setup.exe",
      "ClawDao_1.0.33_universal_zh-CN.msi",
    ]);
    assert.equal(checkWinArtifacts(dir, "1.0.33", "universal").ok, true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("⑥ 目录不存在 ⇒ 判负（并说清是目录问题，不是「包不对」）", () => {
    const r = checkWinArtifacts(path.join(os.tmpdir(), "clawdao-does-not-exist-xyz"), "1.0.33", "x64");
    assert.equal(r.ok, false);
    assert.match(r.missing.join(" "), /目录不存在/);
  });

  it("⑦ 版本号不匹配 ⇒ 判负（防「拿旧版本的包当新的」）", () => {
    const dir = makeDir(["ClawDao_1.0.32_x64-setup.exe", "ClawDao_1.0.32_x64_zh-CN.msi"]);
    assert.equal(checkWinArtifacts(dir, "1.0.33", "x64").ok, false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("⑧ 未知 arch ⇒ 判负（不静默放行）", () => {
    const dir = makeDir([]);
    assert.equal(checkWinArtifacts(dir, "1.0.33", "mips").ok, false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
