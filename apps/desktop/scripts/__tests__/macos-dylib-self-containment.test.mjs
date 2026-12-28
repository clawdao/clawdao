#!/usr/bin/env node
/**
 * macOS 发布产物自包含性守卫（v1.0.40 aarch64 启动即崩事故的防复发量具）。
 *
 * 事故：原生 arm64 发布构建没开 vendored-openssl，主二进制 LC_LOAD_DYLIB
 * 写死构建机 Homebrew 的 /opt/homebrew/opt/openssl@3/lib/libssl.3.dylib ⇒
 * 用户机器 dyld "Library missing"，main() 之前 SIGABRT。
 *
 * 量具纪律（AGENTS.md）：
 *   - 现读真文件：build-mac.mjs 源码 / src-tauri/Cargo.lock / Cargo.toml /
 *     tauri.conf.json 全部运行时读取，不写死历史值；
 *   - 读源码的守卫先剥注释再匹配（否则恒绿）；
 *   - 真二进制：本机若存在当前版本的 release/<ver>/mac-<label>/ClawDao.app，
 *     直接扫它的 Mach-O load commands（没有则 skip，不假装验过）。
 *
 *   node --test apps/desktop/scripts/__tests__/macos-dylib-self-containment.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  machSlices,
  collectLinkedDylibNames,
  isSelfContainedDylibPath,
  lockfileHasOpensslSys,
  shouldUseVendoredOpenssl,
} from "../lib/macos-dylib-self-containment.mjs";
import { readConfigVersion, releaseVersionDir } from "../lib/release-artifacts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/__tests__ → repo 根上溯四级
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const BUILD_MAC = path.join(REPO_ROOT, "apps/desktop/scripts/ci/build-mac.mjs");
const CARGO_LOCK = path.join(REPO_ROOT, "apps/desktop/src-tauri/Cargo.lock");
const CARGO_TOML = path.join(REPO_ROOT, "apps/desktop/src-tauri/Cargo.toml");

/** 剥掉块注释与整行 // 注释后再做源码匹配（量具纪律：守卫不许被注释骗绿）。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

// ---------------------------------------------------------------------------
// 合成 Mach-O（真二进制格式，不是 mock 对象）
// ---------------------------------------------------------------------------

/** 一条 LC_LOAD_DYLIB（cmd 可换成 weak/reexport/upward，可带 LC_REQ_DYLD）。 */
function dylibCmd(name, cmd = 0x0c) {
  const nameBytes = Buffer.from(name + "\0", "utf8");
  const raw = 24 + nameBytes.length; // dylib_command 固定头 24 字节
  const cmdsize = Math.ceil(raw / 8) * 8;
  const buf = Buffer.alloc(cmdsize);
  buf.writeUInt32LE(cmd >>> 0, 0); // >>>0：LC_REQ_DYLD 位或后是负数，转回无符号
  buf.writeUInt32LE(cmdsize, 4);
  buf.writeUInt32LE(24, 8); // name offset, rel to cmd start
  buf.writeUInt32LE(2, 12); // timestamp
  buf.writeUInt32LE(0x00030000, 16); // current_version 3.0.0
  buf.writeUInt32LE(0x00030000, 20); // compatibility_version 3.0.0
  nameBytes.copy(buf, 24);
  return buf;
}

/** thin 64-bit Mach-O 头 + 给定 load commands。 */
function thin64(cputype, cmds) {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  header.writeUInt32LE(cputype, 4);
  header.writeUInt32LE(3, 8); // cpusubtype
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  header.writeUInt32LE(cmds.length, 16);
  header.writeUInt32LE(cmds.reduce((s, c) => s + c.length, 0), 20);
  return Buffer.concat([header, ...cmds]);
}

