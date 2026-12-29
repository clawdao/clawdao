#!/usr/bin/env node
/**
 * 守卫：`aws-lc-rs` / `aws-lc-sys` 不许回到依赖图。
 *
 * 这个模块存在的理由是两次真实的 Windows ARM64 发布构建失败：
 *
 * - 2026-09-23：`aws-lc-sys` 的 cmake VS generator 不调 `armasm64.exe` 编 `.S`，
 *   `lib.exe` 报 LNK1181（详见 docs/guides/releases/2-build-and-release.md §12.12）。
 * - 2026-12-29：**同一个坑复发**。§12.12 的修法只锁住了本 crate 的直依赖
 *   （`rustls = { default-features = false, features = ["ring", ...] }`），
 *   但 cargo 的 feature 是**叠加**的 —— 任何传递依赖用默认 features 声明 rustls，
 *   `aws_lc_rs` 就会重新打开，本地关不掉。
 *   当时的漏网者是 2026-10-14 发布的 `msedge-tts 0.4.1`
 *   （它声明 `rustls = "0.23.40"` 时没关 default features）。
 *
 * 代价：每次复发都要花 20~40 分钟编译才炸，而炸点（clang-cl 编 `.S`）
 * 与真正的原因（依赖图里多了个 C 依赖）隔着一百多行日志。
 *
 * 所以这里把「依赖图里不能有 aws-lc」变成一条**可在 CI 秒级失败**的断言。
 *
 *   node --test apps/desktop/scripts/__tests__/no-aws-lc-dep.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/__tests__ → repo 根要上溯四级
const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");

const SRC_TAURI = path.join(repoRoot, "apps", "desktop", "src-tauri");
const CARGO_LOCK = path.join(SRC_TAURI, "Cargo.lock");
const CARGO_TOML = path.join(SRC_TAURI, "Cargo.toml");
const VENDOR_MSEDGE = path.join(SRC_TAURI, "vendor", "msedge-tts-0.4.1");

/** 从 Cargo.lock 里抽出所有 `[[package]]` 的 name。 */
function lockPackageNames() {
  const src = fs.readFileSync(CARGO_LOCK, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/^\[\[package\]\]\r?\nname = "([^"]+)"/gm)) {
    names.add(m[1]);
  }
  return names;
}

describe("守卫：aws-lc-sys / aws-lc-rs 不得回到依赖图", () => {
  it("Cargo.lock 里没有 aws-lc-rs", () => {
    const names = lockPackageNames();
    assert.ok(
      !names.has("aws-lc-rs"),
      "Cargo.lock 里又出现 aws-lc-rs —— 某个依赖用 rustls 默认 features 把 aws_lc_rs 打开了。" +
        "查 `cargo tree -i aws-lc-rs --target aarch64-pc-windows-msvc` 定位来源，" +
        "把它改成 default-features = false + features = [\"ring\", ...]。" +
        "详见 docs/guides/releases/2-build-and-release.md §12.12 / §12.12.1。",
    );
  });

  it("Cargo.lock 里没有 aws-lc-sys", () => {
    const names = lockPackageNames();
    assert.ok(
      !names.has("aws-lc-sys"),
      "Cargo.lock 里又出现 aws-lc-sys —— 它在 aarch64-pc-windows-msvc 上编不动" +
        "（本机唯一的 clang 是 llvm-mingw，不认 MSVC 风格参数）。" +
        "详见 docs/guides/releases/2-build-and-release.md §12.12 / §12.12.1。",
    );
  });

  it("直依赖 rustls 仍然锁在 ring 上（不许被改回默认 features）", () => {
    const src = fs.readFileSync(CARGO_TOML, "utf8");
    const m = src.match(/^rustls = \{([^}]*)\}/m);
    assert.ok(m, "src-tauri/Cargo.toml 里找不到 rustls 直依赖声明");
    const decl = m[1];
    assert.match(decl, /default-features = false/, "rustls 必须关 default-features（默认含 aws_lc_rs）");
    assert.match(decl, /"ring"/, "rustls 必须显式要 ring provider");
    assert.doesNotMatch(decl, /"aws[-_]l[c]?[-_]?rs"/i, "rustls 依赖里不许再出现 aws-lc-rs feature");
  });

  it("vendored msedge-tts 的 rustls 依赖已切到 ring（补丁不能被回退）", () => {
    const cargoToml = fs.readFileSync(path.join(VENDOR_MSEDGE, "Cargo.toml"), "utf8");
    const m = cargoToml.match(/^\[dependencies\.rustls\]\r?\n([\s\S]*?)(?=\r?\n\[)/m);
    assert.ok(m, "vendored msedge-tts 里找不到 [dependencies.rustls]");
    assert.match(
      m[1],
      /default-features = false/,
      "vendored msedge-tts 的 rustls 依赖必须关 default-features —— " +
        "上游没关，这正是 2026-12-29 那次 aws-lc-sys 复发的根因。",
    );
    assert.match(m[1], /"ring"/, "vendored msedge-tts 的 rustls 依赖必须显式要 ring");
  });

  it("vendored msedge-tts 的源码里不再有 aws_lc_rs provider", () => {
    const src = fs.readFileSync(path.join(VENDOR_MSEDGE, "src", "voice", "blocking.rs"), "utf8");
    assert.doesNotMatch(
      src,
      /crypto::aws_lc_rs/,
      "vendored msedge-tts 的 blocking.rs 还在用 aws_lc_rs provider —— " +
        "换成 rustls::crypto::ring::default_provider()（与 src/lib.rs 装的进程默认 provider 一致）。",
    );
    assert.match(src, /crypto::ring::default_provider/, "vendored msedge-tts 的 provider 必须是 ring");
  });

  it("[patch.crates-io] 仍然把 msedge-tts 指向 vendored 副本", () => {
    const src = fs.readFileSync(CARGO_TOML, "utf8");
    assert.match(
      src,
      /msedge-tts\s*=\s*\{\s*path\s*=\s*"vendor\/msedge-tts-0\.4\.1"\s*\}/,
      "src-tauri/Cargo.toml 里没有 msedge-tts 的 [patch.crates-io] path 条目 —— " +
        "补丁会失效，cargo 会回到 crates.io 上的未打补丁版本。",
    );
  });
});
