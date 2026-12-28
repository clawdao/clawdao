#!/usr/bin/env node
/**
 * Regression tests for `scripts/lib/s3-client.mjs` multi-mirror support
 * (v1.0.30+).
 *
 * ## What this pins
 *
 * The single-mirror → multi-mirror transition (introduced for the
 * clawdao-releases GH Pages fallback after the 2026-09 S3 limschain.com
 * outage) added three things to s3-client.mjs that need to keep
 * working:
 *
 *   1. `resolveS3MirrorConfigs()` reads CLAWDAO_S3_MIRRORS_JSON for
 *      the new N-mirror mode and falls back to the flat env vars for
 *      back-compat. Returning 1 config (not 0) when no JSON is set is
 *      what keeps the existing single-mirror release flow running
 *      untouched.
 *   2. `buildPublicUrl(key, updateUrl, baseUrl)` accepts an explicit
 *      `baseUrl` so per-mirror manifests can hard-code their own
 *      bundle URL (Tauri 2 doesn't auto-rewrite the bundle URL based
 *      on which mirror the manifest came from — see ADR-034).
 *   3. JSON malformed / empty array / per-mirror missing creds all
 *      fail loudly with a clear error, never silently return 0
 *      configs.
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/s3-client.mirrors.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  resolveS3MirrorConfigs,
  buildPublicUrl,
  buildMirrorPublicUrl,
} from "../lib/s3-client.mjs";

const ENV_KEYS = [
  "CLAWDAO_S3_MIRRORS_JSON",
  "CLAWDAO_AWS_ACCESS_KEY_ID",
  "CLAWDAO_AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "CLAWDAO_S3_REGION",
  "AWS_REGION",
  "CLAWDAO_S3_BUCKET",
  "S3_BUCKET",
  "CLAWDAO_S3_PREFIX",
  "S3_PREFIX",
  "CLAWDAO_S3_ENDPOINT",
  "S3_ENDPOINT",
];

function clearS3Env() {
  for (const k of ENV_KEYS) delete process.env[k];
}

/**
 * Stub env loader that ONLY reads process.env (not .env* files). We
 * need this because the local dev's .env.local has values that would
 * otherwise leak into the assertions — making the tests unreliable
 * across machines. resolveS3MirrorConfigs(loadEnv) accepts the loader
 * as an injection point.
 */
function processEnvOnly(...keys) {
  for (const k of keys) {
    if (process.env[k]) return process.env[k];
  }
  return undefined;
}

describe("s3-client.mjs resolveS3MirrorConfigs()", () => {
  beforeEach(clearS3Env);
  afterEach(clearS3Env);

  it("returns exactly 1 config (back-compat) when no env vars are set", () => {
    // Even without creds, the function must return a non-empty array
    // so callers can iterate `for (const m of configs)`. Whether the
    // single entry is `configured: true` or `configured: false` is up
    // to the creds presence; the count is what matters for back-compat.
    const configs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(
      configs.length,
      1,
      "expected 1 mirror config in back-compat mode (no JSON env)"
    );
  });

  it("returns 1 config with configured=true when flat env creds are set", () => {
    process.env.CLAWDAO_AWS_ACCESS_KEY_ID = "AKIA-test";
    process.env.CLAWDAO_AWS_SECRET_ACCESS_KEY = "secret-test";
    process.env.CLAWDAO_S3_BUCKET = "my-bucket";
    process.env.CLAWDAO_S3_PREFIX = "my-prefix";

    const configs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(configs.length, 1);
    assert.strictEqual(configs[0].configured, true);
    assert.strictEqual(configs[0].bucket, "my-bucket");
    assert.strictEqual(configs[0].prefix, "my-prefix");
  });

  it("returns N configs when CLAWDAO_S3_MIRRORS_JSON is set", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify([
      {
        bucket: "primary-bucket",
        prefix: "clawdao",
        region: "ap-southeast-1",
        accessKeyId: "AKIA-primary",
        secretAccessKey: "secret-primary",
      },
      {
        bucket: "fallback-bucket",
        prefix: "clawdao",
        region: "us-east-1",
        accessKeyId: "AKIA-fallback",
        secretAccessKey: "secret-fallback",
        label: "Cloudflare R2",
      },
    ]);

    const configs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(configs.length, 2);
    assert.strictEqual(configs[0].bucket, "primary-bucket");
    assert.strictEqual(configs[0].accessKeyId, "AKIA-primary");
    assert.strictEqual(configs[1].bucket, "fallback-bucket");
    assert.strictEqual(configs[1].label, "Cloudflare R2");
  });

  it("throws on malformed JSON (loud, not silent)", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = "{not json";
    assert.throws(
      () => resolveS3MirrorConfigs(processEnvOnly),
      /CLAWDAO_S3_MIRRORS_JSON is not valid JSON/
    );
  });

  it("throws on empty array (must be at least 1 mirror)", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = "[]";
    assert.throws(
      () => resolveS3MirrorConfigs(processEnvOnly),
      /non-empty array/
    );
  });

  it("throws when a mirror entry is not an object", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify([
      "not-an-object",
    ]);
    assert.throws(
      () => resolveS3MirrorConfigs(processEnvOnly),
      /is not an object/
    );
  });

  it("returns configured=false for a mirror missing creds (per-mirror skip)", () => {
    // Mixed scenario: one fully-configured mirror, one missing creds.
    // Caller iterates the result and skips configured=false entries
    // (they get the {client: null, dryRun: true} treatment). The
    // function must NOT throw — partial mirror readiness is normal
    // during a phased rollout.
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify([
      {
        bucket: "primary-bucket",
        accessKeyId: "AKIA-primary",
        secretAccessKey: "secret-primary",
      },
      {
        bucket: "fallback-bucket",
        // no creds — fallback not yet provisioned
      },
    ]);
    const configs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(configs.length, 2);
    assert.strictEqual(configs[0].configured, true);
    assert.strictEqual(configs[1].configured, false);
  });

  it("per-mirror entry falls back to flat env creds when its own are missing", () => {
    // Per-mirror creds are recommended (different IAM per mirror) but
    // if a per-mirror entry omits them and the flat env is set, we
    // use the flat env. This is a small convenience for devs who
    // don't want to duplicate creds across mirror entries.
    process.env.CLAWDAO_AWS_ACCESS_KEY_ID = "AKIA-shared";
    process.env.CLAWDAO_AWS_SECRET_ACCESS_KEY = "secret-shared";
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify([
      {
        bucket: "shared-cred-bucket",
        // no per-mirror creds
      },
    ]);
    const configs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(configs[0].configured, true);
    assert.strictEqual(configs[0].accessKeyId, "AKIA-shared");
  });
});

