#!/usr/bin/env node
/**
 * Regression tests for the --mirror / --mirror-base-url additions to
 * `scripts/generate-manifest.mjs` (v1.0.30+).
 *
 * ## What this pins
 *
 * After the multi-mirror migration, generate-manifest.mjs can emit
 * two flavors of manifest:
 *
 *   - --mirror s3 (default): URLs embedded in `platforms.<triple>.url`
 *     use the canonical s3.limschain.com public URL. --upload pushes to
 *     every configured S3 mirror in parallel.
 *
 *   - --mirror gh-pages: URLs use the GitHub Pages mirror base
 *     (https://clawdao.github.io/clawdao-releases/bundles/<version>/).
 *     --upload is rejected with a clear error (GH-Pages is published
 *     via publish-clawdao-releases.mjs's git push, not via S3). The
 *     manifest is written to <repo>/release/gh-pages/ instead of
 *     <repo>/release/ so the publish script can find it without
 *     colliding with the S3-mirror output.
 *
 * A regression to a single-mirror (or no-mirror-id) model would
 * either drop the fallback URL or push GH-Pages-shaped manifests to
 * the S3 bucket — both silent but real production failures.
 *
 * We test by reading the script source and asserting on key string
 * presence, mirroring the style of the existing platform-patterns
 * test (which exists for the same reason: the script is a CLI
 * executable, not a module).
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/generate-manifest.mirror.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = pathResolve(
  __dirname,
  "..",
  "generate-manifest.mjs"
);

const source = readFileSync(SCRIPT_PATH, "utf8");

/**
 * 剥掉注释，只留可执行代码。
 *
 * ⚠️ 仓库纪律：读源码的守卫**必须**先剥注释再匹配 ——
 *   否则注释里出现某个关键字就会命中（假红），
 *   而把判据写进注释又可能掩盖真实问题。
 *
 * 规则：去块注释 `/* … *\/`；去**整行**的 `// …`（行首注释）——
 *   刻意**不**去行尾注释（那会把 `https://…` 里的 `//` 也切掉）。
 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

describe("generate-manifest.mjs --mirror / --mirror-base-url support", () => {
  it("parseArgs accepts --mirror with values 's3' and 'gh-pages'", () => {
    // The arg handler should match both literal strings. A typo
    // here (e.g. 'gpages' or 'github') would silently fall back to
    // the default for the wrong reason and break the CI flow.
    const mirrorArgBlock = source.match(
      /else if \(a === "--mirror" && args\[i \+ 1\]\)[\s\S]{0,400}/
    );
    assert.ok(mirrorArgBlock, "--mirror arg handler not found");
    const block = mirrorArgBlock[0];
    assert.match(block, /"s3"/);
    assert.match(block, /"gh-pages"/);
  });

  it("parseArgs rejects --mirror with any value other than s3|gh-pages", () => {
    const mirrorArgBlock = source.match(
      /else if \(a === "--mirror" && args\[i \+ 1\]\)[\s\S]{0,400}/
    );
    assert.ok(mirrorArgBlock);
    assert.match(
      mirrorArgBlock[0],
      /--mirror must be 's3' or 'gh-pages'/
    );
  });

  it("parseArgs accepts --mirror-base-url", () => {
    assert.match(
      source,
      /else if \(a === "--mirror-base-url" && args\[i \+ 1\]\)/
    );
  });

  it("rejects --upload combined with --mirror gh-pages", () => {
    // The script must loudly fail rather than silently no-op when
    // both flags are given. publish-clawdao-releases.mjs is the
    // only supported path for pushing the GH-Pages flavor; using
    // --upload here would write a GH-Pages-URL manifest to the S3
    // bucket, where Tauri clients on the S3 mirror would download
    // a bundle from GitHub instead of S3.
    const rejectBlock = source.match(
      /--mirror gh-pages.*--upload is not supported[\s\S]{0,400}/
    );
    assert.ok(
      rejectBlock,
      "expected a guard that rejects --upload with --mirror gh-pages"
    );
  });

  it("--mirror gh-pages writes to release/gh-pages/ subdir", () => {
    // The s3-mirror output keeps the historical <repo>/release/
    // layout so consolidate-bundles.mjs / upload-release.mjs don't
    // need to change. The gh-pages flavor lands in a sibling
    // subdir so publish-clawdao-releases.mjs can find it.
    const outDirBlock = source.match(
      /const releaseRoot\s*=[\s\S]{0,400}/
    );
    assert.ok(outDirBlock, "releaseRoot assignment not found");
    assert.match(
      outDirBlock[0],
      /args\.mirror === "gh-pages"/
    );
    assert.match(
      outDirBlock[0],
      /path\.join\([^)]*,\s*"gh-pages"\s*\)/
    );
  });

  it("uses createS3Clients() (plural) for multi-mirror S3 upload", () => {
    // The pre-v1.0.30 code used createS3Client() (singular). A
    // regression to that signature would push to only the primary
    // S3 mirror, silently dropping the secondary S3 destination
    // (the multi-mirror S3 case, when the S3 side has its own
    // fallback).
    assert.match(source, /await createS3Clients\(\)/);
    assert.doesNotMatch(
      source.match(/async function main[\s\S]{0,5000}/)?.[0] || "",
      /const \{ client, config, dryRun \} = await createS3Client\(\)/
    );
  });

  it("URL builder branches on args.mirror to use the right base", () => {
    // The s3 default must keep the s3.limschain.com URL shape (for back-
    // compat with every manifest produced before v1.0.30). The
    // gh-pages branch must call buildPublicUrl with the explicit
    // mirrorBaseUrl (not the s3 default).
    const urlLoopBlock = source.match(
      /for \(const f of files\) \{[\s\S]{0,800}?f\.url = buildPublicUrl/
    );
    assert.ok(urlLoopBlock, "url-building loop not found");
    const block = urlLoopBlock[0];
    assert.match(block, /args\.mirror === "gh-pages"/);
    assert.match(block, /bundles\/\$\{args\.version\}\//);
  });

  it("gh-pages URL key uses bundles/<version>/<file> (not S3 prefix)", () => {
    // The S3 key is `<prefix>/<version>/<file>`, but the GH-Pages
    // key is `bundles/<version>/<file>` (no prefix — the repo root
    // IS the prefix). A regression to using buildKey() here would
    // produce URL `.../clawdao/bundles/<version>/<file>` which 404s.
    const urlLoopBlock = source.match(
      /for \(const f of files\) \{[\s\S]{0,800}?f\.url = buildPublicUrl/
    );
    assert.ok(urlLoopBlock);
    const block = urlLoopBlock[0];
    assert.match(block, /const ghKey = `bundles\/\$\{args\.version\}\//);
  });

  it("has a multi-mirror JSON uploader helper (uploadJsonToMirrors)", () => {
    // The helper centralizes the Promise.allSettled + primary-vs-
    // fallback-failure policy. Every manifest upload must go through
    // it, otherwise the failure policy would drift between call sites.
    assert.match(
      source,
      /async function uploadJsonToMirrors\(/
    );
    const matches = [
      ...source.matchAll(/await uploadJsonToMirrors\(/g),
    ];
    // plan 161 §6.1 之后：上传点收敛成两处循环（每目标清单 / 汇总清单），
    // 各自遍历 `planManifestUploads` 的结果（根清单是否上传由那个纯函数决定）。
    assert.ok(
      matches.length >= 2,
      `expected ≥2 uploadJsonToMirrors call sites, found ${matches.length}`
    );
  });

  it("没有任何**单镜像**的上传旁路（PutObjectCommand 只允许出现在助手里）", () => {
    // 单镜像直传会绕过两件事：
    //   ① 「每个镜像拿自己的清单正文」（Tauri 2 不会改写产物 URL）
    //   ② 多镜像失败策略（judgeMirrorUploadOutcome）
    // ⇒ 助手之外出现 PutObjectCommand ⇒ 判定旁路存在。
    //
    // ⚠️ **先剥注释再匹配** —— 注释里提到 `PutObjectCommand` 也会命中
    //   （本仓老坑：读源码的守卫不剥注释 ⇒ 恒绿/恒红都不可信）。
    const code = stripComments(source);
    const helperStart = code.indexOf("async function uploadJsonToMirrors(");
    assert.ok(helperStart > 0, "uploadJsonToMirrors 助手没找到");
    const helperEnd = code.indexOf("\nasync function ", helperStart + 10);
    const helperBody = code.slice(helperStart, helperEnd > 0 ? helperEnd : code.length);
    const outside = code
      .slice(0, helperStart)
      .concat(helperEnd > 0 ? code.slice(helperEnd) : "");
    assert.ok(
      !/PutObjectCommand/.test(outside),
      "uploadJsonToMirrors 之外还有 PutObjectCommand —— 存在单镜像上传旁路"
    );
    assert.match(helperBody, /PutObjectCommand/);
  });
});
