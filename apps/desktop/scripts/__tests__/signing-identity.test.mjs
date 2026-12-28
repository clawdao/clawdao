#!/usr/bin/env node
/**
 * signing-identity —— **构建也必须是 Developer ID 签名**（plan 088）。
 *
 * 这条守卫守的是 2026-11-03 的真机事故：用户 `yarn build:mac:arm64` 出来的
 * .app 是 linker-signed **ad-hoc** 签名（`TeamIdentifier=not set`），而 macOS
 * 的屏幕录制授权绑定在**代码需求**上（系统里那条记录是 Developer ID 写的）
 * ⇒ 代码需求永远匹配不上；且 macOS 15+ 的 `kTCCServiceScreenCapture`
 * **不允许应用主动弹窗** ⇒ 用户点多少次「申请授权」都不会生效。
 *
 *   ⭐ 实测（同一台机器，用证书重签一份副本后）：
 *     $ codesign -d -r- ClawDao-signed.app
 *     designated => identifier "net.clawdao" and anchor apple generic
 *       and certificate 1[field.1.2.840.113635.100.6.2.6] ...
 *       and certificate leaf[subject.OU] = ZP974V22XW
 *   与 tccd 日志里那条**已有记录**的 requirement 一字不差。
 *
 * 所以这里钉三件事（都是**契约**，不是实现细节）：
 *   ① `security find-identity` 的解析：只认 Developer ID Application；
 *   ② `codesign -dv` 的解析：ad-hoc 必须被识别出来；
 *   ③ entitlements / Info.plist 必须带齐「录屏类技能」需要的键
 *      （否则 tccd 的 hardened-runtime 策略会直接拒麦克风/摄像头/AppleEvents/
 *       屏幕录制，连弹窗都不给 —— 真机 tccd 原文见 plan 088 §1.4 / plan 132 §1.2）。
 *
 *   node --test apps/desktop/scripts/__tests__/signing-identity.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  pickSigningIdentity,
  resolveSigningIdentity,
  parseCodesignInfo,
  assertAppSigned,
} from "../lib/signing-identity.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
const TAURI_DIR = path.join(REPO_ROOT, "apps", "desktop", "src-tauri");

/** 本机真实输出（`security find-identity -v -p codesigning`）。 */
const REAL_FIND_OUTPUT = `  1) 54411D86C043D8617B61E1E3DB956751FDE56635 "Developer ID Application: Lims (beijing) Blockchain Technology Co., Ltd (ZP974V22XW)"
     1 valid identities found
`;

/** 本机真实的 ad-hoc 输出（`codesign -dv --verbose=4 /Applications/ClawDao.app`）。 */
const REAL_ADHOC_OUTPUT = `Executable=/Applications/ClawDao.app/Contents/MacOS/clawdao
Identifier=clawdao-a416935609d4f10c
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=91064 flags=0x20002(adhoc,linker-signed) hashes=2842+0 location=embedded
TeamIdentifier=not set
Signature=adhoc
`;

/** 本机真实的 Developer ID 输出（重签后的副本）。 */
const REAL_SIGNED_OUTPUT = `Executable=/Applications/ClawDao.app/Contents/MacOS/clawdao
Identifier=net.clawdao
CodeDirectory v=20500 size=23099 flags=0x10000(runtime) hashes=711+7 location=embedded
Authority=Developer ID Application: Lims (beijing) Blockchain Technology Co., Ltd (ZP974V22XW)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
TeamIdentifier=ZP974V22XW
`;

describe("pickSigningIdentity —— 只认 Developer ID Application", () => {
  it("从真实输出里取出完整 CN（codesign --sign 需要完整 CN）", () => {
    assert.equal(
      pickSigningIdentity(REAL_FIND_OUTPUT),
      "Developer ID Application: Lims (beijing) Blockchain Technology Co., Ltd (ZP974V22XW)",
    );
  });

  it("Apple Development / Developer ID Installer 都不算（签了也匹配不上 TCC 记录）", () => {
    assert.equal(pickSigningIdentity('  1) ABC "Apple Development: dev@example.com (TEAM123)"'), null);
    assert.equal(pickSigningIdentity('  1) ABC "Developer ID Installer: X (TEAM123)"'), null);
  });

  it("没有证书 / 空输出 ⇒ null（干净地退回 ad-hoc，而不是抛异常）", () => {
    assert.equal(pickSigningIdentity(""), null);
    assert.equal(pickSigningIdentity("     0 valid identities found\n"), null);
    assert.equal(pickSigningIdentity(undefined), null);
  });
});

