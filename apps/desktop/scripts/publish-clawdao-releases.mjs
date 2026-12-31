#!/usr/bin/env node
/**
 * Publish a ClawDao release to the clawdao-releases GitHub Pages mirror.
 *
 * **Purpose (v1.0.30+)**
 *
 * Pushes the bundle artifacts and a mirror-specific copy of the
 * updater manifest to the public `clawdao/clawdao-releases` GitHub
 * repo, which GitHub Pages serves as
 * `https://clawdao.github.io/clawdao-releases/`. The Tauri 2
 * `plugins.updater.endpoints[]` config has two entries — this is the
 * second one (mirror 2, the fallback when the S3 limschain.com primary is
 * unreachable).
 *
 * **Two modes**
 *
 *   1. **publish** (default): copy the platform's bundles into
 *      `bundles/<version>/` of the mirror repo, rewrite the
 *      `platforms.<triple>.url` field of the existing S3 manifest so
 *      the bundle URLs point at the GH Pages base, and git-push the
 *      manifest JSON to `bundles/<version>/` (so the Pages URL serves it
 *      as `Content-Type: application/json`, which Tauri requires).
 *
 *      ⭐ plan 161 §6.1 —— **仓库根**那份 `latest-*.json`（客户端入口）
 *      **默认不推**；只有显式 `--promote` 才写它 ⇒ 「发布 ≠ 全量」
 *      在 GH Pages 镜像上同样成立。
 *
 *   2. **--cleanup-only**: skip publishing a new version; only remove
 *      `bundles/<oldVersion>/` directories that are older than the
 *      configured `--keep-versions` (default 2) latest versions. This
 *      is what keeps the GH Pages repo under the 5 GB hard size cap
 *      (each release is ~570 MB; 2 latest = ~1.2 GB steady state).
 *
 * The cleanup runs as a final step of the publish mode too, so a
 * single CI invocation handles "push new + drop old".
 *
 * **Why not just GH Releases?**
 *
 * GH Release assets respond with `Content-Type: application/octet-stream`
 * for `.json` files, and Tauri's runtime updater rejects manifests that
 * don't have `Content-Type: application/json` (it parses the response
 * body assuming JSON). GitHub Pages serves static `.json` with the
 * correct content type, so the manifest lives in the repo root and the
 * bundles live in `bundles/<version>/` — Tauri fetches the manifest
 * from `https://clawdao.github.io/clawdao-releases/latest-<target>.json`
 * and downloads the bundle from
 * `https://clawdao.github.io/clawdao-releases/bundles/<version>/<file>`.
 *
 * **Auth**
 *
 * The script authenticates to GitHub with a token from the
 * `CLAWDAO_GH_RELEASES_TOKEN` env var (or `--token-env-var` override).
 * The token must be able to push to the target repo. In CI this is a
 * fine-grained GitHub App installation token with contents:write on
 * `clawdao/clawdao-releases` only (least privilege); locally devs can
 * use a PAT scoped to the same repo.
 *
 * **Usage**
 *
 *   # Publish a single platform's bundles (run once per platform job)
 *   node scripts/publish-clawdao-releases.mjs --version 1.0.30 --platform mac
 *   node scripts/publish-clawdao-releases.mjs --version 1.0.30 --platform win
 *
 *   # Cleanup only (e.g. cron workflow, every 90 days)
 *   node scripts/publish-clawdao-releases.mjs --version 1.0.30 --cleanup-only
 *
 *   # Dry-run (prints plan, no clone/push)
 *   node scripts/publish-clawdao-releases.mjs --version 1.0.30 --platform mac --dry-run
 *
 * **Exit codes**
 *   0 — success
 *   1 — invalid args / missing required env
 *   2 — source release dir missing or has no bundles for the platform
 *   3 — git clone failed
 *   4 — git push failed (after 3 retries)
 *
 * **为什么是「部分克隆」（2026-11-30）**
 *
 * 镜像仓把**发布产物当 git blob 存**（GH Pages 直接从仓库里发文件）
 * ⇒ 远端 tip 上永远挂着几百 MB 的二进制。
 * `git clone --depth 1` **不解决**这件事：depth 只削**历史**，
 * tip 上的 blob 一个都不会少 ⇒ 每次发布都要把上一版产物**全量下载**。
 *
 * 实测（1.0.37 mac 发布，两次全挂）：
 *   · 第一次：`spawnSync /bin/sh ETIMEDOUT`（外层 600 s 超时）
 *   · 第二次：`curl 56 Recv failure: Connection reset by peer`
 *     → `early EOF` → `unpack-objects failed`（exit 128）
 *
 * ⇒ 改成 **部分克隆**（`--filter=blob:none --no-checkout`）：只取 commit + tree，
 * 一个旧 blob 都不下。同一仓库实测：**374.6 MB / 数分钟 → 116 KB / 1.55 s**。
 * 详见下面 `GIT_PARTIAL_CLONE_MIN` 上方的注释。
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { config as dotenvConfig } from "dotenv";
import { resolveS3MirrorConfigs } from "./lib/s3-client.mjs";
// ⭐ plan 161 §6.1 —— 清单落点的**唯一**决策点（纯函数，可单测）。
import {
  MANIFEST_SCOPE_ROOT,
  planPagesManifestDestinations,
} from "./lib/manifest-promotion.mjs";

// __dirname = apps/desktop/scripts/
//   ../..  = apps/desktop
//   ../../.. = <repo root>
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const RELEASE_DIR = path.join(REPO_ROOT, "release");

// ───────────────────────────────────────────────────────────────────────────
// git 能力：部分克隆（partial clone）
// ───────────────────────────────────────────────────────────────────────────
//
// ⚠️ 2026-11-30 —— 镜像仓**把发布产物当 git blob 存**（GH Pages 直接从
// 仓库里发文件）⇒ 远端 tip 上永远挂着几百 MB 的二进制。
//
// `git clone --depth 1` **不解决这个问题**：depth 只削**历史**，
// tip 上的 blob 一个都不会少 ⇒ 每次发布都要把上一版的产物**全量下载**。
// 实测镜像仓 tip = 374.6 MB / 14 个 blob ⇒ 浅克隆仍要下 374.6 MB；
// 在国内链路上不是超时（外层 execSync 600 s）就是中途断流：
//   `curl 56 Recv failure: Connection reset by peer` → `early EOF`
//   → `unpack-objects failed`
// ⇒ **发布必挂**（1.0.37 mac 实测两次全挂）。
//
// 解法：**部分克隆**（`--filter=blob:none`）—— 只取 commit + tree，
// blob 按需再取。而这次发布真正需要的是：
//   · tree（知道 `bundles/` 下有哪些版本、每个文件的 blob SHA）
//   · 我们自己那一份新产物（**本来就本地有**）
// ⇒ **一个旧 blob 都不用下**。实测同一仓库：374.6 MB / 数分钟
//   → **116 KB / 1.55 s**。
//
// `--no-checkout` 让 clone **不检出任何东西** ⇒ 索引是空的、工作区是空的
// ⇒ 连「懒加载根级小文件」那次往返都省了（实测：`--sparse` 的那次懒加载
// 会**卡住**，45 s 超时）。
// 代价是索引要自己 seed（`seedIndexFromHead`：read-tree HEAD + skip-worktree）
// ⇒ `git status` 干净、`git rebase` 不会被「You have unstaged changes」挡住。
//
// ⚠️ 能力门槛：`clone --filter` 需要 git ≥ 2.19 ⇒ 取 **2.25** 为下限
// （留出余量）。老 git 走**全量克隆**回退路径
// （慢，但不会更坏）。
//
// ⚠️ 本机 PATH 里的 git 可能是老版本（实测 `/usr/local/bin/git` = 2.15.0
// 盖住了系统的 `/usr/bin/git` = 2.50.1）⇒ 见 `resolveGit()`：
// 它会**依次探测**候选 git，挑一个支持部分克隆的，并把选择过程打出来。
const GIT_PARTIAL_CLONE_MIN = { major: 2, minor: 25 };

/**
 * 带**退出码**的错误 —— 让调用方（CI / 外层脚本）能区分失败类型。
 *
 * 文档化的退出码：
 *   1 = 参数 / 缺 env
 *   2 = 产物或清单缺失
 *   3 = git clone 失败（网络 / 鉴权）
 *   4 = git push 失败（重试 3 次后）
 */
class PublishError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.name = "PublishError";
    this.code = code;
  }
}

/**
 * 候选 git（按优先级）。
 * `CLAWDAO_GIT_BIN` 是**显式覆盖** —— 给了就只用它（不再探测别的）。
 */
function gitCandidates() {
  const explicit = process.env.CLAWDAO_GIT_BIN;
  if (explicit) return [explicit];
  return [
    "git", // PATH
    "/opt/homebrew/bin/git", // Homebrew (Apple Silicon)
    "/usr/bin/git", // Xcode / Apple Git
    "/usr/local/opt/git/bin/git", // Homebrew (Intel)
  ];
}

