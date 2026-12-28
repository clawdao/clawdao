#!/usr/bin/env node
/**
 * Regression tests for the GH Pages mirror **concurrent push** path
 * (2026-11-30).
 *
 * ## What this pins
 *
 * CI 里 `build-mac` / `build-win` / `build-linux` 三个 job 的 `needs`
 * **互不包含 ⇒ 并行**。三者都跑
 * `yarn publish-clawdao-releases --platform <p>`，各自 clone 同一个
 * `clawdao/clawdao-releases`、各自 commit、再各自 push 到**同一个 main**。
 *
 * ⇒ 必然有一方拿到 `! [rejected] main -> main (fetch first)`。
 * 旧实现只做**原地重试** ⇒ 远端不会退回去 ⇒ 重试 3 次结果一样
 * ⇒ **永久失败** ⇒ 镜像仓里最多只剩先推成功的那一个平台的产物
 * （托底镜像静默残废，而 S3 主路径不受影响 —— 所以很难被发现）。
 *
 * 修法：识别出 non-fast-forward ⇒ `fetch + rebase` 把本地 commit 叠到
 * 远端最新之上 ⇒ 再推。
 *
 * ## 为什么用真 git 仓库而不是 mock
 *
 * 冲突、浅克隆、`git fetch` 在浅边界上的行为、`git rebase` 能不能找到
 * 共同祖先 —— 这些**只有真 git 才说得清**。2026-11-30 在真浅克隆
 * （`--depth 1`）上实测过：共同祖先就是浅克隆的根，rebase 直接可用。
 * mock 掉 git 就等于把「量具要证明的那件事」换成了另一件事。
 *
 * 全部用**本地** `file://` 裸仓 ⇒ 不碰网络、不碰真实镜像仓。
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/publish-clawdao-releases.concurrent-push.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import simpleGitFactory from "simple-git";

import { pushWithRetry, isWorldReadable } from "../publish-clawdao-releases.mjs";

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 跑一次会失败的 git，把 stderr 带出来（execFileSync 的 err.stderr 是 Buffer）。 */
function gitFails(cwd, args) {
  try {
    git(cwd, args);
  } catch (err) {
    return `${err.message}\n${String(err.stderr || "")}`;
  }
  return "";
}

