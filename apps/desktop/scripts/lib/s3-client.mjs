#!/usr/bin/env node
/**
 * Shared S3 client factory for release scripts.
 *
 * Used by:
 *   - scripts/upload-release.mjs
 *   - scripts/generate-manifest.mjs
 *   - scripts/deprecate-release.mjs
 *   - scripts/publish-clawdao-releases.mjs (uses git client, not S3)
 *
 * Two flavors are exported:
 *   - createS3Client()  → single S3 client (legacy, single-mirror mode).
 *                         Still the default when CLAWDAO_S3_MIRRORS_JSON
 *                         is unset, so single-mirror .env / dev workflows
 *                         keep working unchanged.
 *   - createS3Clients() → array of { client, config } objects, one per
 *                         configured mirror. Used by multi-mirror
 *                         release flows (v1.0.30+). Always returns at
 *                         least 1 entry; falls back to single-mirror
 *                         semantics when CLAWDAO_S3_MIRRORS_JSON is unset.
 *
 * Reads AWS credentials via loadEnvVar with the same priority as the
 * rest of the release pipeline (development / production env files).
 *
 * Env keys (in priority order):
 *   - CLAWDAO_AWS_ACCESS_KEY_ID / CLAWDAO_AWS_SECRET_ACCESS_KEY
 *   - AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (fallback)
 *
 * Optional:
 *   - CLAWDAO_S3_REGION / AWS_REGION         (default: ap-southeast-1)
 *   - CLAWDAO_S3_BUCKET / S3_BUCKET          (default: ddn-hub)
 *   - CLAWDAO_S3_PREFIX / S3_PREFIX          (default: clawdao)
 *   - CLAWDAO_S3_ENDPOINT / S3_ENDPOINT      (no default; MinIO)
 *
 * Multi-mirror config (v1.0.30+):
 *   - CLAWDAO_S3_MIRRORS_JSON   JSON array of { endpoint?, region,
 *                         bucket, prefix, accessKeyId, secretAccessKey }
 *                         objects. When set, takes precedence over the
 *                         flat env vars above. Each entry produces one
 *                         mirror; credentials are per-mirror (so
 *                         different providers / IAM users per mirror
 *                         is supported).
 *
 * Returns null + warns if no credentials are present (caller decides
 * whether to allow dry-run mode or fail).
 */

import { loadEnvVar } from "./load-env.mjs";

let cachedSdk = null;

async function loadSdk() {
  if (cachedSdk) return cachedSdk;
  try {
    cachedSdk = await import("@aws-sdk/client-s3");
    return cachedSdk;
  } catch (error) {
    throw new Error(
      "@aws-sdk/client-s3 is not installed. Run `yarn add -D @aws-sdk/client-s3` in apps/desktop."
    );
  }
}

function resolveSingleConfig(loadEnv = loadEnvVar) {
  const accessKeyId = loadEnv("CLAWDAO_AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID");
  const secretAccessKey = loadEnv(
    "CLAWDAO_AWS_SECRET_ACCESS_KEY",
    "AWS_SECRET_ACCESS_KEY"
  );
  const region =
    loadEnv("CLAWDAO_S3_REGION", "AWS_REGION") || "ap-southeast-1";
  const bucket = loadEnv("CLAWDAO_S3_BUCKET", "S3_BUCKET") || "ddn-hub";
  const prefix = loadEnv("CLAWDAO_S3_PREFIX", "S3_PREFIX") || "clawdao";
  const endpoint = loadEnv("CLAWDAO_S3_ENDPOINT", "S3_ENDPOINT");

  if (!accessKeyId || !secretAccessKey) {
    return {
      configured: false,
      reason:
        "AWS credentials not found. Set CLAWDAO_AWS_ACCESS_KEY_ID and CLAWDAO_AWS_SECRET_ACCESS_KEY (or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY) in .env.local",
      region,
      bucket,
      prefix,
      endpoint,
    };
  }

  return {
    configured: true,
    region,
    bucket,
    prefix,
    endpoint,
    accessKeyId,
    secretAccessKey,
  };
}