/**
 * 从 `git --version` 的输出里解析版本号。
 * 「git version 2.50.1 (Apple Git-155)」→ `{major:2, minor:50, patch:1}`。
 *
 * @param {string} text
 * @returns {{major:number, minor:number, patch:number}|null}
 */
function parseGitVersion(text) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text ?? ""));
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] === undefined ? 0 : Number(m[3]),
  };
}

/**
 * 这个 git 能不能做部分克隆（`clone --filter=blob:none --no-checkout`）。
 *
 * @param {{major:number, minor:number, patch:number}|null} version
 * @returns {boolean}
 */
function supportsPartialClone(version) {
  if (!version) return false;
  if (version.major !== GIT_PARTIAL_CLONE_MIN.major) {
    return version.major > GIT_PARTIAL_CLONE_MIN.major;
  }
  return version.minor >= GIT_PARTIAL_CLONE_MIN.minor;
}

/**
 * 拼 `git clone` 的参数（**纯函数**，可单测）。
 *
 * ⭐ 这是「不再下载旧产物」这条不变量的**唯一**决策点 ——
 * 回归测试直接断言这几个 flag 在/不在。
 *
 * @param {{url:string, branch:string, dir:string, partialClone:boolean}} params
 * @returns {string[]}
 */
function buildCloneArgs({ url, branch, dir, partialClone }) {
  const args = ["clone"];
  if (partialClone) {
    // 只取 commit + tree；blob 按需再取（本次发布一个旧 blob 都不需要）。
    args.push("--filter=blob:none");
    // ⚠️ 用 `--no-checkout` 而不是 `--sparse`：
    //   `--sparse` 会在克隆结束时**检出**稀疏锥里的文件（根级小文件）
    //   ⇒ 触发一次**懒加载**（去远端取那两个 blob）⇒ 多一次往返；
    //   实测这条懒加载会**卡住**（连接挂着不收尾，45 s 超时）。
    //   `--no-checkout` 一个 blob 都不取 ⇒ 克隆只有一次往返 ✓。
    //   代价：索引是**空的**、工作区是**空的** ⇒ 索引得自己 seed
    //   （见 `seedIndexFromHead`）。
    args.push("--no-checkout");
    // ⚠️ **不要** `--depth 1`：浅克隆正是 maintenance 的 **prefetch** 任务
    //   的触发条件（它的职责就是「把浅边界补全」）⇒ 它会去远端拉
    //   旧产物 blob，把部分克隆省下的下载又还回去（实测 384 MB）。
    //   镜像仓的历史很小（每次发布 1 个 commit）⇒ 全历史只带 commit + tree，
    //   blob 仍然被 filter 排除 ⇒ 克隆依然是几 KB。
  }
  args.push("--branch", branch, "--single-branch");
  if (!partialClone) {
    // 老 git 回退路径：全量克隆 ⇒ 浅一点总比全历史强（历史里也有 blob）。
    args.push("--depth", "1");
  }
  args.push(url, dir);
  return args;
}

/**
 * 环境相关的**逃生口**：把 github.com 钉到某个可用 IP。
 *
 * ⚠️ 为什么需要（2026-11-30 实测）：
 *   本机所在网络的 DNS 对 `github.com` **时好时坏** ——
 *   解析到 `140.82.112.3` / `140.82.121.3` 时，TCP 连上了但
 *   **TLS 握手永远不完成** ⇒ clone 挂死（30 s 直接打满）。
 *   换到 `140.82.113.3` 之类 ⇒ 1~2 s 克隆完成。
 *   实测：不带钉 3 次里有 1 次挂死；带钉 3/3 成功、每次 1~2 s。
 *
 * 格式 = curl 的 RESOLVE 语法：`host:port:ip`（多个用逗号分隔）。
 * 例：`CLAWDAO_GH_RESOLVE=github.com:443:140.82.113.3`
 *
 * 这是**环境级**问题（DNS 污染）⇒ 做成环境变量而不是写死在脚本里：
 * CI 和网络正常的机器不设即可。
 *
 * @returns {string[]} 传给 git 的 `-c key=value` 参数（可能为空）
 */
function gitResolveConfigArgs() {
  const raw = process.env.CLAWDAO_GH_RESOLVE;
  if (!raw || !raw.trim()) return [];
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const args = [];
  for (const entry of entries) {
    // ⚠️ git 的 `http.curloptResolve` 是**字符串列表**配置 ⇒ 每个地址
    //   要单独一个 `-c`（逗号串会被 curl 当成一条非法 entry，报
    //   "Couldn't parse CURLOPT_RESOLVE entry"）。
    args.push("-c", `http.curloptResolve=${entry}`);
  }
  return args;
}

// Load .env files from repo root so users can put
// `CLAWDAO_GH_RELEASES_TOKEN_FILE=...` in .env.local /
// .env.production.local and have it land in process.env. Mirrors the
// loading done by `load-build-env.mjs` (which only runs from
// `build-desktop.mjs` — this script is invoked standalone via
// `yarn publish-clawdao-releases` and never goes through that path).
// Priority: .env.production.local > .env.production > .env.local > .env
// (matches the rest of the project).
const NODE_ENV = process.env.NODE_ENV || "production";
for (const name of [
  ".env",
  NODE_ENV === "test" ? null : ".env.local",
  `.env.${NODE_ENV}`,
  NODE_ENV === "test" ? null : `.env.${NODE_ENV}.local`,
].filter(Boolean)) {
  const full = path.join(REPO_ROOT, name);
  if (!fs.existsSync(full)) continue;
  const r = dotenvConfig({ path: full, override: true, debug: false });
  if (!r.error && r.parsed) {
    const n = Object.keys(r.parsed).length;
    console.log(`[publish-clawdao-releases] loaded ${name} (${n} key${n === 1 ? "" : "s"})`);
  }
}

// URL bases the script knows about. `s3` is what generate-manifest.mjs
// embeds in the default S3 manifest; `gh-pages` is what we rewrite it
// to for the mirror. Both are public HTTPS so the script doesn't need
// any extra config to do the rewrite — we only need to know the prefix
// shape, not the contents of the bucket.
//
// ⭐ 2026-11-13 —— **S3 侧不再是单一形态**，且改写要剥掉的是
//   「公共基址 **+ key 前缀**」，不是光剥基址：
//
//   · 七牛云（桶 `ddn-hub` 绑定域名 `s3.limschain.com`）
//     公共地址 = https://s3.limschain.com/clawdao/<version>/<file>
//     （**桶名不在路径里**；`s3.limschain.com/ddn-hub/...` 永远 404 —— 实测）
//   · path-style 形态（如本地 MinIO）
//     公共地址 = <endpoint>/<bucket>/clawdao/<version>/<file>
//
//   GH-Pages 的布局是 `bundles/<version>/<file>` ⇒ **没有 `clawdao/` 这一层**
//   ⇒ 可剥离前缀 = `<公共基址>/<key 前缀>`：
//     https://s3.limschain.com/clawdao
//   ⇒ 候选表**按长度降序**（最具体优先），否则 `…/s3.limschain.com`
//     会先命中、把 `clawdao/` 留在 tail 里。
function collectS3PublicBases() {
  const bases = new Set();
  const addBase = (base, prefix) => {
    if (!base) return;
    const b = String(base).trim().replace(/\/+$/, "");
    const p = String(prefix || "").trim().replace(/^\/+|\/+$/g, "");
    bases.add(p ? `${b}/${p}` : b);
  };
  // ① 各镜像自己的「公共基址 + 前缀」（最准）
  try {
    for (const cfg of resolveS3MirrorConfigs()) {
      addBase(cfg.publicBaseUrl, cfg.prefix);
    }
  } catch {
    // 解析失败不致命 —— 下面还有硬编码兜底。
  }
  // ② env 全局基址（+ 默认前缀）
  addBase(process.env.CLAWDAO_UPDATE_URL, "clawdao");
  // ③ 已知形态的硬编码兜底（含历史形态：老清单里可能有）
  addBase("https://s3.limschain.com", "clawdao");
  addBase("https://s3.limschain.com/ddn-hub", "clawdao");
  // 最长优先 ⇒ 最具体的前缀先试
  return [...bases].sort((a, b) => b.length - a.length);
}

