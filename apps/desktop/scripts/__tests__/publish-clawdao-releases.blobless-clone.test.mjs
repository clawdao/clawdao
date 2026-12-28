#!/usr/bin/env node
/**
 * 回归测试：GH Pages 镜像发布的**部分克隆**路径（2026-11-30）。
 *
 * ## 事故背景
 *
 * 镜像仓 `clawdao/clawdao-releases` 把**发布产物当 git blob 存**
 * （GH Pages 直接从仓库里发文件）⇒ 远端 tip 上永远挂着几百 MB 二进制。
 *
 * `git clone --depth 1` **不解决**这件事 —— depth 只削**历史**，
 * tip 上的 blob 一个都不会少 ⇒ 每次发布都要把上一版产物**全量下载**。
 * 1.0.37 mac 发布实测两次全挂：
 *   · `spawnSync /bin/sh ETIMEDOUT`（外层 600 s 超时）
 *   · `curl 56 Recv failure: Connection reset by peer` → `early EOF`
 *     → `unpack-objects failed`
 *
 * ## 这组测试钉住什么
 *
 * 1. **不再下载旧产物**（核心不变量）
 *    部分克隆后，旧版本的 blob **不在本地对象库里** ⇒ 一个字节都没下。
 *    （守卫有牙齿：克隆若退化成全量克隆，这一条立刻转红。）
 *
 * 2. **版本列表读 tree，不读工作区**
 *    `--sparse` 的稀疏锥只含根级文件 ⇒ 工作区里**根本没有** `bundles/`
 *    ⇒ 旧实现（`fs.readdirSync(workTree/bundles)`）恒返回空
 *    ⇒ cleanup 永远不删旧版本 ⇒ 镜像仓无上限增长（GH Pages 5 GB 硬上限）。
 *
 * 3. **提交不会误删别人的东西**
 *    · 索引必须**从 HEAD 的 tree 起步**（`--sparse` 克隆出来的索引是空的
 *      ⇒ 直接提交会把仓库里除本次产物外的东西**全删掉**，静默）。
 *    · 别的平台 job 已经推上去的产物（同一 `bundles/<version>/` 下的
 *      `.msi` / `.deb`）必须**原样保留** ⇒ CI 三平台并行才成立。
 *
 * 4. **并发推送的恢复路径在部分克隆下仍然成立**
 *    （见 `publish-clawdao-releases.concurrent-push.test.mjs`；
 *      这里补一条「部分克隆 + 稀疏检出」下的同款断言。）
 *
 * ## 为什么用真 git
 *
 * 「稀疏锥」「skip-worktree」「空索引」「rebase 要不要 blob」这些
 * **只有真 git 才说得清** —— mock 掉 git 等于把「量具要证明的那件事」
 * 换成了另一件事。全部用**本地** `file://` 裸仓 ⇒ 不碰网络、不碰真实镜像仓。
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/publish-clawdao-releases.blobless-clone.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import simpleGitFactory from "simple-git";

import {
  parseGitVersion,
  supportsPartialClone,
  buildCloneArgs,
  resolveGit,
  listBundledVersions,
  seedIndexFromHead,
  stageFile,
  removePathsFromIndex,
  stagedPaths,
} from "../publish-clawdao-releases.mjs";

/** 随机字节 —— 用来当「产物」，保证 blob 不可压缩、体积可测。 */
function randomBytes(n) {
  return Buffer.from(
    Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256),
  );
}

