/**
 * 自动更新**配置自洽性**守卫（2026-11-13 版）。
 *
 * ── 为什么需要这个守卫 ──────────────────────────────────────────────────
 *   自动更新链路上有**四个互不相干的地址**，它们必须彼此对得上：
 *
 *     ① `plugins.updater.endpoints[]`   —— 客户端**拉清单**的地方（编译进二进制）
 *     ② `CLAWDAO_UPDATE_URL`            —— 主镜像的**公共读基址**（产物下载 URL 前缀）
 *     ③ `CLAWDAO_S3_MIRRORS_JSON[].publicBaseUrl` —— 每个镜像的公共读基址
 *     ④ `CLAWDAO_S3_MIRRORS_JSON[].endpoint`     —— 每个镜像的 **S3 API 上传**地址
 *
 *   ①②③ 之间没有任何代码级约束 ⇒ 任何一处漂移都是**静默失败**：
 *
 *   · ① 漂移 ⇒ 客户端 404 ⇒ 界面显示「已是最新版本」（旧实现连错误都不报）
 *   · ② 漂移 ⇒ 清单拉得到，**产物 404** ⇒ 下载时才炸
 *   · ③④ 搞混 ⇒ 上传到了 A，客户端从 B 拉 ⇒ 什么都拿不到
 *
 *   ⭐ 本轮新增的形态级陷阱（2026-11-13 实测）：
 *   **七牛云桶 `ddn-hub` 绑定在域名 `s3.limschain.com` 上 ⇒ 公共地址里没有桶名**
 *   ⇒ `https://s3.limschain.com/ddn-hub/...` **永远 404**
 *   ⇒ 而**上传**仍要走七牛原生 S3 端点（path-style `/ddn-hub/<key>`）
 *   ⇒ 也就是说：**同一个镜像的「上传地址」和「下载地址」是两个不同的域名**。
 *
 * ── 判据的取值来源 ──────────────────────────────────────────────────────
 *   直接解析**仓库里提交的** `.env.production`（不是 `loadEnvVar`）——
 *   提交态的 `.env.production` 才是「这个仓库声明的更新通道」。
 *   `loadEnvVar` 会优先命中 `.env.local`（本机私有、gitignored），
 *   用它会让守卫在不同机器上飘。
 *
 * @module __tests__/auto-update-endpoint-coherence
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = pathResolve(__dirname, "..", "..", "..", "..");
const ENV_PRODUCTION = pathResolve(REPO_ROOT, ".env.production");
const TAURI_CONF = pathResolve(REPO_ROOT, "apps", "desktop", "src-tauri", "tauri.conf.json");

/**
 * 解析 .env 文件（与 apps/desktop/scripts/lib/load-env.mjs 同款语义：
 * 忽略空行与 `#` 开头的整行；值**不做**行尾注释剥离 —— 那正是 load-env
 * 的行为，所以守卫必须复刻它，而不是假设它更聪明）。
 */
function parseEnvFile(path) {
  const out = {};
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

const env = parseEnvFile(ENV_PRODUCTION);
const conf = JSON.parse(readFileSync(TAURI_CONF, "utf8"));

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};
const stripTrailingSlash = (v) => (v.endsWith("/") ? v.slice(0, -1) : v);