const S3_PUBLIC_BASES = collectS3PublicBases();
const GH_PAGES_BASE = "https://clawdao.github.io/clawdao-releases";

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    version: null,
    platform: null,
    cleanupOnly: false,
    keepVersions: 2,
    repo: process.env.CLAWDAO_GH_RELEASES_REPO || "clawdao/clawdao-releases",
    tokenEnvVar: "CLAWDAO_GH_RELEASES_TOKEN",
    branch: "main",
    dryRun: false,
    localRepo: null, // for testing: skip clone, use this existing clone
    // ⭐ plan 161 §6.1 —— 「发布门」开关：GH Pages 镜像**默认不推根清单**。
    //   清单落在 `bundles/<version>/`（每版本）；仓库根的 `latest-*.json`
    //   是客户端入口 ⇒ 只有显式 --promote 才写。
    promote: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--version" && args[i + 1]) {
      result.version = args[++i];
    } else if (a === "--platform" && args[i + 1]) {
      const p = args[++i];
      if (!["mac", "win", "linux"].includes(p)) {
        console.error(
          `[publish-clawdao-releases] --platform must be mac|win|linux, got '${p}'.`
        );
        process.exit(1);
      }
      result.platform = p;
    } else if (a === "--cleanup-only") {
      result.cleanupOnly = true;
    } else if (a === "--keep-versions" && args[i + 1]) {
      result.keepVersions = parseInt(args[++i], 10);
    } else if (a === "--repo" && args[i + 1]) {
      result.repo = args[++i];
    } else if (a === "--token-env-var" && args[i + 1]) {
      result.tokenEnvVar = args[++i];
    } else if (a === "--branch" && args[i + 1]) {
      result.branch = args[++i];
    } else if (a === "--dry-run") {
      result.dryRun = true;
    } else if (a === "--local-repo" && args[i + 1]) {
      result.localRepo = args[++i];
    } else if (a === "--promote") {
      // ⭐ plan 161 §6.1 —— 显式提升 GH Pages 镜像的根清单。
      result.promote = true;
    }
  }
  return result;
}

/**
 * Determine which bundle files belong to the given platform in
 * `release/<version>/`. Returns a list of absolute paths. Returns
 * empty list if no platform bundles found (caller decides whether
 * that's a hard error or just a no-op).
 *
 * `releaseDir` is exposed as a parameter (defaulting to the script's
 * RELEASE_DIR constant) so unit tests can exercise the file-matching
 * logic against a temp dir without touching the real release/ tree.
 *
 * We match on the canonical ClawDao installer filename pattern
 * `<productName>_<version>_<arch>...` (see upload-release.mjs
 * parseInstallerVersion for the upstream reference). The `<arch>` and
 * installer extension together tell us which platform a file is for.
 */
function findPlatformBundles(version, platform, releaseDir = RELEASE_DIR) {
  const dir = path.join(releaseDir, version);
  if (!fs.existsSync(dir)) return [];
  const all = fs.readdirSync(dir);
  const out = [];
  // ⚠️ 2026-11-30 —— **不要**用「文件名含版本号」来筛选。
  //
  // `release/<version>/` 这个**目录本身就是版本作用域**，里面的东西都属于该版本。
  // 旧实现额外要求 `lower.includes(version)`，结果把 macOS 真正的**更新载荷**
  //   ClawDao_aarch64.app.tar.gz / ClawDao_universal.app.tar.gz / ClawDao_x64.app.tar.gz
  // 整批漏掉（**这些文件名不带版本号** —— consolidate-bundles.mjs 只给 tarball
  // 补 **arch** 后缀，刻意不补版本号，见该文件 377 / 390-402 行）。
  // ⇒ 镜像里只落了 .dmg，而清单的 url 指向的正是那些 tarball
  //   ⇒ 客户端从镜像下载会 404。
  //
  // 扩展名白名单保持不变（清单/摘要文件仍被排除）。
  for (const name of all) {
    const lower = name.toLowerCase();
    if (platform === "mac") {
      // .app.tar.gz (primary updater payload) and .dmg (manual install)
      if (
        lower.endsWith(".app.tar.gz") ||
        lower.endsWith(".dmg") ||
        lower.endsWith(".app.tar.gz.sig") ||
        lower.endsWith(".dmg.sig")
      ) {
        out.push(path.join(dir, name));
      }
    } else if (platform === "win") {
      if (
        lower.endsWith(".msi") ||
        lower.endsWith(".exe") ||
        lower.endsWith(".msi.sig") ||
        lower.endsWith(".exe.sig")
      ) {
        out.push(path.join(dir, name));
      }
    } else if (platform === "linux") {
      if (
        lower.endsWith(".deb") ||
        lower.endsWith(".AppImage") ||
        lower.endsWith(".appimage") ||
        lower.endsWith(".rpm") ||
        lower.endsWith(".deb.sig") ||
        lower.endsWith(".AppImage.sig")
      ) {
        out.push(path.join(dir, name));
      }
    }
  }
  return out.sort();
}

/**
 * Rewrite a manifest's `platforms.<triple>.url` field to point at the
 * GH Pages mirror. Operates on the parsed JSON object in place and
 * returns the (possibly modified) object. Bundles that don't reference
 * a known S3 base are left alone (defensive — should never happen
 * with manifests produced by generate-manifest.mjs, but the script
 * must not silently corrupt a manifest).
 *
 * URL shape transformation:
 *   s3:    https://<s3 base>/<version>/<file>
 *   pages: https://clawdao.github.io/clawdao-releases/bundles/<version>/<file>
 *
 * ⚠️ 2026-11-13 —— S3 侧有**多种**基址（七牛云绑定域名 / path-style /
 *   历史形态）⇒ 逐个试，命中即用；tail 始终是 `<version>/<file>`
 *   （GH 布局里**没有** `clawdao/` 这一层）。
 */
function rewriteManifestUrlsToGhPages(manifest) {
  const platforms = manifest?.platforms;
  if (!platforms) return manifest;
  for (const triple of Object.keys(platforms)) {
    const url = platforms[triple]?.url;
    if (typeof url !== "string") continue;
    if (url.startsWith(`${GH_PAGES_BASE}/`)) {
      // Already pointing at the mirror — leave as-is (idempotent).
      continue;
    }
    const base = S3_PUBLIC_BASES.find((b) => url.startsWith(`${b}/`));
    if (base) {
      const tail = url.slice(base.length + 1); // "<version>/<file>"
      platforms[triple].url = `${GH_PAGES_BASE}/bundles/${tail}`;
    } else {
      console.warn(
        `  [warn] Manifest platform ${triple} has unexpected URL "${url}" — leaving unchanged.`
      );
    }
  }
  return manifest;
}

/**
 * Find the per-target manifest files generated by generate-manifest.mjs
 * for the given version. These are the `latest-<target>.json` files
 * that Tauri's runtime queries.
 *
 * `releaseDir` is exposed as a parameter (defaulting to the script's
 * RELEASE_DIR constant) so unit tests can exercise the matching logic
 * against a temp dir without touching the real release/ tree.
 */
