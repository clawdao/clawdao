/**
 * 清单上传 / 提升计划（**纯函数**）—— plan 161 §6.1「发布门」的唯一决策点。
 *
 * ── 为什么要有这一层 ──────────────────────────────────────────────────────
 *   plan 161 的核心裁决：**「发布 ≠ 全量」**。
 *   Tauri 2 的客户端只认**根清单**（`latest-<target>.json`）——
 *   一旦根清单在发版那一刻被更新，**全体用户**立刻收到更新提示，
 *   官网那边还没发版、灰度比例还没配，控制面也还没上线。
 *
 *   ⇒ 根清单的上传必须**默认关闭**，只有一个显式入口能打开它。
 *
 * ── 为什么要抽成纯函数 ────────────────────────────────────────────────────
 *   `generate-manifest.mjs` / `promote-release.mjs` 都是**导入即执行**的脚本
 *   （没有 `import.meta.main` 守卫）⇒ 单测**不能** import 它们拿内部函数。
 *   仓库既有约定（见 `generate-manifest.mjs` 里 `rewriteManifestUrlsToBase`
 *   的注释）：**纯函数必须住在 lib 里**。
 *   ⇒ 这里放纯函数，脚本只负责 I/O；守卫直接测纯函数 **+** 测真实调用点。
 *
 * ── 两种清单，别混 ────────────────────────────────────────────────────────
 *   · **每版本清单** `<prefix>/<version>/latest-<target>.json`
 *     —— 发版产物。**永远**上传。它是回滚的源，也是提升的源。
 *   · **根清单** `<prefix>/latest-<target>.json`
 *     —— 客户端的**唯一入口**。**默认不上传**；只有 `--promote`
 *        （发版即全量）或 `yarn promote-release`（灰度结束后提升）才写。
 *
 * @module lib/manifest-promotion
 */

import path from "node:path";
import { buildKey, manifestRootKey } from "./s3-client.mjs";

/** 根清单 —— 客户端唯一入口，默认**不**上传。 */
export const MANIFEST_SCOPE_ROOT = "root";
/** 每版本清单 —— 发版产物，永远上传。 */
export const MANIFEST_SCOPE_VERSION = "version";

/**
 * 汇总清单（`latest-<family>.json`，如 `latest-darwin.json`）—— 与
 * AIScreen 的 `latest-mac.yml` 对齐的**人读/工具用**文件。
 * Tauri 2 的运行时**不消费**它（见 `generate-manifest.mjs` 的注释）。
 */
const SUMMARY_MANIFEST_RE = /^latest-([a-z0-9]+)\.json$/;
/** 每目标清单（`latest-<target>-<arch>.json`，如 `latest-darwin-aarch64.json`）。 */
const PER_TARGET_MANIFEST_RE = /^latest-([a-z0-9]+-[a-z0-9_]+)\.json$/;

/**
 * 文件名是不是**汇总**清单（`latest-darwin.json`）。
 *
 * @param {string} fileName
 * @returns {boolean}
 */
export function isSummaryManifest(fileName) {
  return SUMMARY_MANIFEST_RE.test(fileName);
}

/**
 * 文件名是不是**每目标**清单（`latest-darwin-aarch64.json`）。
 *
 * @param {string} fileName
 * @returns {boolean}
 */
export function isPerTargetManifest(fileName) {
  return PER_TARGET_MANIFEST_RE.test(fileName);
}

/**
 * 从文件名里取出目标三元组（`latest-darwin-aarch64.json` → `darwin-aarch64`）。
 * 汇总清单返回 `null`。
 *
 * @param {string} fileName
 * @returns {string | null}
 */
export function targetTripleOf(fileName) {
  const m = PER_TARGET_MANIFEST_RE.exec(fileName);
  return m ? m[1] : null;
}

/**
 * 解析 `--targets` 过滤串（逗号分隔的三元组）。
 *
 * - 未给 / 空串 ⇒ `null`（= 不做过滤，提升该版本下的全部清单）
 * - 给了 ⇒ 返回去重后的三元组数组
 *
 * @param {string | null | undefined} spec
 * @returns {string[] | null}
 * @throws {Error} spec 非空但含非法项时抛出
 */
