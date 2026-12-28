#!/usr/bin/env node
/**
 * 「构建输出被占用」的预检守卫。
 *
 * 2026-10-15 实测的失败：Windows 上跑 `yarn build`，cargo 报
 *
 *     另一个程序正在使用此文件，进程无法访问。 (os error 32)
 *     warning: build failed, waiting for other jobs to finish...
 *
 * `os error 32` = ERROR_SHARING_VIOLATION。真实原因与 cargo 无关：
 * 一个**孤儿 bun.exe**（上一次跑过的 ClawDao 实例留下的，父进程已退出）
 * 正在执行
 *
 *     target/x86_64-pc-windows-msvc/release/embedded/agent-server/bin/bun.exe
 *
 * 而 **Windows 上正在执行的 exe 是锁死的**，`tauri build` 往同一位置复制
 * 资源时就撞上了。
 *
 * 这类报错最难查的地方在于：**报错的位置不是出问题的地方** ——
 * 它出现在几十分钟之后、看起来像编译失败、且不指名是谁占着。
 * 所以必须在开头拦，并指名 PID + 路径 + 做法。
 *
 * 另一个容易做错的地方是**判据太宽**：「有进程用了我们的 target/」
 * 本身不一定是问题 —— 只编 arm64 时，一个占着 x64 目录的进程完全无害。
 * 所以只检查**本次确实要重写**的 triple。这一点用行为测试钉死，
 * 不靠源码 grep。
 *
 *   node --test apps/desktop/scripts/__tests__/build-lock-check.test.mjs
 */
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  findBuildOutputLocks,
  formatBuildLockWarning,
  triplesOf,
} from "../lib/build-lock-check.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");

const X64 = "x86_64-pc-windows-msvc";
const ARM64 = "aarch64-pc-windows-msvc";

/**
 * 找一个「当前确实正在运行、且路径落在某个 release 目录里」的真实进程。
 *
 * 为什么用真的：本仓库的构建宿主上真的会有这种孤儿进程（它就是那次实测的
 * 主角），而且只有真进程才能证明 `Get-CimInstance` 那条探测命令在当前
 * Windows 上确实可用 —— mock 掉它就等于"全绿而量的是替身"。
 *
 * 找不到就返回 null，调用方跳过（不因环境而失败）。
 */
function findRealProcessUnderReleaseDir() {
  const { spawnSync } = require("node:child_process");
  const ps =
    "Get-CimInstance Win32_Process | " +
    "Select-Object ProcessId,Name,ExecutablePath | ConvertTo-Json -Compress";
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", ps],
    { encoding: "utf8", timeout: 30_000, windowsHide: true },
  );
  if (r.status !== 0 || !r.stdout) return null;
  let parsed;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return null;
  }
  const procs = Array.isArray(parsed) ? parsed : [parsed];
  const releaseRoot = path.join(repoRoot, "target").toLowerCase() + path.sep;
  for (const p of procs) {
    const exe = p?.ExecutablePath;
    if (!exe || !p?.ProcessId) continue;
    const rel = path.join("target", "release").toLowerCase();
    if (
      path.resolve(exe).toLowerCase().includes(rel) ||
      path.resolve(exe).toLowerCase().startsWith(releaseRoot)
    ) {
      return { pid: p.ProcessId, name: p.Name ?? "?", exePath: path.resolve(exe) };
    }
  }
  return null;
}

// ESM 里没有 require，用 createRequire 取 node:child_process。
const { createRequire } = await import("node:module");
const require = createRequire(import.meta.url);

describe("findBuildOutputLocks 的判据（误报比漏报更糟）", () => {
  it("只编 arm64 时，不报占着 x64 目录的进程（写入路径不重叠）", () => {
    const locks = findBuildOutputLocks({ repoRoot, triples: [ARM64] });
    for (const l of locks) {
      assert.notEqual(
        l.triple,
        X64,
        `只编 ${ARM64} 时不应报 ${X64} 的锁：那个目录本趟不会被重写`,
      );
    }
  });

  it("空 triples / 不存在的 repoRoot 都返回空，不抛", () => {
    assert.deepEqual(findBuildOutputLocks({ repoRoot, triples: [] }), []);
    assert.deepEqual(findBuildOutputLocks({ repoRoot: "C:/nonexistent-xyz", triples: [X64] }), []);
  });

  it("只报本趟要编的 triple，并且带得上 PID / 进程名 / 路径", () => {
    const locks = findBuildOutputLocks({ repoRoot, triples: [X64, ARM64] });
    for (const l of locks) {
      assert.ok([X64, ARM64].includes(l.triple), `不该报别的 triple: ${l.triple}`);
      assert.ok(Number.isInteger(l.pid) && l.pid > 0, "必须有 PID —— 不指名 PID 的报错没有可操作性");
      assert.ok(l.name, "必须有进程名");
      assert.ok(
        path.isAbsolute(l.exePath),
        `路径必须是绝对的：${l.exePath} —— 用户要拿它去 taskkill`,
      );
      assert.ok(
        l.exePath.toLowerCase().startsWith(
          path.join(repoRoot, "target", l.triple, "release").toLowerCase(),
        ),
        `路径必须落在它声称的那个 triple 目录里：${l.exePath}`,
      );
    }
  });
});