describe("publish-clawdao-releases.mjs pushWithRetry() — 并发推同一分支的恢复", () => {
  let tmpRoot;
  let remoteDir;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "publish-concurrent-push-"));
    remoteDir = path.join(tmpRoot, "remote.git");
    fs.mkdirSync(remoteDir, { recursive: true });
    git(tmpRoot, ["init", "--bare", "-q", remoteDir]);

    // 种子提交（推到 main —— 注意 git 2.x 默认分支是 master，这里显式指定）
    const seed = path.join(tmpRoot, "seed");
    fs.mkdirSync(seed, { recursive: true });
    git(seed, ["init", "-q"]);
    git(seed, ["config", "user.email", "test@example.com"]);
    git(seed, ["config", "user.name", "test"]);
    fs.writeFileSync(path.join(seed, "base.txt"), "base");
    git(seed, ["add", "-A"]);
    git(seed, ["commit", "-qm", "seed"]);
    git(seed, ["remote", "add", "origin", `file://${remoteDir}`]);
    git(seed, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  /** 模拟一个 CI job：浅克隆镜像仓（与脚本的 `--depth 1` 一致）。 */
  function cloneJob(name) {
    const dir = path.join(tmpRoot, name);
    git(tmpRoot, [
      "clone",
      "-q",
      "--branch",
      "main",
      "--single-branch",
      "--depth",
      "1",
      `file://${remoteDir}`,
      name,
    ]);
    git(dir, ["config", "user.email", "test@example.com"]);
    git(dir, ["config", "user.name", "test"]);
    return dir;
  }

  function commitFile(dir, file) {
    fs.writeFileSync(path.join(dir, file), file);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", `add ${file}`]);
  }

  /** 远端 main 上现在有哪些文件。 */
  function remoteFiles() {
    return git(remoteDir, ["ls-tree", "--name-only", "main"]);
  }

  it("前提守卫：两个 job 先后推同一分支 ⇒ 后者**真的**会被拒（fetch first）", () => {
    const jobA = cloneJob("jobA");
    const jobB = cloneJob("jobB");

    commitFile(jobA, "mac.txt");
    git(jobA, ["push", "-q", "origin", "main"]);

    commitFile(jobB, "win.txt");
    const err = gitFails(jobB, ["push", "origin", "main"]);
    assert.match(
      err,
      /fetch first|non-fast-forward|rejected/i,
      `前提不成立：jobB 的 push 居然成功了 —— 这条测试就失去意义了。实际错误：${err}`
    );
  });

  it("pushWithRetry：被拒后 fetch + rebase ⇒ 推送成功，且**两个平台的产物并存**", async () => {
    const jobA = cloneJob("jobA");
    const jobB = cloneJob("jobB");

    commitFile(jobA, "mac.txt");
    await pushWithRetry(simpleGitFactory({ baseDir: jobA }), "origin", "main");

    commitFile(jobB, "win.txt");
    // 直接 push 必失败（证明恢复路径真的被触发过）
    const gitB = simpleGitFactory({ baseDir: jobB });
    await assert.rejects(() => gitB.push("origin", "main"));

    // 带恢复的 push 必须成功
    await pushWithRetry(gitB, "origin", "main");

    const files = remoteFiles();
    assert.ok(files.includes("mac.txt"), `mac 产物丢了，远端只有：${files}`);
    assert.ok(files.includes("win.txt"), `win 产物丢了，远端只有：${files}`);
  });

  it("⭐ 三个平台 job 并发（远端被推进 2 个 commit）⇒ 三个平台产物**全部**并存", async () => {
    // 真实 CI 形态：mac/win/linux 三个 job 同时 clone，各自 commit，各自推。
    const jobMac = cloneJob("jobMac");
    const jobWin = cloneJob("jobWin");
    const jobLinux = cloneJob("jobLinux");

    const gitMac = simpleGitFactory({ baseDir: jobMac });
    const gitWin = simpleGitFactory({ baseDir: jobWin });
    const gitLinux = simpleGitFactory({ baseDir: jobLinux });

    commitFile(jobMac, "mac.txt");
    commitFile(jobWin, "win.txt");
    commitFile(jobLinux, "linux.txt");

    // 谁先推谁成功，后推的被拒 —— 但 pushWithRetry 会把它们都救回来。
    await pushWithRetry(gitMac, "origin", "main");
    await pushWithRetry(gitWin, "origin", "main");
    await pushWithRetry(gitLinux, "origin", "main");

    const files = remoteFiles();
    for (const f of ["mac.txt", "win.txt", "linux.txt"]) {
      assert.ok(files.includes(f), `${f} 丢了 —— 远端只有：${files.replace(/\n/g, " ")}`);
    }
    // 历史必须是**线性**的（rebase 而非 merge），否则下次同样会撞
    const parents = git(remoteDir, ["log", "--format=%p", "main"]).trim().split("\n");
    assert.ok(
      parents.every((p) => p.trim().split(" ").length <= 1),
      `rebase 应产生线性历史，实际 parents：${JSON.stringify(parents)}`
    );
  });

  it("恢复后本地分支与远端一致（不留待推送的残留）", async () => {
    const jobA = cloneJob("jobA");
    const jobB = cloneJob("jobB");
    commitFile(jobA, "mac.txt");
    await pushWithRetry(simpleGitFactory({ baseDir: jobA }), "origin", "main");
    commitFile(jobB, "win.txt");
    await pushWithRetry(simpleGitFactory({ baseDir: jobB }), "origin", "main");

    const local = git(jobB, ["rev-parse", "HEAD"]).trim();
    const remote = git(remoteDir, ["rev-parse", "main"]).trim();
    assert.strictEqual(local, remote, "恢复后本地 HEAD 应与远端 main 一致");
  });
});

describe("publish-clawdao-releases.mjs isWorldReadable() — 权限检查的跨平台正确性", () => {
  it("POSIX：600 不算可读，644 / 666 算可读（值得警告）", () => {
    assert.strictEqual(isWorldReadable(0o100600, "linux"), false);
    assert.strictEqual(isWorldReadable(0o100644, "linux"), true);
    assert.strictEqual(isWorldReadable(0o100666, "linux"), true);
  });

  it("⭐ win32：一律**不算**可读（Windows 没有 POSIX 权限位）", () => {
    // win32 上 fs.statSync().mode 典型是 0o100666 —— 老实现在这里
    // `mode & 0o077` = 0o066 ≠ 0 ⇒ **恒为真** ⇒ 每个 win job 都会打一条
    // 「recommend chmod 600」，而 chmod 在 Windows 上根本不存在。
    assert.strictEqual(isWorldReadable(0o100666, "win32"), false);
    assert.strictEqual(isWorldReadable(0o100644, "win32"), false);
    assert.strictEqual(isWorldReadable(0o100600, "win32"), false);
  });
});
