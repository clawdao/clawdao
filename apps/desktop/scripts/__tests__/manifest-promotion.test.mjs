/**
 * 「发布门」守卫（plan 161 §6.1 / §6.2）。
 *
 * ── 这条守卫在守什么 ──────────────────────────────────────────────────────
 *   Tauri 2 客户端只认**根清单**（`<prefix>/latest-<target>.json`）——
 *   它是 `plugins.updater.endpoints[]` 指向的唯一入口。
 *   ⇒ 根清单在发版那一刻被更新 ⇒ **全体用户**立刻收到更新提示
 *     ⇒ 官网还没发版、灰度还没配 ⇒ 用户看到的是「莫名其妙的更新」。
 *
 *   plan 161 的裁决：**「发布 ≠ 全量」**：
 *     · 发版（`generate-manifest` / CI）⇒ **只**产出每版本清单
 *     · 全量放量（`yarn promote-release`）⇒ 才把每版本清单**复制**到根清单
 *
 * ── 两层断言（缺一不可）──────────────────────────────────────────────────
 *   ① **纯函数层**：`planManifestUploads` / `planPromotion` /
 *      `planPagesManifestDestinations` 的语义（可变异验证）。
 *   ② **调用点层**：真实脚本（generate-manifest / CI workflow /
 *      local-build-and-release / publish-clawdao-releases）**真的**用了它，
 *      且**没有**旁路直接拼根清单 key。
 *      —— 只测 ① 会漏掉「函数对了但没人调用」（本仓老坑：
 *      「声明了 ≠ 注册了」）。
 *
 * @module __tests__/manifest-promotion
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MANIFEST_SCOPE_ROOT,
  MANIFEST_SCOPE_VERSION,
  parseTargetFilter,
  planManifestUploads,
  planPagesManifestDestinations,
  planPromotion,
  selectManifestFiles,
} from "../lib/manifest-promotion.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// __tests__ → scripts → desktop → apps → <repo root>
const REPO_ROOT = path.resolve(HERE, "../../../..");
const SCRIPTS_DIR = path.join(REPO_ROOT, "apps/desktop/scripts");

const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");

// ── ① 纯函数层 ─────────────────────────────────────────────────────────

describe("planManifestUploads —— 根清单默认**不上传**（发布门）", () => {
  const fileNames = ["latest-darwin-aarch64.json", "latest-windows-x86_64.json"];

  it("promote=false ⇒ 计划里**没有**任何 root 条目", () => {
    const plan = planManifestUploads({
      fileNames,
      version: "1.0.38",
      promote: false,
    });
    assert.strictEqual(
      plan.filter((e) => e.scope === MANIFEST_SCOPE_ROOT).length,
      0,
      "默认发版竟然计划上传根清单 —— 门是漏的"
    );
    assert.strictEqual(plan.length, fileNames.length);
  });

  it("promote=false ⇒ 只写每版本清单，key = <prefix>/<version>/<file>", () => {
    const plan = planManifestUploads({
      fileNames: ["latest-darwin-aarch64.json"],
      version: "1.0.38",
      promote: false,
    });
    assert.strictEqual(plan[0].scope, MANIFEST_SCOPE_VERSION);
    assert.strictEqual(
      plan[0].keyFor("clawdao"),
      "clawdao/1.0.38/latest-darwin-aarch64.json"
    );
  });

  it("promote=true ⇒ 才有 root 条目，key = <prefix>/<file>（不带版本段）", () => {
    const plan = planManifestUploads({
      fileNames: ["latest-darwin-aarch64.json"],
      version: "1.0.38",
      promote: true,
    });
    const root = plan.filter((e) => e.scope === MANIFEST_SCOPE_ROOT);
    assert.strictEqual(root.length, 1);
    assert.strictEqual(root[0].keyFor("clawdao"), "clawdao/latest-darwin-aarch64.json");
    // 每版本清单**仍然**要上传（它是回滚的源）
    assert.strictEqual(
      plan.filter((e) => e.scope === MANIFEST_SCOPE_VERSION).length,
      1
    );
  });

  it("根清单的 key 里**不含**版本段（否则客户端永远拿不到）", () => {
    const plan = planManifestUploads({
      fileNames: ["latest-darwin-aarch64.json"],
      version: "1.0.38",
      promote: true,
    });
    const rootKey = plan.find((e) => e.scope === MANIFEST_SCOPE_ROOT).keyFor("clawdao");
    assert.ok(
      !rootKey.includes("1.0.38"),
      `根清单 key 里出现了版本段：${rootKey}`
    );
  });
});

describe("planPromotion —— 提升 = 复制（内容不变，不需要签名私钥）", () => {
  it("源 = 每版本清单，目标 = 根清单", () => {
    const plan = planPromotion({
      fileNames: ["latest-darwin-aarch64.json"],
      version: "1.0.38",
    });
    assert.strictEqual(
      plan[0].sourceKeyFor("clawdao"),
      "clawdao/1.0.38/latest-darwin-aarch64.json"
    );
    assert.strictEqual(
      plan[0].destKeyFor("clawdao"),
      "clawdao/latest-darwin-aarch64.json"
    );
  });

  it("每个镜像的 prefix 各自生效（不能假设 prefix 永远相同）", () => {
    const plan = planPromotion({
      fileNames: ["latest-darwin-aarch64.json"],
      version: "1.0.38",
    });
    assert.strictEqual(
      plan[0].destKeyFor("other-prefix"),
      "other-prefix/latest-darwin-aarch64.json"
    );
  });
});

describe("planPagesManifestDestinations —— GH Pages 镜像同一道门", () => {
  it("promote=false ⇒ 仓库根**不写**清单（只写 bundles/<version>/）", () => {
    const plan = planPagesManifestDestinations({
      workTree: "/tmp/mirror",
      version: "1.0.38",
      fileNames: ["latest-darwin-aarch64.json"],
      promote: false,
    });
    const rootEntries = plan.filter((e) => e.scope === MANIFEST_SCOPE_ROOT);
    assert.strictEqual(rootEntries.length, 0, "GH Pages 镜像默认也推了根清单");
    assert.strictEqual(
      plan[0].destPath,
      path.join("/tmp/mirror", "bundles", "1.0.38", "latest-darwin-aarch64.json")
    );
  });

  it("promote=true ⇒ 仓库根那一份（客户端入口）才出现", () => {
    const plan = planPagesManifestDestinations({
      workTree: "/tmp/mirror",
      version: "1.0.38",
      fileNames: ["latest-darwin-aarch64.json"],
      promote: true,
    });
    const rootEntries = plan.filter((e) => e.scope === MANIFEST_SCOPE_ROOT);
    assert.strictEqual(rootEntries.length, 1);
    assert.strictEqual(
      rootEntries[0].destPath,
      path.join("/tmp/mirror", "latest-darwin-aarch64.json")
    );
  });
});

describe("--targets 过滤", () => {
  it("不给 ⇒ 不过滤（提升该版本的全部清单）", () => {
    assert.strictEqual(parseTargetFilter(null), null);
    assert.strictEqual(parseTargetFilter(""), null);
    const all = ["latest-darwin-aarch64.json", "latest-windows-x86_64.json"];
    assert.deepStrictEqual(selectManifestFiles(all, null), all);
  });

  it("给了 ⇒ 只保留命中的每目标清单", () => {
    const targets = parseTargetFilter("darwin-aarch64");
    const all = [
      "latest-darwin-aarch64.json",
      "latest-windows-x86_64.json",
      "latest-darwin.json", // 汇总清单
    ];
    assert.deepStrictEqual(selectManifestFiles(all, targets), [
      "latest-darwin-aarch64.json",
    ]);
  });

  it("非法 target ⇒ 抛错（不静默）", () => {
    assert.throws(() => parseTargetFilter("darwin"), /Invalid --targets/);
  });
});

// ── ② 调用点层（真实脚本 / CI）─────────────────────────────────────────

describe("调用点：generate-manifest 的上传范围由 planManifestUploads 决定", () => {
  const source = fs.readFileSync(path.join(SCRIPTS_DIR, "generate-manifest.mjs"), "utf8");

  it("import 了 lib/manifest-promotion.mjs（决策点只有一份）", () => {
    assert.match(source, /from "\.\/lib\/manifest-promotion\.mjs"/);
    assert.match(source, /planManifestUploads\(/);
  });

  it("上传时把 promote 开关**原样**传给决策函数", () => {
    assert.match(source, /promote:\s*args\.promote/);
  });

  it("没有旁路：不再直接拼根清单 key 上传", () => {
    // 旧写法（v1.0.37 及以前）：直接用 manifestRootKey 拼根 key 上传。
    assert.ok(
      !/manifestRootKey\(cfg\.prefix\)\}\/latest-/.test(source),
      "generate-manifest 仍在旁路直接上传根清单 —— 门是漏的"
    );
    assert.ok(
      !/buildKey\(cfg\.prefix,\s*args\.version,\s*`latest-/.test(source),
      "generate-manifest 仍在旁路直接上传清单 —— 上传范围不再唯一"
    );
  });

  it("默认 promote=false（参数解析里没有默认打开的分支）", () => {
    assert.match(source, /promote:\s*false/);
    assert.match(source, /a === "--promote"/);
  });
});

describe("调用点：CI 与本地发版流程**不带** --promote", () => {
  it(".github/workflows/release.yml 的 generate-manifest 调用不带 --promote", () => {
    const workflow = read(".github/workflows/release.yml");
    const calls = workflow
      .split("\n")
      .filter((l) => l.includes("generate-manifest"));
    assert.ok(calls.length > 0, "workflow 里没有 generate-manifest 调用 —— 判据失效");
    for (const line of calls) {
      assert.ok(
        !line.includes("--promote"),
        `CI 的发版流程带上了 --promote（根清单会被提前提升 ⇒ 发布即全量）：${line.trim()}`
      );
    }
  });

  it("scripts/local-build-and-release.cjs 的 generate-manifest 调用不带 --promote", () => {
    const src = read("scripts/local-build-and-release.cjs");
    const calls = src
      .split("\n")
      .filter((l) => l.includes("generate-manifest") && l.includes("--version"));
    assert.ok(calls.length > 0, "本地发版脚本里没有 generate-manifest 调用 —— 判据失效");
    for (const line of calls) {
      assert.ok(
        !line.includes("--promote"),
        `本地发版流程带上了 --promote：${line.trim()}`
      );
    }
  });

  it("CI 的 publish-clawdao-releases 调用不带 --promote", () => {
    const workflow = read(".github/workflows/release.yml");
    const calls = workflow
      .split("\n")
      .filter((l) => l.includes("publish-clawdao-releases"));
    for (const line of calls) {
      assert.ok(
        !line.includes("--promote"),
        `CI 推 GH Pages 镜像时带上了 --promote：${line.trim()}`
      );
    }
  });
});

describe("调用点：promote-release 命令存在且接线正确", () => {
  it("apps/desktop/package.json 有 promote-release 脚本", () => {
    const pkg = JSON.parse(read("apps/desktop/package.json"));
    assert.strictEqual(pkg.scripts["promote-release"], "node scripts/promote-release.mjs");
  });

  it("根 package.json 有 promote-release 脚本", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.match(pkg.scripts["promote-release"], /promote-release/);
  });

  it("promote-release.mjs 存在且用 planPromotion 决定源/目标", () => {
    const src = fs.readFileSync(path.join(SCRIPTS_DIR, "promote-release.mjs"), "utf8");
    assert.match(src, /planPromotion\(/);
    assert.match(src, /CopyObjectCommand/);
  });
});

describe("调用点：GH Pages 镜像的清单落点由 planPagesManifestDestinations 决定", () => {
  const source = fs.readFileSync(
    path.join(SCRIPTS_DIR, "publish-clawdao-releases.mjs"),
    "utf8"
  );

  it("import 并调用了纯函数决策点", () => {
    assert.match(source, /from "\.\/lib\/manifest-promotion\.mjs"/);
    assert.match(source, /planPagesManifestDestinations\(/);
  });

  it("promote 开关原样传给决策函数", () => {
    assert.match(source, /promote:\s*args\.promote/);
  });

  it("没有旁路：不再无条件把清单写到仓库根", () => {
    assert.ok(
      !/fs\.writeFileSync\(\s*path\.join\(workTree,\s*name\)/.test(source),
      "publish-clawdao-releases 仍在无条件写仓库根清单 —— 门是漏的"
    );
  });
});
