#!/usr/bin/env node
/**
 * Inject update server mirror URLs into tauri.conf.json at build time.
 *
 * ⚠️ 2026-10-01（clawdao plan 065 Δ105）**修正本文件的描述** ——
 * 下面这段「占位符」说法是**过时的**，实现早就不这么做了。
 *
 * 实际行为：`expandMirrorPlaceholder()` 用正则**整体替换 `plugins.updater.endpoints[]`
 * 整个数组**，而不是去展开某个 `{{CLAWDAO_UPDATE_MIRRORS}}` 占位符。
 * 两个直接后果：
 *   1. 提交态的 `tauri.conf.json` 里**本来就写着已解析的镜像 URL**，
 *      这是**正常且无害**的 —— 反正每次构建都会被整体覆盖。
 *      （曾有一条测试断言这里「必须含占位符」，是**陈旧测试**，已删。）
 *   2. 曾声明过 `const PLACEHOLDER = "{{CLAWDAO_UPDATE_MIRRORS}}"`，但**全文件从未使用**
 *      —— 纯死代码，已删。
 *
 * ## Multi-mirror design (v1.0.30+)
 *
 * Tauri 2's `tauri-plugin-updater` natively supports an ordered list of
 * `endpoints[]`; the runtime tries them in sequence and falls back to
 * the next on HTTP error / timeout (see https://v2.tauri.app/plugin/updater/).
 * Each build resolves the mirror list (priority: process.env > .env* files)
 * and **rewrites the whole array** to N full manifest URL templates.
 *
 * ⚠️ 2026-11-13：**内置默认镜像按「两种后端形态」选定**（实测取证）：
 *   · 七牛云：桶 `ddn-hub` **绑定域名** `s3.limschain.com`
 *     ⇒ 公共地址里**没有桶名** ⇒ `s3.limschain.com/clawdao/...` 才是对的，
 *       而 `s3.limschain.com/ddn-hub/...` **永远 404**（实测）。
 *   · GitHub Pages：`clawdao.github.io/clawdao-releases` 是独立基础设施兜底，
 *     清单在**仓库根**（`latest-<target>-<arch>.json`），产物在 `bundles/<version>/`
 *     ⇒ 没有 `clawdao/` 这一层（由 publish-clawdao-releases.mjs 带 `--promote` 写入）。
 *
 * ⭐ 2026-12-28：默认清单 = **主 + 第一备选 + 末位兜底**（顺序 = 尝试顺序）：
 *
 *   Mirror 1 (primary):        S3 limschain.com（七牛云绑定域名）—
 *                               `https://s3.limschain.com/clawdao/...`
 *                               桶 `ddn-hub` + 前缀 `clawdao/`（**桶名不体现在公共 URL 里**）。
 *   Mirror 2 (first fallback): S3 ddn.net（自建 MinIO，仍在用）—
 *                               `https://s3.ddn.net/ddn-hub/clawdao/...`
 *                               path-style：**公共地址里有桶名**，与七牛云形态不同。
 *   Mirror 3 (last resort):    GitHub Pages（`clawdao/clawdao-releases` 仓库）—
 *                               `https://clawdao.github.io/clawdao-releases/latest-<target>-<arch>.json`
 *                               产物地址在清单里指向 `.../bundles/<version>/<file>`。
 *
 * ## Env var format
 *
 *   CLAWDAO_UPDATE_MIRRORS=<url1>,<url2>,<url3>
 *
 * The script appends `/latest-{{target}}-{{arch}}.json` to each base
 * URL to form the complete Tauri endpoint template. For example:
 *
 *   CLAWDAO_UPDATE_MIRRORS=https://s3.limschain.com/clawdao,https://clawdao.github.io/clawdao-releases
 *
 * expands to:
 *
 *   "endpoints": [
 *     "https://s3.limschain.com/clawdao/latest-{{target}}-{{arch}}.json",
 *     "https://clawdao.github.io/clawdao-releases/latest-{{target}}-{{arch}}.json"
 *   ]
 *
 * The order is the order Tauri 2 tries them at startup (mirror 1 first).
 * To add a third mirror, append a third URL to the env var — no code
 * change to the runtime updater is needed.
 *
 * ## Resolution priority
 *
 *   1. CLAWDAO_UPDATE_MIRRORS env var (comma-separated list)
 *      —— **原样使用**，不追加任何内置镜像（用户显式配置优先）。
 *   2. CLAWDAO_UPDATE_BASE_URL legacy env var (single mirror)
 *      —— ⭐ 2026-11-03：**追加内置兜底镜像**（去重）⇒ 至少两个端点。
 *        旧行为是「只返回一个端点」⇒ 1 元素的 `endpoints[]` ⇒
 *        Tauri 2 **完全不 fallback** ⇒ 那一个端点挂了自动更新就彻底断。
 *   3. Built-in DEFAULT_MIRRORS (zero-config dev: S3 + GH Pages)
 *
 * The legacy fallback (#2) is what keeps pre-v1.0.30 .env files
 * building without forcing every dev to migrate to the new var name.
 * A 1-element mirror list implicitly disables the fallback (Tauri 2
 * only falls back if there are 2+ endpoints), which is the right
 * behavior for the single-mirror legacy use case.
 *
 * ## Why not per-mirror env vars?
 *
 * Earlier design (v1.0.30 Wave 1) had separate CLAWDAO_UPDATE_MIRROR_1
 * and CLAWDAO_UPDATE_MIRROR_2. That was over-engineering: in practice
 * mirrors are switched together (e.g. dev → local MinIO replaces both
 * at once; staging replaces both with staging URLs). A single
 * comma-separated var matches the actual usage pattern and avoids the
 * two-line copy-paste in every new dev's .env.
 *
 * ## Source of truth
 *
 * `tauri.conf.json` IS the source of truth. It is committed to git
 * **with the placeholders still present** (e.g.
 * `"{{CLAWDAO_UPDATE_MIRRORS}}/latest-{{target}}-{{arch}}.json"`).
 * Each build reads it, substitutes the env-derived values, and writes
 * the resolved form back. The `expandMirrorPlaceholder()` function
 * only touches the `endpoints` array — all other fields (bundle
 * resources, createUpdaterArtifacts, beforeBuildCommand, CSP, etc.)
 * are preserved across builds.
 *
 * ## Defaults (when env not set)
 *
 *   [https://s3.limschain.com/clawdao,
 *    https://s3.ddn.net/ddn-hub/clawdao,
 *    https://clawdao.github.io/clawdao-releases]
 *
 *   ⚠️ 2026-12-28：**主 = 七牛云（绑定域名）**，**第一备选 = s3.ddn.net**（自建 MinIO，
 *     仍在用；公共地址是 path-style，带桶名），**末位兜底 = GitHub Pages**。
 *     两个 S3 的路径形态不同：七牛云是 `/<prefix>`；ddn.net 是 `/<bucket>/<prefix>`；
 *     GH Pages 清单在仓库根、没有 `clawdao/` 这一层。
 *     仓库里提交的 `.env.production` 也显式写了同一组 ⇒ 零配置与有配置一致。
 *
 * Usage:
 *   # from beforeBuildCommand (cwd = apps/desktop):
 *   node scripts/lib/inject-update-endpoint.mjs
 *
 * Exit codes:
 *   0 — success
 *   1 — tauri.conf.json not found
 *   2 — JSON parse / write error
 *   3 — endpoint validation failed (no manifest URL after injection)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvVar } from "./load-env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");
// apps/desktop/src-tauri/tauri.conf.json
const tauriConfPath = path.join(workspaceRoot, "src-tauri", "tauri.conf.json");

// ⚠️ Δ105：原来这里有 `const PLACEHOLDER = "{{CLAWDAO_UPDATE_MIRRORS}}"` ——
//   **全文件从未使用**（实现改成整体替换 endpoints 数组了），是纯死代码，已删。
//   留着它会让读代码的人以为「配置里应该有个占位符」，正是那条陈旧测试的来源。
const ENV_MIRRORS = "CLAWDAO_UPDATE_MIRRORS";
const LEGACY_BASE_URL_KEY = "CLAWDAO_UPDATE_BASE_URL";

/**
 * Built-in default mirror list. New dev environments get the S3 +
 * GitHub Pages pairing without needing any .env config. Override by
 * setting CLAWDAO_UPDATE_MIRRORS in your .env.
 *
 * ⚠️ 2026-12-28 —— 默认值按**「主 = 七牛云、第一备选 = s3.ddn.net、末位兜底 = GitHub Pages」**排：
 *   主 = s3.limschain.com/clawdao
 *        （七牛云绑定域名 ⇒ **桶名不在路径里**；
 *          `s3.limschain.com/ddn-hub/...` 永远 404 —— 实测）
 *   第一备选 = s3.ddn.net/ddn-hub/clawdao
 *        （自建 MinIO，仍在用；path-style ⇒ 公共地址**带桶名**。
 *          两个 S3 镜像内容相同 ⇒ 任一可用即可更新）
 *   末位兜底 = clawdao.github.io/clawdao-releases
 *        （GitHub Pages，独立基础设施；清单在仓库根
 *          `latest-<target>-<arch>.json`，由 publish-clawdao-releases.mjs
 *          带 `--promote` 时写入）
 * ⚠️ 顺序的代价（已查证）：tauri-plugin-updater 2.10.1 的 `Config`
 *   **没有 timeout 字段**（只有 active/endpoints/pubkey/dialog/windows）
 *   ⇒ 主力站挂掉时，客户端要先等一次 **TCP connect 超时**（macOS ~75s）
 *   才会落到备站。插件内部循环在传输层错误后**会继续试下一个端点**
 *   ⇒ 结果是「能更新，但慢」而不是「不能更新」。
 *   ⛔ 不要在 Rust 层给 `updater.check()` 套超时 —— 那会把整个 check 掐掉，
 *      **连带干掉镜像 fallback**。
 */