/** fat binary：把若干 thin slice 按 4K 对齐包进去。 */
function fat(slices) {
  const align = 0x1000;
  const headerSize = 8 + slices.length * 20;
  let off = Math.ceil(headerSize / align) * align;
  const entries = [];
  const bodies = [];
  for (const { cputype, buf } of slices) {
    entries.push({ cputype, off, size: buf.length });
    bodies.push({ off, buf });
    off += Math.ceil(buf.length / align) * align;
  }
  const header = Buffer.alloc(8 + slices.length * 20);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(slices.length, 4);
  entries.forEach((e, i) => {
    const p = 8 + i * 20;
    header.writeUInt32BE(e.cputype, p);
    header.writeUInt32BE(3, p + 4);
    header.writeUInt32BE(e.off, p + 8);
    header.writeUInt32BE(e.size, p + 12);
    header.writeUInt32BE(12, p + 16); // align 2^12
  });
  const out = Buffer.alloc(off);
  header.copy(out, 0);
  for (const b of bodies) b.buf.copy(out, b.off);
  return out;
}

const CPU_ARM64 = 0x0100000c;
const CPU_X86_64 = 0x01000007;
const HOMEBREW_SSL = "/opt/homebrew/opt/openssl@3/lib/libssl.3.dylib";

// ---------------------------------------------------------------------------
// 1. install name 自包含判定
// ---------------------------------------------------------------------------

describe("isSelfContainedDylibPath —— 发布二进制允许的 install name", () => {
  const allowed = [
    "/usr/lib/libSystem.B.dylib",
    "/usr/lib/libobjc.A.dylib",
    "/usr/lib/libiconv.2.dylib",
    "/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit",
    "/System/Library/Frameworks/WebKit.framework/Versions/A/WebKit",
    "@executable_path/../Frameworks/libfoo.dylib",
    "@loader_path/libbar.dylib",
    "@rpath/libbaz.dylib",
  ];
  const rejected = [
    HOMEBREW_SSL, // 1.0.40 事故路径（Apple Silicon Homebrew）
    "/opt/homebrew/Cellar/openssl@3/3.4.1/lib/libcrypto.3.dylib",
    "/usr/local/opt/openssl@3/lib/libssl.3.dylib", // Intel Homebrew
    "/opt/homebrew/*/libssl.3.dylib", // 字面量星号同样不是合法 install name
    "/Library/Frameworks/Some.framework/Some",
    "/Applications/SomeApp.app/Contents/MacOS/lib.dylib",
    "librelative.dylib", // 裸相对名也不许（解析依赖 cwd/LD 路径）
    "",
  ];
  for (const p of allowed) {
    it(`允许：${p}`, () => assert.equal(isSelfContainedDylibPath(p), true));
  }
  for (const p of rejected) {
    it(`拒绝：${p || "(空串)"}`, () => assert.equal(isSelfContainedDylibPath(p), false));
  }
});

// ---------------------------------------------------------------------------
// 2. vendored-openssl 决策（事前防线）
// ---------------------------------------------------------------------------

describe("shouldUseVendoredOpenssl —— 全架构静态链决策", () => {
  const lockWith = [
    '[[package]]',
    'name = "openssl-sys"',
    'version = "0.9.115"',
    'source = "registry+https://github.com/rust-lang/crates.io-index"',
    "",
  ].join("\n");
  const lockWithout = [
    '[[package]]',
    'name = "msedge-tts"',
    'version = "0.4.1"',
    'dependencies = [',
    ' "rustls",',
    ' "ureq",',
    ']',
    "",
  ].join("\n");

  it("交叉 / universal（zigbuild）恒开，与 lock 无关", () => {
    assert.equal(shouldUseVendoredOpenssl({ useZigbuild: true, lockText: lockWithout }), true);
    assert.equal(shouldUseVendoredOpenssl({ useZigbuild: true, lockText: lockWith }), true);
  });

  it("原生架构 + lock 里有 openssl-sys ⇒ 必须开（1.0.40 事故回归点）", () => {
    assert.equal(shouldUseVendoredOpenssl({ useZigbuild: false, lockText: lockWith }), true);
  });

  it("原生架构 + lock 里没有 openssl-sys ⇒ 不开（不白编 openssl-src）", () => {
    assert.equal(shouldUseVendoredOpenssl({ useZigbuild: false, lockText: lockWithout }), false);
  });

  it("只认独立 package 块：别的包 dependencies 里提到 openssl-sys 不算", () => {
    const mentionOnly = '[[package]]\nname = "curl-sys"\ndependencies = [\n "openssl-sys",\n]\n';
    assert.equal(lockfileHasOpensslSys(mentionOnly), false);
    assert.equal(shouldUseVendoredOpenssl({ useZigbuild: false, lockText: mentionOnly }), false);
  });
});

