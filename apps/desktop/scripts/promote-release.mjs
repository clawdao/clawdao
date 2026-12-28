#!/usr/bin/env node
/**
 * Promote a released version's updater manifest to the **root** manifest.
 *
 * ── 为什么需要这个命令（plan 161 §6.1 / §6.2）────────────────────────────
 *   Tauri 2 客户端只认**根清单**（`<prefix>/latest-<target>.json`）——
 *   它是 `plugins.updater.endpoints[]` 指向的唯一入口。
 *   ⇒ 根清单一变，**全体用户**立刻收到更新提示。
 *
 *   plan 161 的裁决：**「发布 ≠ 全量」**。
 *   所以 `generate-manifest` 默认**不**上传根清单（见其 `--promote` 开关）；
 *   官网 publish + 灰度放量跑完之后，才由本命令把**已签名**的每版本清单
 *   **复制**到根路径 ⇒ 老客户端（没有控制面能力的那些）才开始更新。
 *
 * ── 为什么「复制」而不是「重新生成」 ────────────────────────────────────
 *   清单里的 `signature` 是 minisign 对**产物**的签名。
 *   提升只是换个位置，正文**逐字不变** ⇒
 *   **提升者不需要 minisign 私钥**（私钥只留在 CI）。
 *
 * ── 多镜像语义 ──────────────────────────────────────────────────────────
 *   每个镜像各写各的根路径（key 形态一致：`<prefix>/latest-<target>.json`）。
 *   失败策略**复用** `lib/s3-client.mjs` 的 `judgeMirrorUploadOutcome`
 *   （与 upload-release / generate-manifest 同一份判定，**不另立一套**）：
 *     · 至少一个镜像成功 ⇒ 成立（其余告警）
 *     · 一个都没成功 ⇒ 中止（退出码 4）
 *   ⚠️ 与 `deprecate-release.mjs` 的差异是有意的：
 *     回滚侧是「主力失败就大声失败」（宁可吵），提升侧是「有一站成功即可」
 *     （提升失败的后果是**少一批用户**拿到更新，不是拿到坏版本）。
 *
 * ── 用法 ────────────────────────────────────────────────────────────────
 *   node scripts/promote-release.mjs --version 1.0.38
 *   node scripts/promote-release.mjs --version 1.0.38 --targets darwin-aarch64
 *   node scripts/promote-release.mjs --version 1.0.38 --dry-run
 *
 * ── 退出码 ──────────────────────────────────────────────────────────────
 *   0 — 成功（至少一个镜像提升成功）
 *   1 — 参数错误
 *   2 — 没有配置任何可用的 S3 镜像
 *   3 — 该版本下找不到任何清单（没发版 / 版本号写错）
 *   4 — 所有镜像都提升失败
 *   5 — 内部错误（不该发生）
 */

import path from "node:path";
import {
  createS3Clients,
  judgeMirrorUploadOutcome,
} from "./lib/s3-client.mjs";
import {
  parseTargetFilter,
  planPromotion,
  selectManifestFiles,
} from "./lib/manifest-promotion.mjs";

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    version: null,
    targets: null,
    dryRun: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--version" && args[i + 1]) {
      result.version = args[++i];
    } else if (a === "--targets" && args[i + 1]) {
      result.targets = args[++i];
    } else if (a === "--dry-run") {
      result.dryRun = true;
    }
  }
  return result;
}

/** 列出 `<prefix>/<version>/` 下的清单文件名（`latest-*.json`）。 */
async function listVersionManifests(client, bucket, versionPrefix) {
  const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  const out = [];
  let token;
  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: versionPrefix,
        ContinuationToken: token,
      })
    );
    for (const obj of res.Contents || []) {
      if (!obj.Key || obj.Key.endsWith("/")) continue;
      const name = path.basename(obj.Key);
      if (!/^latest-.+\.json$/.test(name)) continue;
      out.push(name);
    }
    token = res.NextContinuationToken;
  } while (token);
  return out;
}

/** 复制对象（提升 = 换位置，正文不变）。 */
async function copyManifest(client, bucket, sourceKey, destKey, metadata) {
  const { CopyObjectCommand } = await import("@aws-sdk/client-s3");
  await client.send(
    new CopyObjectCommand({
      Bucket: bucket,
      Key: destKey,
      CopySource: `/${bucket}/${sourceKey}`,
      Metadata: metadata,
      MetadataDirective: "REPLACE",
      ContentType: "application/json",
    })
  );
}

/**
 * 单镜像提升。返回 `{ label, ok }` 或 `{ label, notConfigured: true }`；
 * 失败直接抛（外层 allSettled 捕获 ⇒ 判定为该镜像失败）。
 */
