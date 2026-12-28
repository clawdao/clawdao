#!/usr/bin/env node
/**
 * 回归测试：minisign 的定位必须是**单一机制**。
 *
 * 2026-10-04 的 `yarn build:win:x64` 过了编译、过了 NSIS、出了 52MB 安装包，
 * 死在最后一步：
 *
 *     [generate-manifest] Sign failed for windows-x86_64: spawn minisign ENOENT
 *
 * 原因是仓库里有四份"找 minisign"的实现，只有 `verify-updater-key.mjs` 那份
 * 做过解析（`$MINISIGN_BIN` → PATH → Windows 已知路径），另外三处直接
 * `spawn("minisign", …)`。于是同一次构建里：构建前校验通过，发布签名失败。
 *
 * 这些测试钉住 `scripts/lib/minisign-resolver.mjs` 的行为，并检查**没有调用点
 * 绕过它**——后者才是这类漂移真正的复发方式。CALLERS 里同时包含两个测试文件
 * 自身：它们生成 minisign 密钥对来跑 round-trip，用 PATH 裸探测会让
 * "装了但不在 PATH"的机器静默 skip 掉全部真实覆盖。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  resolveMinisignPath,
  tryResolveMinisignPath,
} from "../lib/minisign-resolver.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptsDir = resolve(__dirname, "..");
const desktopDir = resolve(scriptsDir, "..");

const withEnv = (key, value, fn) => {
  const prior = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return fn();
  } finally {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  }
};

describe("minisign-resolver — $MINISIGN_BIN", () => {
  it("honors an explicit existing path over PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "minisign-resolver-"));
    const fake = join(dir, "minisign.exe");
    writeFileSync(fake, "x");
    try {
      withEnv("MINISIGN_BIN", fake, () => {
        // ⭐ 两边都 realpath 再比 —— macOS 上 `os.tmpdir()` 返回的是
        //   `/var/folders/…`，而它是指向 `/private/var/folders/…` 的**符号链接** ⇒
        //   resolver 返回 realpath（它刻意 realpath 是为了消掉 Windows 8.3 短名），
        //   而 `resolve(fake)` 是未解析路径 ⇒ 直接比字符串**在 macOS 上必红**、
        //   在 Linux 上必绿 ⇒ 这是一条「只在 macOS 上炸」的测试。
        // ⇒ 判据不变（「返回的就是我给的那个路径」），只是两边归一到同一形态。
        assert.equal(resolveMinisignPath(), realpathSync(resolve(fake)));
        // 附带钉住「realpath 后的路径仍然指向同一个文件」
        assert.ok(
          existsSync(resolveMinisignPath()),
          `resolved path does not exist: ${resolveMinisignPath()}`,
        );
      });
    } finally {
      // best-effort cleanup
    }
  });

  it("throws a pointed error when the override does not exist", () => {
    withEnv("MINISIGN_BIN", join(tmpdir(), "definitely-absent-minisign.exe"), () => {
      assert.throws(() => resolveMinisignPath(), /MINISIGN_BIN=.*does not exist/);
    });
  });

  it("does NOT silently fall through to PATH when the override is bad", () => {
    // Falling through would hide a typo behind a *different* binary and
    // reintroduce the exact "works on my box" split we're removing.
    withEnv("MINISIGN_BIN", join(tmpdir(), "absent-minisign.exe"), () => {
      assert.throws(() => resolveMinisignPath(), /MINISIGN_BIN/);
      assert.equal(tryResolveMinisignPath(), null);
    });
  });
});

describe("minisign-resolver — platform fallback list", () => {
  it("documents the three Windows locations the scripts have always used", () => {
    const src = readFileSync(
      join(scriptsDir, "lib", "minisign-resolver.mjs"),
      "utf8",
    );
    for (const p of [
      "C:\\ProgramData\\chocolatey\\bin\\minisign.exe",
      "C:\\Program Files\\minisign\\minisign-win64\\x86_64\\minisign.exe",
      "C:\\Tools\\minisign\\minisign-win64\\x86_64\\minisign.exe",
    ]) {
      assert.ok(src.includes(p), `fallback list is missing ${p}`);
    }
  });

  it("mentions winget in the install hint", () => {
    const src = readFileSync(
      join(scriptsDir, "lib", "minisign-resolver.mjs"),
      "utf8",
    );
    assert.match(src, /winget install jedisct1\.minisign/);
  });
});

describe("single source of truth — no caller may spawn the bare name", () => {
  // 这条才是防复发的关键：光测 resolver 没用，绕过 resolver 直接
  // spawn("minisign") 的调用点才是漂移的来源。
  //
  // `lib/extract-pubkey-from-privkey.mjs` 是第 4 处、也是最后才发现的一处：
  // 它是 verify-updater-key 报错时指引用户去跑的那个"修复脚本"，偏偏自己也
  // 用裸名 spawn —— 用户照着提示去修复，会再撞一次同样的 ENOENT。
  const CALLERS = [
    "generate-manifest.mjs",
    "ci/generate-updater-key.mjs",
    "lib/verify-updater-key.mjs",
    "lib/extract-pubkey-from-privkey.mjs",
  ];

  // 测试自身的 fixture 生成器同样不能裸 spawn —— 否则"机器上装了
  // minisign 但不在 PATH"时，测试会静默 skip 掉真实覆盖。
  const TEST_CALLERS = [
    "__tests__/verify-updater-key.test.mjs",
    "__tests__/extract-pubkey-from-privkey.test.mjs",
  ];

  for (const rel of [...CALLERS, ...TEST_CALLERS]) {
    it(`${rel} resolves the path instead of spawning "minisign"`, () => {
      const src = readFileSync(join(scriptsDir, rel), "utf8");
      // 去掉注释行后再找裸 spawn
      const code = src
        .split(/\r?\n/)
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
        .join("\n");
      assert.doesNotMatch(
        code,
        /spawn(?:Sync)?\(\s*["']minisign["']|execFileSync\(\s*["']minisign["']/,
        `${rel} still spawns the bare name — import resolveMinisignPath() instead`,
      );
    });

    it(`${rel} imports the shared resolver`, () => {
      const src = readFileSync(join(scriptsDir, rel), "utf8");
      assert.match(src, /minisign-resolver\.mjs/, `${rel} does not import the shared resolver`);
    });
  }
});

describe("minisign-resolver — resolved binary actually runs", () => {
  it("the resolved path is executable and reports a version", () => {
    let bin;
    try {
      bin = resolveMinisignPath();
    } catch {
      // minisign not installed on this machine — the resolver's job is to
      // produce a good error, which the tests above already cover. Don't
      // make "not installed" a failure of the wiring.
      return;
    }
    assert.ok(existsSync(bin), `resolved path does not exist: ${bin}`);
    const r = spawnSync(bin, ["-v"], { encoding: "utf8", timeout: 15000 });
    assert.equal(r.status, 0, `minisign -v failed: ${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /minisign/i);
  });
});