function findManifestsForVersion(version, releaseDir = RELEASE_DIR) {
  const dir = path.join(releaseDir, version);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (/^latest-.+\.json$/.test(name)) {
      out.push({ name, path: path.join(dir, name) });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 把改写完 URL 的清单写到 GH Pages 镜像的落点。
 *
 * ⭐ 抽成独立函数（可单测）—— 接线点必须能被测试**直接打到**。
 *
 * ⚠️ 2026-11-30 事故 —— 这段代码在 plan 161（`202b71a3`）之前是：
 *
 *   const dest = path.join(workTree, name);      // ← dest 是**路径字符串**
 *
 * plan 161 把它换成了 `planPagesManifestDestinations()` 的返回值
 * —— 那是**条目对象** `{ scope, fileName, destPath }`，路径在 `.destPath` 字段。
 * 但所有使用点（`path.dirname(dest)` / `fs.writeFileSync(dest, …)` /
 * `path.relative(workTree, dest)`）**一个都没跟着改** ⇒ 真发版时炸：
 *
 *   Error: The "path" argument must be of type string. Received an instance of Object
 *
 * 纯函数 `planPagesManifestDestinations` 本身有测试（manifest-promotion.test.mjs
 * 断言的是 `destPath`），**但真实接线点没有任何测试** ⇒ 绿灯放过了红灯。
 * 这正是 coding-standards §11「重构前测试」要拦的场景：形状变了，消费点没测。
 *
 * 现在这段逻辑是**被测的纯接线函数**，且 destPath 缺失时抛**可读的**错误，
 * 而不是 Node 那句天书般的 path 类型错误。
 *
 * @param {{
 *   workTree: string,
 *   manifests: Array<{name: string, path: string}>,
 *   destPlan: Array<{scope: string, fileName: string, destPath: string}>,
 *   dryRun?: boolean,
 *   log?: (msg: string) => void,
 * }} params
 * @returns {Array<{fileName: string, scope: string, destPath: string}>} 实际处理的落点
 */
function writePagesManifests({
  workTree,
  manifests,
  destPlan,
  dryRun = false,
  log = console.log,
}) {
  const handled = [];
  for (const { name, path: srcPath } of manifests) {
    const raw = fs.readFileSync(srcPath, "utf8");
    const manifest = JSON.parse(raw);
    const rewritten = rewriteManifestUrlsToGhPages(manifest);
    for (const dest of destPlan.filter((d) => d.fileName === name)) {
      // ⚠️ dest 是**条目对象**，路径在 destPath 字段 —— 不可当成字符串用。
      const destPath = dest?.destPath;
      if (typeof destPath !== "string") {
        throw new TypeError(
          `planPagesManifestDestinations entry for "${name}" has no string destPath ` +
            `(got ${typeof destPath}). The plan entries are objects { scope, fileName, destPath } — ` +
            `use entry.destPath, not the entry itself.`
        );
      }
      if (dryRun) {
        log(
          `  [dry-run] Would rewrite ${name} (${Object.keys(rewritten.platforms || {}).length} platform(s)) and copy to ${path.relative(workTree, destPath)}`
        );
      } else {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, JSON.stringify(rewritten, null, 2) + "\n");
        log(
          `  [copy] ${path.relative(workTree, destPath)} (URLs rewritten${
            dest.scope === MANIFEST_SCOPE_ROOT ? " — 根清单已提升" : ""
          })`
        );
      }
      handled.push({ fileName: name, scope: dest.scope, destPath });
    }
  }
  return handled;
}

/**
 * Git clone the mirror repo (or skip if --local-repo was given) to a
 * temp dir. Returns the absolute path of the working tree.
 */
/**
 * Exchange a GitHub App private key (PEM) for a short-lived installation
 * access token that can be used for HTTPS basic auth / git push.
 *
 * Why we need this: the original token from CLAWDAO_GH_RELEASES_TOKEN(FILE)
 * is a GitHub App PEM (multi-line RSA private key starting with
 * `-----BEGIN RSA PRIVATE KEY-----`). PEM is used to RS256-sign a JWT,
 * which is then exchanged with the GitHub API for a ~10-minute
 * installation access token. Only that access token (a short opaque
 * string like `ghs_xxx`) is suitable for `https://<token>@github.com`
 * basic auth — the PEM itself is multi-line and breaks URL parsing.
 *
 * Two env vars required (besides the PEM):
 *   - CLAWDAO_GH_APP_ID           — GitHub App numeric ID
 *   - CLAWDAO_GH_INSTALLATION_ID   — installation ID for the target
 *                                    repo (or we auto-discover via
 *                                    GET /app/installations if env not set)
 *
 * Spec: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
 *
 * @param {string} pem  RSA private key in PEM format
 * @param {string} repo  "owner/name" — only used for installation auto-discovery
 * @returns {Promise<string>}  the installation access token (single-line, URL-safe)
 */
async function exchangeGitHubAppPemForInstallationToken(pem, repo) {
  const crypto = await import("node:crypto");

  const appId = process.env.CLAWDAO_GH_APP_ID;
  if (!appId) {
    throw new Error(
      "CLAWDAO_GH_APP_ID is required when CLAWDAO_GH_RELEASES_TOKEN(FILE) is a GitHub App PEM. " +
        "Set it to the GitHub App's numeric ID (shown in the App settings page).",
    );
  }

  // 1) Build + sign a JWT.
  //    header:  {"alg":"RS256","typ":"JWT"}
  //    payload: {"iat": now-60, "exp": now+10min, "iss": appId}
  //    GitHub rejects tokens with iat > 60s old or exp < now, so we
  //    skew by 60s on both ends for clock-skew safety.
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iat: now - 60,
    exp: now + 10 * 60,
    iss: appId,
  };
  const b64u = (obj) =>
    Buffer.from(JSON.stringify(obj))
      .toString("base64")
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  const headerB64 = b64u(header);
  const payloadB64 = b64u(payload);
  const signingInput = `${headerB64}.${payloadB64}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  // node:crypto accepts PEM directly via .sign(privateKey, ...) when
  // privateKey is a string. Output is a base64 Buffer — base64url-encode
  // the same way.
  const sig = signer.sign(pem);
  const sigB64 = sig
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  const jwt = `${signingInput}.${sigB64}`;
  console.log(
    `[publish-clawdao-releases] Signed RS256 JWT (${jwt.length} chars, exp ${new Date((now + 10 * 60) * 1000).toISOString()})`,
  );

  // 2) Resolve installation_id — explicit env wins, else auto-discover.
  let installationId = process.env.CLAWDAO_GH_INSTALLATION_ID;
  if (!installationId) {
    console.log(
      `[publish-clawdao-releases] CLAWDAO_GH_INSTALLATION_ID not set — auto-discovering via GET /app/installations`,
    );
    const instResp = await fetch("https://api.github.com/app/installations", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${jwt}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "clawdao-publish",
      },
    });
    if (!instResp.ok) {
      throw new Error(
        `GET /app/installations failed: ${instResp.status} ${instResp.statusText}\n${await instResp.text()}`,
      );
    }
    const installations = await instResp.json();
    // Find the installation whose accessible repos include `repo`.
    // ⚠️ GET /installation/repositories ONLY accepts an INSTALLATION
    // access token — an app-level JWT gets 401 "Bad credentials" on
    // that endpoint (v1.0.41 round 6: single-installation app was
    // reported as "No installation found that has access to ...").
    // So for each candidate installation we first mint a short-lived
    // installation token (JWT is valid for THAT call), then list its
    // repos with the installation token.
    const withRepos = await Promise.all(
      installations.map(async (i) => {
        try {
          const mintResp = await fetch(
            `https://api.github.com/app/installations/${i.id}/access_tokens`,
            {
              method: "POST",
              headers: {
                Accept: "application/vnd.github+json",
                Authorization: `Bearer ${jwt}`,
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "clawdao-publish",
              },
            },
          );
          if (!mintResp.ok) return { inst: i, has: false };
          const mintData = await mintResp.json();
          const reposResp = await fetch(`${i.repositories_url}?per_page=100`, {
            headers: {
              Accept: "application/vnd.github+json",
              Authorization: `Bearer ${mintData.token}`,
              "X-GitHub-Api-Version": "2022-11-28",
              "User-Agent": "clawdao-publish",
            },
          });
          if (!reposResp.ok) return { inst: i, has: false };
          const reposData = await reposResp.json();
          const has = (reposData.repositories || []).some((r) => r.full_name === repo);
          return { inst: i, has };
        } catch {
          return { inst: i, has: false };
        }
      }),
    );
    const matched = withRepos.find((x) => x.has);
    if (!matched) {
      throw new Error(
        `No installation found that has access to ${repo}. ` +
          `Found ${installations.length} installation(s) for app ${appId}. ` +
          `Set CLAWDAO_GH_INSTALLATION_ID explicitly.`,
      );
    }
    installationId = matched.inst.id;
    console.log(
      `[publish-clawdao-releases] Auto-discovered installation_id=${installationId} (account=${matched.inst.account?.login ?? "?"})`,
    );
  }

  // 3) Exchange JWT for a short-lived installation access token.
  const tokenResp = await fetch(
    `https://api.github.com/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${jwt}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "clawdao-publish",
      },
    },
  );
  if (!tokenResp.ok) {
    throw new Error(
      `POST /app/installations/${installationId}/access_tokens failed: ${tokenResp.status} ${tokenResp.statusText}\n${await tokenResp.text()}`,
    );
  }
  const tokenData = await tokenResp.json();
  if (!tokenData.token) {
    throw new Error(
      `GitHub App token exchange returned no token field: ${JSON.stringify(tokenData).slice(0, 500)}`,
    );
  }
  console.log(
    `[publish-clawdao-releases] Got installation access token (${tokenData.token.length} chars, expires ${tokenData.expires_at})`,
  );
  return tokenData.token;
}

/**
 * 这个文件是不是「同机其他用户可读」。
 *
 * ⚠️ 2026-11-30 —— **Windows 上必须跳过**。
 * win32 没有 POSIX 权限位：`fs.statSync().mode` 在 Windows 上典型是
 * `0o100666`（或 `0o100444` 之类），`mode & 0o077` 恒为 `0o066` ≠ 0
 * ⇒ 这道检查在 Windows 上**永远为真**，于是每个 win job 都会打一条
 * 「world-readable, recommend chmod 600」——而 `chmod` 在 Windows 上
 * 根本没有意义，等于给出一条无法执行的建议（纯噪音，且会误导人）。
 *
 * @param {number} mode `fs.statSync().mode`
 * @param {string} [platform=process.platform] 便于单测注入
 * @returns {boolean} true = 别的用户能读（值得警告）
 */
function isWorldReadable(mode, platform = process.platform) {
  if (platform === "win32") return false;
  return (mode & 0o077) !== 0;
}

async function cloneMirrorRepo({ repo, token, branch, localRepo, dryRun, gitInfo }) {
  if (localRepo) {
    if (!fs.existsSync(localRepo)) {
      throw new Error(`--local-repo path does not exist: ${localRepo}`);
    }
    console.log(`[publish-clawdao-releases] Using local repo: ${localRepo}`);
    return localRepo;
  }
  // Resolve token: prefer CLAWDAO_GH_RELEASES_TOKEN_FILE (a path to a
  // PEM / token file with 0600 perms) over the raw env var. .env files
  // can't hold multi-line PEMs (dotenv doesn't support multi-line
  // values), so most users will store the PEM in a file and point at
  // it via this file env. Falls back to env var for CI / simple dev.
  let tokenValue = process.env[token];
  const tokenFile = process.env.CLAWDAO_GH_RELEASES_TOKEN_FILE;
  if (!tokenValue && tokenFile) {
    if (!fs.existsSync(tokenFile)) {
      throw new Error(
        `CLAWDAO_GH_RELEASES_TOKEN_FILE set but file not found: ${tokenFile}`,
      );
    }
    const fileStat = fs.statSync(tokenFile);
    if (isWorldReadable(fileStat.mode)) {
      console.warn(
        `[publish-clawdao-releases] WARNING: ${tokenFile} is world-readable (mode 0${(fileStat.mode & 0o777).toString(8)}). Recommend chmod 600.`,
      );
    }
    tokenValue = fs.readFileSync(tokenFile, "utf8").trim();
    console.log(
      `[publish-clawdao-releases] Token loaded from file: ${tokenFile} (${tokenValue.length} chars)`,
    );
  }
  if (!tokenValue) {
    throw new Error(
      `GitHub token not set: env var ${token} is required for push. ` +
        `Or set CLAWDAO_GH_RELEASES_TOKEN_FILE=/path/to/<token>.pem to read from a file.`,
    );
  }

  // Detect PEM private key. git URL basic auth (`https://x-access-token:<token>@github.com/...`)
  // only accepts URL-safe single-line tokens (PATs / installation tokens). A multi-line
  // PEM would break the URL parser — see the error format:
  //   URL rejected: Malformed input to a URL function
  // We need to convert the GitHub App PEM into a short-lived installation token first
  // (RS256-signed JWT → POST /app/installations/{id}/access_tokens).
  const isPem =
    tokenValue.startsWith("-----BEGIN") && tokenValue.includes("PRIVATE KEY-----");
  if (isPem) {
    tokenValue = await exchangeGitHubAppPemForInstallationToken(tokenValue, repo);
  }
  // Use a unique temp dir per run so concurrent CI jobs don't collide.
  const cloneDir = path.join(
    os.tmpdir(),
    `clawdao-releases-clone-${process.pid}-${Date.now()}`
  );
  const authUrl = `https://x-access-token:${tokenValue}@github.com/${repo}.git`;
  if (dryRun) {
    console.log(
      `[publish-clawdao-releases] [dry-run] Would clone ${repo} (branch ${branch}) to ${cloneDir}`
    );
    // Create an empty dir so the rest of the script can still walk it.
    fs.mkdirSync(cloneDir, { recursive: true });
    fs.writeFileSync(path.join(cloneDir, ".gitkeep"), "");
    return cloneDir;
  }
  console.log(
    `[publish-clawdao-releases] Cloning ${repo} (branch ${branch}) to ${cloneDir}...`
  );
  const cloneArgs = buildCloneArgs({
    url: authUrl,
    branch,
    dir: cloneDir,
    partialClone: gitInfo.supportsPartialClone,
  });
  // ⚠️ IP 钉（环境逃生口）—— DNS 被污染时，解析到的 IP 会「连上但
  //   TLS 握手永不完成」⇒ clone 挂死。钉到可用 IP ⇒ 稳定 1~2 s。
  const resolveArgs = gitResolveConfigArgs();
  if (resolveArgs.length > 0) {
    console.log(
      `[publish-clawdao-releases] 使用 CLAWDAO_GH_RESOLVE 钉住 github.com：${process.env.CLAWDAO_GH_RESOLVE}`,
    );
  }
  if (gitInfo.supportsPartialClone) {
    console.log(
      `[publish-clawdao-releases] 部分克隆模式：只取 commit + tree，不下载镜像仓里的历史产物（旧版本二进制动辄几百 MB）。`
    );
  } else {
    console.warn(
      `[publish-clawdao-releases] WARNING: git ${gitInfo.versionText} 太老（不支持部分克隆）⇒ 回退到全量克隆，` +
        `会下载镜像仓里的上一版产物（可能几百 MB，慢且易断流）。装个新 git 或设 CLAWDAO_GIT_BIN 指向新版即可。`,
    );
  }
  // 克隆是整个发布里**唯一**的下载步骤 ⇒ 给它重试 + 超时。
  // 断流（`curl 56 … early EOF`）和「DNS 解析到黑洞 IP ⇒ TLS 握手挂死」
  // 都是本机常态，不是意外。
  //
  // ⚠️ 重试前必须把上一次的**残留目录**删掉 ——
  //   否则 `git clone` 会直接报 "destination path already exists and is not
  //   an empty directory"，第二次尝试秒挂 ⇒ 重试形同虚设。
  //
  // ⚠️ 超时按模式给：部分克隆只有几百 KB ⇒ 45 s 足够
  //   （正常 1~2 s；黑洞 IP 是「握手永不完成」，只能靠超时打断）；
  //   全量克隆要搬几百 MB ⇒ 给 15 分钟。
  await runGitWithRetry(gitInfo.bin, [...resolveArgs, ...cloneArgs], {
    attempts: 4,
    timeoutMs: gitInfo.supportsPartialClone ? 45_000 : 15 * 60_000,
    label: "clone",
    beforeRetry: () => {
      try {
        fs.rmSync(cloneDir, { recursive: true, force: true });
      } catch {
        // best-effort
      }
    },
  });

  // ⭐ commit 需要 author 身份。本地开发机有全局 user.name/email，CI
  // runner 没有 ⇒ "Author identity unknown / empty ident name"（v1.0.41
  // 第七轮，win+linux 同时挂在 clone 之后的首次 commit）。只配
  // cloneDir 的 local config，不污染宿主全局配置。
  await runGitWith(gitInfo.bin, ["config", "user.name", "clawdao-releases-bot"], {
    cwd: cloneDir,
    timeoutMs: 10_000,
  });
  await runGitWith(gitInfo.bin, ["config", "user.email", "bot@clawdao.local"], {
    cwd: cloneDir,
    timeoutMs: 10_000,
  });
  return cloneDir;
}

