#!/usr/bin/env node
/**
 * Deprecate a release by rolling back the root updater manifest.
 *
 * When a bad version is shipped (e.g., 1.2.5 has a regression), running
 *   node scripts/deprecate-release.mjs --version 1.2.5 --to 1.2.4
 * will (on every configured mirror):
 *   1. Fetch every `latest-<target>.json` from
 *      `<prefix>/<good-version>/`
 *   2. Copy them to the root manifest location
 *      `<prefix>/latest-<target>.json`
 *   3. Set `x-amz-meta-deprecated: true` on every object under
 *      `<prefix>/<bad-version>/` so future audits can find it
 *
 * Multi-mirror semantics (v1.0.30+):
 *   - The primary mirror (config index 0) is required to succeed; if
 *     the rollback can't reach it, the deprecate fails (clients would
 *     continue pulling the bad version from the primary path).
 *   - Fallback mirror failures are warned but do not abort.
 *   - ⚠️ 2026-11-13 —— 这条策略与 `upload-release.mjs` **已不再一致**：
 *     上传侧改成了「所有镜像都没成功才中止」（主力是免费自建站，每月挂
 *     1~2 天 ⇒ 「主力失败就中止」会让备份白设）；**回滚侧保持原样**
 *     （回滚是「把坏版本从主力路径上摘掉」的补救动作，宁可大声失败）。
 *     ⇒ 待拍板：是否让回滚也改成「任一镜像成功即成立」。
 *   - The `<prefix>/<version>/` layout is identical across mirrors, so
 *     the same manifest body is replicated verbatim; the per-mirror
 *     copy in step 2 doesn't rewrite the `platforms.<triple>.url`
 *     field — clients reading a particular mirror's root manifest
 *     will see the bundles at that same mirror.
 *
 * Clients that have not yet upgraded to 1.2.5 will pull the new root
 * manifest on their next launch and stay on 1.2.4. Clients that already
 * updated will not auto-downgrade (Tauri 2 does not support auto-rollback)
 * but will be stopped at 1.2.4 if they reinstall or check from a fresh
 * install.
 *
 * S3 layout matches AIScreen — no channel segment in the path. The
 * `--channel` flag is kept for backwards compatibility but is ignored.
 *
 * Usage:
 *   node scripts/deprecate-release.mjs --version 1.2.5 --to 1.2.4
 *   node scripts/deprecate-release.mjs --version 1.2.5 --to 1.2.4 --dry-run
 *   node scripts/deprecate-release.mjs --version 1.2.5 --to 1.2.4 --no-mark  # skip metadata
 *
 * Exit codes:
 *   0 — success
 *   1 — invalid args
 *   2 — S3 not configured
 *   3 — no manifests found at --to version
 *   4 — copy failed on primary mirror
 */

import path from "node:path";
import { loadEnvVar } from "./lib/load-env.mjs";
import { buildKey, createS3Clients } from "./lib/s3-client.mjs";

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    version: null,
    to: null,
    channel: "latest", // deprecated; ignored in the S3 layout
    dryRun: false,
    mark: true,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--version" && args[i + 1]) {
      result.version = args[++i];
    } else if (a === "--to" && args[i + 1]) {
      result.to = args[++i];
    } else if (a === "--channel" && args[i + 1]) {
      // Kept for back-compat; channel no longer affects S3 layout.
      result.channel = args[++i];
    } else if (a === "--dry-run") {
      result.dryRun = true;
    } else if (a === "--no-mark") {
      result.mark = false;
    }
  }
  return result;
}

async function listManifests(client, bucket, versionPrefix) {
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
      if (obj.Key && obj.Key.endsWith(".json")) {
        out.push(obj.Key);
      }
    }
    token = res.NextContinuationToken;
  } while (token);
  return out;
}

async function fetchObject(client, bucket, key) {
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const bytes = await res.Body.transformToByteArray();
  return Buffer.from(bytes);
}

async function putObject(client, bucket, key, body, metadata) {
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: "application/json",
      Metadata: metadata,
    })
  );
}

async function listBadVersionObjects(client, bucket, versionPrefix) {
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
      if (obj.Key && !obj.Key.endsWith("/")) out.push(obj.Key);
    }
    token = res.NextContinuationToken;
  } while (token);
  return out;
}