export function parseTargetFilter(spec) {
  if (spec === null || spec === undefined) return null;
  const raw = String(spec)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (raw.length === 0) return null;
  const bad = raw.filter((t) => !/^[a-z0-9]+-[a-z0-9_]+$/.test(t));
  if (bad.length > 0) {
    throw new Error(
      `Invalid --targets value(s): ${bad.join(", ")}. Expected comma-separated target triples like "darwin-aarch64,windows-x86_64".`
    );
  }
  return [...new Set(raw)];
}

/**
 * 按 `--targets` 过滤清单文件名。
 *
 * - `targets == null` ⇒ 原样返回（提升该版本的**全部**清单，含汇总清单）
 * - 否则 ⇒ **只保留**三元组命中的每目标清单；
 *   汇总清单被排除（它是所有目标的聚合，单独提升某个目标时它并不成立）
 *
 * @param {string[]} fileNames
 * @param {string[] | null} targets
 * @returns {string[]}
 */
export function selectManifestFiles(fileNames, targets) {
  const list = Array.isArray(fileNames) ? fileNames : [];
  if (!targets || targets.length === 0) return [...list];
  const wanted = new Set(targets);
  return list.filter((name) => {
    const triple = targetTripleOf(name);
    return triple !== null && wanted.has(triple);
  });
}

/**
 * 算出**这次要上传哪些清单**。
 *
 * ⭐ 这是「发布门」的**唯一开关点**：
 *   `promote === false`（默认）⇒ 结果里**没有**任何 `scope === "root"` 的条目
 *   ⇒ 根清单保持原样 ⇒ 客户端看不到新版 ⇒ 「发布 ≠ 全量」成立。
 *
 * key 由 `keyFor(prefix)` 给出 —— prefix 每个镜像可能不同
 * （生产：七牛云 `clawdao` / MinIO `clawdao`，但**不能假设**永远一样）。
 *
 * @param {{fileNames: string[], version: string, promote?: boolean}} params
 * @returns {Array<{scope: string, fileName: string, keyFor: (prefix: string) => string}>}
 */
export function planManifestUploads({ fileNames, version, promote = false }) {
  const out = [];
  for (const fileName of fileNames) {
    if (promote) {
      out.push({
        scope: MANIFEST_SCOPE_ROOT,
        fileName,
        keyFor: (prefix) => `${manifestRootKey(prefix)}/${fileName}`,
      });
    }
    out.push({
      scope: MANIFEST_SCOPE_VERSION,
      fileName,
      keyFor: (prefix) => buildKey(prefix, version, fileName),
    });
  }
  return out;
}

/**
 * 算出**提升**要搬哪些对象（每版本清单 → 根清单）。
 *
 * 内容**不变**（清单已签好名，复制即可）⇒ 提升者**不需要** minisign 私钥。
 *
 * @param {{fileNames: string[], version: string}} params
 * @returns {Array<{fileName: string, sourceKeyFor: (prefix: string) => string, destKeyFor: (prefix: string) => string}>}
 */
export function planPromotion({ fileNames, version }) {
  return (Array.isArray(fileNames) ? fileNames : []).map((fileName) => ({
    fileName,
    sourceKeyFor: (prefix) => buildKey(prefix, version, fileName),
    destKeyFor: (prefix) => `${manifestRootKey(prefix)}/${fileName}`,
  }));
}

/**
 * 算出 **GH Pages 镜像**（一个 git 仓库）里清单该写到哪些路径。
 *
 * 布局（Pages 仓库的根 = 前缀）：
 *   · 每版本清单 → `bundles/<version>/latest-<target>.json`（**永远**写）
 *   · 根清单     → `latest-<target>.json`（仓库根 = 客户端入口）
 *                  **只有 `promote`** 才写
 *
 * 与 S3 侧同一条语义（每版本永远写、根清单只在提升时写）⇒ 两个镜像的门一致。
 *
 * @param {{workTree: string, version: string, fileNames: string[], promote?: boolean}} params
 * @returns {Array<{scope: string, fileName: string, destPath: string}>}
 */
export function planPagesManifestDestinations({
  workTree,
  version,
  fileNames,
  promote = false,
}) {
  const out = [];
  for (const fileName of fileNames) {
    out.push({
      scope: MANIFEST_SCOPE_VERSION,
      fileName,
      destPath: path.join(workTree, "bundles", version, fileName),
    });
    if (promote) {
      out.push({
        scope: MANIFEST_SCOPE_ROOT,
        fileName,
        destPath: path.join(workTree, fileName),
      });
    }
  }
  return out;
}
