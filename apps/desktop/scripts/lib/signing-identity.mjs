#!/usr/bin/env node
/**
 * 解析 macOS 代码签名身份 —— **本地构建也必须用 Developer ID**（plan 088）。
 *
 * ── 为什么（2026-11-03 真机事故）──────────────────────────────────────────
 *   `tauri build` 在没有 `bundle.macOS.signingIdentity` / `APPLE_SIGNING_IDENTITY`
 *   时，只会给 .app 打一个 **linker-signed ad-hoc** 签名（`Signature=adhoc`、
 *   `TeamIdentifier=not set`，而且资源没被封印 ⇒ `codesign --verify` 都过不了）。
 *
 *   macOS 的 TCC 把屏幕录制授权**绑定在代码需求（code requirement）上**：
 *   系统里那条记录是 Developer ID 版本写的
 *   （`identifier "net.clawdao" and anchor apple generic ... OU = <TEAM>`），
 *   ad-hoc 构建**永远匹配不上** ⇒ 每次读权限都是 denied；而 macOS 15+ 的
 *   `kTCCServiceScreenCapture` **不允许应用主动弹窗** ⇒ 用户点多少次
 *   「申请授权」都没用（真机 tccd 原文：`does not allow prompting; returning denied`）。
 *
 *   ⇒ 修法：本机有 `Developer ID Application` 证书就用它签（env 优先），
 *   没有证书的机器（开源贡献者）退回 ad-hoc，但构建脚本会**明确警告**。
 *
 * ⭐ 纯函数（`pickSigningIdentity`）单独导出 ⇒ 可以离线单测，
 *   不需要真的去查 keychain。
 *
 * @module lib/signing-identity
 */
import { execFileSync } from "node:child_process";

/**
 * 从 `security find-identity` 的输出里挑出第一条 Developer ID Application 身份。
 *
 * 只认 `Developer ID Application:` 前缀 ——
 *   · `Apple Development:` / `Mac Developer:` 拿不到 `anchor apple generic`
 *     + `OU = <team>` 这条需求串，签了也匹配不上 TCC 记录；
 *   · `Developer ID Installer:` 只能签 .pkg，不能签 .app。
 *
 * @param {string} output `security find-identity -v -p codesigning` 的 stdout
 * @returns {string | null} 完整 CN（`codesign --sign` 需要它），没有则 null
 */
export function pickSigningIdentity(output) {
  if (typeof output !== "string" || output.length === 0) return null;
  const match = /"(Developer ID Application:[^"]+)"/.exec(output);
  return match ? match[1] : null;
}

/** 默认的身份枚举 —— 只在 macOS 上可用；其它平台 / 命令失败都返回空串。 */
function defaultListIdentities() {
  try {
    return execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

/**
 * 解析本次构建应该用的签名身份。
 *
 * 优先级：
 *   1. `APPLE_SIGNING_IDENTITY` —— 显式指定，CI / 有多个证书的机器用它；
 *   2. `CLAWDAO_DISABLE_CODESIGN=1` —— 显式要求 ad-hoc（调试用）；
 *   3. keychain 里第一条 `Developer ID Application`；
 *   4. 都没有 ⇒ `null`（Tauri 会走 ad-hoc）。
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   listIdentities?: () => string,
 * }} [opts]
 * @returns {string | null}
 */
export function resolveSigningIdentity({ env = process.env, listIdentities = defaultListIdentities } = {}) {
  const explicit = (env.APPLE_SIGNING_IDENTITY || "").trim();
  if (explicit) return explicit;
  if (env.CLAWDAO_DISABLE_CODESIGN === "1") return null;
  return pickSigningIdentity(listIdentities());
}

/**
 * 从 `codesign -dv --verbose=4` 的输出（写在 **stderr**）里解析签名摘要。
 *
 * @param {string} output
 * @returns {{ teamId: string | null, identifier: string | null, adhoc: boolean }}
 */
export function parseCodesignInfo(output) {
  const text = typeof output === "string" ? output : "";
  const team = /TeamIdentifier=(.+)/.exec(text)?.[1]?.trim();
  const identifier = /Identifier=(.+)/.exec(text)?.[1]?.trim();
  const adhoc = /Signature=adhoc/.test(text) || !team || team === "not set";
  return {
    teamId: team && team !== "not set" ? team : null,
    identifier: identifier || null,
    adhoc,
  };
}

/**
 * 构建后的**签名守卫**：.app 必须是 Developer ID 签名，否则大声警告。
 *
 * ⚠️ 刻意**不** fail —— 没有证书的贡献者也必须能构建；
 *   但把后果写清楚（这正是 2026-11-03 那次「反复授权也不成功」的根因）。
 *
 * @param {string} appPath .app 的绝对路径
 * @param {(appPath: string) => string} [readInfo] 依赖注入（测试用）
 * @returns {{ teamId: string | null, identifier: string | null, adhoc: boolean }}
 */
export function assertAppSigned(appPath, readInfo = defaultReadInfo) {
  let info;
  try {
    info = parseCodesignInfo(readInfo(appPath));
  } catch (error) {
    console.warn(`[build-mac] ⚠️ 无法读取 .app 的签名信息：${error.message}`);
    return { teamId: null, identifier: null, adhoc: true };
  }
  if (!info.teamId) {
    console.warn(
      `[build-mac] ⚠️ ${appPath} 是 ad-hoc 签名（TeamIdentifier 缺失）。\n` +
        `  后果：macOS 的屏幕录制授权绑定在代码需求上，ad-hoc 构建与系统里\n` +
        `  已授权的 Developer ID 记录**永远匹配不上**，录屏类技能（OpenScreen）\n` +
        `  会被 tccd 直接拒绝，且 macOS 15+ 不再允许应用主动弹窗 ⇒ 用户点了也不会生效。\n` +
        `  修法：装一个 Developer ID Application 证书，或显式设置 APPLE_SIGNING_IDENTITY。`,
    );
  }
  return info;
}

function defaultReadInfo(appPath) {
  try {
    // codesign 把 -d 的信息写到 stderr；非零退出也可能带完整信息。
    return execFileSync("codesign", ["-dv", "--verbose=4", appPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    return String(error?.stderr ?? "");
  }
}
