#!/usr/bin/env node
/**
 * 「构建期暂存目录不能与源码/服务同盘」的守卫。
 *
 * ── 这条约束是怎么来的 ──────────────────────────────────────────────────
 *
 * `build-win-universal.mjs` 的 Phase 2 要把 ARM64 双胞胎
 * （`clawdao-arm64.exe` / `bun-arm64.exe`，~86 MB）暂存到磁盘，
 * 供 Phase 3 的 x64 构建把它们打进安装包。
 *
 * 它最初暂存在 `resources/embedded/arch/`。而 `resources/embedded/` 是
 * `setup-embedded-services.cjs` 的**内嵌服务发现根** —— 那个脚本会把底下
 * 每个目录都当成一个服务，然后要求 `manifest.json`。于是：
 *
 *   1. 一次 universal 构建之后，`resources/embedded/arch/` 留在盘上；
 *   2. 之后**任何**一次构建（包括只想打一个 x64 包）都在
 *      `discoverServices()` 这一步死掉：
 *
 *      [setup-embedded-services] FAILED: manifest.json not found at
 *        ...\resources\embedded\arch\manifest.json
 *
 * 坏的位置极差：`discoverServices()` 在 `main()` 的**最开头**，
 * 所以后面所有真正的构建工作一步都跑不到。
 *
 * 同一个暂存目录还咬了第二处：`shippedInputRoots()` 用的是
 * 「目录里有什么就列什么 `src/`」的通配写法，于是把它当成一个内嵌服务，
 * 列出一条**根本不存在的根** `resources/embedded/arch/src`，
 * 让 `release-artifacts.stale.test.mjs` 的守卫报一个毫不相关的失败。
 *
 * ── 所以本测试钉死的是"位置"，不是某一行代码 ──────────────────────────
 *
 * 暂存目录将来可以再挪，测试跟着改一次就行；但只要它还在
 * `resources/embedded/` 下面，这两处扫描就迟早再次把它当成源码/服务。
 * 与其加第三、第四个排除名单，不如把位置钉死。
 *
 *   node --test apps/desktop/scripts/__tests__/build-staging-location.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const monorepoRoot = path.resolve(desktopRoot, "..", "..");
const read = (rel) => fs.readFileSync(path.join(desktopRoot, rel), "utf8");

const universalSrc = read(path.join("scripts", "ci", "build-win-universal.mjs"));
const setupSrc = read(path.join("scripts", "ci", "setup-embedded-services.cjs"));
const gitignore = fs.readFileSync(path.join(monorepoRoot, ".gitignore"), "utf8");

/** 暂存目录的相对路径（相对 src-tauri/）。 */
function stagingRel() {
  const m = universalSrc.match(/ARCH_RESOURCE_DIR_REL\s*=\s*"([^"]+)"/);
  assert.ok(m, "build-win-universal.mjs 里找不到 ARCH_RESOURCE_DIR_REL");
  return m[1];
}

describe("universal 暂存目录的位置", () => {
  it("不在 resources/embedded/ 下（那是内嵌服务的发现根）", () => {
    const rel = stagingRel();
    assert.ok(
      !rel.startsWith("resources/embedded/"),
      `暂存目录落在 ${rel} —— setup-embedded-services.cjs 会把它当成服务并要求 ` +
        `manifest.json，然后整个构建脚本在 main() 第一步就死掉。`,
    );
  });

  it("仍然在 src-tauri/ 下（Tauri 的 bundle.resources 按这个相对路径取资源）", () => {
    // 搬太远（例如搬到仓库根的 target/）会让 bundle.resources 的相对路径
    // 指向 src-tauri 之外，那条路没有验证过，不能随便搬。
    const rel = stagingRel();
    assert.ok(!rel.startsWith(".."), `暂存目录跑到 src-tauri 之外了：${rel}`);
    assert.ok(!path.isAbsolute(rel), `暂存目录要用相对路径：${rel}`);
  });

  it("配置片段用同一个常量做映射，不写死字面量", () => {
    // 位置改过两次（resources/embedded/arch → .clawdao-staging/arch）；
    // 字面量分散在两处时，第二次迁移必然漏改一处。
    assert.match(
      universalSrc,
      /\[ARCH_RESOURCE_DIR_REL\]:\s*"embedded\/arch"/,
      "config 片段必须引用 ARCH_RESOURCE_DIR_REL，不能再写死源路径字面量。",
    );
  });

  it("安装后的目标路径不变（仍须与 installer.nsh 的 archDir 一致）", () => {
    // 搬的是**构建期暂存位置**，不是安装位置。动这个会让 ARM64 机器上
    // 的 NSIS Rename 找不到文件 —— universal-arch-paths.test.mjs 守着逐字一致性。
    assert.match(
      universalSrc,
      /\[ARCH_RESOURCE_DIR_REL\]:\s*"embedded\/arch"/,
      "目标路径必须是 embedded/arch（$INSTDIR 下的位置），与 installer.nsh 对齐。",
    );
  });

  it("新位置在 .gitignore 里（~86 MB 构建产物不进历史）", () => {
    assert.ok(
      gitignore.includes("apps/desktop/src-tauri/.clawdao-staging/"),
      "暂存目录必须被 gitignore —— 它是 ~86 MB 的构建期产物。",
    );
  });

  it("旧位置仍在 .gitignore 里（跑过旧版构建的机器上还有残留）", () => {
    // 搬走新代码**不足以**让那些机器恢复：残留目录不会自己消失，
    // 而它一旦被 commit 就会是 86 MB。留着这条 ignore 兜住它们。
    assert.ok(
      gitignore.includes("apps/desktop/src-tauri/resources/embedded/arch/"),
      "旧暂存位置的 ignore 不能删 —— 旧版构建留下的残留目录仍在多台机器上。",
    );
  });
});

