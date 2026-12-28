#!/usr/bin/env node
/**
 * skip-if-already-built 的"新鲜度"判定。
 *
 * 2026-09-12 的事故：`alreadyBuilt()` 只看 release/<version>/ 里 dmg + tar
 * 在不在。改完 tauri.conf.json 的 CSP 再 `yarn build`，arm64 命中 skip ——
 * 不清理、不编译 —— release/ 里留下一个改动之前的 dmg，日志只说"✓ 完成"。
 * 修法：产物必须比最新的"进包源文件"新，才算已构建。
 *
 * 这里测的是那条规则本身（遍历 + 边界），跑得飞快，不碰真实 release/：
 *   node --test apps/desktop/scripts/__tests__/release-artifacts.stale.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  archLabelsForTriple,
  artifactIsStale,
  isNotarized,
  matchesArch,
  newestMtimeUnder,
  shippedInputRoots,
} from "../lib/release-artifacts.mjs";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const T0 = Date.parse("2026-01-01T00:00:00Z");
const secs = (ms) => ms / 1000;
function touch(abs, mtimeMs, body = "x") {
  writeFileSync(abs, body);
  utimesSync(abs, secs(mtimeMs), secs(mtimeMs));
}

describe("newestMtimeUnder — 找最新的进包源文件", () => {
  it("递归取最新，且跳过 node_modules", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "release-artifacts-"));
    try {
      mkdirSync(path.join(dir, "src/deep"), { recursive: true });
      mkdirSync(path.join(dir, "node_modules/pkg"), { recursive: true });
      touch(path.join(dir, "src/old.ts"), T0);
      touch(path.join(dir, "src/deep/new.ts"), T0 + 60_000);
      // 生成物/依赖永远比产物新，纳进来 skip 就永不生效 —— 必须被跳过。
      touch(path.join(dir, "node_modules/pkg/huge.ts"), T0 + 999_000_000);

      const newest = newestMtimeUnder(dir);
      assert.equal(path.basename(newest.path), "new.ts");
      assert.equal(newest.mtimeMs, T0 + 60_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("路径不存在时返回原值，不抛", () => {
    const acc = { mtimeMs: 123, path: "kept" };
    assert.deepEqual(newestMtimeUnder("/nope/never/here", acc), acc);
  });
});

describe("artifactIsStale — 产物是否被源头追上", () => {
  it("源文件更新 → stale", () => {
    assert.equal(
      artifactIsStale(T0, { mtimeMs: T0 + 1000, path: "a" }),
      true
    );
  });

  it("同一秒 / 产物更新 → 不 stale（宁可漏判也别天天误判重打）", () => {
    assert.equal(artifactIsStale(T0, { mtimeMs: T0, path: "a" }), false);
    assert.equal(artifactIsStale(T0 + 1000, { mtimeMs: T0, path: "a" }), false);
  });

  it("扫不到源头 → 不 stale（不因为读不到目录就把每次构建都变成全量）", () => {
    assert.equal(artifactIsStale(T0, null), false);
  });
});

describe("archLabelsForTriple — 各平台产物名里的 arch 段", () => {
  // wipeArchArtifacts 是按 `[._-]` 拆段匹配的，少一个 token 就会漏删、把上一轮的
  // 旧包留在 release/<version>/ 里。这些文件名照抄 consolidate-bundles.mjs 的
  // PLATFORM_LAYOUT（tauri 各安装包格式对同一个 arch 的写法不统一）。
  const cases = [
    ["x86_64-unknown-linux-gnu", "clawdao_1.0.29_amd64.deb"],
    ["x86_64-unknown-linux-gnu", "clawdao-1.0.29-1.x86_64.rpm"],
    ["x86_64-unknown-linux-gnu", "ClawDao_1.0.29_amd64.AppImage"],
    ["x86_64-pc-windows-msvc", "ClawDao_1.0.29_x64-setup.exe"],
    ["aarch64-unknown-linux-gnu", "clawdao_1.0.29_arm64.deb"],
    ["aarch64-unknown-linux-gnu", "clawdao-1.0.29-1.aarch64.rpm"],
    ["aarch64-pc-windows-msvc", "ClawDao_1.0.29_aarch64-setup.exe"],
  ];

  for (const [triple, filename] of cases) {
    it(`${filename} 被 ${triple} 认领`, () => {
      assert.ok(
        matchesArch(filename, archLabelsForTriple(triple)),
        `${filename} 匹配不上 ${JSON.stringify(archLabelsForTriple(triple))} → 这个旧包删不掉`
      );
    });
  }

  it("不误伤别的 arch（x64 的 token 不该匹配 aarch64 / arm64 的文件）", () => {
    const x64 = archLabelsForTriple("x86_64-unknown-linux-gnu");
    for (const name of [
      "ClawDao_1.0.29_aarch64.dmg",
      "clawdao_1.0.29_arm64.deb",
      "clawdao-1.0.29-1.aarch64.rpm",
    ]) {
      assert.equal(matchesArch(name, x64), false, `${name} 被 x86_64 的 token 误匹配了`);
    }
  });
});

describe("isNotarized — dmg 上有没有公证票据", () => {
  it(
    "没票据的包 → false（没公证的产物不能被当成可发布包复用）",
    { skip: process.platform !== "darwin" && "stapler 只在 macOS 上有" },
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), "notarized-"));
      const fake = path.join(dir, "ClawDao_1.0.29_aarch64.dmg");
      writeFileSync(fake, "not a dmg");
      try {
        assert.equal(isNotarized(fake), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});

describe("⭐ 新鲜度基准必须能被显式指定（2026-10-22 实测踩到）", () => {
  /**
   * 背景：`yarn build`（一次出全 = universal + arm64 + x64）在 Windows 上
   * **必然 FATAL**：「universal, arm64 报告构建完成但产物不可用」。
   *
   * 根因不是产物坏了，是**基准在动**：
   *   · 构建过程本身会改写输入树 —— `beforeBuildCommand` 里的
   *     `scripts/gen-gateway-commands.mjs` 会重写
   *     `packages/web/src/services/gatewayCommands.ts`
   *     （**生成物**，却住在 `packages/web/src` 里面 ⇒ 被 shippedInputRoots 扫到）。
   *   · 于是：universal 15:22 产出 → 15:31 输入被改写 → arm64 15:29 产出
   *     （比输入还早！）→ 收尾自检按「当前输入」判定 ⇒ universal/arm64 双双「过期」。
   *
   * 正解：基准 = **本轮构建开始时**的源码状态（build-win-all.mjs 在 main() 里取一次快照）。
   * 这条守卫盯的就是「基准可传」这个能力本身。
   */
  it("artifactIsStale 接受外部基准（基准比产物旧 ⇒ 不 stale）", () => {
    const baseline = { mtimeMs: T0, path: "packages/web/src/x.ts" };
    // 产物比基准新 ⇒ 这一轮打出来的 ⇒ 必须新鲜
    assert.equal(artifactIsStale(T0 + 1000, baseline), false);
    // 产物比基准旧 ⇒ 是上一轮的 ⇒ 过期（该重打）
    assert.equal(artifactIsStale(T0 - 1000, baseline), true);
  });

  it("⭐ 基准可以是「构建开始时」的旧快照 —— 后面被改写的输入不影响本轮产物", () => {
    // 模拟：构建开始时输入 mtime = T0；构建中生成器把输入改到 T0 + 10min；
    // 本轮产出的包 mtime = T0 + 5min（比「当前输入」旧，比「基准」新）。
    const baselineAtBuildStart = { mtimeMs: T0, path: "packages/web/src/services/gatewayCommands.ts" };
    const inputAfterBuild = { mtimeMs: T0 + 600_000, path: "packages/web/src/services/gatewayCommands.ts" };
    const artifactMtime = T0 + 300_000;

    // 用「当前输入」判 ⇒ 误判过期（本轮产物被打成「不可用」）
    assert.equal(artifactIsStale(artifactMtime, inputAfterBuild), true);
    // 用「构建开始时的基准」判 ⇒ 正确（这一轮打出来的就是新鲜的）
    assert.equal(artifactIsStale(artifactMtime, baselineAtBuildStart), false);
  });

  it("⭐ 生成物 gatewayCommands.ts 确实住在 packages/web/src 里（它就是那个动基准的元凶）", () => {
    // 这条不是断言「它不该在那儿」（那是另一件事），而是把**事实**钉住：
    // 它在 shippedInputRoots 覆盖的目录下 ⇒ 构建期改写它就会动基准。
    const rel = "packages/web/src/services/gatewayCommands.ts";
    assert.ok(existsSync(path.join(repoRoot, rel)), `missing: ${rel}`);
    const roots = shippedInputRoots();
    assert.ok(
      roots.some((r) => rel.startsWith(r.replace(/\\/g, "/"))),
      `${rel} 应当落在某个 shippedInputRoot 之下（否则本文件描述的动基准问题不成立）`,
    );
  });
});

