/**
 * 版本号散播**覆盖度**守卫（2026-12-05 新增）。
 *
 * ── 为什么需要这个守卫 ──────────────────────────────────────────────────
 *   `apps/desktop/scripts/lib/sync-version.mjs` 此前**只**同步三处
 *   （desktop package.json / tauri.conf.json / Cargo.toml），
 *   而 `packages/web/package.json` 与 `packages/clawdao/package.json`
 *   靠**人工对齐**（`524defbd`「版本号对齐 1.0.37」、`2274e25f`「版本归属切到 v1.0.36」）。
 *
 *   ⇒ 1.0.38 那次 bump 漏了这两个包，而
 *   `packages/clawdao/src/package-info.ts::getPackageVersion()` 读的正是本包
 *   `package.json` ⇒ `clawdao version` / sidecar 的 `get_app_version`
 *   会对外报**上一个版本**（npm 消费者看到「装的是 A，CLI 说 B」）。
 *
 * ── 判据口径（⭐ 故意不复用脚本的实现） ─────────────────────────────────
 *   本守卫**直接读文件**比对，而不是调用 `sync-version --check` 了事：
 *   若两者共用同一份「目标清单」，脚本漏掉一个文件时守卫也会一起漏
 *   （本仓踩过同款坑：判据与被测对象共用同一个可能出错的口径 ⇒ 全绿）。
 *   所以这里把**期望清单写死在守卫里**，并额外跑一次 `--check` 确认脚本自身也认为无漂移。
 *
 * ── rc 后缀约定 ────────────────────────────────────────────────────────
 *   灰度期间只有 root / desktop / tauri.conf / Cargo 带 `-rcN`；
 *   两个 `packages/*` 保持**纯 x.y.z**（依据 `packages/clawdao/src/package-info.ts` 头注）。
 *
 * @module __tests__/version-sync-coverage
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = pathResolve(__dirname, "..", "..", "..", "..");

const ROOT_PKG = pathResolve(REPO_ROOT, "package.json");
const DESKTOP_PKG = pathResolve(REPO_ROOT, "apps/desktop/package.json");
const TAURI_CONF = pathResolve(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json");
const CARGO_TOML = pathResolve(REPO_ROOT, "apps/desktop/src-tauri/Cargo.toml");
const WEB_PKG = pathResolve(REPO_ROOT, "packages/web/package.json");
const CLAWDAO_PKG = pathResolve(REPO_ROOT, "packages/clawdao/package.json");
const SYNC_SCRIPT = pathResolve(
  REPO_ROOT,
  "apps/desktop/scripts/lib/sync-version.mjs",
);

function readJsonVersion(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8")).version;
}

/** 只取 `[package]` 段里的 version（不是依赖的 version spec）。 */
function readCargoVersion() {
  const raw = readFileSync(CARGO_TOML, "utf8");
  const match = raw.match(/(\[package\][\s\S]*?)version\s*=\s*"([^"]*)"/);
  assert.ok(match, "Cargo.toml 的 [package] 段里找不到 version");
  return match[2];
}

/** 两个 packages/* 保持纯 x.y.z（剥掉 `-rcN`）。 */
function stripRc(version) {
  return version.replace(/-rc\d+$/i, "");
}

describe("版本号散播覆盖度", () => {
  const rootVersion = readJsonVersion(ROOT_PKG);
  const packageVersion = stripRc(rootVersion);

  it("root package.json 有版本号", () => {
    assert.match(rootVersion, /^\d+\.\d+\.\d+/);
  });

  it("桌面端三处与 root 一致（含 rc 后缀）", () => {
    assert.equal(readJsonVersion(DESKTOP_PKG), rootVersion, "apps/desktop/package.json 漂移");
    assert.equal(readJsonVersion(TAURI_CONF), rootVersion, "tauri.conf.json 漂移");
    assert.equal(readCargoVersion(), rootVersion, "Cargo.toml [package] 漂移");
  });

  it("packages/web 与 packages/clawdao 与 root 一致（纯 x.y.z，不带 rc）", () => {
    assert.equal(readJsonVersion(WEB_PKG), packageVersion, "packages/web/package.json 漂移");
    assert.equal(
      readJsonVersion(CLAWDAO_PKG),
      packageVersion,
      "packages/clawdao/package.json 漂移",
    );
  });

  it("sync-version --check 自认无漂移（脚本与守卫口径一致）", () => {
    // 脚本若漏了某个目标，这里会与上面的「写死清单」打架 ⇒ 立刻暴露。
    execFileSync(process.execPath, [SYNC_SCRIPT, "--check", "--quiet"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  });
});