/**
 * 跑一条 git 命令（可指定二进制 + 超时）。
 *
 * ⚠️ 二进制必须显式传 —— 不能用 PATH 里的 `git`：
 * clone 可能是 2.50 建的（部分克隆），后续 `commit` / `push` 却由 PATH 里的
 * 2.15 执行 ⇒ 两套 git 混用，promisor pack 语义对不上 ⇒ 静默出错。
 *
 * @param {string} bin git 可执行文件路径
 * @param {string[]} args
 * @param {{timeoutMs?:number}} [opts]
 */
function runGitWith(bin, args, opts = {}) {
  const { timeoutMs = 0, ...spawnOpts } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...spawnOpts,
    });
    let stdout = "";
    let stderr = "";
    let timer = null;
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(arg);
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* 已经退了 */
        }
        finish(
          reject,
          new Error(
            `git ${args[0]} timed out after ${Math.round(timeoutMs / 1000)}s\n  stderr: ${stderr.trim()}`
          ),
        );
      }, timeoutMs);
      timer.unref?.();
    }
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => finish(reject, err));
    child.on("exit", (code) => {
      if (code === 0) finish(resolve, { stdout, stderr });
      else
        finish(
          reject,
          new Error(
            `git ${args[0]} exited ${code}\n  stderr: ${stderr.trim()}\n  stdout: ${stdout.trim()}`
          ),
        );
    });
  });
}

/**
 * 带重试地跑一条 git 命令（网络类失败才值得重试）。
 *
 * @param {string} bin
 * @param {string[]} args
 * @param {{attempts?:number, timeoutMs?:number, label?:string, beforeRetry?:()=>void}} [opts]
 */