describe("shippedInputRoots — 进包源列表别写错/写漏", () => {
  it("列出的根都真实存在（防拼错路径让整条新鲜度检查静默失效）", () => {
    for (const rel of shippedInputRoots()) {
      assert.ok(existsSync(path.join(repoRoot, rel)), `missing input root: ${rel}`);
    }
    const roots = shippedInputRoots();
    // ⭐ 分隔符：shippedInputRoots() 里「显式写出来的那几条」是字面量（正斜杠），
    //   而「扫 packages/*/src 出来的那几条」走的是 `path.join` ⇒ **Windows 上是反斜杠**。
    //   ⇒ 断言必须**两边都归一化**再比，否则在 Windows 上恒 false（2026-10-22 实测：
    //   `roots.includes("packages/clawdao/src")` 在 Windows 上必然失败 ——
    //   守卫自己在 Windows 上是坏的 ⇒ 它报的"红"没有意义）。
    const norm = (s) => s.replace(/\\/g, "/");
    const normRoots = roots.map(norm);
    // 这两条是"改了就该重打包"的核心：tauri 配置（CSP 等）和前端源码。
    // ⭐ plan 076 S1.3：前端源码搬到 `packages/web/src`（`apps/desktop/src` 已不存在）。
    assert.ok(normRoots.includes("apps/desktop/src-tauri/tauri.conf.json"));
    assert.ok(normRoots.includes("packages/web/src"));
    // ⭐ plan 076 S1.1：核心主程序（进包源码）也必须被盯住。
    assert.ok(normRoots.includes("packages/clawdao/src"));
  });

  it("构建期暂存目录不会被当成源码根（2026-10-15 真跑构建后撞到）", () => {
    // `resources/embedded/arch/` 是 build-win-universal.mjs Phase 2 暂存
    // ARM64 双胞胎的地方，只在双架构构建时存在、不在版本控制里。
    // shippedInputRoots() 用的是"目录里有什么就列什么 src/"的通配写法，
    // 于是 universal 一旦真跑过，磁盘上出现 arch/ → 被列成 `arch/src`
    // 这条**根本不存在的根** → 上面那条"所有根都必须存在"的守卫开始报
    // 一个看起来毫不相关的失败，把真正的回归淹没掉。
    for (const rel of shippedInputRoots()) {
      assert.doesNotMatch(
        rel,
        /resources[\\/]embedded[\\/]arch/,
        `resources/embedded/arch 是构建期暂存目录，不是源码根，却被列进了进包源：${rel}`,
      );
    }
  });
});
