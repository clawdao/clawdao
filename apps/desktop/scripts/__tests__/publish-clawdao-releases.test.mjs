#!/usr/bin/env node
/**
 * Regression tests for `scripts/publish-clawdao-releases.mjs` (v1.0.30+).
 *
 * ## What this pins
 *
 * This script is the bridge between the S3 limschain.com release flow and
 * the GitHub Pages fallback mirror. Three things must keep working:
 *
 *   1. CLI argument validation: --version is always required;
 *      --platform is required unless --cleanup-only; --platform must
 *      be one of mac|win|linux (typo here would silently no-op the
 *      publish and leave a half-pushed release).
 *
 *   2. URL rewriting: the S3 manifest's `platforms.<triple>.url` is
 *      rewritten to the GH Pages base. The transformation is a
 *      prefix swap — the file path tail (`<version>/<file>`) must
 *      be preserved verbatim, and URLs that don't match the known
 *      prefixes must be left alone (not silently corrupted).
 *
 *   3. Bundle discovery: the script must find the right set of
 *      platform-specific files in `release/<version>/` for each of
 *      mac|win|linux. A regression that drops `.sig` files would
 *      ship manifests that fail Tauri signature verification on
 *      download.
 *
 * The actual git push and clone paths are intentionally NOT unit-
 * tested — those are exercised by the integration test path (local
 * MinIO + git clone of a test repo). Mocking simple-git in unit
 * tests would be brittle and would still need a real clone to
 * exercise the file walk logic.
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/publish-clawdao-releases.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import {
  parseArgs,
  findPlatformBundles,
  rewriteManifestUrlsToGhPages,
  findManifestsForVersion,
  listBundledVersions,
  writePagesManifests,
} from "../publish-clawdao-releases.mjs";
import { planPagesManifestDestinations } from "../lib/manifest-promotion.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

describe("publish-clawdao-releases.mjs parseArgs()", () => {
  const ORIGINAL_ARGV = process.argv;
  afterEach(() => {
    process.argv = ORIGINAL_ARGV;
  });

  function withArgs(...args) {
    process.argv = ["node", "publish-clawdao-releases.mjs", ...args];
  }

  it("rejects an empty argv (no --version)", () => {
    withArgs();
    assert.strictEqual(parseArgs().version, null);
  });

  it("parses --version", () => {
    withArgs("--version", "1.0.30");
    assert.strictEqual(parseArgs().version, "1.0.30");
  });

  it("--cleanup-only is a flag (no value)", () => {
    withArgs("--version", "1.0.30", "--cleanup-only");
    assert.strictEqual(parseArgs().cleanupOnly, true);
  });

  it("--platform accepts only mac, win, linux", () => {
    // parseArgs validates this inline and process.exit(1)s on bad
    // input — we can't call it directly without killing the test
    // runner. The validation is exercised by the binary's actual
    // CLI surface; the unit test focuses on the happy path. A
    // separate integration test (or shell-level smoke test) covers
    // the rejection path.
    withArgs("--version", "1.0.30", "--platform", "mac");
    assert.strictEqual(parseArgs().platform, "mac");
    withArgs("--version", "1.0.30", "--platform", "win");
    assert.strictEqual(parseArgs().platform, "win");
    withArgs("--version", "1.0.30", "--platform", "linux");
    assert.strictEqual(parseArgs().platform, "linux");
  });

  it("--keep-versions parses to integer", () => {
    withArgs("--version", "1.0.30", "--cleanup-only", "--keep-versions", "5");
    const args = parseArgs();
    assert.strictEqual(args.keepVersions, 5);
  });

  it("--repo overrides the default clawdao/clawdao-releases", () => {
    withArgs("--version", "1.0.30", "--repo", "example/clawdao-releases-staging");
    assert.strictEqual(parseArgs().repo, "example/clawdao-releases-staging");
  });

  it("--branch overrides the default main", () => {
    withArgs("--version", "1.0.30", "--branch", "gh-pages-test");
    assert.strictEqual(parseArgs().branch, "gh-pages-test");
  });

  it("--dry-run is a flag", () => {
    withArgs("--version", "1.0.30", "--platform", "mac", "--dry-run");
    assert.strictEqual(parseArgs().dryRun, true);
  });

  it("default repo is clawdao/clawdao-releases (matches release.yml)", () => {
    // The .github/workflows/release.yml default for
    // CLAWDAO_GH_RELEASES_REPO is also "clawdao/clawdao-releases".
    // If a future refactor changes one, the other must follow.
    withArgs("--version", "1.0.30");
    assert.strictEqual(parseArgs().repo, "clawdao/clawdao-releases");
  });
});

describe("publish-clawdao-releases.mjs rewriteManifestUrlsToGhPages()", () => {
  it("rewrites an s3.limschain.com URL to a clawdao.github.io URL", () => {
    const manifest = {
      version: "1.0.30",
      platforms: {
        "darwin-aarch64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz"
    );
  });

  it("⭐ 七牛云绑定域名形态（桶名不在路径里）也能改对，且不多留一层 clawdao/", () => {
    // 七牛云绑定域名形态：`https://s3.limschain.com/clawdao/<version>/<file>`
    // ⇒ GH 布局是 `bundles/<version>/<file>` ⇒ `clawdao/` 这一层必须被剥掉。
    const manifest = {
      version: "1.0.34",
      platforms: {
        "darwin-aarch64": {
          url: "https://s3.limschain.com/clawdao/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.34/ClawDao_1.0.34_aarch64.app.tar.gz"
    );
  });

  it("preserves the file-path tail verbatim (no mangling of <version>/<file>)", () => {
    // The transformation is prefix-swap, not URL rewrite. Spaces
    // or non-ASCII characters in the filename must round-trip.
    const manifest = {
      platforms: {
        "windows-x86_64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/ClawDao 1.0.30 x64-setup.exe",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    assert.strictEqual(
      out.platforms["windows-x86_64"].url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.30/ClawDao 1.0.30 x64-setup.exe"
    );
  });

  it("is idempotent: re-running on an already-rewritten manifest is a no-op", () => {
    const manifest = {
      platforms: {
        "darwin-aarch64": {
          url: "https://clawdao.github.io/clawdao-releases/bundles/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://clawdao.github.io/clawdao-releases/bundles/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz"
    );
  });

  it("leaves unknown URLs alone (defensive — would never happen in practice)", () => {
    // The script must never silently corrupt a URL it doesn't
    // understand. An unexpected scheme is left as-is; the caller
    // sees a warning in stderr and can investigate.
    const manifest = {
      platforms: {
        "darwin-aarch64": {
          url: "https://cdn.example.com/clawdao/1.0.30/file.dmg",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      "https://cdn.example.com/clawdao/1.0.30/file.dmg"
    );
  });

  it("handles manifests with multiple platform entries in one call", () => {
    const manifest = {
      platforms: {
        "darwin-aarch64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/ClawDao_1.0.30_aarch64.app.tar.gz",
        },
        "darwin-x86_64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/ClawDao_1.0.30_x64.dmg",
        },
        "linux-x86_64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/clawdao_1.0.30_amd64.AppImage",
        },
        "windows-x86_64": {
          url: "https://s3.limschain.com/ddn-hub/clawdao/1.0.30/ClawDao_1.0.30_x64_en-US.msi",
        },
      },
    };
    const out = rewriteManifestUrlsToGhPages(manifest);
    for (const [triple, p] of Object.entries(out.platforms)) {
      assert.ok(
        p.url.startsWith("https://clawdao.github.io/clawdao-releases/bundles/1.0.30/"),
        `${triple} URL was not rewritten: ${p.url}`
      );
    }
  });
});

describe("publish-clawdao-releases.mjs findPlatformBundles() + findManifestsForVersion()", () => {
  // Set up a temp release/<version>/ with a representative bundle set
  // for each platform. Tests run against this sandbox so we don't
  // touch the real release/ tree.
  let tmpRoot;
  let tmpRelease;
  const version = "9.9.9-test";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "publish-clawdao-test-"));
    tmpRelease = path.join(tmpRoot, "release", version);
    fs.mkdirSync(tmpRelease, { recursive: true });
    // Platform-specific bundles
    //
    // ⚠️ 2026-11-30 —— fixture 的文件名必须与**真实产物**一致。
    // 旧的 fixture 写的是 `ClawDao_${version}_aarch64.app.tar.gz`（带版本号），
    // 而 consolidate-bundles.mjs 真实产出的是 **`ClawDao_aarch64.app.tar.gz`
    // （不带版本号，只带 arch 后缀）** ⇒ fixture 形状与现实不符，
    // 恰好把「更新载荷被漏掉」这个真 bug 掩护过去了。
    // 现在按真实命名写。
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_aarch64.app.tar.gz`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_aarch64.app.tar.gz.sig`),
      "fake-sig"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_universal.app.tar.gz`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_x64.app.tar.gz`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_${version}_aarch64.dmg`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `clawdao_${version}_amd64.deb`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `clawdao_${version}_amd64.AppImage`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_${version}_x64_en-US.msi`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_${version}_x64-setup.exe`),
      "fake"
    );
    fs.writeFileSync(
      path.join(tmpRelease, `ClawDao_${version}_x64_en-US.msi.sig`),
      "fake-sig"
    );
    // Manifest
    fs.writeFileSync(
      path.join(tmpRelease, "latest-darwin-aarch64.json"),
      "{}"
    );
    // Unrelated file (should never appear in any platform result)
    fs.writeFileSync(path.join(tmpRelease, "README.txt"), "ignore me");
    // Manifest 之外的无关文件（不该被当成载荷）
    fs.writeFileSync(path.join(tmpRelease, "SHA256SUMS.txt"), "ignore me too");
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("findPlatformBundles picks mac files (.app.tar.gz, .dmg, signatures)", () => {
    const files = findPlatformBundles(version, "mac", path.join(tmpRoot, "release")).map((f) =>
      path.basename(f)
    );
    assert.ok(files.includes(`ClawDao_aarch64.app.tar.gz`));
    assert.ok(files.includes(`ClawDao_aarch64.app.tar.gz.sig`));
    assert.ok(files.includes(`ClawDao_universal.app.tar.gz`));
    assert.ok(files.includes(`ClawDao_x64.app.tar.gz`));
    assert.ok(files.includes(`ClawDao_${version}_aarch64.dmg`));
    // Other platforms' files must NOT be returned for --platform mac
    assert.ok(!files.some((f) => f.endsWith(".msi")));
    assert.ok(!files.some((f) => f.endsWith(".deb")));
    assert.ok(!files.some((f) => f.endsWith(".AppImage")));
    // 非载荷文件不进
    assert.ok(!files.includes("README.txt"));
    assert.ok(!files.includes("SHA256SUMS.txt"));
  });

  it("⭐ 更新载荷（文件名**不含**版本号）必须被选中 —— 漏掉它 = 镜像上下载 404", () => {
    // consolidate-bundles.mjs 只给 tarball 补 **arch** 后缀、**不补版本号**
    // （见该文件 390-402 行）。旧实现要求文件名含版本号 ⇒ 三个更新载荷全漏，
    // 而清单的 url 指向的正是它们 ⇒ 客户端从镜像下载必然 404。
    const files = findPlatformBundles(version, "mac", path.join(tmpRoot, "release")).map((f) =>
      path.basename(f)
    );
    for (const payload of [
      "ClawDao_aarch64.app.tar.gz",
      "ClawDao_universal.app.tar.gz",
      "ClawDao_x64.app.tar.gz",
    ]) {
      assert.ok(files.includes(payload), `更新载荷 ${payload} 没被选中 —— 镜像上会 404`);
    }
  });

  it("⭐⭐ 不变量：清单引用的每个 URL 的文件名都必须在待复制文件里", () => {
    // 这才是 GH Pages 镜像真正的验收标准 —— 客户端下载的是**清单里的 url**，
    // 不是「我们复制了哪些文件」。2026-11-30 实测事故：清单指向
    //   ClawDao_aarch64.app.tar.gz
    // 而镜像只落了 .dmg ⇒ 客户端 404。
    // 这条断言盯的是**端到端不变量**，而不是某个函数的形状。
    const manifest = {
      platforms: {
        "darwin-aarch64": {
          url: `https://s3.limschain.com/clawdao/${version}/ClawDao_aarch64.app.tar.gz`,
        },
        "darwin-x86_64": {
          url: `https://s3.limschain.com/clawdao/${version}/ClawDao_x64.app.tar.gz`,
        },
      },
    };
    const files = findPlatformBundles(version, "mac", path.join(tmpRoot, "release")).map((f) =>
      path.basename(f)
    );
    for (const [triple, p] of Object.entries(manifest.platforms)) {
      const base = p.url.split("/").pop();
      assert.ok(
        files.includes(base),
        `清单 ${triple} 引用的 ${base} 不在待复制文件里 ⇒ 镜像上会 404`
      );
    }
  });

  it("findPlatformBundles picks win files (.msi, .exe, signatures)", () => {
    const files = findPlatformBundles(version, "win", path.join(tmpRoot, "release")).map((f) =>
      path.basename(f)
    );
    assert.ok(files.includes(`ClawDao_${version}_x64_en-US.msi`));
    assert.ok(files.includes(`ClawDao_${version}_x64-setup.exe`));
    assert.ok(files.includes(`ClawDao_${version}_x64_en-US.msi.sig`));
    assert.ok(!files.some((f) => f.endsWith(".dmg")));
    assert.ok(!files.some((f) => f.endsWith(".AppImage")));
  });

  it("findPlatformBundles picks linux files (.deb, .AppImage, signatures)", () => {
    const files = findPlatformBundles(version, "linux", path.join(tmpRoot, "release")).map((f) =>
      path.basename(f)
    );
    assert.ok(files.includes(`clawdao_${version}_amd64.deb`));
    assert.ok(files.includes(`clawdao_${version}_amd64.AppImage`));
    assert.ok(!files.some((f) => f.endsWith(".msi")));
    assert.ok(!files.some((f) => f.endsWith(".dmg")));
  });

  it("findManifestsForVersion returns only the latest-*.json files", () => {
    const manifests = findManifestsForVersion(version, path.join(tmpRoot, "release")).map((m) => m.name);
    assert.ok(manifests.includes("latest-darwin-aarch64.json"));
    assert.ok(!manifests.includes("README.txt"));
  });
});

describe("publish-clawdao-releases.mjs writePagesManifests() — GH Pages 清单落点", () => {
  // ⭐⭐ 回归守卫（2026-11-30 事故）。
  //
  // 事故经过：plan 161（`202b71a3`）把清单落点的计算抽成了纯函数
  // `planPagesManifestDestinations()`，它返回的是**条目对象**
  //   `{ scope, fileName, destPath }`
  // ——而旧代码里的 `dest` 本来是**路径字符串**
  //   `const dest = path.join(workTree, name);`
  // 形状变了，消费点却一个都没改 ⇒ 真发版时炸：
  //   Error: The "path" argument must be of type string. Received an instance of Object
  //
  // 为什么纯函数的测试没拦住：`manifest-promotion.test.mjs` 断言的是
  // `plan[0].destPath` —— **纯函数**是对的；炸的是**接线点**，
  // 而接线点当时没有任何测试。这就是 coding-standards §11
  // 「重构前测试」要拦的场景：结构改了，消费点没测。
  //
  // ⇒ 下面每个用例都**直接跑接线函数**，并喂它
  // `planPagesManifestDestinations` 的**真实返回形状**（对象，不是字符串）。

  let tmpRoot;
  let workTree;
  let releaseDir;
  const version = "9.9.9-test";
  const manifestName = "latest-darwin-aarch64.json";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "publish-pages-manifest-"));
    workTree = path.join(tmpRoot, "mirror");
    releaseDir = path.join(tmpRoot, "release");
    const versionDir = path.join(releaseDir, version);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.mkdirSync(workTree, { recursive: true });
    fs.writeFileSync(
      path.join(versionDir, manifestName),
      JSON.stringify({
        version,
        platforms: {
          "darwin-aarch64": {
            url: `https://s3.limschain.com/clawdao/${version}/ClawDao_${version}_aarch64.app.tar.gz`,
          },
        },
      })
    );
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  /** 用**真实**的 plan 函数生成落点计划 —— 形状必须是对象形态。 */
  function plan(promote) {
    return planPagesManifestDestinations({
      workTree,
      version,
      fileNames: [manifestName],
      promote,
    });
  }

  it("⭐ 接线点接受 plan 返回的对象形状（事故原形态），不抛 path 类型错误", () => {
    const destPlan = plan(false);
    // 前置断言：plan 返回的确实是**对象**而不是字符串 —— 这正是事故的形状。
    assert.strictEqual(typeof destPlan[0], "object");
    assert.strictEqual(typeof destPlan[0].destPath, "string");

    const manifests = findManifestsForVersion(version, releaseDir);
    // 事故时这一行就是 `The "path" argument must be of type string`。
    const handled = writePagesManifests({ workTree, manifests, destPlan });

    assert.strictEqual(handled.length, 1);
    assert.strictEqual(handled[0].fileName, manifestName);
    assert.strictEqual(handled[0].scope, "version");
  });

  it("每版本清单落到 bundles/<version>/<name>，且 URL 被改写成 GH Pages", () => {
    const manifests = findManifestsForVersion(version, releaseDir);
    writePagesManifests({ workTree, manifests, destPlan: plan(false) });

    const dest = path.join(workTree, "bundles", version, manifestName);
    assert.ok(fs.existsSync(dest), `每版本清单没落到 ${dest}`);
    const out = JSON.parse(fs.readFileSync(dest, "utf8"));
    assert.strictEqual(
      out.platforms["darwin-aarch64"].url,
      `https://clawdao.github.io/clawdao-releases/bundles/${version}/ClawDao_${version}_aarch64.app.tar.gz`
    );
  });

  it("默认（promote=false）不写根清单 —— 「发布 ≠ 全量」在 GH Pages 侧同样成立", () => {
    const manifests = findManifestsForVersion(version, releaseDir);
    writePagesManifests({ workTree, manifests, destPlan: plan(false) });
    assert.ok(
      !fs.existsSync(path.join(workTree, manifestName)),
      "默认不该写根清单（那是客户端的唯一入口，只在 promote 时提升）"
    );
  });

  it("promote=true 时**额外**写根清单，且每版本清单仍写", () => {
    const manifests = findManifestsForVersion(version, releaseDir);
    writePagesManifests({ workTree, manifests, destPlan: plan(true) });
    assert.ok(
      fs.existsSync(path.join(workTree, manifestName)),
      "promote 时该写根清单"
    );
    assert.ok(
      fs.existsSync(path.join(workTree, "bundles", version, manifestName)),
      "promote 时每版本清单也要写"
    );
  });

  it("dry-run 只打印落点，不写任何文件", () => {
    const manifests = findManifestsForVersion(version, releaseDir);
    const logs = [];
    writePagesManifests({
      workTree,
      manifests,
      destPlan: plan(false),
      dryRun: true,
      log: (m) => logs.push(m),
    });
    assert.ok(!fs.existsSync(path.join(workTree, "bundles")), "dry-run 不该建目录");
    assert.ok(
      logs.some((l) => l.includes(path.join("bundles", version, manifestName))),
      `dry-run 应该打印将要写到哪里，实际日志：${JSON.stringify(logs)}`
    );
  });

  it("destPlan 条目缺 destPath 时抛**可读**错误（防空抽：防御分支真的会触发）", () => {
    const manifests = findManifestsForVersion(version, releaseDir);
    const broken = [{ scope: "version", fileName: manifestName }]; // 故意没有 destPath
    assert.throws(
      () => writePagesManifests({ workTree, manifests, destPlan: broken }),
      (err) =>
        err instanceof TypeError &&
        /destPath/.test(err.message) &&
        /use entry\.destPath/.test(err.message),
      "缺 destPath 时必须抛可读的 TypeError，而不是 Node 的 path 类型天书"
    );
  });
});