describe("publish-clawdao-releases.mjs — git 能力判定（纯函数）", () => {
  it("parseGitVersion 认得各种 git --version 形态", () => {
    assert.deepStrictEqual(parseGitVersion("git version 2.15.0"), {
      major: 2,
      minor: 15,
      patch: 0,
    });
    assert.deepStrictEqual(parseGitVersion("git version 2.50.1 (Apple Git-155)"), {
      major: 2,
      minor: 50,
      patch: 1,
    });
    assert.deepStrictEqual(parseGitVersion("git version 2.19"), {
      major: 2,
      minor: 19,
      patch: 0,
    });
    assert.strictEqual(parseGitVersion("not a version"), null);
    assert.strictEqual(parseGitVersion(""), null);
  });

  it("supportsPartialClone 的门槛是 2.25（clone --filter 需要）", () => {
    assert.strictEqual(supportsPartialClone({ major: 2, minor: 15, patch: 0 }), false);
    assert.strictEqual(supportsPartialClone({ major: 2, minor: 19, patch: 0 }), false);
    assert.strictEqual(supportsPartialClone({ major: 2, minor: 24, patch: 9 }), false);
    assert.strictEqual(supportsPartialClone({ major: 2, minor: 25, patch: 0 }), true);
    assert.strictEqual(supportsPartialClone({ major: 2, minor: 50, patch: 1 }), true);
    assert.strictEqual(supportsPartialClone({ major: 3, minor: 0, patch: 0 }), true);
    assert.strictEqual(supportsPartialClone({ major: 1, minor: 9, patch: 0 }), false);
    assert.strictEqual(supportsPartialClone(null), false);
  });

  it("⭐ buildCloneArgs 在支持部分克隆时带上 --filter=blob:none + --no-checkout", () => {
    const args = buildCloneArgs({
      url: "https://x-access-token:tok@github.com/o/r.git",
      branch: "main",
      dir: "/tmp/x",
      partialClone: true,
    });
    assert.ok(args.includes("--filter=blob:none"), "必须带 --filter=blob:none");
    assert.ok(args.includes("--no-checkout"), "必须带 --no-checkout（--sparse 的懒加载会卡住）");
    assert.deepStrictEqual(args.slice(0, 5), [
      "clone",
      "--filter=blob:none",
      "--no-checkout",
      "--branch",
      "main",
    ]);
    assert.ok(args.includes("--single-branch"));
    // ⚠️ 部分克隆路径**不能**带 `--depth 1` ——
    //   浅克隆正是 maintenance 的 prefetch 任务的触发条件 ⇒ 它会���远端
    //   把旧产物 blob 全量拉回来（实测 .git 124 KB → 384 MB）。
    assert.ok(
      !args.includes("--depth"),
      "部分克隆路径不能是浅克隆（会触发 maintenance prefetch 把旧产物拉回来）",
    );
  });

  it("buildCloneArgs 在老 git 上退化为全量克隆（不报错，但也不假装）", () => {
    const args = buildCloneArgs({
      url: "u",
      branch: "main",
      dir: "/tmp/x",
      partialClone: false,
    });
    assert.ok(!args.includes("--filter=blob:none"));
    assert.ok(!args.includes("--no-checkout"));
    assert.ok(args.includes("--depth"));
    assert.ok(args.includes("1"));
  });
});

// ⚠️ 顶层 await：跳过条件必须在**注册用例时**就准确
//   （放在 before() 里 ⇒ 注册时 gitInfo 还是 undefined ⇒ 误判为「不支持」）。
const gitInfo = await resolveGit();
const gitBin = gitInfo.bin;
const NEEDS_PARTIAL_CLONE = gitInfo.supportsPartialClone
  ? false
  : `本机 git（${gitInfo.versionText}）不支持部分克隆，跳过`;

