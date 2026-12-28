#!/usr/bin/env node
/**
 * Print the resolved update endpoints + publish topology given current env.
 *
 * ⭐ 2026-11-13 重写：**两种后端、两种公共 URL 形态**，单一 BASE_URL 已经不够用。
 *
 *   · 七牛云（**主力**，唯一的 S3 后端）：桶 `ddn-hub` **绑定域名** `s3.limschain.com`
 *     ⇒ 公共地址里**没有桶名** ⇒ `https://s3.limschain.com/clawdao/...`
 *     ⇒ `https://s3.limschain.com/ddn-hub/...` **永远 404**（实测）
 *     ⇒ **上传**仍走七牛原生 S3 端点（path-style `/ddn-hub/<key>`）
 *   · GitHub Pages（**末位兜底**）：清单在 `clawdao/clawdao-releases` 仓库根，
 *     不走 S3（由 publish-clawdao-releases.mjs git push）
 *   · s3.ddn.net（**第一备选**，自建 MinIO，仍在用）：path-style，公共地址带桶名
 *     `https://s3.ddn.net/ddn-hub/clawdao/...`
 *
 * 所以本工具同时打印两组信息：
 *   ① **客户端拉清单**的地址（= `plugins.updater.endpoints[]`，编译进二进制）
 *   ② **发布（上传）**的拓扑（每个 S3 镜像的 API endpoint ↔ 公共读基址）
 *
 * Useful for verifying channel routing before kicking off a multi-hour
 * `tauri build`. Does not modify tauri.conf.json.
 *
 * Usage:
 *   node scripts/lib/verify-update-endpoint.mjs
 *   CLAWDAO_UPDATE_MIRRORS=https://s3.limschain.com/clawdao \
 *     node scripts/lib/verify-update-endpoint.mjs
 *
 * Exit codes:
 *   0 — printed
 */

import { loadEnvVar } from "./load-env.mjs";
import { resolveS3MirrorConfigs } from "./s3-client.mjs";

/**
 * 内置默认端点（与 inject-update-endpoint.mjs 的 DEFAULT_MIRRORS 保持一致，顺序也一致）。
 * ⚠️ 七牛云绑定域名的地址**没有桶名**；s3.ddn.net 是 path-style（**带桶名**）；
 * GH Pages 的清单在**仓库根**。
 */
const DEFAULT_MIRRORS = [
  "https://s3.limschain.com/clawdao",
  "https://s3.ddn.net/ddn-hub/clawdao",
  "https://clawdao.github.io/clawdao-releases",
];

function stripTrailingSlash(value) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

const rawMirrors = loadEnvVar("CLAWDAO_UPDATE_MIRRORS");
const mirrors = (rawMirrors && rawMirrors.trim()
  ? rawMirrors.split(",").map((s) => s.trim()).filter(Boolean)
  : DEFAULT_MIRRORS
).map(stripTrailingSlash);

const sampleTargets = [
  "darwin-aarch64",
  "darwin-x86_64",
  "linux-x86_64",
  "windows-x86_64",
  "windows-aarch64",
];

console.log("[verify-update-endpoint] ① 客户端拉清单的地址（= tauri.conf.json 的 endpoints[]）");
console.log(`   镜像数：${mirrors.length}（顺序 = Tauri 2 的尝试顺序，404 会跳过继续下一个）`);
for (const target of sampleTargets) {
  console.log(`   [${target}]`);
  for (const m of mirrors) {
    console.log(`       ${m}/latest-${target}.json`);
  }
}

console.log("");
console.log("[verify-update-endpoint] ② 发布（上传）拓扑 —— S3 API 端点 ↔ 公共读基址");
let s3Configs = [];
try {
  s3Configs = resolveS3MirrorConfigs();
} catch (error) {
  console.log(`   ⚠️ 解析失败：${error.message}`);
}
for (const cfg of s3Configs) {
  const label = cfg.label || cfg.bucket;
  console.log(`   [${label}] ${cfg.configured ? "✅ 已配置" : "⛔ 未配置"}`);
  console.log(`       上传 endpoint(S3 API) : ${cfg.endpoint || "(AWS 默认)"}`);
  console.log(`       公共读 publicBaseUrl  : ${cfg.publicBaseUrl || "(未设置 ⇒ 走硬编码兜底)"}`);
  console.log(`       bucket / prefix       : ${cfg.bucket} / ${cfg.prefix}`);
  if (!cfg.configured && cfg.reason) console.log(`       原因：${cfg.reason}`);
}

console.log("");
console.log("[verify-update-endpoint] 源值：");
console.log(
  "  CLAWDAO_UPDATE_MIRRORS = " + (rawMirrors || "(未设置，用内置默认)")
);
console.log(
  "  CLAWDAO_UPDATE_URL    = " +
    (loadEnvVar("CLAWDAO_UPDATE_URL") || "(未设置 ⇒ 用主镜像的 publicBaseUrl)")
);

console.log("");
console.log("[verify-update-endpoint] 期望的 S3 key（七牛云 bucket 内）与 GitHub Pages 布局：");
console.log("  S3 清单   : <bucket>/clawdao/latest-<target>.json");
console.log("  S3 每版本 : <bucket>/clawdao/<version>/latest-<target>.json");
console.log("  S3 产物   : <bucket>/clawdao/<version>/<file>");
console.log("  GH Pages  : 仓库根 latest-<target>.json + bundles/<version>/<file>（由 publish-clawdao-releases.mjs 推送）");
