/**
 * **per-mirror 清单**行为守卫（2026-11-13）。
 *
 * ── 为什么需要 ──────────────────────────────────────────────────────────
 *   存储迁到七牛云后，「同一个桶」有两种**公共 URL 形态**：
 *
 *     · 七牛云（桶 `ddn-hub` 绑定域名 `s3.limschain.com`）
 *       ⇒ 公共地址里**没有桶名**：`https://s3.limschain.com/clawdao/...`
 *       ⇒ `https://s3.limschain.com/ddn-hub/...` **永远 404**（实测）
 *       ⇒ 但**上传**要走七牛原生 S3 端点（path-style `/ddn-hub/<key>`）
 *     · path-style 形态（如本地 MinIO `127.0.0.1:9100`，桶 `ddn-hub`）
 *       ⇒ 公共地址里**有桶名**：`<endpoint>/ddn-hub/clawdao/...`
 *       （自建 MinIO 已于 2026-11-13 下线；本文件用 `s3.example.test` 代表这类形态）
 *
 *   ⭐ 关键约束：**Tauri 2 不会**根据「清单是从哪个镜像取到的」去改写
 *   产物下载 URL ⇒ **每个镜像必须拿到自己的清单**。
 *   否则：从主镜像掉到备镜像的客户端，会拿着主镜像的地址去备镜像下载 ⇒ 404。
 *
 *   本文件钉住三件事：
 *   ① `publicBaseUrl` 的解析（显式 > 全局 > path-style 推导）
 *   ② `*Env` 凭据来源**不回落**共享凭据（避免拿错厂商密钥 ⇒ 403；该镜像失败只告警、不中止发布）
 *   ③ 清单正文的**基址换写**（key 不变，只换公共基址）
 *
 * @module __tests__/per-mirror-manifest
 */
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  resolveS3MirrorConfigs,
  buildMirrorPublicUrl,
  rewriteManifestUrlsToBase,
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
  "CLAWDAO_UPDATE_URL",
  "CLAWDAO_QINIU_ACCESS_KEY_ID",
  "CLAWDAO_QINIU_SECRET_ACCESS_KEY",
];

function clearS3Env() {
  for (const k of ENV_KEYS) delete process.env[k];
}

/** 只读 process.env 的 stub（避免本机 .env.local 污染断言）。 */
function processEnvOnly(...keys) {
  for (const k of keys) {
    if (process.env[k]) return process.env[k];
  }
  return undefined;
}

/** 与仓库配置一致的两镜像拓扑（2026-11-13）。
 *
 *  ⚠️ 七牛云那一条的 endpoint/region 是**实测值**（2026-11-13 探针确认）：
 *     桶 `ddn-hub` 真实区域 = **cn-north-1** ⇒ 上传端点 `s3-cn-north-1.qiniucs.com`。
 *     之前配的 `ap-southeast-1` 会让每次上传/列举都报
 *     `IncorrectRegion - The bucket region not match with the service region`。
 */
const TWO_MIRRORS = [
  {
    label: "qiniu-limschain",
    endpoint: "https://s3-cn-north-1.qiniucs.com",
    region: "cn-north-1",
    bucket: "ddn-hub",
    prefix: "clawdao",
    publicBaseUrl: "https://s3.limschain.com",
    accessKeyIdEnv: "CLAWDAO_QINIU_ACCESS_KEY_ID",
    secretAccessKeyEnv: "CLAWDAO_QINIU_SECRET_ACCESS_KEY",
  },
  {
    label: "path-style-example",
    endpoint: "https://s3.example.test",
    region: "ap-southeast-1",
    bucket: "ddn-hub",
    prefix: "clawdao",
    publicBaseUrl: "https://s3.example.test/ddn-hub",
  },
];

describe("publicBaseUrl —— 公共读地址与 S3 API 地址是**两件事**", () => {
  beforeEach(clearS3Env);
  afterEach(clearS3Env);

  it("显式的 publicBaseUrl 优先（每个镜像各不相同）", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify(TWO_MIRRORS);
    process.env.CLAWDAO_QINIU_ACCESS_KEY_ID = "qiniu-ak";
    process.env.CLAWDAO_QINIU_SECRET_ACCESS_KEY = "qiniu-sk";
    process.env.CLAWDAO_AWS_ACCESS_KEY_ID = "other-ak";
    process.env.CLAWDAO_AWS_SECRET_ACCESS_KEY = "other-sk";

    const cfgs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(cfgs.length, 2);
    // 本用例的**夹具**顺序 = 七牛云在前，path-style 在后 —— 验证的是
    // 「每个镜像各自形态正确」，与谁在前无关。
    assert.strictEqual(cfgs[0].endpoint, "https://s3-cn-north-1.qiniucs.com");
    assert.strictEqual(cfgs[0].publicBaseUrl, "https://s3.limschain.com");
    assert.ok(
      !cfgs[0].publicBaseUrl.includes("/ddn-hub/"),
      "七牛云绑定域名的公共地址里不能出现桶名（实测带 /ddn-hub/ 永远 404）"
    );
    // 另一个镜像：path-style —— 桶名在路径里
    assert.strictEqual(cfgs[1].endpoint, "https://s3.example.test");
    assert.strictEqual(cfgs[1].publicBaseUrl, "https://s3.example.test/ddn-hub");
  });

  it("没给 publicBaseUrl 时按 path-style 推导 endpoint/bucket", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify([
      {
        bucket: "ddn-hub",
        endpoint: "https://s3.example.test",
        accessKeyId: "ak",
        secretAccessKey: "sk",
      },
    ]);
    const cfgs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(cfgs[0].publicBaseUrl, "https://s3.example.test/ddn-hub");
  });

  it("公共 URL 里**不出现**桶名 ⇔ 与七牛云绑定域名形态一致", () => {
    // 这条是本次事故的形态级判据：带 /ddn-hub/ 的 limschain 地址永远 404。
    const url = buildMirrorPublicUrl(
      { publicBaseUrl: "https://s3.limschain.com" },
      "clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz"
    );
    assert.strictEqual(
      url,
      "https://s3.limschain.com/clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz"
    );
    assert.ok(!url.includes("s3.limschain.com/ddn-hub/"));
  });
});