async function runGitWithRetry(bin, args, opts = {}) {
  const { attempts = 3, timeoutMs = 0, label = args[0], beforeRetry } = opts;
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await runGitWith(bin, args, { timeoutMs });
    } catch (err) {
      lastErr = err;
      if (attempt === attempts) break;
      const delayMs = 2000 * attempt;
      console.warn(
        `[publish-clawdao-releases] git ${label} 失败（attempt ${attempt}/${attempts}）：${err.message.split("\n")[0]} —— ${delayMs / 1000}s 后重试`
      );
      beforeRetry?.();
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

/**
 * 挑一个**能做部分克隆**的 git。
 *
 * ⚠️ 为什么不能直接用 PATH 里的 `git`：
 *   实测本机 `/usr/local/bin/git` = **2.15.0**（老手工安装，盖住了系统的
 *   `/usr/bin/git` = 2.50.1）⇒ `--filter` 直接报 usage 错误。
 *
 * ⇒ 依次探测候选，挑第一个支持部分克隆的；一个都没有 ⇒ 退回 PATH 里的
 * （全量克隆路径仍然能跑，只是慢）。
 *
 * @param {{candidates?:string[]}} [opts]
 * @returns {Promise<{bin:string, versionText:string, version:object|null, supportsPartialClone:boolean}>}
 */
async function resolveGit(opts = {}) {
  const candidates = opts.candidates ?? gitCandidates();
  const probed = [];
  let fallback = null;
  for (const bin of candidates) {
    let versionText = "";
    try {
      const { stdout } = await runGitWith(bin, ["--version"], { timeoutMs: 15_000 });
      versionText = stdout.trim();
    } catch (err) {
      probed.push(`${bin} → 不可用`);
      continue;
    }
    const version = parseGitVersion(versionText);
    const info = {
      bin,
      versionText,
      version,
      supportsPartialClone: supportsPartialClone(version),
    };
    probed.push(`${bin} → ${versionText}`);
    if (info.supportsPartialClone) {
      if (probed.length > 1) {
        console.log(`[publish-clawdao-releases] git 探测：${probed.join(" ｜ ")}`);
      }
      console.log(
        `[publish-clawdao-releases] 使用 git ${versionText}（${bin}）—— 支持部分克隆`
      );
      return info;
    }
    if (!fallback) fallback = info;
  }
  if (!fallback) {
    throw new Error(
      `No usable git found (tried: ${candidates.join(", ")}). Install git or set CLAWDAO_GIT_BIN.`
    );
  }
  console.warn(
    `[publish-clawdao-releases] WARNING: 没有找到支持部分克隆的 git（探测：${probed.join(" ｜ ")}）⇒ 退回全量克隆。`
  );
  return fallback;
}

/**
 * 一次 push 失败是否属于「远端已前进」类冲突。
 *
 * ⚠️ 这类冲突**原地重试治不了** —— 远端不会退回去，重试 N 次结果一样。
 */
const NON_FAST_FORWARD_RE =
  /non-fast-forward|fetch first|behind its remote counterpart|stale info|cannot lock ref|rejected/i;

/**
 * 把本地 commit 变基到远端分支最新之上（用于从「远端已前进」冲突里恢复）。
 *
 * ⭐ 浅克隆（`--depth 1`）下**直接可用**：共同祖先就是浅克隆的根，
 * `git fetch` 把新 tip 拉下来后，rebase 以那个根为共同祖先。
 * （2026-11-30 在**真浅克隆** + 远端被推进 2 个 commit 的沙箱里实测通过：
 *  三个 job 的产物最终全部并存，历史线性。）
 * 兜底再加深一次（`--depth 50`）—— 万一共同祖先落在浅边界之外。
 */
async function rebaseOntoRemote(simpleGit, remote, branch) {
  await simpleGit.raw(["fetch", remote, branch]);
  try {
    await simpleGit.raw(["rebase", `${remote}/${branch}`]);
  } catch {
    // 浅边界挡住了共同祖先 ⇒ 加深历史后重试一次。
    await simpleGit.raw(["fetch", "--depth=50", remote, branch]);
    await simpleGit.raw(["rebase", `${remote}/${branch}`]);
  }
}

/**
 * 推送到远端分支，并从「远端已前进」冲突里恢复。
 *
 * ⚠️ 为什么要恢复（2026-11-30 查实）：CI 里 `build-mac` / `build-win` /
 * `build-linux` 三个 job 的 `needs` **互不包含 ⇒ 并行**，三者都跑
 * `yarn publish-clawdao-releases --platform <p>`，各自 clone 同一个
 * `clawdao/clawdao-releases`、各自 commit、再各自 push 到**同一个 main**。
 * ⇒ 必然有一方（沙箱实测是 2/3）拿到 `! [rejected] ... (fetch first)`。
 *
 * 旧实现只是**原地重试** ⇒ 远端不会退回去 ⇒ 重试 3 次结果一样
 * ⇒ **永久失败**（exit 4）⇒ 镜像仓里最多只有先推成功的那一个平台的产物。
 *
 * 现在：识别出 non-fast-forward ⇒ `fetch + rebase` 把本地 commit 叠到
 * 远端最新之上 ⇒ 再推 ⇒ 三个平台的产物**并存**。
 *
 * ⚠️ rebase 真冲突（两边改了同一个文件）时**不 force-push** —— 覆盖掉
 * 另一个平台的产物比发布失败更糟。
 */
async function pushWithRetry(simpleGit, remote, branch, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await simpleGit.push(remote, branch, ["--set-upstream"]);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) break;
      if (NON_FAST_FORWARD_RE.test(err.message)) {
        console.warn(
          `  [recover] push 被拒（远端已前进）→ fetch + rebase 到 ${remote}/${branch} 后重试 (attempt ${attempt}/${maxAttempts})`
        );
        try {
          await rebaseOntoRemote(simpleGit, remote, branch);
        } catch (rebaseErr) {
          throw new Error(
            `git push rejected (remote moved ahead) and rebase onto ${remote}/${branch} failed: ${rebaseErr.message}\n` +
              `  ⇒ 另一个平台 job 推了同名文件且内容不同 —— 需人工介入。` +
              `不要 force-push：会覆盖对方的产物。`
          );
        }
      } else {
        const delayMs = 500 * Math.pow(2, attempt - 1);
        console.warn(
          `  [retry] push failed (attempt ${attempt}/${maxAttempts}): ${err.message}; retrying in ${delayMs}ms`
        );
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw new Error(
    `git push failed after ${maxAttempts} attempts: ${lastErr?.message}`
  );
}

/**
 * List `bundles/<version>/` directories that exist in the **git tree**,
 * sorted by semver descending (latest first).
 *
 * ⚠️ 2026-11-30 —— 改成读 **tree** 而不是读工作区。
 *
 * 旧实现 `fs.readdirSync(<workTree>/bundles)` 在部分克隆下**读不到东西**：
 * `--no-checkout` 的工作区**完全是空的** ⇒ `bundles/` 根本没落地 ⇒
 * 列表恒为空 ⇒ **cleanup 永远不删旧版本** ⇒ 镜像仓无上限增长
 * （GH Pages 有 5 GB 硬上限）⇒ 这是**静默**的坑。
 *
 * tree 在部分克隆里**一定在**（`--filter=blob:none` 只滤 blob）⇒
 * 读 tree 既不下载旧产物，又拿到真实版本列表。
 *
 * @param {import("simple-git").SimpleGit} simpleGit
 * @returns {Promise<string[]>}
 */
async function listBundledVersions(simpleGit) {
  let listing = "";
  try {
    listing = await simpleGit.raw(["ls-tree", "--name-only", "HEAD:bundles/"]);
  } catch {
    // 镜像仓还没有 bundles/（首次发布）⇒ 没有版本列表。
    return [];
  }
  const out = listing
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => /^\d+\.\d+\.\d+/.test(s));
  // Sort by semver descending (newest first). Naive string compare
  // works for now because all our versions are `x.y.z` with no
  // pre-release suffix; if that changes, swap in semver.compare.
  out.sort((a, b) => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pb[i] - pa[i];
    }
    return 0;
  });
  return out;
}

/**
 * 把索引从 HEAD 的 tree 起步，并标记成 skip-worktree。
 *
 * ⚠️ 为什么必须做（2026-11-30 实测）：
 *   `git clone --no-checkout` 出来的仓库**索引是空的**、工作区也是空的。
 *   ⇒ 直接提交 ⇒ 提交出来的 tree **只剩**我们新加的那几个文件，
 *   镜像仓里原有的 `.nojekyll` / `README.md` / 别的平台的产物
 *   **全被删掉**（静默数据丢失，沙箱实测过）。
 *
 * ⇒ `read-tree HEAD` 把索引填成 HEAD 的 tree（**只需要 tree，不下 blob** ✓），
 *   再给全部条目打 skip-worktree：
 *   「工作区里没有这些文件」是**预期状态**，不该被 git 报成 deleted
 *   —— 否则 `git rebase` 会直接拒绝：`cannot rebase: You have unstaged changes`。
 *
 * 我们自己写进工作区的文件，`stageFile` 用 `update-index --cacheinfo`
 * 登记时会**清掉**skip-worktree 位 ⇒ 它们照常进提交 ✓。
 *
 * @param {import("simple-git").SimpleGit} simpleGit
 */
async function seedIndexFromHead(simpleGit) {
  await simpleGit.raw(["read-tree", "HEAD"]);
  const listing = await simpleGit.raw(["ls-files", "-z"]);
  const paths = listing.split("\0").filter(Boolean);
  if (paths.length > 0) {
    await simpleGit.raw(["update-index", "--skip-worktree", "--", ...paths]);
  }
}

/**
 * 把一个文件登记进 git 索引（**不依赖工作区检出**）。
 *
 * ⚠️ 为什么不用 `git add <dir>`：
 *   部分克隆（`--no-checkout`）下工作区里**没有**那些文件，`git add <dir>`
 *   会因为「索引里没有、工作区也没有」而**什么都不做** ⇒ 产物**没进提交**
 *   （脚本却照样打印「Publish complete」⇒ 静默空发）。
 *
 * ⇒ 走 plumbing：`hash-object -w` 算 SHA → `update-index --cacheinfo`
 * 写索引。两者都**不需要**旧 blob，也**不受**稀疏锥限制。
 *
 * ⚠️ 文件本身仍然要落在工作区（`hash-object` 读它）—— 顺带保证
 * 「工作区 = 索引」，`git status` 干净、`git rebase` 才不会被
 * 「You have unstaged changes」挡住。
 *
 * @param {import("simple-git").SimpleGit} simpleGit
 * @param {string} relPath 仓库根相对路径（**posix** 分隔符）
 * @returns {Promise<string>} blob SHA
 */
async function stageFile(simpleGit, relPath) {
  const sha = (
    await simpleGit.raw(["hash-object", "-w", "--", relPath])
  ).trim();
  await simpleGit.raw([
    "update-index",
    "--add",
    "--cacheinfo",
    `100644,${sha},${relPath}`,
  ]);
  return sha;
}