/**
 * Resolve a list of mirror configs. The first entry is the "primary"
 * mirror and is what every release script pushes first; subsequent
 * entries are fallback mirrors that receive the same uploads in
 * parallel (Promise.allSettled at the call site).
 *
 * Source priority:
 *   1. CLAWDAO_S3_MIRRORS_JSON  — JSON array; one entry per mirror.
 *                                  Each entry must have bucket; accessKeyId
 *                                  and secretAccessKey are also expected
 *                                  (the script won't fall back to the
 *                                  shared env creds for a per-mirror
 *                                  entry — different mirrors should use
 *                                  different IAM users).
 *                                  ⭐ 2026-11-13：新增两个**间接**字段，
 *                                    让**密钥不进仓库**：
 *                                      accessKeyIdEnv / secretAccessKeyEnv
 *                                      = "环境变量名"（运行时才读）
 *                                    以及 publicBaseUrl（公共读基址，
 *                                    与 S3 API endpoint 是两件事）。
 *   2. Flat env vars (single mirror, back-compat) — wraps the existing
 *      single-mirror config in a 1-element array.
 *
 * Returns an array of { configured, ... } objects in the SAME shape as
 * resolveSingleConfig() so downstream code can treat them uniformly.
 *
 * `loadEnv` is an optional injection point for unit tests; it defaults
 * to the module-level `loadEnvVar` (which reads .env* files + process.env
 * in the conventional priority). Tests pass a stub that returns
 * process.env-only values to avoid the local .env.local polluting
 * assertions.
 */
export function resolveS3MirrorConfigs(loadEnv = loadEnvVar) {
  const raw = loadEnv("CLAWDAO_S3_MIRRORS_JSON");
  if (raw && raw.trim()) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(
        `CLAWDAO_S3_MIRRORS_JSON is not valid JSON: ${error.message}. ` +
        `Expected an array of { bucket, prefix, region, endpoint?, accessKeyId, secretAccessKey } objects.`
      );
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error(
        "CLAWDAO_S3_MIRRORS_JSON must be a non-empty array of mirror config objects."
      );
    }
    return parsed.map((entry, idx) => {
      if (!entry || typeof entry !== "object") {
        throw new Error(
          `CLAWDAO_S3_MIRRORS_JSON[${idx}] is not an object.`
        );
      }
      const bucket = entry.bucket || loadEnv("CLAWDAO_S3_BUCKET", "S3_BUCKET") || "ddn-hub";
      const prefix = entry.prefix || loadEnv("CLAWDAO_S3_PREFIX", "S3_PREFIX") || "clawdao";
      const region =
        entry.region || loadEnv("CLAWDAO_S3_REGION", "AWS_REGION") || "ap-southeast-1";
      const endpoint =
        entry.endpoint || loadEnv("CLAWDAO_S3_ENDPOINT", "S3_ENDPOINT");
      // ⭐ 2026-11-13 —— 凭据来源三选一（顺序即优先级）：
      //   1. entry.accessKeyId / entry.secretAccessKey（内联，**不进仓库**）
      //   2. entry.accessKeyIdEnv / entry.secretAccessKeyEnv（**环境变量名**）
      //   3. 回落到扁平环境变量 CLAWDAO_AWS_*（单镜像老配置）
      //
      // ⚠️ 声明了 `*Env` 的镜像**不回落**到扁平凭据：
      //   否则「某镜像没配自己的密钥」会悄悄拿到另一家厂商的密钥
      //   ⇒ 403 ⇒ **该镜像上传失败**。
      //   ⇒ 没配就是「这个镜像没配置」⇒ 跳过并**大声说出来**。
      //   （2026-11-13 起它是**备份/托底**镜像 ⇒ 失败只告警、不中止发布。）
      const declaredEnv = !!(entry.accessKeyIdEnv || entry.secretAccessKeyEnv);
      const accessKeyId =
        entry.accessKeyId ||
        (entry.accessKeyIdEnv ? loadEnv(entry.accessKeyIdEnv) : undefined) ||
        (declaredEnv ? undefined : loadEnv("CLAWDAO_AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID"));
      const secretAccessKey =
        entry.secretAccessKey ||
        (entry.secretAccessKeyEnv ? loadEnv(entry.secretAccessKeyEnv) : undefined) ||
        (declaredEnv ? undefined : loadEnv("CLAWDAO_AWS_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY"));
      // ⭐ 公共读基址（2026-11-13）。**与 S3 API endpoint 是两件事**：
      //   endpoint        = 上传时用的 S3 API 地址（path-style，桶名在路径里）
      //   publicBaseUrl   = 客户端**下载**用的公共地址（桶名可能根本不在路径里）
      //
      //   七牛云（绑定域名）形态：桶 `ddn-hub` 绑定到 `s3.limschain.com`
      //     ⇒ 公共地址 = `https://s3.limschain.com/<key>`（**桶名不出现在路径里**）
      //     ⇒ `https://s3.limschain.com/ddn-hub/...` 永远是 404
      //     ⇒ 但**上传**仍要走七牛原生 S3 端点（path-style `/ddn-hub/<key>`）
      //   path-style 形态（如本地 MinIO `http://127.0.0.1:9100`）：
      //     ⇒ 公共地址 = `<endpoint>/<bucket>/<key>`（桶名**在**路径里）
      //
      // 解析顺序：显式 entry.publicBaseUrl >（仅主镜像）CLAWDAO_UPDATE_URL > path-style 推导。
      const publicBaseUrl =
        entry.publicBaseUrl ||
        (idx === 0 ? loadEnv("CLAWDAO_UPDATE_URL") : undefined) ||
        (endpoint && bucket ? `${endpoint.replace(/\/+$/, "")}/${bucket}` : undefined);
      if (!accessKeyId || !secretAccessKey) {
        const missing = entry.accessKeyIdEnv && !accessKeyId
          ? entry.accessKeyIdEnv
          : entry.secretAccessKeyEnv && !secretAccessKey
            ? entry.secretAccessKeyEnv
            : "accessKeyId/secretAccessKey";
        return {
          configured: false,
          reason:
            `Mirror ${idx} (bucket=${bucket}) missing ${missing}.` +
            (declaredEnv
              ? ` 声明了 *Env 凭据来源 ⇒ 不回落共享凭据（避免拿错厂商的密钥导致 403；该镜像失败只告警、不中止发布）。`
              : ""),
          region,
          bucket,
          prefix,
          endpoint,
          publicBaseUrl,
          // 保留 label ⇒ 日志里能看出「跳过的是哪个镜像」，而不是只看到一个桶名。
          label: entry.label || bucket,
        };
      }
      return {
        configured: true,
        region,
        bucket,
        prefix,
        endpoint,
        accessKeyId,
        secretAccessKey,
        publicBaseUrl,
        // Optional label for log output; falls back to bucket.
        label: entry.label || bucket,
      };
    });
  }
  // Back-compat: no JSON config, single mirror from flat env vars.
  return [resolveSingleConfig(loadEnv)];
}