describe("s3-client.mjs buildPublicUrl()", () => {
  it("默认形态 = 七牛云绑定域名（**桶名不在路径里**）", () => {
    // ⚠️ 2026-11-13 —— 形态改了：桶 `ddn-hub` 绑定在域名 `s3.limschain.com` 上
    //   ⇒ 公共地址里**没有桶名** ⇒ `s3.limschain.com/ddn-hub/...` 永远 404（实测）。
    //   key 本身已含 `clawdao/` 前缀 ⇒ 拼出来正好是 `.../clawdao/1.0.29/...`。
    const url = buildPublicUrl("clawdao/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz");
    assert.strictEqual(
      url,
      "https://s3.limschain.com/clawdao/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz"
    );
    assert.ok(
      !url.includes("/ddn-hub/"),
      "七牛云绑定域名的公共地址里不能出现桶名（实测带 /ddn-hub/ 永远 404）"
    );
  });

  it("per-mirror：每个镜像用自己的 publicBaseUrl（key 形态一致，只换基址）", () => {
    const key = "clawdao/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz";
    // 七牛云绑定域名形态（公共地址里没有桶名）
    assert.strictEqual(
      buildMirrorPublicUrl({ publicBaseUrl: "https://s3.limschain.com" }, key),
      "https://s3.limschain.com/clawdao/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz"
    );
    // path-style 形态（桶名在路径里；如本地 MinIO）
    assert.strictEqual(
      buildMirrorPublicUrl({ publicBaseUrl: "https://s3.example.test/ddn-hub" }, key),
      "https://s3.example.test/ddn-hub/clawdao/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz"
    );
  });

  it("uses the explicit baseUrl when given (per-mirror manifest)", () => {
    const url = buildPublicUrl(
      "bundles/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz",
      null,
      "https://clawdao.github.io/clawdao-releases"
    );
    assert.strictEqual(
      url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.29/ClawDao_1.0.29_aarch64.app.tar.gz"
    );
  });

  it("strips trailing slashes from baseUrl (no double-slash in output)", () => {
    const url = buildPublicUrl(
      "bundles/1.0.29/file.dmg",
      null,
      "https://clawdao.github.io/clawdao-releases///"
    );
    assert.ok(
      !url.includes("///"),
      `unexpected double slash in ${url}`
    );
    assert.strictEqual(
      url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.29/file.dmg"
    );
  });

  it("strips leading slashes from key (no double-slash in output)", () => {
    const url = buildPublicUrl(
      "/bundles/1.0.29/file.dmg",
      null,
      "https://example.com"
    );
    assert.ok(!url.includes("//b"), `unexpected // in ${url}`);
  });

  it("updateUrl (legacy) takes precedence over the s3 default but is overridden by baseUrl", () => {
    // updateUrl is the pre-v1.0.30 second-arg path; baseUrl is the
    // v1.0.30+ third-arg path. When both are given, baseUrl wins
    // because the caller is explicitly asking for a per-mirror URL.
    const url = buildPublicUrl(
      "key",
      "https://legacy-update-url.example.com",
      "https://mirror.example.com"
    );
    assert.strictEqual(url, "https://mirror.example.com/key");
  });
});