describe("真实场景：认得出正在占用构建输出的进程", () => {
  const real = process.platform === "win32" ? findRealProcessUnderReleaseDir() : null;

  it("本机存在占用 target/*/release 的进程时，检查必须认出它", (t) => {
    if (!real) {
      return t.skip("本机没有正在占用 target/*/release 的进程（无法自证）");
    }
    // 从 exePath 反推它属于哪个 triple —— 这是本测试自带的期望值，
    // 不是被测代码算出来的。
    const relative = path.relative(path.join(repoRoot, "target"), real.exePath);
    const triple = relative.split(path.sep)[0];
    const locks = findBuildOutputLocks({ repoRoot, triples: [triple] });
    assert.ok(
      locks.some((l) => l.pid === real.pid),
      `检查没认出 PID ${real.pid}（${real.exePath}，triple=${triple}）`,
    );
  });

  it("进程名是 bun.exe 时，文案要点名它是最常见的元凶（孤儿 agent-server）", (t) => {
    if (!real || !/^bun/i.test(real.name)) {
      return t.skip("本机占用的进程不是 bun");
    }
    const msg = formatBuildLockWarning(
      [{ pid: real.pid, name: real.name, exePath: real.exePath, triple: X64 }],
      [X64],
    );
    assert.match(msg, /bun\.exe/);
    assert.match(msg, /孤儿/, "文案要提到孤儿进程 —— 它们不会被自动回收，只能手动结束");
  });
});

describe("formatBuildLockWarning 必须可操作", () => {
  const locks = [
    { pid: 260, name: "bun.exe", exePath: "C:\\x\\target\\x86_64-pc-windows-msvc\\release\\embedded\\a\\bun.exe", triple: X64 },
  ];

  it("指名 PID、路径、所属 triple", () => {
    const msg = formatBuildLockWarning(locks, [X64, ARM64]);
    assert.match(msg, /PID 260/);
    assert.match(msg, /bun\.exe/);
    assert.match(msg, new RegExp(X64.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  it("解释为什么（Windows 上运行中的 exe 是锁死的），不只说『被占用』", () => {
    const msg = formatBuildLockWarning(locks, [X64]);
    assert.match(msg, /正在运行的 exe 是锁死/);
    assert.match(msg, /ERROR_SHARING_VIOLATION/);
  });

  it("给出可照着做的下一步 —— 命令里带真实 PID，不是占位符", () => {
    const msg = formatBuildLockWarning(locks, [X64]);
    // 占位符版（taskkill /PID <pid> /F）要求用户自己把 PID 填进去 ——
    // 这在赶时间排障时正是最容易出错的一步，直接打印真实命令。
    assert.match(msg, new RegExp(`taskkill /PID ${locks[0].pid} /F`), "必须打印可直接复制的真实命令");
    assert.doesNotMatch(msg, /<pid>/, "不要留占位符");
    assert.match(msg, /yarn build/);
  });

  it("多个占用进程就打印多条命令（不合并成一条会漏杀）", () => {
    const two = [
      locks[0],
      { pid: 999, name: "clawdao.exe", exePath: "C:\\x\\target\\aarch64-pc-windows-msvc\\release\\clawdao.exe", triple: ARM64 },
    ];
    const msg = formatBuildLockWarning(two, [X64, ARM64]);
    assert.match(msg, /taskkill \/PID 260 \/F/);
    assert.match(msg, /taskkill \/PID 999 \/F/);
  });

  it("列出本次要写的 triple，让用户知道为什么现在会失败", () => {
    const msg = formatBuildLockWarning(locks, [X64, ARM64]);
    assert.match(msg, /本次要写这些 triple/);
  });
});

describe("triplesOf：从包集合推出要写的 triple", () => {
  it("universal 用外层 triple（x64），单架构用自己的", () => {
    assert.deepEqual(
      triplesOf([
        { kind: "universal", outerTriple: X64 },
        { kind: "arm64", triple: ARM64 },
        { kind: "x64", outerTriple: X64 },
      ]),
      [X64, ARM64, X64],
    );
  });

  it("容忍缺字段的条目，不产生 undefined 进去", () => {
    assert.deepEqual(triplesOf([{ kind: "bogus" }, null, undefined]), []);
  });
});

describe("只在 Windows 上启用", () => {
  it("非 Windows 直接返回空（POSIX 可以 unlink 运行中的 exe）", (t) => {
    if (process.platform === "win32") return t.skip("本测试只对非 Windows 成立");
    assert.deepEqual(findBuildOutputLocks({ repoRoot, triples: [X64] }), []);
  });
});

// 若本机确实存在占用进程，测试结束后**不要**替用户结束它 —— 那是用户的
// 运行中会话，只能由用户自己关。after 里只做一件事：把发现记录下来，
// 免得下一条测试误以为"没人占用"是因为我们清了场。
after(() => {
  const locks = findBuildOutputLocks({ repoRoot, triples: [X64, ARM64] });
  if (locks.length > 0) {
    console.log(
      `\n[info] 本机仍有 ${locks.length} 个进程占用构建输出 ` +
        `（PID ${locks.map((l) => l.pid).join(", ")}）。` +
        `这正是本次实测的主角，测试不会替用户结束它。`,
    );
  }
});