/**
 * Build an S3Client for a single resolved config object.
 */
async function buildClientForConfig(config) {
  const { S3Client } = await loadSdk();
  const clientConfig = {
    region: config.region,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  };
  if (config.endpoint) {
    clientConfig.endpoint = config.endpoint;
    clientConfig.forcePathStyle = true;
  }
  return new S3Client(clientConfig);
}

/**
 * Returns the SINGLE primary mirror config (back-compat). Equivalent
 * to calling resolveS3MirrorConfigs()[0].
 */
export function resolveS3Config() {
  return resolveS3MirrorConfigs()[0];
}

/**
 * Build an S3Client + return resolved config (single-mirror back-compat).
 * Returns { client, config, dryRun } where:
 *   - client: AWS.S3Client (only present when configured)
 *   - config: the resolved config
 *   - dryRun: true if no credentials (client absent)
 */
export async function createS3Client() {
  const config = resolveS3Config();
  if (!config.configured) {
    console.warn(`[s3-client] ${config.reason}`);
    console.warn("[s3-client] Running in dry-run-only mode — no actual S3 operations will occur.");
    return { client: null, config, dryRun: true };
  }
  const client = await buildClientForConfig(config);
  return { client, config, dryRun: false };
}

/**
 * Build ALL configured S3 clients (one per mirror). Always returns at
 * least 1 entry. If the first mirror is not configured, returns 1 entry
 * with { client: null, dryRun: true } and a reason — caller decides
 * whether to fail or proceed in dry-run mode.
 *
 * Multi-mirror consumers should iterate the result and use
 * `Promise.allSettled` (or sequential `await`) on the operations,
 * treating any failure of the PRIMARY mirror as a hard error and
 * failures of the FALLBACK mirrors as warnings (so a fallback outage
 * doesn't block a release that already succeeded on the primary).
 */