describe("resolveSigningIdentity —— 显式 env 优先，其次 keychain", () => {
  it("APPLE_SIGNING_IDENTITY 直接胜出（CI 指定证书的路径）", () => {
    assert.equal(
      resolveSigningIdentity({
        env: { APPLE_SIGNING_IDENTITY: "Developer ID Application: X (TEAM)" },
        listIdentities: () => REAL_FIND_OUTPUT,
      }),
      "Developer ID Application: X (TEAM)",
    );
  });

  it("没有显式 env 时自动发现本机证书", () => {
    assert.equal(
      resolveSigningIdentity({ env: {}, listIdentities: () => REAL_FIND_OUTPUT }),
      "Developer ID Application: Lims (beijing) Blockchain Technology Co., Ltd (ZP974V22XW)",
    );
  });

  it("CLAWDAO_DISABLE_CODESIGN=1 ⇒ 显式 ad-hoc（调试用），不去查 keychain", () => {
    let called = false;
    const result = resolveSigningIdentity({
      env: { CLAWDAO_DISABLE_CODESIGN: "1" },
      listIdentities: () => {
        called = true;
        return REAL_FIND_OUTPUT;
      },
    });
    assert.equal(result, null);
    assert.equal(called, false);
  });

  it("keychain 里没有证书 ⇒ null（贡献者机器也能构建）", () => {
    assert.equal(resolveSigningIdentity({ env: {}, listIdentities: () => "" }), null);
  });
});

describe("parseCodesignInfo —— ad-hoc 必须被认出来", () => {
  it("ad-hoc：teamId=null", () => {
    const info = parseCodesignInfo(REAL_ADHOC_OUTPUT);
    assert.equal(info.teamId, null);
    assert.equal(info.adhoc, true);
    assert.equal(info.identifier, "clawdao-a416935609d4f10c");
  });

  it("Developer ID：teamId 解析出来", () => {
    const info = parseCodesignInfo(REAL_SIGNED_OUTPUT);
    assert.equal(info.teamId, "ZP974V22XW");
    assert.equal(info.adhoc, false);
    assert.equal(info.identifier, "net.clawdao");
  });

  it("空输出不炸", () => {
    assert.deepEqual(parseCodesignInfo(""), { teamId: null, identifier: null, adhoc: true });
  });
});

describe("assertAppSigned —— 构建后守卫（只警告，不 fail）", () => {
  it("ad-hoc 时打印「后果」而不是静默通过", () => {
    const warnings = [];
    const original = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const info = assertAppSigned("/Applications/ClawDao.app", () => REAL_ADHOC_OUTPUT);
      assert.equal(info.teamId, null);
    } finally {
      console.warn = original;
    }
    const text = warnings.join("\n");
    // 必须把「为什么用户的授权点了没用」讲清楚，否则下次还会有人只加日志。
    assert.match(text, /ad-hoc/);
    assert.match(text, /Developer ID/);
    assert.match(text, /屏幕录制|screen recording/i);
  });

  it("签名正常时不再警告", () => {
    const warnings = [];
    const original = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const info = assertAppSigned("/Applications/ClawDao.app", () => REAL_SIGNED_OUTPUT);
      assert.equal(info.teamId, "ZP974V22XW");
    } finally {
      console.warn = original;
    }
    assert.deepEqual(warnings, []);
  });
});

describe("构建配置契约 —— entitlements / Info.plist / build-mac 接线", () => {
  it("entitlements.plist 必须带齐录屏类技能需要的设备权限（tccd hardened-runtime 策略）", () => {
    const plist = fs.readFileSync(path.join(TAURI_DIR, "entitlements.plist"), "utf8");
    for (const key of [
      // 原有：嵌入的 bun/python 在 hardened runtime 下要 JIT / RWX / 加载 adhoc 原生模块
      "com.apple.security.cs.allow-jit",
      "com.apple.security.cs.allow-unsigned-executable-memory",
      "com.apple.security.cs.disable-library-validation",
      // plan 088：responsible process 缺这些 ⇒ 麦克风/摄像头/AppleEvents 被直接拒
      "com.apple.security.device.audio-input",
      "com.apple.security.device.camera",
      "com.apple.security.automation.apple-events",
      // plan 132：区域截图（capture_area）走 kTCCServiceScreenCapture，
      // 缺它 ⇒ hardened runtime 下直接拒、连弹窗都不给
      "com.apple.security.device.screen-capture",
    ]) {
      assert.ok(plist.includes(key), `entitlements.plist 缺少 ${key}`);
    }
  });

  it("Info.plist 必须有麦克风 / 摄像头 / AppleEvents 的用途说明", () => {
    const plist = fs.readFileSync(path.join(TAURI_DIR, "Info.plist"), "utf8");
    for (const key of [
      "NSMicrophoneUsageDescription",
      "NSCameraUsageDescription",
      "NSAppleEventsUsageDescription",
    ]) {
      assert.ok(plist.includes(key), `Info.plist 缺少 ${key}`);
    }
  });

  it("build-mac.mjs 必须把解析出的身份透传给 tauri（APPLE_SIGNING_IDENTITY）", () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, "apps", "desktop", "scripts", "ci", "build-mac.mjs"),
      "utf8",
    );
    assert.match(src, /resolveSigningIdentity\(\)/);
    assert.match(src, /APPLE_SIGNING_IDENTITY:\s*signingIdentity/);
    // 构建后必须检查签名（否则 ad-hoc 会静默混进发布包）。
    assert.match(src, /verifyAppSignature\(arch\)/);
  });
});
