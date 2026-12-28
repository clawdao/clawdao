#!/usr/bin/env node
/**
 * Regression tests for the multi-mirror placeholder mechanism in
 * `scripts/lib/inject-update-endpoint.mjs` (v1.0.30+).
 *
 * ## What this pins
 *
 * After the Wave-1 follow-up simplification, the script uses a single
 * `{{CLAWDAO_UPDATE_MIRRORS}}` placeholder (comma-separated list of base
 * URLs in the env var) instead of the earlier per-mirror
 * `{{CLAWDAO_UPDATE_MIRROR_1}}` / `{{CLAWDAO_UPDATE_MIRROR_2}}` pair.
 * These tests pin the structural invariants of the simplified design so
 * a future refactor doesn't accidentally regress to the per-mirror
 * model (which required every dev to copy two env var lines into
 * their .env and made dev → local MinIO setup a three-line edit).
 *
 * We test by reading the script source and asserting on key string
 * presence, mirroring the style of
 * `__tests__/generate-manifest.platform-patterns.test.mjs` (which
 * exists for the same reason: the script is a CLI executable, not
 * a module, so the only way to assert on its structure without
 * turning it into a module is to grep the source).
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/inject-update-endpoint.mirrors.test.mjs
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
  "lib",
  "inject-update-endpoint.mjs"
);
const TAURI_CONF_PATH = pathResolve(
  __dirname,
  "..",
  "..",
  "src-tauri",
  "tauri.conf.json"
);

const scriptSource = readFileSync(SCRIPT_PATH, "utf8");
const tauriConfSource = readFileSync(TAURI_CONF_PATH, "utf8");

describe("inject-update-endpoint.mjs single-placeholder structure", () => {
  it("uses a single {{CLAWDAO_UPDATE_MIRRORS}} placeholder (no per-mirror MIRROR_N)", () => {
    // The whole point of the refactor was to collapse the two
    // per-mirror placeholders into one comma-separated list. If a
    // regression reintroduces MIRROR_1 / MIRROR_2 *as a placeholder
    // string*, dev setup is back to requiring two env var lines.
    //
    // ⚠️ Δ105：下面这条对 `PLACEHOLDER` 常量的断言**已删** ——
    //   那个常量**全文件从未使用**（实现是整体替换 endpoints 数组），
    //   是纯死代码。留着它只会让人以为「配置里该有个占位符」，
    //   正是被删掉那条陈旧测试的来源。
    //   真正的「不退回 per-mirror env」保证，现在由
    //   `behavior.test.mjs` 里的**真函数调用**来守。
    assert.doesNotMatch(scriptSource, /const MIRROR_KEYS/);
    assert.doesNotMatch(scriptSource, /const MIRROR_DEFAULTS/);
    // The placeholders used for env-var resolution must not be
    // per-mirror (e.g. CLAWDAO_UPDATE_MIRROR_1) — only the new
    // single-var form.
    assert.doesNotMatch(scriptSource, /loadEnvVar\("CLAWDAO_UPDATE_MIRROR_\d/);
  });

  it("⚠️ 提交态 tauri.conf.json 不需要含占位符 —— 实现是**整体替换**数组（Δ105）", () => {
    // 这条断言原本是「endpoints[] 必须含 {{CLAWDAO_UPDATE_MIRRORS}}」，
    // **已删除**：它断言的是一个**从未被实现**的设计。
    // `expandMirrorPlaceholder()` 实际做的是
    //   jsonString.replace(/("endpoints"\s*:\s*)\[[\s\S]*?\]/, `$1[...]`)
    // —— **整体替换数组**，压根不找占位符。
    //
    // ⇒ 提交态写没写占位符都**不影响正确性**（每次构建都会被覆盖），
    //   当时这条测试是红的，只因为**没人跑这个套件**（见 plan 065 Δ104）。
    //
    // 真正该守的是「提交态的 endpoints 必须是合法的 manifest URL」，
    // 否则 Tauri 会在运行时拿到非 URL 的 endpoint 而 panic（见 dev-server.mjs 注释）。
    const endpointsMatch = tauriConfSource.match(/"endpoints"\s*:\s*(\[[\s\S]*?\])/);
    assert.ok(endpointsMatch, "endpoints[] not found in tauri.conf.json");
    // ⚠️ 只从**数组部分**里取 URL：在整段 `"endpoints": [...]` 上跑
    //    /"([^"]+)"/g 会把键名 `endpoints` 本身也匹配进来（我第一版就这么写错的，
    //    于是断言拿 `endpoints` 当 URL 去比，当场红）。
    const entries = [...endpointsMatch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(entries.length > 0, "endpoints[] 至少要有一个条目");
    for (const url of entries) {
      assert.doesNotMatch(
        url,
        /CLAWDAO_UPDATE_MIRRORS/,
        "提交态不能残留未展开的占位符 —— 它不是合法 URL"
      );
      assert.match(
        url,
        /latest-\{\{target\}\}-\{\{arch\}\}\.json$/,
        `endpoint 必须是 manifest 模板（结尾是 latest-{{target}}-{{arch}}.json），实际：${url}`
      );
    }
  });

  it("has a built-in DEFAULT_MIRRORS with at least 2 entries (primary + fallback)", () => {
    // Zero-config dev requires a non-empty default. Any dev who clones
    // the repo and runs `yarn dev` gets both mirrors in the binary's
    // endpoints[] (no manual .env setup).
    const match = scriptSource.match(/const DEFAULT_MIRRORS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, "DEFAULT_MIRRORS array literal not found");
    const entries = [
      ...match[1].matchAll(/"https:\/\/[^"]+"/g),
    ];
    assert.ok(
      entries.length >= 2,
      `expected ≥2 DEFAULT_MIRRORS entries, found ${entries.length}. ` +
        `Zero-config dev needs a primary + a fallback.`
    );
    // ⭐⭐ 2026-12-28 —— 默认镜像 = **七牛云（主）+ s3.ddn.net（第一备选）+ GitHub Pages（末位兜底）**：
    //   · `s3.limschain.com/ddn-hub/clawdao` → 404（绑定域名形态**没有桶名**）
    //   · `s3.ddn.net/ddn-hub/clawdao` 是自建 MinIO（仍在用）⇒ path-style，公共地址**带桶名**
    //   · `clawdao.github.io/clawdao-releases` 是不同基础设施的兜底（清单在仓库根）
    // ⇒ 零配置构建装出的是「七牛云 + ddn.net + GH Pages」，且顺序 = 尝试顺序。
    const entriesInOrder = [...match[1].matchAll(/"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
    assert.deepStrictEqual(
      entriesInOrder,
      [
        "https://s3.limschain.com/clawdao",
        "https://s3.ddn.net/ddn-hub/clawdao",
        "https://clawdao.github.io/clawdao-releases",
      ],
      "默认镜像顺序必须是：七牛云（主）→ s3.ddn.net（第一备选）→ GitHub Pages（末位兜底）"
    );
  });

  it("verify-update-endpoint.mjs 的内置默认与 inject 脚本逐项一致（同一份真值，防漂移）", () => {
    const verifySource = readFileSync(
      pathResolve(__dirname, "..", "lib", "verify-update-endpoint.mjs"),
      "utf8"
    );
    const pick = (src) => {
      const m = src.match(/const DEFAULT_MIRRORS\s*=\s*\[([\s\S]*?)\];/);
      assert.ok(m, "DEFAULT_MIRRORS array literal not found");
      return [...m[1].matchAll(/"(https:\/\/[^"]+)"/g)].map((x) => x[1]);
    };
    assert.deepStrictEqual(pick(verifySource), pick(scriptSource));
  });

  it("⭐⭐ legacy CLAWDAO_UPDATE_BASE_URL 仍被识别，且**保留内置兜底镜像**", () => {
    // Pre-v1.0.30 .env files set CLAWDAO_UPDATE_BASE_URL=<s3 url>.
    // The script must still recognize that — devs with old .env files
    // shouldn't have to migrate immediately.
    //
    // ⭐ 2026-11-03：但**不再**把它当成「只有一个端点」。
    //   旧行为返回 `[legacy]` ⇒ 1 元素的 `endpoints[]` ⇒ Tauri 2
    //   **完全不 fallback**（插件只在 ≥2 个端点时才尝试下一个）
    //   ⇒ 那个端点一挂，自动更新就彻底断掉。
    //   真机事故（旧镜像域名整域停服 ⇒ 每次启动弹「更新出错」）就是这么来的。
    //   ⇒ 现在：legacy 端点 + 内置兜底镜像 ⇒ 至少两个端点 ⇒「有一个可用即可」。
    assert.match(
      scriptSource,
      /LEGACY_BASE_URL_KEY\s*=\s*"CLAWDAO_UPDATE_BASE_URL"/
    );
    // 兜底镜像被追加进来（而不是把 legacy 单独返回）。
    assert.match(
      scriptSource,
      /return\s*\[\s*primary\s*,\s*\.\.\.DEFAULT_MIRRORS\.filter/
    );
    // 内置默认镜像本身仍然 ≥2 个（主 + 备，不同基础设施）。
    const defaultBlock = scriptSource.match(
      /const DEFAULT_MIRRORS\s*=\s*\[([\s\S]*?)\];/
    );
    assert.ok(defaultBlock, '找不到 DEFAULT_MIRRORS');
    const defaultEntries = defaultBlock[1]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.startsWith('"'));
    assert.ok(
      defaultEntries.length >= 2,
      `DEFAULT_MIRRORS 至少要有 2 个（主 + 备），现在只有 ${defaultEntries.length} 个`
    );
  });

  it("⭐ CLAWDAO_UPDATE_MIRRORS 显式配置时原样使用（不追加兜底）", () => {
    // 用户显式配置优先：他写几个就是几个。
    // （要「只用一个端点」的人就用这个变量，而不是 legacy 那个。）
    const mirrorsBlock = scriptSource.match(
      /if\s*\(raw\s*&&\s*raw\.trim\(\)\)\s*\{([\s\S]*?)\n  \}/
    );
    assert.ok(mirrorsBlock, '找不到 CLAWDAO_UPDATE_MIRRORS 的解析分支');
    assert.doesNotMatch(
      mirrorsBlock[1],
      /DEFAULT_MIRRORS/,
      '显式配置的镜像列表不应该再追加内置兜底'
    );
  });

  it("resolves the mirror list by splitting CLAWDAO_UPDATE_MIRRORS on commas", () => {
    // The actual parser: split on `,`, trim each entry, drop empty
    // strings. A regression that uses a different separator (e.g.
    // `;` or space) would silently break every dev's .env.
    assert.match(scriptSource, /\.split\(['"]?,['"]?\)/);
    assert.match(scriptSource, /\.map\(\(s\)\s*=>\s*s\.trim\(\)\)/);
    assert.match(scriptSource, /\.filter\(Boolean\)/);
  });

  it("expands the placeholder into N endpoint entries (one per mirror)", () => {
    // The whole point: a single placeholder in tauri.conf.json
    // becomes N entries in the built binary. The expansion logic
    // must produce exactly `mirrors.length` entries and not
    // accidentally dedupe or skip mirrors.
    assert.match(
      scriptSource,
      /const newEntries\s*=\s*mirrors\.map\(/,
    );
    assert.match(
      scriptSource,
      /newEntries\.join\(/
    );
  });

  it("preserves every other tauri.conf.json field across builds", () => {
    // The single biggest regression class this script is meant to
    // prevent: a refactor that JSON.parses the whole config and
    // JSON.stringifies it back, which would re-order keys, drop
    // comments, and normalize whitespace. The string-level
    // endpoints-replace approach is what keeps `tauri.conf.json`
    // a stable source-of-truth across builds.
    assert.ok(
      scriptSource.includes('jsonString.replace('),
      "expected string-level replace(), not JSON.parse + JSON.stringify"
    );
    // The exact regex literal the script uses to find the
    // endpoints[] array. Including it as a string match (not a
    // regex match) because the backslashes in `\s*` and `[\s\S]`
    // are literal source characters, not regex whitespace tokens.
    assert.ok(
      scriptSource.includes('/("endpoints"\\s*:\\s*)\\[[\\s\\S]*?\\]/'),
      "expected the exact string-level replace() regex literal"
    );
    assert.doesNotMatch(
      scriptSource,
      /JSON\.stringify\(parsed,\s*null,\s*2\)/
    );
  });

  it("endpoint validation still requires every entry to be a manifest URL", () => {
    // The pre-flight guard is what catches the "empty endpoints[]"
    // silent-failure mode (commit ffbb5e8a, Aug 2026 regression).
    // The validation must still fire and still require every entry
    // to look like a manifest URL.
    assert.match(
      scriptSource,
      /endpoints\.every\(\s*\(e\)\s*=>\s*typeof e === "string"/
    );
    // The source regex literal is `/manifest|latest-|\.json/`. Use
    // includes() because the backslash in `\.json` is a literal
    // source character — matching it via regex would require
    // `\\\.json` (4 backslashes) which is hard to read.
    assert.ok(
      scriptSource.includes('/manifest|latest-|\\.json/'),
      "expected the manifest-URL validation regex literal"
    );
  });

  it("FATAL error message uses the new placeholder format", () => {
    // The only way a CI build tells a dev "your tauri.conf.json is
    // missing the placeholder". The example must use the current
    // placeholder name; a regression to MIRROR_N would mislead devs.
    const fatalIdx = scriptSource.indexOf("FATAL: plugins.updater.endpoints");
    assert.ok(fatalIdx > -1, "FATAL error message not found");
    const fixBlock = scriptSource.slice(fatalIdx, fatalIdx + 800);
    assert.match(
      fixBlock,
      /\{\{CLAWDAO_UPDATE_MIRRORS\}\}/
    );
    assert.doesNotMatch(fixBlock, /CLAWDAO_UPDATE_MIRROR_\d/);
  });
});