/**
 * 把一个目录下的文件**从索引里摘掉**（工作区不动）。
 *
 * ⚠️ 用 `update-index --force-remove` 而不是 `git rm -r --cached`：
 *   部分克隆里这些路径带 skip-worktree 位，`git rm` 会因此报错；
 *   `--force-remove` 是纯索引操作，不需要 blob、也不看工作区。
 *
 * @param {import("simple-git").SimpleGit} simpleGit
 * @param {string} relDir 仓库根相对目录
 * @returns {Promise<string[]>} 被摘掉的路径
 */
async function removePathsFromIndex(simpleGit, relDir) {
  const listing = await simpleGit.raw(["ls-files", "-z", "--", relDir]);
  const paths = listing.split("\0").filter(Boolean);
  if (paths.length === 0) return [];
  await simpleGit.raw(["update-index", "--force-remove", "--", ...paths]);
  return paths;
}

/**
 * 当前**已暂存**（索引 vs HEAD）的路径列表。
 *
 * ⚠️ 不用 `simpleGit.status()`：部分克隆（`--no-checkout`）下工作区里**没有**
 * 那些文件 ⇒ status 会把它们全报成 deleted ⇒ 「有没有东西要提交」这个
 * 判断会被噪声污染（`status.deleted` 恒非空）。
 *
 * ⚠️ `--no-renames`：重命名检测要读 blob 内容 ⇒ 在部分克隆里会**触发
 * 懒加载**（把旧产物重新下一遍，正是本次要消灭的下载）。
 *
 * @param {import("simple-git").SimpleGit} simpleGit
 * @returns {Promise<string[]>}
 */
async function stagedPaths(simpleGit) {
  const listing = await simpleGit.raw([
    "diff",
    "--cached",
    "--name-only",
    "--no-renames",
    "-z",
  ]);
  return listing.split("\0").filter(Boolean);
}

async function cleanupOldBundles({
  simpleGit,
  keepVersions,
  version,
  dryRun,
}) {
  const allVersions = await listBundledVersions(simpleGit);
  if (allVersions.length <= keepVersions) {
    console.log(
      `[publish-clawdao-releases] Cleanup: ${allVersions.length} version(s) present, keeping ${keepVersions} — nothing to remove.`
    );
    return;
  }
  // Keep the latest N (newest first). All others are eligible for
  // removal.
  const toRemove = allVersions.slice(keepVersions);
  // Refuse to remove a version that is still newer than the version
  // being published (defensive — should never happen, but a buggy CI
  // invocation shouldn't be able to delete the version it just pushed).
  const cutoff = version || allVersions[0];
  for (const v of toRemove) {
    if (v === cutoff) {
      console.warn(
        `  [warn] Refusing to remove bundles/${v} — it matches the version being published. Skipping.`
      );
      continue;
    }
    const target = `bundles/${v}`;
    if (dryRun) {
      console.log(`  [dry-run] Would remove ${target}`);
    } else {
      console.log(`  [cleanup] index: remove ${target}`);
      const removed = await removePathsFromIndex(simpleGit, target);
      console.log(`  [cleanup] removed ${removed.length} path(s) from the index`);
    }
  }
  // The cleanup commit gets pushed separately from the publish commit
  // so an interrupted publish doesn't leave the repo in a half-cleaned
  // state.
  //
  // ⚠️ 2026-11-30 —— 旧注释说这里「force-push」，**代码从来不是**：
  // 实际走的是普通 push（`pushWithRetry`）。普通 push 推删除提交完全没问题
  // （删除是一次正常的 fast-forward），force-push 在这里没有理由，
  // 反而会在并发场景下**覆盖掉别的平台刚推上去的产物**。
  // ⇒ 保持普通 push；并发冲突由 `pushWithRetry` 的 fetch + rebase 恢复。
  if (!dryRun && toRemove.length > 0) {
    // ⚠️ 判据用「索引 vs HEAD」（stagedPaths），**不用** `status()`：
    //   部分克隆（`--no-checkout`）下工作区没有那些文件 ⇒ status 恒报一堆
    //   deleted ⇒ 用 status 判「要不要提交」会被噪声带偏。
    const staged = await stagedPaths(simpleGit);
    if (staged.length > 0) {
      await simpleGit.commit(
        `cleanup: drop ${toRemove.length} old bundle version(s) (keep ${keepVersions})`
      );
      const branch = await simpleGit.branchLocal().then((b) => b.current);
      console.log(
        `  [cleanup] Pushing cleanup commit to origin/${branch}`
      );
      await pushWithRetry(simpleGit, "origin", branch);
    }
  }
}

async function publishMode({ args, simpleGit, workTree }) {
  const { version, platform } = args;
  const bundles = findPlatformBundles(version, platform);
  if (bundles.length === 0) {
    throw new Error(
      `No ${platform} bundles found in ${path.join(RELEASE_DIR, version)}/ — run 'yarn build' first or pass a different --platform.`
    );
  }
  console.log(
    `[publish-clawdao-releases] Found ${bundles.length} ${platform} bundle(s) for v${version}`
  );

  // 1. Copy bundles into bundles/<version>/ in the working tree.
  const targetBundlesDir = path.join(workTree, "bundles", version);
  if (!args.dryRun) {
    fs.mkdirSync(targetBundlesDir, { recursive: true });
  }
  for (const src of bundles) {
    const dest = path.join(targetBundlesDir, path.basename(src));
    if (args.dryRun) {
      console.log(`  [dry-run] cp ${path.basename(src)} → bundles/${version}/`);
    } else {
      fs.cpSync(src, dest);
      console.log(`  [copy] bundles/${version}/${path.basename(src)}`);
    }
  }

  // 2. Rewrite manifests and copy them to the **per-version** location.
  // The S3 manifest already has the right sha256 + signature; we just
  // swap the URL field to point at the GH Pages mirror.
  //
  // ⭐ plan 161 §6.1 —— 清单落在 `bundles/<version>/`（每版本），
  //   **不写**仓库根的 `latest-*.json`。
  //   仓库根那份是客户端的**唯一入口**（`https://clawdao.github.io/clawdao-releases/latest-<target>.json`）
  //   ⇒ 只有显式 `--promote` 才写它 ⇒ 「发布 ≠ 全量」在 GH Pages 镜像上同样成立。
  const manifests = findManifestsForVersion(version);
  if (manifests.length === 0) {
    throw new Error(
      `No latest-*.json manifests found in ${path.join(RELEASE_DIR, version)}/ — run 'yarn generate-manifest --sign --upload' first.`
    );
  }
  console.log(
    `[publish-clawdao-releases] Rewriting ${manifests.length} manifest(s) to GH Pages URLs`
  );
  const destPlan = planPagesManifestDestinations({
    workTree,
    version,
    fileNames: manifests.map((m) => m.name),
    promote: args.promote,
  });
  writePagesManifests({ workTree, manifests, destPlan, dryRun: args.dryRun });

  // 3. Make sure .nojekyll exists — GH Pages uses Jekyll by default
  // which would render .json as a Liquid template (return HTML, not
  // JSON, breaking Tauri's Content-Type check). See ADR-034.
  const nojekyllPath = path.join(workTree, ".nojekyll");
  if (!fs.existsSync(nojekyllPath) && !args.dryRun) {
    fs.writeFileSync(nojekyllPath, "");
    console.log("  [create] .nojekyll (prevents GH Pages from Liquid-rendering JSON)");
  }

  if (args.dryRun) {
    console.log(
      `[publish-clawdao-releases] [dry-run] Would git add + commit + push ${bundles.length} bundle(s) + ${manifests.length} manifest(s)` +
        (args.promote ? " (含根清单提升)" : "（**不含**根清单 —— 未加 --promote）")
    );
    return;
  }

  // 4. 登记进索引 + commit + push
  //
  // ⚠️ 2026-11-30 —— 旧实现是 `git add bundles/<version>`，
  //   在部分克隆（`--no-checkout`）下工作区里没有那些文件 ⇒ git 拒绝
  //   （"paths ... outside of your sparse-checkout definition, so will not
  //   be updated in the index"）⇒ **产物一个都没进提交**，
  //   而脚本照样打印「Publish complete」⇒ 静默空发。
  // ⇒ 改走 plumbing（`stageFile`）：hash-object + update-index --cacheinfo。
  //
  // ⚠️ 只登记**我们这次真的写了**的文件 —— 别的平台 job 已经推上去的
  //   产物（同一个 `bundles/<version>/` 目录下的 .msi/.deb 等）**不动**，
  //   它们在索引里原样保留 ⇒ 并发三平台产物并存。
  const stagedFiles = [];
  for (const src of bundles) {
    stagedFiles.push(path.posix.join("bundles", version, path.basename(src)));
  }
  for (const { name } of manifests) {
    stagedFiles.push(path.posix.join("bundles", version, name));
    if (args.promote) {
      stagedFiles.push(name);
    }
  }
  if (fs.existsSync(nojekyllPath)) {
    stagedFiles.push(".nojekyll");
  }
  for (const relPath of stagedFiles) {
    await stageFile(simpleGit, relPath);
  }
  const staged = await stagedPaths(simpleGit);
  if (staged.length === 0) {
    console.log(
      "[publish-clawdao-releases] Nothing to commit (manifests + bundles already match the working tree). Skipping push."
    );
    return;
  }
  await simpleGit.commit(
    `publish v${version} (${platform}) — ${bundles.length} bundle(s), ${manifests.length} manifest(s)`
  );
  const branch = await simpleGit.branchLocal().then((b) => b.current);
  console.log(`[publish-clawdao-releases] Pushing to origin/${branch}...`);
  await pushWithRetry(simpleGit, "origin", branch);
  console.log("[publish-clawdao-releases] ✅ Publish complete.");
}