export async function createS3Clients() {
  const configs = resolveS3MirrorConfigs();
  const { S3Client } = await loadSdk();
  const out = [];
  for (let i = 0; i < configs.length; i++) {
    const config = configs[i];
    if (!config.configured) {
      console.warn(`[s3-client] mirror ${i} (${config.label || config.bucket}): ${config.reason}`);
      out.push({ client: null, config, dryRun: true });
      continue;
    }
    const client = await buildClientForConfig(config);
    out.push({ client, config, dryRun: false });
  }
  // If every mirror ended up unconfigured, surface a single warning so
  // the caller can fall back to dry-run.
  if (out.every((m) => m.dryRun)) {
    console.warn("[s3-client] No mirrors configured — running in dry-run-only mode.");
  } else if (out.length > 1) {
    console.log(
      `[s3-client] ${out.filter((m) => !m.dryRun).length}/${out.length} mirror(s) configured (multi-mirror mode).`
    );
  }
  return out;
}

/**
 * Returns the full S3 object key for a given version and relative file path.
 *
 * Layout (matches AIScreen — no channel segment in the path):
 *   `<prefix>/<version>/<file>`
 *
 * The `channel` parameter is kept as a deprecated, ignored argument so
 * existing call sites don't need to be touched for a behavior change.
 * Channel-prefixed layouts are not supported; use separate S3 prefixes
 * (or separate buckets) if you need multiple release channels.
 *
 * Examples (with prefix=clawdao):
 *   buildKey("clawdao", "1.2.4", "clawdao_1.2.4_aarch64.dmg")
 *     → "clawdao/1.2.4/clawdao_1.2.4_aarch64.dmg"
 *
 * Final layout under the update server（**key 形态两套镜像一致，公共 URL 不同**）：
 *
 *   key（上传用，bucket 内相对路径）：
 *     clawdao/latest-darwin-aarch64.json        ← 根清单（永远指向最新）
 *     clawdao/1.2.4/ClawDao_1.2.4_aarch64.dmg
 *     clawdao/1.2.4/latest-darwin-<arch>.json   ← 每版本清单（回滚用）
 *
 *   公共 URL（下载用）——⭐ **桶名在不在路径里，取决于后端**：
 *     · 七牛云（桶 `ddn-hub` 绑定域名 `s3.limschain.com`，生产主力）→ 桶名**不在**路径里
 *         https://s3.limschain.com/clawdao/latest-darwin-aarch64.json
 *         （`https://s3.limschain.com/ddn-hub/...` 永远 404 —— 实测）
 *     · 本地 MinIO（path-style）→ 桶名**在**路径里
 *         http://127.0.0.1:9100/ddn-hub/clawdao/latest-darwin-aarch64.json
 */
export function buildKey(prefix, version, file, _channel = "latest") {
  return `${prefix}/${version}/${file}`;
}

/**
 * Returns the S3 key prefix under which root manifests are published.
 * Matches AIScreen: root manifests sit at the top of the prefix
 * (no channel segment). Tauri's `plugins.updater.endpoints[]` is
 * pointed directly at these keys via the `{{target}}` URL template.
 *
 * The `channel` parameter is kept as a deprecated, ignored argument.
 *
 * Example:  manifestRootKey("clawdao") → "clawdao"
 */
export function manifestRootKey(prefix, _channel = "latest") {
  return prefix;
}

