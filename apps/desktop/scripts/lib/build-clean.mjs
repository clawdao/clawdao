#!/usr/bin/env node
/**
 * build-clean.mjs — 打包前的清理，三个平台的 wrapper 共用同一步。
 *
 * 以前只有 mac 有清理（build-mac.mjs 自己实现了一遍），`yarn build:win` /
 * `yarn build:linux` 完全没有：同一个仓库、同一套 consolidate 逻辑，mac 清、
 * win/linux 不清 —— 典型的各自为战。产物过期的问题（旧 .app / 改过名的旧安装包
 * 被当成这一轮的产物）在三个平台是同一类，清理也就不该分家。
 *
 * 顺序固定：
 *   1. prebuild-clean.mjs —— 前端 dist / vite 缓存 / sidecar bundle
 *      （脚本自带 TTL 幂等，一轮 build cycle 里多次调用只清一次）
 *   2. 本 triple 的 target/<triple>/release/bundle/
 *      （tauri 是往已有目录里合并，上一轮的 .app/.exe 会被原样重发）
 *   3. release/<version>/ 里**本 arch** 的旧安装包
 *      （consolidate 只覆盖同名文件，改过名的旧包会原地存活，看起来却是新的）
 *
 * 调用位置有讲究：mac 在 skip 判定**之后**调 —— 跳过就什么都不删；win/linux 没有
 * skip 判定（每次都是真编译），建前直接调。deps/ 一律保留：那是 Rust 依赖的编译
 * 产物，删了每个依赖都要重编。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { REPO_ROOT, TAURI_BUNDLE_DIR, TAURI_BUNDLE_DIR_TRIPLE } from "./tauri-paths.mjs";
import { rmRfSync } from "./rm-rf.mjs";
import {
  readConfigVersion,
  releaseVersionDir,
  wipeArchArtifacts,
} from "./release-artifacts.mjs";

/**
 * 前端 dist + vite 缓存 + sidecar bundle。失败只告警不中断——清理是尽力而为，
 * 真有脏东西，下面的编译器会报出来。
 */
export function runPrebuildClean(workspaceRoot, tag = "build") {
  const script = path.join(workspaceRoot, "scripts", "ci", "prebuild-clean.mjs");
  if (!fs.existsSync(script)) {
    console.warn(`[${tag}] clean: prebuild-clean.mjs missing at ${script} — skipped`);
    return;
  }
  console.log(`[${tag}] clean: prebuild-clean.mjs (dist + vite cache + sidecar bundle)`);
  const res = spawnSync(process.execPath, [script], {
    cwd: workspaceRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (res.error) {
    console.warn(`[${tag}] clean: could not run prebuild-clean — ${res.error.message}`);
  } else if (res.status !== 0) {
    console.warn(`[${tag}] clean: prebuild-clean exited ${res.status} — continuing`);
  }
}

/**
 * 本次构建的 tauri bundle 目录（旧 .app/.exe 会被 tauri 合并重发）。
 * @param {string|null} triple `tauri build --target <triple>` 传 triple；
 *   不带 --target 的（build-desktop 的 win/linux 分支）传 null → target/release/bundle
 */
export function wipeStaleBundle(triple, tag = "build") {
  const bundleDir = triple ? TAURI_BUNDLE_DIR_TRIPLE(triple) : TAURI_BUNDLE_DIR;
  const rel = path.relative(REPO_ROOT, bundleDir);
  if (!fs.existsSync(bundleDir)) {
    console.log(`[${tag}] clean: ${rel}/ absent — nothing to wipe`);
    return;
  }
  console.log(`[${tag}] clean: wiping ${rel}/`);
  rmRfSync(bundleDir);
}

/**
 * 三步一次跑完。
 *
 * @param {object} o
 * @param {string} o.workspaceRoot  apps/desktop（prebuild-clean.mjs 的 cwd）
 * @param {string|null} o.triple    e.g. "aarch64-apple-darwin"；裸 `tauri build`
 *                                   （无 --target）传 null
 * @param {string|string[]} o.labels release/<version>/ 文件名里本 arch 的 token
 *                                  （见 release-artifacts.mjs 的 archLabelsForTriple）
 * @param {string} [o.tag]          日志前缀，e.g. "build-mac"
 * @param {string|null} [o.subdir]  解包目录名（mac-<label>）；win/linux 没有，不传
 * @param {string|null} [o.version] 省略则读 tauri.conf.json
 * @param {boolean} [o.skipReleaseClean] true ⇒ **不动** `release/<version>/`
 *   （2026-10-22 实测：universal 的 arm64 段用 `--no-bundle` 只编 exe，
 *   **不产出安装包** ⇒ 它若照常清 release/<version>/，就把**真正的 arm64
 *   安装包**删了而自己什么也不产出 ⇒ 净损失。`--no-bundle` 阶段必须传 true。）
 */
export function cleanBeforeBuild({
  workspaceRoot,
  triple,
  labels,
  tag = "build",
  subdir = null,
  version = readConfigVersion(),
  skipReleaseClean = false,
}) {
  runPrebuildClean(workspaceRoot, tag);
  wipeStaleBundle(triple, tag);

  if (skipReleaseClean) {
    console.log(
      `[${tag}] clean: release/<version> — **skipped**（这一趟不产出安装包 ⇒ 不该删旧包）`,
    );
    return;
  }

  if (!version) {
    console.log(`[${tag}] clean: release/<version> — version unreadable, skipped`);
    return;
  }
  if (!fs.existsSync(releaseVersionDir(version))) {
    console.log(`[${tag}] clean: release/${version}/ absent — nothing to wipe`);
    return;
  }
  const removed = wipeArchArtifacts(version, labels, subdir);
  for (const name of removed) {
    console.log(`[${tag}] clean: removed release/${version}/${name}`);
  }
  console.log(
    `[${tag}] clean: ${removed.length} item(s) removed for ${Array.isArray(labels) ? labels.join("/") : labels} — other archs' artifacts kept`
  );
}