async function main() {
  const args = parseArgs();
  if (!args.version) {
    console.error(
      "Usage: node scripts/publish-clawdao-releases.mjs --version <x.y.z> [--platform <mac|win|linux>] [--cleanup-only] [--keep-versions 2] [--repo <owner/repo>] [--branch main] [--dry-run] [--local-repo <path>]"
    );
    process.exit(1);
  }
  if (!args.cleanupOnly && !args.platform) {
    console.error(
      "[publish-clawdao-releases] --platform is required unless --cleanup-only is set."
    );
    process.exit(1);
  }

  // ⚠️ 先挑 git —— clone 用的必须是**同一个** git（见 resolveGit 的注释）。
  const gitInfo = await resolveGit();

  // Resolve the work tree: clone (or use local). Do this before any
  // S3 reads so the failure mode for a missing token is immediate.
  let workTree;
  try {
    workTree = await cloneMirrorRepo({
      repo: args.repo,
      token: args.tokenEnvVar,
      branch: args.branch,
      localRepo: args.localRepo,
      dryRun: args.dryRun,
      gitInfo,
    });
  } catch (err) {
    // 文档化的退出码：**3 = git clone 失败**（不要跟通用错误码混在一起，
    // 否则 CI 分不清「网络/克隆问题」和「产物/清单问题」）。
    throw new PublishError(err.message, 3);
  }

  // Lazy-load simple-git so the test suite can mock it without the
  // actual dep installed (the import is also inside the work tree
  // path, so missing dep fails the script loudly, not at parse time).
  let simpleGitLib;
  try {
    simpleGitLib = (await import("simple-git")).default;
  } catch (err) {
    console.error(
      `[publish-clawdao-releases] simple-git is not installed. Run \`yarn add -DW simple-git\` in apps/desktop.`
    );
    process.exit(1);
  }
  // ⚠️ `binary` 必须显式指定 —— 后续所有 git 调用都要用**建仓库时那个**
  //   git。混用两个版本（clone 用 2.50、commit 用 2.15）会让 promisor
  //   pack 语义对不上 ⇒ 静默出错。
  const simpleGit = simpleGitLib({ baseDir: workTree, binary: gitInfo.bin });

  if (!args.localRepo) {
    // ⚠️ `gc.auto=0` —— **必须**关掉自动 gc，否则部分克隆白干。
    //
    //   `git commit` 会触发 `git gc --auto` → `git maintenance run --auto`
    //   → 它的 **prefetch** 任务会去远端 `git fetch`（**不带**部分克隆的
    //   filter！）把浅克隆的历史补全 ⇒ 连带把镜像仓里的**旧产物 blob**
    //   全量拉下来。
    //   实测（对着 GitHub）：`.git` 从 **124 KB 涨到 384 MB** 且还在涨
    //   ⇒ 刚省下的下载又被自动 gc 偷偷还回去了。
    //
    //   这个临时克隆用完就删 ⇒ 自动 gc 对我们毫无价值 ⇒ 直接关掉。
    await simpleGit.raw(["config", "gc.auto", "0"]);
    // ⚠️ **prefetch 任务**必须单独关掉 —— 它是「把浅克隆补全」的维护任务，
    //   会去远端 `git fetch`（**不带**部分克隆的 filter）⇒ 把镜像仓里的
    //   **旧产物 blob** 全量拉下来（实测 `.git` 从 124 KB 涨到 384 MB 且
    //   还在涨；推送阶段还会因此报
    //   "could not fetch <old blob> from promisor remote"）。
    //   两个闸门一起关：
    //     · `maintenance.prefetch.enabled=false` —— 精确关掉这个任务；
    //     · `maintenance.strategy=none` —— 整个自动维护都不做。
    await simpleGit.raw(["config", "maintenance.prefetch.enabled", "false"]);
    await simpleGit.raw(["config", "maintenance.strategy", "none"]);
    // ⚠️ IP 钉也要落到**仓库配置**上 —— 后续的 fetch / push / rebase
    //   同样要走网络，同样会踩 DNS 黑洞 ⇒ 一次性钉住整条链路。
    //   （`http.curloptResolve` 是合法的 git 配置项 ✓）
    const resolveArgs = gitResolveConfigArgs();
    if (resolveArgs.length > 0) {
      // `http.curloptResolve` 是字符串列表 ⇒ 一个地址一条 config。
      for (const entry of process.env.CLAWDAO_GH_RESOLVE.split(",")
        .map((s) => s.trim())
        .filter(Boolean)) {
        await simpleGit.raw(["config", "--add", "http.curloptResolve", entry]);
      }
    }
    // 传输中途卡死时（速度为 0）主动放弃，而不是永远挂着。
    await simpleGit.raw(["config", "http.lowSpeedLimit", "1000"]);
    await simpleGit.raw(["config", "http.lowSpeedTime", "60"]);
    // 关掉重命名检测：它要**读 blob 内容** ⇒ 在部分克隆里会触发
    // **懒加载**（把镜像仓里的旧产物重新下一遍 —— 正是本次要消灭的下载）。
    // 本仓的提交只做「新增/替换产物文件」，从不重命名 ⇒ 关掉零代价。
    for (const [key, value] of [
      ["diff.renames", "false"],
      ["merge.renames", "false"],
      ["status.renames", "false"],
    ]) {
      try {
        await simpleGit.raw(["config", key, value]);
      } catch {
        // 老 git 可能不认 status.renames —— 不影响主流程。
      }
    }
    if (gitInfo.supportsPartialClone) {
      // ⚠️ `--no-checkout` 克隆出来的索引是**空的** ⇒ 必须自己 seed，
      //   否则提交会把镜像仓里原有的东西全删掉（沙箱实测过）。
      await seedIndexFromHead(simpleGit);
    }
  }

  try {
    if (args.cleanupOnly) {
      await cleanupOldBundles({
        workTree,
        simpleGit,
        keepVersions: args.keepVersions,
        version: args.version,
        dryRun: args.dryRun,
      });
    } else {
      await publishMode({ args, simpleGit, workTree });
      // After publishing, do a cleanup pass so a single CI invocation
      // handles "push new + drop old". Skipped in --dry-run because
      // the cleanup pass also wants to do a no-op dry-run branch.
      if (!args.dryRun) {
        await cleanupOldBundles({
          workTree,
          simpleGit,
          keepVersions: args.keepVersions,
          version: args.version,
          dryRun: args.dryRun,
        });
      }
    }
  } finally {
    // Clean up the temp clone dir unless --local-repo was given (so a
    // dev can inspect the work tree after a --dry-run). Skip in
    // --dry-run too for the same reason.
    if (!args.localRepo && !args.dryRun) {
      try {
        fs.rmSync(workTree, { recursive: true, force: true });
      } catch {
        // best-effort; CI runners throw the tmp dir away on job end
      }
    }
  }
}

// Only run main() when this file is the entry point (i.e. invoked
// directly via `node publish-clawdao-releases.mjs`). When imported as
// a module by the unit test suite, the main() call would otherwise
// exit() the test runner before any assertions run.
//
// ⚠️ `process.argv[1]` 可能**不存在**（`node -e "import(...)"`、
//   REPL、某些 runner）⇒ 旧的 `endsWith(argv[1]?.split("/").pop() || "")`
//   会退化成 `endsWith("")` ⇒ **恒为真** ⇒ 导入即执行 main()。
const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  return (
    import.meta.url === `file://${entry}` ||
    import.meta.url.endsWith(path.basename(entry))
  );
})();
if (isMain) {
  main().catch((error) => {
    console.error("[publish-clawdao-releases] Error:", error.message);
    if (error.stack && process.env.DEBUG) console.error(error.stack);
    process.exit(typeof error?.code === "number" ? error.code : 2);
  });
}

// Export internals for unit tests. Not part of the CLI surface.
export {
  parseArgs,
  findPlatformBundles,
  rewriteManifestUrlsToGhPages,
  findManifestsForVersion,
  writePagesManifests,
  pushWithRetry,
  isWorldReadable,
  // git 能力 / 部分克隆（2026-11-30）
  parseGitVersion,
  supportsPartialClone,
  buildCloneArgs,
  resolveGit,
  // 索引级发布（不依赖工作区检出）
  seedIndexFromHead,
  listBundledVersions,
  stageFile,
  removePathsFromIndex,
  stagedPaths,
};