/**
 * Returns the public URL for a given key.
 *
 * ⚠️ 三个参数各自代表**不同的地址**，别混：
 *   - `updateUrl` —— 主镜像的公共读基址（历史变量 `CLAWDAO_UPDATE_URL`）
 *   - `baseUrl`   —— 显式指定的公共读基址（优先级更高；per-mirror 用）
 *   - `key`       —— 对象 key，**已经包含 prefix**（如 `clawdao/1.0.34/x.dmg`）
 *
 * ⚠️ 2026-11-13 —— 兜底值改了：`https://s3.limschain.com/ddn-hub/<key>` ⇒
 *   `https://s3.limschain.com/<key>`。
 *   原因：七牛云桶 `ddn-hub` 绑定在域名 `s3.limschain.com` 上 ⇒ **桶名不出现在
 *   路径里**，带 `/ddn-hub/` 的地址永远 404（实测）。
 *   而 key 本身已经带 `clawdao/` 前缀 ⇒ 拼出来正好是
 *   `https://s3.limschain.com/clawdao/1.0.34/x.dmg` ✓
 *
 * @param {string} key            对象 key（含 prefix）
 * @param {string} [updateUrl]    公共读基址（历史单镜像变量）
 * @param {string} [baseUrl]      公共读基址（显式覆盖，per-mirror 用）
 */