const mirrors = (env.CLAWDAO_UPDATE_MIRRORS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const s3Mirrors = JSON.parse(env.CLAWDAO_S3_MIRRORS_JSON || "[]");

describe("自动更新配置自洽性", () => {
  it("端点清单 ≥ 2 个镜像（必须有兜底）", () => {
    assert.ok(
      env.CLAWDAO_UPDATE_MIRRORS,
      ".env.production 必须声明 CLAWDAO_UPDATE_MIRRORS —— 端点清单的唯一真相源",
    );
    assert.ok(
      mirrors.length >= 2,
      `端点清单至少要 2 个（主 + 备），现在只有 ${mirrors.length} 个：${env.CLAWDAO_UPDATE_MIRRORS}`,
    );
    for (const m of mirrors) {
      assert.match(m, /^https:\/\//, `镜像必须是 https：${m}`);
    }
  });

  it("主 = 七牛云（绑定域名），第一备选 = s3.ddn.net，末位兜底 = GitHub Pages", () => {
    // 2026-12-28 决策：七牛云是主；自建 MinIO（s3.ddn.net）仍在用 ⇒ 第一备选；
    // GitHub Pages 是不同 provider 的末位兜底（两个 S3 都故障时顶上）。
    // s3.ddn.net 是 path-style ⇒ 公共地址**带桶名**（与七牛云形态相反）。
    assert.strictEqual(
      mirrors[0],
      "https://s3.limschain.com/clawdao",
      "主镜像必须是七牛云绑定域名（桶名不在路径里）"
    );
    assert.strictEqual(
      mirrors[1],
      "https://s3.ddn.net/ddn-hub/clawdao",
      "第一备选必须是 s3.ddn.net（path-style，桶名在路径里）"
    );
    assert.strictEqual(
      mirrors[2],
      "https://clawdao.github.io/clawdao-releases",
      "末位兜底必须是 GitHub Pages 仓库根（清单在仓库根，没有 clawdao/ 这一层）"
    );
  });

  it("⭐ 形态判据：七牛云的公共地址里**不能出现桶名**（带 /ddn-hub/ 永远 404）", () => {
    const qiniu = mirrors[0];
    assert.ok(
      !qiniu.includes("/ddn-hub/"),
      `七牛云绑定域名的公共地址里不能有桶名（实测 s3.limschain.com/ddn-hub/... 永远 404）：${qiniu}`
    );
    assert.ok(
      qiniu.startsWith("https://s3.limschain.com/"),
      `主镜像必须挂在绑定域名 s3.limschain.com 上：${qiniu}`
    );
    // ⚠️ 反过来：s3.ddn.net 是 path-style ⇒ 公共地址**必须带桶名**，
    //   少了 `/ddn-hub` 就拼不出对象地址。
    assert.ok(
      mirrors[1].startsWith("https://s3.ddn.net/ddn-hub/"),
      `s3.ddn.net 是 path-style，公共地址必须带桶名：${mirrors[1]}`
    );
    // 末位兜底：GH Pages 的清单在**仓库根** ⇒ 基址后面不能再带 `/clawdao` 段
    //   （publish-clawdao-releases.mjs 只写 `<repo-root>/latest-<target>.json`；
    //     注意 `clawdao-releases` 是仓库名，不是 key 前缀）
    const pages = mirrors[2];
    assert.ok(
      pages.startsWith("https://clawdao.github.io/clawdao-releases") &&
        !/\/clawdao(\/|$)/.test(pages.replace("https://clawdao.github.io/clawdao-releases", "")),
      `GH Pages 末位兜底必须是仓库根基址（不能多出 /clawdao）：${pages}`
    );
    // 端点清单只允许这三个镜像（白名单）：防止已下线的镜像或拼写错误混进来
    const allowed = new Set([
      "https://s3.limschain.com/clawdao",
      "https://s3.ddn.net/ddn-hub/clawdao",
      "https://clawdao.github.io/clawdao-releases",
    ]);
    for (const m of mirrors) {
      assert.ok(
        allowed.has(m),
        `端点清单里出现了非预期镜像（已下线的自建 MinIO 或拼写错误）：${m}`
      );
    }
  });

  it("值后面没有行尾注释（load-env 会把 '# 备注' 一起当成值）", () => {
    for (const key of [
      "CLAWDAO_UPDATE_MIRRORS",
      "CLAWDAO_UPDATE_URL",
      "CLAWDAO_S3_ENDPOINT",
      "CLAWDAO_S3_MIRRORS_JSON",
    ]) {
      const v = env[key];
      if (v === undefined) continue;
      assert.ok(
        !v.includes("#"),
        `${key} 的值里不能带 '#' —— load-env.mjs 的正则会把行尾注释一起当成值：${v}`,
      );
    }
  });

  it("提交态 tauri.conf.json 的 endpoints[] 与 .env.production 的镜像清单一致（无漂移）", () => {
    const expected = mirrors.map(
      (m) => `${stripTrailingSlash(m)}/latest-{{target}}-{{arch}}.json`
    );
    assert.deepEqual(
      conf.plugins.updater.endpoints,
      expected,
      "提交态 endpoints[] 与 .env.production 声明的镜像清单不一致 ⇒ 下次构建前就会漂移",
    );
  });

  it("产物下载前缀（CLAWDAO_UPDATE_URL）= 主镜像的公共基址", () => {
    assert.ok(env.CLAWDAO_UPDATE_URL, "CLAWDAO_UPDATE_URL 必须显式设置");
    const primaryBase = mirrors[0].replace(/\/clawdao$/, "");
    assert.strictEqual(
      env.CLAWDAO_UPDATE_URL,
      primaryBase,
      `产物下载前缀(${env.CLAWDAO_UPDATE_URL}) 必须等于主镜像的公共基址(${primaryBase})`
    );
  });

  it("发布拓扑：每个 S3 镜像都有 publicBaseUrl，且与 endpoint 分开", () => {
    assert.ok(
      s3Mirrors.length >= 1,
      `CLAWDAO_S3_MIRRORS_JSON 至少要有 1 个 S3 镜像，现在 ${s3Mirrors.length} 个`,
    );
    for (const m of s3Mirrors) {
      assert.ok(m.publicBaseUrl, `镜像 ${m.label} 缺 publicBaseUrl（公共读基址）`);
      assert.ok(m.endpoint, `镜像 ${m.label} 缺 endpoint（S3 API 上传地址）`);
      assert.ok(
        m.publicBaseUrl.startsWith("https://"),
        `镜像 ${m.label} 的 publicBaseUrl 必须是 https`
      );
    }
    // 多个 S3 镜像时公共基址必须**不同** —— 否则 per-mirror 清单没有意义
    const bases = s3Mirrors.map((m) => m.publicBaseUrl);
    assert.strictEqual(
      new Set(bases).size,
      bases.length,
      `各镜像的 publicBaseUrl 必须各不相同：${bases.join(" / ")}`
    );
  });

  it("⭐ 七牛云镜像：下载地址没有桶名，但**上传**走原生 S3 端点（两者是两件事）", () => {
    const qiniu = s3Mirrors.find((m) => m.publicBaseUrl === "https://s3.limschain.com");
    assert.ok(qiniu, "发布拓扑里必须有七牛云那个镜像");
    assert.ok(
      !qiniu.publicBaseUrl.includes("/ddn-hub/"),
      "七牛云公共地址里不能出现桶名"
    );
    assert.ok(
      /qiniucs\.com$/.test(hostOf(qiniu.endpoint) || ""),
      `七牛云的**上传**端点必须是七牛原生 S3 端点（绑定域名只服务读）：${qiniu.endpoint}`
    );
  });

  it("⭐ GitHub Pages 不是 S3 镜像：不出现在 CLAWDAO_S3_MIRRORS_JSON 里", () => {
    // GH Pages 走 publish-clawdao-releases.mjs 的 git push，不走 S3 API；
    // 写进 S3 清单会让 s3-client 试图把它当 S3 端点上传 ⇒ 必然失败。
    for (const m of s3Mirrors) {
      assert.ok(
        !String(m.endpoint || "").includes("github.io") &&
          !String(m.publicBaseUrl || "").includes("github.io"),
        `镜像 ${m.label} 是 GitHub Pages，不该在 S3 发布拓扑里`
      );
    }
  });

  it("⭐ 发布顺序与客户端端点顺序一致（主力 = 第一个）", () => {
    // 两处顺序必须一致，否则会出现「客户端先打 A、发布却先传 B」的错位。
    assert.strictEqual(
      s3Mirrors[0].publicBaseUrl,
      mirrors[0].replace(/\/clawdao$/, ""),
      "发布拓扑的第一个镜像必须与客户端端点的第一个是同一个（否则流量与产物落点错位）"
    );
  });

  it("镜像的 key 前缀一致（⇒ 同一份清单能改写成各镜像自己的形态）", () => {
    const prefixes = new Set(s3Mirrors.map((m) => m.prefix));
    assert.strictEqual(
      prefixes.size,
      1,
      `各镜像的 prefix 必须一致（key 形态一致，只换公共基址）：${[...prefixes].join(" / ")}`,
    );
    assert.strictEqual([...prefixes][0], "clawdao");
  });

  it("密钥不进仓库：per-mirror 凭据用环境变量名引用", () => {
    for (const m of s3Mirrors) {
      assert.ok(
        !m.accessKeyId && !m.secretAccessKey,
        `镜像 ${m.label} 把密钥内联进了 CLAWDAO_S3_MIRRORS_JSON ⇒ 会被提交进仓库`,
      );
      if (m.accessKeyIdEnv) assert.ok(m.secretAccessKeyEnv, `镜像 ${m.label} 只写了一半的凭据来源`);
    }
  });

  it("updater 是开启的，且带公钥（否则验签/更新整个不工作）", () => {
    assert.equal(conf.plugins.updater.active, true, "plugins.updater.active 必须是 true");
    assert.ok(
      typeof conf.plugins.updater.pubkey === "string" &&
        conf.plugins.updater.pubkey.length > 40,
      "plugins.updater.pubkey 缺失或异常 —— 客户端无法验签",
    );
  });

  it("本地生产配置（.env.production.local）与提交态**关键值一致**", () => {
    const localPath = pathResolve(REPO_ROOT, ".env.production.local");
    if (!existsSync(localPath)) return; // 本机没有这个文件 ⇒ 跳过（CI 环境同样）
    const local = parseEnvFile(localPath);
    for (const key of ["CLAWDAO_UPDATE_MIRRORS", "CLAWDAO_UPDATE_URL"]) {
      if (local[key] === undefined) continue;
      assert.strictEqual(
        local[key],
        env[key],
        `${key}：.env.production.local 与 .env.production 不一致 ⇒ 「本地发的包」和「CI 发的包」会指向不同端点`,
      );
    }
  });

  it("本地生产配置（.env.production.local）的镜像拓扑与提交态一致", () => {
    const localPath = pathResolve(REPO_ROOT, ".env.production.local");
    if (!existsSync(localPath)) return;
    const local = parseEnvFile(localPath);
    if (!local.CLAWDAO_S3_MIRRORS_JSON) return;
    assert.strictEqual(
      local.CLAWDAO_S3_MIRRORS_JSON,
      env.CLAWDAO_S3_MIRRORS_JSON,
      "CLAWDAO_S3_MIRRORS_JSON：.env.production.local 与 .env.production 不一致 ⇒ 本机发的包会传到不同的镜像拓扑",
    );
  });
});

describe("镜像的 region 必须与它的 endpoint 指向同一个区域", () => {
  // ⭐ 这一类错**只有真连上 S3 才会暴露**：
  //   `IncorrectRegion - The bucket region not match with the service region`
  //   ⇒ 上传/列举全部失败 ⇒ 而发布流程在**备份语义**下会继续
  //   ⇒ 「七牛云那一路其实一次都没成功」会被当成正常 ⇒ 静默失败。
  // ⇒ 静态判据：从 endpoint 的主机名里解出区域段，与配置里的 region 对齐。
  const regionOfEndpoint = (endpoint) => {
    const m = /^https?:\/\/s3-([a-z0-9-]+)\.qiniucs\.com$/.exec(endpoint || "");
    return m ? m[1] : null;
  };

  const mirrorConfigs = () => JSON.parse(env.CLAWDAO_S3_MIRRORS_JSON);

  it("七牛云镜像的 endpoint 与 region 对齐（实测：桶在 cn-north-1）", () => {
    const qiniu = mirrorConfigs().find((c) => c.endpoint?.includes("qiniucs.com"));
    assert.ok(qiniu, "必须配置七牛云镜像");
    const derived = regionOfEndpoint(qiniu.endpoint);
    assert.ok(derived, `无法从 endpoint 解出区域：${qiniu.endpoint}`);
    assert.strictEqual(
      qiniu.region,
      derived,
      `七牛云镜像 region=${qiniu.region} 与 endpoint 推导出的 ${derived} 不一致` +
        ` ⇒ 每次上传都会报 IncorrectRegion`,
    );
  });

  it("每个镜像的 endpoint 与 region 对齐（全部镜像）", () => {
    for (const c of mirrorConfigs()) {
      const derived = regionOfEndpoint(c.endpoint);
      if (!derived) continue; // 非七牛形态（path-style 等）不适用这条判据
      assert.strictEqual(
        c.region,
        derived,
        `镜像 ${c.label}: region=${c.region} ≠ endpoint 推导出的 ${derived}`,
      );
    }
  });

  it("七牛云 region 不是凭直觉填的 ap-southeast-1", () => {
    const qiniu = mirrorConfigs().find((c) => c.endpoint?.includes("qiniucs.com"));
    assert.notStrictEqual(
      qiniu.region,
      "ap-southeast-1",
      "桶 ddn-hub 的真实区域是 cn-north-1（2026-11-13 探针实测）；" +
        "ap-southeast-1 会让每一次上传/列举都报 IncorrectRegion",
    );
  });
});