describe("publish-clawdao-releases.mjs — 部分克隆发布路径（真 git）", () => {
  let tmpRoot;
  let remoteDir;

  const git = (cwd, args) =>
    execFileSync(gitBin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  /** 跑一条**预期失败**的 git，返回 stderr（用来断言「blob 没被下载」）。 */
  const gitFails = (cwd, args) => {
    try {
      git(cwd, args);
      return "";
    } catch (err) {
      return `${err.message}\n${String(err.stderr || "")}`;
    }
  };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "publish-blobless-"));
    remoteDir = path.join(tmpRoot, "remote.git");
    fs.mkdirSync(remoteDir, { recursive: true });
    git(tmpRoot, ["init", "--bare", "-q", remoteDir]);
    // 本地裸仓要显式允许 filter，否则 file:// 传输不会协商部分克隆。
    git(remoteDir, ["config", "uploadpack.allowFilter", "true"]);

    // 种子：上一版本（1.0.36）的产物 + 别的平台（win）刚推上去的产物 +
    // 根级小文件（.nojekyll / README.md）。
    const seed = path.join(tmpRoot, "seed");
    fs.mkdirSync(seed, { recursive: true });
    git(seed, ["init", "-q"]);
    git(seed, ["config", "user.email", "test@example.com"]);
    git(seed, ["config", "user.name", "test"]);
    fs.mkdirSync(path.join(seed, "bundles", "1.0.36"), { recursive: true });
    fs.mkdirSync(path.join(seed, "bundles", "1.0.37"), { recursive: true });
    fs.writeFileSync(
      path.join(seed, "bundles", "1.0.36", "ClawDao_old.app.tar.gz"),
      randomBytes(512 * 1024),
    );
    fs.writeFileSync(
      path.join(seed, "bundles", "1.0.37", "ClawDao_win.exe"),
      randomBytes(256 * 1024),
    );
    fs.writeFileSync(path.join(seed, ".nojekyll"), "");
    fs.writeFileSync(path.join(seed, "README.md"), "clawdao releases\n");
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-qm", "seed"]);
    git(seed, ["remote", "add", "origin", `file://${remoteDir}`]);
    git(seed, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  /** 部分克隆 + 稀疏检出（与脚本 cloneMirrorRepo 走的是同一组 flag）。 */
  async function cloneBlobless(dest) {
    const args = buildCloneArgs({
      url: `file://${remoteDir}`,
      branch: "main",
      dir: dest,
      partialClone: true,
    });
    git(tmpRoot, args);
    const sg = simpleGitFactory({ baseDir: dest, binary: gitBin });
    // 与脚本 main() 同款：--no-checkout 出来的索引是空的 ⇒ 自己 seed。
    await seedIndexFromHead(sg);
    return sg;
  }

  it("⭐ 部分克隆**不下载**镜像仓里的旧产物（核心不变量）", { skip: NEEDS_PARTIAL_CLONE }, async () => {
    const work = path.join(tmpRoot, "work");
    await cloneBlobless(work);

    // 旧产物的 blob SHA —— 远端有、本地不该有。
    const oldSha = git(remoteDir, [
      "rev-parse",
      "main:bundles/1.0.36/ClawDao_old.app.tar.gz",
    ]).trim();
    assert.match(oldSha, /^[0-9a-f]{40}$/);

    // ⇒ 本地对象库里**没有**它 ⇒ 那 512 KB 一个字节都没下。
    //
    // ⚠️ 不能用 `git cat-file -e <sha>` 判：那是 promisor 对象，
    //   cat-file 会**顺手懒加载**它（于是断言恒真 —— 守卫反而成了摆设）。
    //   正确姿势是 `rev-list --missing=print`：缺失对象打 `?` 前缀，
    //   且**不触发**下载。
    const missing = git(work, ["rev-list", "--objects", "--missing=print", "HEAD"])
      .split("\n")
      .filter((line) => line.startsWith("?"))
      .map((line) => line.slice(1).trim().split(" ")[0]);
    assert.ok(
      missing.includes(oldSha),
      `旧产物 blob ${oldSha} 应该在本地**缺失**（= 没下载），实际缺失列表：${JSON.stringify(missing)}`,
    );

    // 再加一道量：本地对象库必须远小于种子里的产物字节数（≈768 KB）。
    const objectsDir = path.join(work, ".git", "objects");
    const storeBytes = fs
      .readdirSync(objectsDir)
      .filter((d) => d !== "info" && d !== "pack")
      .reduce((sum, d) => {
        const p = path.join(objectsDir, d);
        if (!fs.statSync(p).isDirectory()) return sum;
        return (
          sum +
          fs
            .readdirSync(p)
            .reduce((s2, f) => s2 + fs.statSync(path.join(p, f)).size, 0)
        );
      }, 0);
    assert.ok(
      storeBytes < 64 * 1024,
      `本地对象库 ${storeBytes} B 偏大 ⇒ 克隆可能退化成全量克隆（种子产物共 ≈768 KB）`,
    );
  });

  it("⭐ 不检出 ⇒ 工作区全空 ⇒ 版本列表必须读 tree", { skip: NEEDS_PARTIAL_CLONE }, async () => {
    const work = path.join(tmpRoot, "work");
    const sg = await cloneBlobless(work);

    // `--no-checkout` ⇒ 工作区**完全空**：连根级小文件都没落地。
    // ⇒ fs 版列表（`readdirSync(workTree/bundles)`）恒返回空。
    assert.ok(
      !fs.existsSync(path.join(work, "bundles")),
      "工作区不该有 bundles/ 目录（fs 版列表会恒返回空）",
    );
    assert.ok(
      !fs.existsSync(path.join(work, ".nojekyll")),
      "工作区不该有根级文件（--no-checkout 不检出任何东西）",
    );
    // 但索引里**有**它们（read-tree 从 HEAD 的 tree 起步）。
    assert.ok(
      (await sg.raw(["ls-files"])).includes(".nojekyll"),
      "索引里应有 .nojekyll（read-tree HEAD 的结果）",
    );

    // ⇒ 但 tree 里有版本列表。
    const versions = await listBundledVersions(sg);
    assert.deepStrictEqual(versions, ["1.0.37", "1.0.36"]);
  });

  it("⭐ 发布一个版本后：别的平台的产物**原样保留**，旧的超期版本被清掉", { skip: NEEDS_PARTIAL_CLONE }, async () => {
    const work = path.join(tmpRoot, "work");
    const sg = await cloneBlobless(work);

    // ── 我们（mac）这次要发的东西 ──
    const bundlesDir = path.join(work, "bundles", "1.0.37");
    fs.mkdirSync(bundlesDir, { recursive: true });
    fs.writeFileSync(
      path.join(bundlesDir, "ClawDao_mac.app.tar.gz"),
      randomBytes(300 * 1024),
    );
    fs.writeFileSync(path.join(bundlesDir, "latest-darwin.json"), '{"v":"1.0.37"}');

    // 登记进索引（脚本 publishMode 走的同一条路）。
    await stageFile(sg, "bundles/1.0.37/ClawDao_mac.app.tar.gz");
    await stageFile(sg, "bundles/1.0.37/latest-darwin.json");

    const staged = await stagedPaths(sg);
    assert.ok(
      staged.includes("bundles/1.0.37/ClawDao_mac.app.tar.gz"),
      `暂存区里应有 mac 产物，实际：${JSON.stringify(staged)}`,
    );
    assert.ok(
      !staged.includes("bundles/1.0.37/ClawDao_win.exe"),
      "win 产物**不是**我们这次发布的内容，不该出现在暂存区",
    );

    // ── cleanup：删掉超出保留数的旧版本（keep 1 ⇒ 删 1.0.36）──
    const removed = await removePathsFromIndex(sg, "bundles/1.0.36");
    assert.strictEqual(removed.length, 1, "1.0.36 下的产物文件应被摘出索引");

    await sg.commit("publish v1.0.37 (mac)");
    await sg.push("origin", "main", ["--set-upstream"]);

    // ── 远端最终长什么样 ──
    const remoteTree = git(remoteDir, ["ls-tree", "-r", "--name-only", "main"])
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    assert.ok(
      remoteTree.includes("bundles/1.0.37/ClawDao_mac.app.tar.gz"),
      `远端应含 mac 产物，实际：${JSON.stringify(remoteTree)}`,
    );
    assert.ok(
      remoteTree.includes("bundles/1.0.37/latest-darwin.json"),
      "远端应含每版本清单",
    );
    assert.ok(
      remoteTree.includes("bundles/1.0.37/ClawDao_win.exe"),
      "⭐ 别的平台的产物必须**保留**（CI 三平台并行 ⇒ 产物并存）",
    );
    assert.ok(remoteTree.includes(".nojekyll"), "⭐ .nojekyll 必须保留");
    assert.ok(remoteTree.includes("README.md"), "⭐ README.md 必须保留");
    assert.ok(
      !remoteTree.some((p) => p.startsWith("bundles/1.0.36/")),
      "超出保留数的旧版本应被清掉",
    );
  });

  it("⭐ 并发推送：部分克隆下也能 fetch + rebase 恢复，两个平台的产物并存", { skip: NEEDS_PARTIAL_CLONE }, async () => {
    const workA = path.join(tmpRoot, "jobA");
    const workB = path.join(tmpRoot, "jobB");
    const sgA = await cloneBlobless(workA);
    const sgB = await cloneBlobless(workB);

    // 两个 job 各自写自己的平台产物（**都在同一个版本目录**下）。
    for (const [work, sg, name] of [
      [workA, sgA, "ClawDao_mac.app.tar.gz"],
      [workB, sgB, "ClawDao_win.exe"],
    ]) {
      const dir = path.join(work, "bundles", "1.0.37");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), randomBytes(128 * 1024));
      await stageFile(sg, `bundles/1.0.37/${name}`);
      await sg.commit(`publish v1.0.37 (${name})`);
    }

    // A 先推成功。
    await sgA.push("origin", "main", ["--set-upstream"]);

    // B 后推 ⇒ 被拒（远端已前进）⇒ 恢复路径必须把它救回来。
    let rejected = false;
    try {
      await sgB.push("origin", "main", ["--set-upstream"]);
    } catch (err) {
      rejected = /non-fast-forward|fetch first|rejected/i.test(err.message);
      assert.ok(rejected, `B 的 push 应当被非快进拒绝，实际错误：${err.message}`);
    }
    assert.ok(rejected, "前提守卫：后推的那个**真的**会被拒（否则本用例恒绿）");

    // 恢复：fetch + rebase（脚本 pushWithRetry 走的同一条路）。
    await sgB.raw(["fetch", "origin", "main"]);
    await sgB.raw(["rebase", "origin/main"]);
    await sgB.push("origin", "main", ["--set-upstream"]);

    const remoteTree = git(remoteDir, ["ls-tree", "-r", "--name-only", "main"])
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    assert.ok(
      remoteTree.includes("bundles/1.0.37/ClawDao_mac.app.tar.gz"),
      "A 的产物应保留",
    );
    assert.ok(
      remoteTree.includes("bundles/1.0.37/ClawDao_win.exe"),
      "⭐ B 的产物应与 A 并存（并发发布不互相覆盖）",
    );
  });
});