// ---------------------------------------------------------------------------
// 3. Mach-O 扫描器（事后防线的解析层，对真二进制格式）
// ---------------------------------------------------------------------------

describe("collectLinkedDylibNames —— Mach-O load command 扫描", () => {
  it("thin arm64：系统路径与 Homebrew 路径都被收集", () => {
    const buf = thin64(CPU_ARM64, [
      dylibCmd("/usr/lib/libSystem.B.dylib"),
      dylibCmd(HOMEBREW_SSL),
    ]);
    const got = collectLinkedDylibNames(buf);
    assert.deepEqual(got, [
      { cpu: CPU_ARM64, name: "/usr/lib/libSystem.B.dylib" },
      { cpu: CPU_ARM64, name: HOMEBREW_SSL },
    ]);
  });

  it("LC_LOAD_WEAK_DYLIB 带 LC_REQ_DYLD 标志位也要识别", () => {
    const buf = thin64(CPU_ARM64, [dylibCmd(HOMEBREW_SSL, 0x18 | 0x80000000)]);
    assert.deepEqual(collectLinkedDylibNames(buf), [{ cpu: CPU_ARM64, name: HOMEBREW_SSL }]);
  });

  it("重复条目原样保留（判重是调用方的事）", () => {
    const buf = thin64(CPU_ARM64, [
      dylibCmd("/usr/lib/libobjc.A.dylib"),
      dylibCmd("/usr/lib/libobjc.A.dylib"),
    ]);
    assert.equal(collectLinkedDylibNames(buf).length, 2);
  });

  it("fat universal：逐 slice 归属 cpu，两个架构都扫到", () => {
    const buf = fat([
      { cputype: CPU_X86_64, buf: thin64(CPU_X86_64, [dylibCmd("/usr/lib/libSystem.B.dylib")]) },
      { cputype: CPU_ARM64, buf: thin64(CPU_ARM64, [dylibCmd(HOMEBREW_SSL)]) },
    ]);
    assert.deepEqual(machSlices(buf).map((s) => s.cpu), [CPU_X86_64, CPU_ARM64]);
    const got = collectLinkedDylibNames(buf);
    assert.deepEqual(got, [
      { cpu: CPU_X86_64, name: "/usr/lib/libSystem.B.dylib" },
      { cpu: CPU_ARM64, name: HOMEBREW_SSL },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 4. 源码守卫：build-mac.mjs 真的接线了两道防线（剥注释后匹配真文件）
// ---------------------------------------------------------------------------

describe("build-mac.mjs 接线守卫（现读真源码，先剥注释）", () => {
  const code = stripComments(fs.readFileSync(BUILD_MAC, "utf8"));

  it("vendored-openssl 由 shouldUseVendoredOpenssl 决策，不再只 gated 在 zigbuild", () => {
    assert.match(code, /shouldUseVendoredOpenssl\(\{\s*useZigbuild,\s*lockText:\s*cargoLockText\s*\}\)/);
    assert.match(code, /tauriArgs\.push\("--features",\s*"vendored-openssl"\)/);
    // 变异检测：若有人把 features push 挪回 `if (useZigbuild) {…}` 里，这里必须红
    assert.doesNotMatch(code, /if \(useZigbuild\) \{[^}]*vendored-openssl/s);
  });

  it("决策输入是现读的 src-tauri/Cargo.lock，不是写死的常量", () => {
    assert.match(code, /fs\.readFileSync\(\s*path\.join\(workspaceRoot,\s*"src-tauri",\s*"Cargo.lock"\)/);
  });

  it("构建后审计用 isSelfContainedDylibPath 拦外链，且以非零码 fail build", () => {
    assert.match(code, /isSelfContainedDylibPath\(name\)/);
    assert.match(code, /process\.exit\(9\)/);
  });

  it("post-build 与 post-notarize 两个阶段都跑审计", () => {
    assert.match(code, /assertLinkedDylibsSound\(arch,\s*"post-build"\)/);
    assert.match(code, /assertLinkedDylibsSound\(arch,\s*"post-notarize"\)/);
  });
});

// ---------------------------------------------------------------------------
// 5. 跨文件不变量：真 Cargo.lock / Cargo.toml 的一致性
// ---------------------------------------------------------------------------

describe("真 Cargo.lock / Cargo.toml 一致性（现读，不写死历史值）", () => {
  const lockText = fs.readFileSync(CARGO_LOCK, "utf8");
  const tomlCode = stripComments(fs.readFileSync(CARGO_TOML, "utf8"));

  it("若 openssl-sys 在依赖图里，Cargo.toml 必须保留 vendored 逃生门", () => {
    if (!lockfileHasOpensslSys(lockText)) return; // 当前不在图里 ⇒ 无约束
    assert.match(tomlCode, /openssl-sys\s*=\s*\{[^}]*features\s*=\s*\["vendored"\]/);
    assert.match(tomlCode, /vendored-openssl\s*=\s*\["dep:openssl-sys"\]/);
  });

  it("原生构建的 vendored 决策对真实 lock 可计算（不抛错、布尔）", () => {
    const v = shouldUseVendoredOpenssl({ useZigbuild: false, lockText });
    assert.equal(typeof v, "boolean");
    assert.equal(v, lockfileHasOpensslSys(lockText));
  });
});

// ---------------------------------------------------------------------------
// 6. 真二进制审计：本机若有当前版本的 release 产物，直接扫它
// ---------------------------------------------------------------------------

describe("当前版本 release 产物真二进制审计（有则扫，无则 skip）", () => {
  const version = readConfigVersion();
  const dir = version ? releaseVersionDir(version) : null;
  const bins = [];
  if (dir && fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("mac-")) continue;
      const macosDir = path.join(dir, entry.name, "ClawDao.app/Contents/MacOS");
      if (!fs.existsSync(macosDir)) continue;
      for (const f of fs.readdirSync(macosDir)) {
        const p = path.join(macosDir, f);
        if (fs.statSync(p).isFile()) bins.push(p);
      }
    }
  }

  if (bins.length === 0) {
    it.skip(`release/${version ?? "?"}/mac-* 无本机产物 —— 跳过真二进制审计（CI/新克隆属正常）`, () => {});
    return;
  }

  for (const bin of bins) {
    it(`自包含：${path.relative(REPO_ROOT, bin)}`, () => {
      const entries = collectLinkedDylibNames(fs.readFileSync(bin));
      assert.ok(entries.length > 0, "主二进制至少应链接系统 dylib");
      const foreign = entries.filter((e) => !isSelfContainedDylibPath(e.name));
      assert.deepEqual(foreign, [], "发布二进制不许引用构建机才有的 dylib 路径");
      const seen = new Map();
      for (const { cpu, name } of entries) {
        const key = `${cpu}|${name}`;
        seen.set(key, (seen.get(key) || 0) + 1);
      }
      const dups = [...seen.entries()].filter(([, n]) => n > 1);
      assert.deepEqual(dups, [], "同一 slice 不许重复 LC_LOAD_DYLIB（macOS 26 dyld 会 abort）");
    });
  }
});