export function buildPublicUrl(key, updateUrl, baseUrl) {
  if (baseUrl) {
    return `${baseUrl.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;
  }
  if (updateUrl) {
    return `${updateUrl.replace(/\/+$/, "")}/${key}`;
  }
  return `https://s3.limschain.com/${key}`;
}

/**
 * 按**镜像配置**生成公共 URL。
 *
 * ⭐ 这是「发布地址」与「更新地址」分家的关键（2026-11-13）：
 *   上传用 `config.endpoint`（S3 API，path-style），
 *   下载用 `config.publicBaseUrl`（公共读基址）。
 *   两者在七牛云绑定域名形态下**必然不同** ⇒ 不能混用一个常量。
 *
 * @param {{publicBaseUrl?: string}} config 镜像配置
 * @param {string} key                       对象 key（含 prefix）
 */
export function buildMirrorPublicUrl(config, key) {
  if (config?.publicBaseUrl) {
    return buildPublicUrl(key, null, config.publicBaseUrl);
  }
  return buildPublicUrl(key, null, null);
}

/**
 * 把清单里 `platforms.<triple>.url` 的**公共读基址**整体换掉。
 *
 * ⭐ 这是「七牛云绑定域名」与「path-style」能并存的前提：
 *   key 形态两边一致（`clawdao/<version>/<file>`），只是公共基址不同：
 *     · 七牛云：https://s3.limschain.com        + `clawdao/...`
 *     · path-style（如本地 MinIO）：http://127.0.0.1:9100/ddn-hub + `clawdao/...`
 *   ⇒ 换基址即可，不用重算 key。
 *
 * ⚠️ **Tauri 2 不会**根据「清单是从哪个镜像取到的」去改写产物下载 URL
 *   ⇒ 每个镜像必须拿到**自己的**清单，否则从 A 掉到 B 的客户端
 *   会拿着 A 的地址去 B 下载 ⇒ 404。
 *
 * @param {object} manifest 清单对象（**不被修改**，返回新对象）
 * @param {string} fromBase  原公共基址（不含尾斜杠）
 * @param {string} toBase    新公共基址（不含尾斜杠）
 */
export function rewriteManifestUrlsToBase(manifest, fromBase, toBase) {
  if (!manifest?.platforms || !fromBase || !toBase || fromBase === toBase) {
    return manifest;
  }
  const out = {
    ...manifest,
    platforms: { ...manifest.platforms },
  };
  for (const triple of Object.keys(out.platforms)) {
    const url = out.platforms[triple]?.url;
    if (typeof url !== "string") continue;
    if (url.startsWith(`${fromBase}/`)) {
      out.platforms[triple] = {
        ...out.platforms[triple],
        url: `${toBase}${url.slice(fromBase.length)}`,
      };
    }
  }
  return out;
}

/**
 * 「该镜像未配置凭据」的一行短说明（2026-11-13）。
 *
 * `config.reason` 是给排障看的**完整**句子（可能很长、还带解释），
 * 直接塞进每文件一行的上传日志里会淹没输出 ⇒ 这里截成第一句。
 *
 * @param {{reason?: string}} config 镜像配置
 * @returns {string} 例：`Mirror 1 (bucket=ddn-hub) missing CLAWDAO_QINIU_ACCESS_KEY_ID`
 */
export function mirrorNotConfiguredNote(config) {
  const raw = config?.reason || "缺少 AK/SK";
  const firstSentence = String(raw).split("。")[0].split(". ")[0];
  return firstSentence.trim() || "缺少 AK/SK";
}

/**
 * 多镜像上传的**失败策略**判定（纯函数，2026-11-13）。
 *
 * ⭐ 为什么抽成共享纯函数：同一套判定此前在 `upload-release.mjs` 与
 *   `generate-manifest.mjs` 里**各写了一份**，而且 `skipped`（已存在
 *   ⇒ 跳过重传）的计数口径还**分叉**（一处排除在 usable 之外、一处算进去）
 *   ⇒ 同一份语义两个副本，迟早漂移。
 *
 * 语义（**主力 + 备份**拓扑下的正确策略）：
 *   · `written`（本次真的写进去了）> 0 ⇒ 发布**成立**
 *   · `present`（对象早已存在，skip-existing 跳过重传）> 0 ⇒ 发布**也成立**
 *     —— 那个镜像上**本来就有**本次产物，只是没重传
 *   · 一个都没成功（且确有失败/未配置）⇒ **中止**
 *   · 有失败但至少一个成功 ⇒ **告警并继续**（别默默少一个站）
 *
 * ⭐⭐ `notConfigured`（该镜像**没配凭据**）是**第四种状态**，必须与
 *   「成功」「失败」都分开：
 *     · 它**不是成功** ⇒ 绝不能计入 `written`
 *       （否则会出现「主力失败 + 七牛云没配密钥」⇒ 判定成「有一个成功了」
 *         ⇒ **什么都没发布却报告成功** —— 静默失败）
 *     · 它**不是失败** ⇒ 是配置决定的**有意跳过**，不该触发告警噪音
 *     · 但它**必须被大声说出来**（发布者要知道少了一个站）
 *
 * ⚠️ 旧策略 =「主镜像(index 0)失败 ⇒ 直接中止」—— 在**主力免费、
 *   每月挂 1~2 天**的拓扑下是错的：偏偏在主力挂掉的那几天发版就整体中止，
 *   备份镜像根本不会被尝试 ⇒ 备份白设。
 *
 * @param {Array<PromiseSettledResult<{label?: string, ok?: boolean, skipped?: boolean, notConfigured?: boolean}>>} results
 *        `Promise.allSettled` 的结果数组（**顺序必须与 mirrors 一致**）
 * @param {Array<{config?: {label?: string, bucket?: string}}>} [mirrors]
 *        镜像数组，仅用于给 rejected 的结果补回 label（rejected 的
 *        Promise 不携带任何上下文）
 * @returns {{failures: Array<{label: string, message: string}>,
 *            notConfigured: Array<{label: string, message: string}>,
 *            written: number, present: number, succeeded: number,
 *            shouldAbort: boolean, missing: string[]}}
 */
export function judgeMirrorUploadOutcome(results = [], mirrors = []) {
  const failures = [];
  const notConfigured = [];
  let written = 0;
  let present = 0;
  const labelAt = (i) =>
    mirrors[i]?.config?.label || mirrors[i]?.config?.bucket || `#${i}`;
  results.forEach((r, i) => {
    if (r?.status === "rejected") {
      const reason = r.reason;
      failures.push({
        label: labelAt(i),
        message: reason?.message || String(reason),
      });
      return;
    }
    if (r?.status === "fulfilled") {
      // ⭐ 顺序要紧：notConfigured 必须**先于** skipped/written 判定，
      //   否则「没配凭据的镜像」会被当成一次成功上传。
      if (r.value?.notConfigured) {
        notConfigured.push({
          label: r.value.label || labelAt(i),
          message: r.value.reason || "未配置凭据",
        });
        return;
      }
      if (r.value?.skipped) present += 1;
      else written += 1;
    }
  });
  const succeeded = written + present;
  return {
    failures,
    notConfigured,
    written,
    present,
    succeeded,
    // 「确有失败或未配置」且「一个都没成功」⇒ 才中止。
    shouldAbort:
      (failures.length > 0 || notConfigured.length > 0) && succeeded === 0,
    // 这些镜像上**没有**本次产物 ⇒ 客户端只能落到还有产物的那个镜像。
    missing: [
      ...failures.map((f) => f.label),
      ...notConfigured.map((f) => f.label),
    ],
  };
}