async function promoteMirror(mirror, { version, targets, dryRun }) {
  const { client, config } = mirror;
  const label = config.label || config.bucket;
  if (mirror.dryRun || !client) {
    return {
      label,
      notConfigured: true,
      reason: mirror.config?.reason || "未配置凭据",
    };
  }

  const versionPrefix = `${config.prefix}/${version}/`;
  const fileNames = await listVersionManifests(client, config.bucket, versionPrefix);
  const selected = selectManifestFiles(fileNames, targets);
  if (selected.length === 0) {
    const error = new Error(
      fileNames.length === 0
        ? `No latest-*.json manifests found under s3://${config.bucket}/${versionPrefix}`
        : `No manifest matches --targets (${targets.join(", ")}) under s3://${config.bucket}/${versionPrefix}`
    );
    // ⭐ 区分「没发版 / 版本号写错」与「镜像挂了」——
    //   前者要退出码 3，后者是 4。别把两种失败混成一个。
    error.code = "NO_MANIFESTS";
    throw error;
  }

  const plan = planPromotion({ fileNames: selected, version });
  for (const entry of plan) {
    const sourceKey = entry.sourceKeyFor(config.prefix);
    const destKey = entry.destKeyFor(config.prefix);
    if (dryRun) {
      console.log(
        `  [dry-run:${label}] s3://${config.bucket}/${sourceKey} → s3://${config.bucket}/${destKey}`
      );
      continue;
    }
    await copyManifest(client, config.bucket, sourceKey, destKey, {
      promotedFrom: version,
      promotedAt: new Date().toISOString(),
    });
    console.log(`  [promote:${label}] s3://${config.bucket}/${sourceKey} → ${destKey}`);
  }
  return { label, ok: true };
}

async function main() {
  const args = parseArgs();
  if (!args.version) {
    console.error(
      "Usage: node scripts/promote-release.mjs --version <x.y.z> [--targets <triple,...>] [--dry-run]"
    );
    process.exit(1);
  }

  let targets = null;
  try {
    targets = parseTargetFilter(args.targets);
  } catch (error) {
    console.error(`[promote-release] ${error.message}`);
    process.exit(1);
  }

  const mirrors = await createS3Clients();
  const configured = mirrors.filter((m) => !m.dryRun);
  if (configured.length === 0) {
    console.error(
      "[promote-release] 没有可用的 S3 镜像（凭据未配置）—— 无法提升。配置 CLAWDAO_S3_MIRRORS_JSON 或 CLAWDAO_AWS_* 后重试。"
    );
    process.exit(2);
  }
  if (args.dryRun) {
    console.log("[promote-release] Dry-run 模式 —— 不会真的改动任何对象。");
  }
  console.log(
    `[promote-release] 提升 v${args.version} → 根清单（${configured.length} 个镜像）` +
      (targets ? `，仅限 targets: ${targets.join(", ")}` : "，全部 targets")
  );

  const results = await Promise.allSettled(
    mirrors.map((m) =>
      promoteMirror(m, { version: args.version, targets, dryRun: args.dryRun })
    )
  );

  const verdict = judgeMirrorUploadOutcome(results, mirrors);
  for (const f of verdict.failures) {
    console.error(`[promote-release] 镜像 ${f.label} 提升失败: ${f.message}`);
  }
  for (const n of verdict.notConfigured) {
    console.warn(`[promote-release] 镜像 ${n.label} 未配置凭据 —— 本次未提升到它。`);
  }

  if (verdict.succeeded === 0) {
    // ⭐ 全员都因为「没有清单」而失败 ⇒ 版本号写错 / 没发版 ⇒ 退出码 3。
    const allNoManifests =
      verdict.failures.length > 0 &&
      results.every(
        (r) => r?.status === "rejected" && r.reason?.code === "NO_MANIFESTS"
      );
    if (allNoManifests) {
      console.error(
        `[promote-release] 版本 v${args.version} 下**没有**任何清单 —— 请确认该版本已发版（每版本清单已上传）。`
      );
      process.exit(3);
    }
    console.error(
      "[promote-release] 所有镜像都提升失败 —— 根清单保持原样（客户端仍停留在上一个全量版本）。"
    );
    process.exit(4);
  }

  console.log(
    `[promote-release] ✅ 提升完成：根清单现在指向 v${args.version}` +
      (verdict.missing.length > 0
        ? `（⚠️ ${verdict.missing.join(", ")} 上**没有**提升 —— 落到那些镜像的客户端仍拿旧版。）`
        : "")
  );
}

main().catch((error) => {
  console.error("[promote-release] Error:", error.message);
  if (error.stack) console.error(error.stack);
  process.exit(5);
});