const DEFAULT_MIRRORS = [
  "https://s3.limschain.com/clawdao",
  "https://s3.ddn.net/ddn-hub/clawdao",
  "https://clawdao.github.io/clawdao-releases",
];

function stripTrailingSlash(value) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

/**
 * Resolve the effective mirror list. See the file header's
 * "Resolution priority" section for the full order. Returns a non-empty
 * array of base URLs (no trailing slash); the caller appends the
 * manifest filename template.
 */
function resolveMirrors() {
  const raw = loadEnvVar(ENV_MIRRORS);
  if (raw && raw.trim()) {
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  // Legacy back-compat: a single-mirror .env (CLAWDAO_UPDATE_BASE_URL).
  //
  // ⭐⭐ 2026-11-03 —— **不再把它当成「只有一个端点」**。
  //   旧行为直接返回 `[legacy]` ⇒ 1 元素的 `endpoints[]` ⇒
  //   Tauri 2 **完全不会 fallback**（插件只在 ≥2 个端点时才会尝试下一个）
  //   ⇒ 那个端点一挂，自动更新就彻底断掉。
  //   真机事故就是被这条坑到的：旧镜像域名整域停服后，配着 legacy 单端点的
  //   构建一个备用镜像都没有 ⇒ 每次启动弹「更新出错」。
  //
  //   ⇒ 现在：**legacy 端点 + 内置兜底镜像**（去重）⇒ 至少两个端点 ⇒
  //     「只要有一个可用即可」。
  //   ⚠️ 想**只**用一个端点（比如本地 MinIO，不想被 GitHub 兜底）？
  //     用 `CLAWDAO_UPDATE_MIRRORS` 显式写单个值 —— 那条路径是**原样**使用、
  //     不追加兜底（用户显式配置优先）。
  const legacy = loadEnvVar(LEGACY_BASE_URL_KEY);
  if (legacy && legacy.trim()) {
    const primary = legacy.trim();
    return [primary, ...DEFAULT_MIRRORS.filter((m) => m !== primary)];
  }
  return DEFAULT_MIRRORS;
}

/**
 * Expand the `{{CLAWDAO_UPDATE_MIRRORS}}` placeholder inside
 * `plugins.updater.endpoints[]` into N entries — one per mirror —
 * each being a complete manifest URL template.
 *
 * This function only touches the `endpoints` array; all other fields
 * of tauri.conf.json are preserved byte-for-byte across builds. The
 * regex match on `"endpoints": [...]` is greedy within the array
 * (matches the closing `]`), which is correct because JSON doesn't
 * allow nested `[]` inside string values without escaping, and the
 * endpoints array is always a flat string array in this config.
 */
/**
 * 把 `plugins.updater.endpoints[]` **整个数组**替换成给定镜像解析出的 manifest 模板。
 *
 * ⚠️ Δ105：**纯函数，已导出**。原先它只在 `main()` 内部用，而 `main()` 在 import 时
 *   就无条件执行（无 `import.meta.main` 守卫）—— 那意味着**测试无法 import 这个模块**
 *   来验证它，只能退而「读源码做正则」，于是写出了一条断言已废弃设计的**陈旧测试**。
 *   导出 + 守卫之后，测试可以直接调真函数（见 mirrors.test.mjs）。
 *
 * 形态是**整体替换**而不是「展开占位符」：所以提交态的 `tauri.conf.json`
 * 里写没写占位符都无所谓，每次构建都会被覆盖。
 */
export function expandMirrorPlaceholder(jsonString, mirrors) {
  const newEntries = mirrors.map(
    (m) => `"${stripTrailingSlash(m)}/latest-{{target}}-{{arch}}.json"`
  );
  return jsonString.replace(
    /("endpoints"\s*:\s*)\[[\s\S]*?\]/,
    `$1[${newEntries.join(", ")}]`
  );
}

function main() {
  if (!fs.existsSync(tauriConfPath)) {
    console.error(
      `[inject-update-endpoint] tauri.conf.json not found at ${tauriConfPath}`
    );
    process.exit(1);
  }

  const mirrors = resolveMirrors();
  if (mirrors.length === 0) {
    // Should be impossible — DEFAULT_MIRRORS guarantees ≥ 2 — but
    // be defensive: an empty endpoints[] is a silent auto-update
    // kill (Tauri returns Error::EmptyEndpoints and the user's
    // updater dialog never fires). Loud failure here is correct.
    console.error(
      "[inject-update-endpoint] FATAL: resolved 0 mirrors (env var empty + defaults empty). Set CLAWDAO_UPDATE_MIRRORS in .env."
    );
    process.exit(3);
  }

  // Source of truth: tauri.conf.json itself. We re-read the file and
  // substitute the endpoints array, so re-injecting with a different env
  // on the next build just works. All other fields the developer added
  // (new bundle resources, createUpdaterArtifacts, beforeBuildCommand
  // changes, CSP, etc.) are preserved across builds because we only touch
  // the endpoints array — we no longer rewrite the whole JSON document.
  //
  // ⚠️ Δ105：原文写的是「The placeholders are committed」——
  //   那是从「展开占位符」时代留下的说法，现已不成立（我们整体替换数组）。
  //   提交态里写没写占位符都**不影响正确性**。
  const template = fs.readFileSync(tauriConfPath, "utf8");

  let updated;
  try {
    updated = expandMirrorPlaceholder(template, mirrors);
  } catch (error) {
    console.error(
      `[inject-update-endpoint] Failed to substitute placeholders: ${error.message}`
    );
    process.exit(2);
  }

  // Validate JSON is still well-formed before writing.
  let parsed;
  try {
    parsed = JSON.parse(updated);
  } catch (error) {
    console.error(
      `[inject-update-endpoint] Substituted JSON is invalid: ${error.message}`
    );
    process.exit(2);
  }

  // Sanity check: after injection, `endpoints` must contain at least
  // one entry that references a manifest URL. An empty `endpoints: []`
  // is valid for an intentional dev build (no updater), but is a silent
  // footgun for any release build: the resulting binary ships with no
  // updater URL, Tauri returns `Error::EmptyEndpoints`, the Rust
  // `is_soft_no_update` short-circuits the check to "up to date", and
  // the user never sees an update dialog — even when the S3 manifest
  // has a newer release waiting.
  //
  // Set `CLAWDAO_SKIP_UPDATER_ENDPOINT_CHECK=1` to opt out (e.g. for
  // an intentional dev build with no updater).
  if (process.env.CLAWDAO_SKIP_UPDATER_ENDPOINT_CHECK !== "1") {
    const endpoints = parsed?.plugins?.updater?.endpoints;
    const hasManifestUrl =
      Array.isArray(endpoints) &&
      endpoints.length > 0 &&
      endpoints.every((e) => typeof e === "string" && /manifest|latest-|\.json/.test(e));
    if (!hasManifestUrl) {
      console.error(
        `[inject-update-endpoint] FATAL: plugins.updater.endpoints resolved to a non-manifest value: ${JSON.stringify(endpoints)}`
      );
      console.error(
        "  A release build with an empty / non-manifest updater endpoint will silently fail auto-update."
      );
      console.error(
        "  The binary ships with no updater URL, Tauri returns Error::EmptyEndpoints, and the Rust is_soft_no_update short-circuit paints a misleading '已是最新版本' dialog even when S3 has a newer release."
      );
      console.error(
        "  Fix: restore the placeholder in tauri.conf.json, e.g.:"
      );
      console.error(
        '    "endpoints": [\n      "{{CLAWDAO_UPDATE_MIRRORS}}/latest-{{target}}-{{arch}}.json"\n    ]'
      );
      console.error(
        "  To opt out for an intentional dev build, set CLAWDAO_SKIP_UPDATER_ENDPOINT_CHECK=1."
      );
      process.exit(3);
    }
  }

  // 内容没变就别写：本脚本每个 arch 的 beforeBuildCommand 都跑一次，无条件
  // 写会把 tauri.conf.json 的 mtime 一路顶到"最后一次构建"，而 skip-if-already-built
  // 正是拿它当"进包源文件"比新鲜度的（lib/release-artifacts.mjs）—— 那样 arm64
  // 打完包、x64 一跑就立刻把 arm64 判成过期，每次 build 都变成全量重打。
  if (updated === template) {
    console.log("[inject-update-endpoint] tauri.conf.json 已是目标内容 — 不写盘");
  } else {
    fs.writeFileSync(tauriConfPath, updated, "utf8");
  }

  console.log(`[inject-update-endpoint] Injected ${mirrors.length} mirror(s):`);
  for (const m of mirrors) {
    console.log(`  - ${stripTrailingSlash(m)}`);
  }
  // The manifest URL is `<base>/latest-{{target}}-{{arch}}.json`. `<target>`
  // and `{{arch}}` are Tauri runtime template vars, resolved per-host
  // (e.g. `darwin-aarch64` on M-series Macs).
  console.log(
    `[inject-update-endpoint] Resolved manifest URLs (Tauri tries in order, falls back on error):`
  );
  for (const m of mirrors) {
    console.log(`  - ${stripTrailingSlash(m)}/latest-<target>-<arch>.json`);
  }
}

// ⚠️ Δ105：加了 `import.meta.main` 守卫。
//   原来是无条件 `main()`，于是**任何 import 都会真的去改 tauri.conf.json**
//   （那正是测试不敢 import、只能读源码做正则的原因）。
//   作为脚本被 `node <file>` 运行时 `import.meta.main` 为 true，行为**不变**；
//   被 import 时则只拿到导出、不产生副作用。
//   已确认两处调用方（`dev-server.mjs` 的 `execSync`、`build-mac.mjs` 的
//   `tauri build` 的 beforeBuildCommand）都是**以进程方式运行**，没有 import 它。
if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(
      `[inject-update-endpoint] Unexpected error: ${error.message}`
    );
    process.exit(2);
  }
}