describe("服务发现容忍『没有 manifest.json 的目录』（旧残留的兜底）", () => {
  it("discoverServices 跳过无 manifest.json 的目录，而不是硬失败", () => {
    const fn = setupSrc.match(/function discoverServices\(\)[\s\S]*?\n\}/);
    assert.ok(fn, "找不到 discoverServices()");
    assert.match(
      fn[0],
      /if \(!fs\.existsSync\(path\.join\(dir, 'manifest\.json'\)\)\)/,
      "没有 manifest.json 的目录不是服务 —— 必须跳过。硬失败会让一次 universal " +
        "构建之后，这台机器上**所有**后续构建都死在这里。",
    );
    assert.match(fn[0], /continue;/, "跳过后要 continue，不能仍然 push 进 services");
  });

  it("跳过时打警告，不静默", () => {
    // 残留目录意味着某个构建步骤没跑完，值得让用户知道。
    assert.match(
      setupSrc,
      /skipping non-service directory/,
      "跳过非服务目录必须打警告 —— 静默跳过会让残留目录永远无人认领。",
    );
  });

  it("真的坏掉的 manifest 仍然硬失败（不许被『跳过』掩盖）", () => {
    // "没有 manifest.json" ≠ "manifest.json 是坏的"。后者是真服务的坏清单，
    // 必须响亮地失败，否则等于给一个坏服务开了后门。
    assert.match(
      setupSrc,
      /function readManifest[\s\S]*?if \(!fs\.existsSync\(manifestPath\)\) \{\s*throw new Error\(`manifest\.json not found/,
      "readManifest 自身仍应硬失败 —— discoverServices 是唯一的调用方，且只对" +
        "『不存在』放行。",
    );
    assert.match(setupSrc, /is invalid JSON/, "manifest.json 内容非法时必须硬失败");
    assert.match(setupSrc, /missing required key/, "manifest.json 缺必填键时必须硬失败");
  });
});

describe("shippedInputRoots 排除构建期暂存目录", () => {
  const artifactsSrc = read(path.join("scripts", "lib", "release-artifacts.mjs"));

  it("显式排除 embedded/arch", () => {
    assert.match(
      artifactsSrc,
      /NON_SOURCE_EMBEDDED_DIRS[\s\S]{0,400}"arch"/,
      "shippedInputRoots 用的是『目录里有什么就列什么 src/』的通配写法，" +
        "必须显式排除构建期暂存目录，否则会列出一条根本不存在的根。",
    );
  });

  it("排除发生在 push 之前", () => {
    const fn = artifactsSrc.match(/export function shippedInputRoots\(\)[\s\S]*?\n\}/);
    assert.ok(fn, "找不到 shippedInputRoots()");
    const iGuard = fn[0].indexOf("NON_SOURCE_EMBEDDED_DIRS.has");
    const iPush = fn[0].indexOf("roots.push");
    assert.ok(iGuard >= 0, "缺少排除判断");
    assert.ok(iGuard < iPush, "排除必须在 push 之前 —— 排在后面等于没排除");
  });
});