async function copyObjectWithMetadata(client, bucket, sourceKey, destKey, metadata) {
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
 * Per-mirror rollback. Returns true on success, false on failure.
 * The caller decides whether the failure is fatal (primary) or just
 * a warning (fallback).
 */
async function rollbackMirror(mirror, { goodVersion, badVersion, dryRun, mark }) {
  const { client, config } = mirror;
  const label = config.label || config.bucket;
  const goodPrefix = `${config.prefix}/${goodVersion}/`;
  const badPrefix = `${config.prefix}/${badVersion}/`;
  const rootPrefix = `${config.prefix}/`;

  console.log(`[deprecate-release] [${label}] Bucket:  s3://${config.bucket}/`);
  console.log(`[deprecate-release] [${label}] Good:    ${goodPrefix}`);
  console.log(`[deprecate-release] [${label}] Bad:     ${badPrefix}`);
  console.log(`[deprecate-release] [${label}] Root:    ${rootPrefix}`);

  // 1. List manifests under good version
  const manifestKeys = await listManifests(client, config.bucket, goodPrefix);
  const rootManifests = manifestKeys.filter((k) => /\/latest-[^/]+\.json$/.test(k));
  if (rootManifests.length === 0) {
    throw new Error(
      `No latest-*.json manifests found under ${goodPrefix}`
    );
  }
  console.log(
    `[deprecate-release] [${label}] Found ${rootManifests.length} manifest(s) at ${goodVersion}`
  );

  // 2. Copy each manifest from <version>/latest-*.json to root/latest-*.json
  for (const sourceKey of rootManifests) {
    const fileName = path.basename(sourceKey);
    const destKey = `${rootPrefix}${fileName}`;
    if (dryRun) {
      console.log(`  [dry-run:${label}] Would copy s3://${config.bucket}/${sourceKey} → ${destKey}`);
      continue;
    }
    try {
      const body = await fetchObject(client, config.bucket, sourceKey);
      await putObject(client, config.bucket, destKey, body, {
        deprecated: "false",
        rolledBackFrom: badVersion,
      });
      console.log(`  [copy:${label}] ${fileName}: ${goodPrefix}${fileName} → ${destKey}`);
    } catch (error) {
      throw new Error(`Failed to copy ${sourceKey}: ${error.message}`);
    }
  }

  // 3. Mark the bad version's objects with deprecated metadata
  if (mark) {
    console.log(`[deprecate-release] [${label}] Marking ${badVersion} objects as deprecated...`);
    const badObjects = await listBadVersionObjects(client, config.bucket, badPrefix);
    for (const objKey of badObjects) {
      if (dryRun) {
        console.log(`  [dry-run:${label}] Would mark s3://${config.bucket}/${objKey}`);
        continue;
      }
      try {
        await copyObjectWithMetadata(
          client,
          config.bucket,
          objKey,
          objKey,
          {
            deprecated: "true",
            deprecatedAt: new Date().toISOString(),
            rolledBackTo: goodVersion,
          }
        );
        console.log(`  [mark:${label}] ${objKey}`);
      } catch (error) {
        console.warn(
          `  [warn:${label}] Failed to mark ${objKey}: ${error.message} (continuing)`
        );
      }
    }
  }
}

async function main() {
  const args = parseArgs();
  if (!args.version || !args.to) {
    console.error(
      "Usage: node scripts/deprecate-release.mjs --version <bad> --to <good> [--dry-run] [--no-mark]"
    );
    process.exit(1);
  }

  if (args.version === args.to) {
    console.error("[deprecate-release] --version and --to must differ.");
    process.exit(1);
  }

  const mirrors = await createS3Clients();
  if (mirrors.length === 0 || mirrors.every((m) => m.dryRun)) {
    console.error(
      "[deprecate-release] No S3 mirrors configured — cannot deprecate."
    );
    process.exit(2);
  }
  if (args.dryRun) {
    console.log("[deprecate-release] Dry-run mode — no changes will be made.");
  }
  console.log(
    `[deprecate-release] Rolling back across ${mirrors.length} mirror(s): ${args.version} → ${args.to}`
  );

  // Per-mirror rollback. Primary (index 0) failure → exit 4; fallback
  // failures → warn and continue (matches upload-release.mjs policy).
  let primaryFailed = false;
  for (let i = 0; i < mirrors.length; i++) {
    const m = mirrors[i];
    const label = m.config.label || m.config.bucket;
    try {
      await rollbackMirror(m, {
        goodVersion: args.to,
        badVersion: args.version,
        dryRun: args.dryRun,
        mark: args.mark,
      });
    } catch (error) {
      if (i === 0) {
        console.error(
          `[deprecate-release] PRIMARY mirror (${label}) failed: ${error.message}`
        );
        primaryFailed = true;
        // Don't abort immediately — give fallback mirrors a chance so
        // we can still roll back at least one path before failing.
      } else {
        console.warn(
          `[deprecate-release] [warn] Fallback mirror (${label}) failed: ${error.message} — continuing.`
        );
      }
    }
  }
  if (primaryFailed) {
    console.error(
      "[deprecate-release] ABORT: primary mirror rollback failed. Clients on the primary path will continue pulling the bad version."
    );
    process.exit(4);
  }

  console.log(
    `[deprecate-release] Done. Root manifest now points clients at ${args.to}.`
  );
}

main().catch((error) => {
  console.error("[deprecate-release] Error:", error.message);
  if (error.stack) console.error(error.stack);
  process.exit(2);
});