describe("per-mirror 凭据来源 —— 声明了 *Env 就不回落共享凭据", () => {
  beforeEach(clearS3Env);
  afterEach(clearS3Env);

  it("七牛云密钥没配 ⇒ 该镜像未配置（**不会**拿另一家厂商的密钥去打七牛）", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify(TWO_MIRRORS);
    process.env.CLAWDAO_AWS_ACCESS_KEY_ID = "other-ak";
    process.env.CLAWDAO_AWS_SECRET_ACCESS_KEY = "other-sk";

    const cfgs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(cfgs[0].configured, false, "七牛云镜像不该拿到别的镜像的密钥");
    assert.match(cfgs[0].reason, /CLAWDAO_QINIU_ACCESS_KEY_ID/);
    // 备镜像正常
    assert.strictEqual(cfgs[1].configured, true);
    assert.strictEqual(cfgs[1].accessKeyId, "other-ak");
  });

  it("配了 ⇒ 用它，且各镜像的密钥互相独立", () => {
    process.env.CLAWDAO_S3_MIRRORS_JSON = JSON.stringify(TWO_MIRRORS);
    process.env.CLAWDAO_QINIU_ACCESS_KEY_ID = "qiniu-ak";
    process.env.CLAWDAO_QINIU_SECRET_ACCESS_KEY = "qiniu-sk";
    process.env.CLAWDAO_AWS_ACCESS_KEY_ID = "other-ak";
    process.env.CLAWDAO_AWS_SECRET_ACCESS_KEY = "other-sk";

    const cfgs = resolveS3MirrorConfigs(processEnvOnly);
    assert.strictEqual(cfgs[0].configured, true);
    assert.strictEqual(cfgs[0].accessKeyId, "qiniu-ak");
    assert.strictEqual(cfgs[1].accessKeyId, "other-ak");
  });
});

describe("rewriteManifestUrlsToBase —— 每个镜像的清单指向自己的产物", () => {
  const manifest = {
    version: "1.0.34",
    platforms: {
      "darwin-aarch64": {
        url: "https://s3.limschain.com/clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz",
        signature: "sig",
      },
    },
  };

  it("换基址，key 部分逐字保留", () => {
    const out = rewriteManifestUrlsToBase(
      manifest,
      "https://s3.limschain.com",
      "https://s3.example.test/ddn-hub"
    );
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://s3.example.test/ddn-hub/clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz"
    );
    // 签名等其它字段原样带过去
    assert.strictEqual(out.platforms["darwin-aarch64"].signature, "sig");
  });

  it("**不修改**原对象（每个镜像拿到的必须是独立副本）", () => {
    rewriteManifestUrlsToBase(
      manifest,
      "https://s3.limschain.com",
      "https://s3.example.test/ddn-hub"
    );
    assert.strictEqual(
      manifest.platforms["darwin-aarch64"].url,
      "https://s3.limschain.com/clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz",
      "改写竟然动了原清单 ⇒ 多镜像会互相污染"
    );
  });

  it("基址相同 ⇒ 原样返回（幂等）", () => {
    const out = rewriteManifestUrlsToBase(
      manifest,
      "https://s3.limschain.com",
      "https://s3.limschain.com"
    );
    assert.strictEqual(out, manifest);
  });

  it("URL 不以 fromBase 开头 ⇒ 不动它（别把别的镜像的地址改坏）", () => {
    const other = {
      version: "1.0.34",
      platforms: {
        "darwin-aarch64": {
          url: "https://s3.example.test/ddn-hub/clawdao/1.0.34/x.tar.gz",
        },
      },
    };
    const out = rewriteManifestUrlsToBase(
      other,
      "https://s3.limschain.com",
      "https://s3.limschain.com/clawdao"
    );
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://s3.example.test/ddn-hub/clawdao/1.0.34/x.tar.gz"
    );
  });
});
