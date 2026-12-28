#!/usr/bin/env node
/**
 * host-arch / win-target —— 宿主架构判定 + Windows 目标解析。
 *
 * 这个模块存在的理由是一次 2026-10-12 的真实事故：用户跑 `yarn build`，
 * 预检挂在 `rustup target add x86_64-pc-windows-msvc` 上（装完也编不出来），
 * 因为那台机器是 **ARM64 Windows + x64 Node**：
 *
 *   node -p process.arch            → "x64"    ← 骗人的是这一行
 *   rustc -vV | findstr host        → aarch64-pc-windows-msvc
 *
 * 于是三处 `process.arch === "arm64"` 判定同时失效，包括 build-desktop.mjs
 * 那条"ARM64 宿主必须硬失败、不可静默出错架构包"的守卫（AGENTS.md 硬约束）。
 *
 *   node --test apps/desktop/scripts/__tests__/host-arch.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ARCH_ARM64,
  ARCH_X64,
  archFromTriple,
  describeHostArch,
  detectHostArch,
  hostTripleForArch,
  parseRustcHostTriple,
} from "../lib/host-arch.mjs";
import {
  WIN_TRIPLES,
  formatWindowsTargetUniversalChoice,
  formatWindowsTargetRefusal,
  resolveWindowsTargetPlan,
} from "../lib/win-target.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/__tests__ → repo 根要上溯四级
const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");

/** 假的 `rustc -vV` 输出。真实输出里 release/binary 那些行都不影响解析。 */
function rustcV(host) {
  return [
    "rustc 1.98.1 (48a229cea 2026-09-01)",
    "binary: rustc",
    `host: ${host}`,
    "release: 1.98.1",
    "LLVM version: 22.1.8",
  ].join("\n");
}

describe("parseRustcHostTriple", () => {
  it("取出 host 字段", () => {
    assert.equal(parseRustcHostTriple(rustcV("aarch64-pc-windows-msvc")), "aarch64-pc-windows-msvc");
    assert.equal(parseRustcHostTriple(rustcV("x86_64-apple-darwin")), "x86_64-apple-darwin");
  });

  it("空/异常输出返回 null 而不是瞎猜", () => {
    assert.equal(parseRustcHostTriple(""), null);
    assert.equal(parseRustcHostTriple(undefined), null);
    assert.equal(parseRustcHostTriple("error: linker `link.exe` not found"), null);
  });
});

describe("archFromTriple", () => {
  it("认得两套拼法：aarch64-* 与 Apple 的 arm64-*", () => {
    assert.equal(archFromTriple("aarch64-pc-windows-msvc"), ARCH_ARM64);
    assert.equal(archFromTriple("aarch64-unknown-linux-gnu"), ARCH_ARM64);
    assert.equal(archFromTriple("arm64-apple-darwin"), ARCH_ARM64);
    assert.equal(archFromTriple("x86_64-pc-windows-msvc"), ARCH_X64);
    assert.equal(archFromTriple("x86_64-unknown-linux-gnu"), ARCH_X64);
  });

  it("未知 triple 返回 null（不默认成 x64 —— 那正是这次的事故形态）", () => {
    assert.equal(archFromTriple("wasm32-unknown-unknown"), null);
    assert.equal(archFromTriple(null), null);
  });
});

describe("hostTripleForArch", () => {
  it("按平台取默认 ABI", () => {
    assert.equal(hostTripleForArch("win32", ARCH_ARM64), "aarch64-pc-windows-msvc");
    assert.equal(hostTripleForArch("win32", ARCH_X64), "x86_64-pc-windows-msvc");
    assert.equal(hostTripleForArch("darwin", ARCH_ARM64), "aarch64-apple-darwin");
    assert.equal(hostTripleForArch("linux", ARCH_X64), "x86_64-unknown-linux-gnu");
  });

  it("架构未知时返回 null", () => {
    assert.equal(hostTripleForArch("win32", null), null);
    assert.equal(hostTripleForArch("win32", "riscv"), null);
  });
});

describe("detectHostArch —— 核心：x64 Node + ARM64 Windows", () => {
  it("rustc 说 ARM64 就信 rustc，不管 Node 说什么", () => {
    const host = detectHostArch({
      triple: "aarch64-pc-windows-msvc",
      nodeArch: "x64", // ← 本机 Node 的真实自述
      env: {},
    });
    assert.equal(host.arch, ARCH_ARM64);
    assert.equal(host.source, "rustc");
    assert.equal(host.triple, "aarch64-pc-windows-msvc");
  });

  it("rustc 不可用才退回 Node，且必须标注来源是 node", () => {
    const host = detectHostArch({
      run: () => null,
      nodeArch: "x64",
      env: {},
    });
    assert.equal(host.arch, ARCH_X64);
    assert.equal(host.source, "node");
    assert.equal(host.triple, null);
  });

  it("CLAWDAO_HOST_ARCH 逃生阀优先级最高", () => {
    const host = detectHostArch({
      triple: "x86_64-pc-windows-msvc",
      env: { CLAWDAO_HOST_ARCH: "arm64" },
    });
    assert.equal(host.arch, ARCH_ARM64);
    assert.equal(host.source, "env");
  });

  it("无效的 CLAWDAO_HOST_ARCH 被忽略而不是当架构用", () => {
    const host = detectHostArch({
      triple: "aarch64-pc-windows-msvc",
      env: { CLAWDAO_HOST_ARCH: "arm" },
    });
    assert.equal(host.arch, ARCH_ARM64);
    assert.equal(host.source, "rustc");
  });

  it("run 注入点：解析真实 rustc 输出", () => {
    const host = detectHostArch({
      run: (cmd, args) => (cmd === "rustc" && args[0] === "-vV" ? rustcV("aarch64-pc-windows-msvc") : null),
      nodeArch: "x64",
      env: {},
    });
    assert.equal(host.arch, ARCH_ARM64);
  });
});

describe("describeHostArch", () => {
  it("带上来源，便于一眼看出这是不是 Node 在自述", () => {
    assert.equal(
      describeHostArch({ arch: ARCH_ARM64, triple: "aarch64-pc-windows-msvc", source: "rustc" }),
      "aarch64-pc-windows-msvc (rustc)",
    );
    assert.equal(describeHostArch({ arch: ARCH_X64, triple: null, source: "node" }), "x64 (node(兜底))");
  });
});

describe("resolveWindowsTargetPlan", () => {
  const armHost = { arch: ARCH_ARM64, triple: "aarch64-pc-windows-msvc", source: "rustc" };
  const x64Host = { arch: ARCH_X64, triple: "x86_64-pc-windows-msvc", source: "rustc" };

  it("x64 宿主默认打 x64 包（一个包覆盖全部 Windows）", () => {
    const plan = resolveWindowsTargetPlan({ host: x64Host, env: {} });
    assert.equal(plan.kind, "default");
    assert.equal(plan.triple, WIN_TRIPLES.x64);
  });

  // 2026-10-14 用户实测踩到的坑：ARM64 宿主上 `yarn build` 产出的是
  // ARM64 专用包，拷到 Intel 机器直接装不上（NSIS setup.exe 是 32 位
  // x86 stub，所以本机装得毫无异常，问题要到别人机器上才炸）。
  // 默认改成"通用 x86_64 包"：Intel 原生跑，ARM64 走系统 x64 模拟层。
  it("ARM64 宿主 + 未指定 = 通用 x86_64 包（不是宿主原生 aarch64）", () => {
    const plan = resolveWindowsTargetPlan({ host: armHost, env: {} });
    assert.equal(plan.kind, "universal");
    assert.equal(plan.triple, WIN_TRIPLES.x64);
    assert.equal(plan.arch, "x64");
  });

  it("ARM64 宿主的默认产物必须是 Intel 装得上的那个", () => {
    // 这条是防回归的正面断言：如果有人把默认改回 aarch64，
    // 上面的 triple 断言会先红，这条会再补一刀说明后果。
    const plan = resolveWindowsTargetPlan({ host: armHost, env: {} });
    assert.notEqual(
      plan.triple,
      WIN_TRIPLES.arm64,
      "ARM64 宿主默认产出 ARM64 包 → 用户实测：Intel 机器装不上",
    );
  });

  it("两种宿主在未指定时产出同一个 triple（一个包覆盖全部 Windows）", () => {
    assert.equal(
      resolveWindowsTargetPlan({ host: armHost, env: {} }).triple,
      resolveWindowsTargetPlan({ host: x64Host, env: {} }).triple,
      "宿主架构不应影响默认发包架构 —— 否则 ARM64 上构建出的包发不出去",
    );
  });

  it("STRICT 模式下 ARM64 宿主退回'必须显式说'（发版纪律）", () => {
    const plan = resolveWindowsTargetPlan({
      host: armHost,
      env: { CLAWDAO_BUILD_WIN_STRICT: "1" },
    });
    assert.equal(plan.kind, "ambiguous-arm64");
    assert.equal(plan.triple, null);
  });

  it("STRICT 只影响 ARM64 宿主：x64 宿主默认仍是 x64 包", () => {
    const plan = resolveWindowsTargetPlan({
      host: x64Host,
      env: { CLAWDAO_BUILD_WIN_STRICT: "1" },
    });
    assert.equal(plan.kind, "default");
    assert.equal(plan.triple, WIN_TRIPLES.x64);
  });

  it("显式 TARGET 压过 STRICT（用户已经说清楚了就不该再拦）", () => {
    const plan = resolveWindowsTargetPlan({
      host: armHost,
      env: { CLAWDAO_BUILD_WIN_TARGET: "arm64", CLAWDAO_BUILD_WIN_STRICT: "1" },
    });
    assert.equal(plan.kind, "explicit");
    assert.equal(plan.triple, WIN_TRIPLES.arm64);
  });

  it("ARM64 宿主显式选 arm64 → 走宿主原生 triple", () => {
    const plan = resolveWindowsTargetPlan({ host: armHost, env: { CLAWDAO_BUILD_WIN_TARGET: "arm64" } });
    assert.equal(plan.kind, "explicit");
    assert.equal(plan.triple, WIN_TRIPLES.arm64);
  });

  it("ARM64 宿主显式选 x64 → 允许（用户自己的判断，不拦）", () => {
    const plan = resolveWindowsTargetPlan({ host: armHost, env: { CLAWDAO_BUILD_WIN_TARGET: "x64" } });
    assert.equal(plan.triple, WIN_TRIPLES.x64);
  });

  it("CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1 时按宿主走", () => {
    assert.equal(
      resolveWindowsTargetPlan({ host: armHost, env: { CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH: "1" } }).triple,
      WIN_TRIPLES.arm64,
    );
    assert.equal(
      resolveWindowsTargetPlan({ host: x64Host, env: { CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH: "1" } }).triple,
      WIN_TRIPLES.x64,
    );
  });

  it("写错的 CLAWDAO_BUILD_WIN_TARGET 如实报回，不静默吞掉", () => {
    const plan = resolveWindowsTargetPlan({ host: x64Host, env: { CLAWDAO_BUILD_WIN_TARGET: "x86" } });
    assert.equal(plan.badArch, "x86");
    assert.equal(plan.triple, null);
  });

  it("大小写不敏感", () => {
    assert.equal(resolveWindowsTargetPlan({ host: armHost, env: { CLAWDAO_BUILD_WIN_TARGET: "ARM64" } }).triple, WIN_TRIPLES.arm64);
  });
});

describe("formatWindowsTargetUniversalChoice —— 自动选择的代价必须写在脸上", () => {
  const armHostDesc = { arch: ARCH_ARM64, triple: "aarch64-pc-windows-msvc", source: "rustc" };

  it("说清打了哪些包、为什么、以及 ARM64 包为什么不能当唯一产物", () => {
    const msg = formatWindowsTargetUniversalChoice({
      host: armHostDesc,
      describeHost: describeHostArch,
    });
    // 2026-10-15：默认从"只打一个 x86_64 通用包"改为"三个包全打"。
    // 契约没变 —— 必须说清**打了什么**、**为什么这么打**。
    assert.match(msg, /universal \+ arm64 \+ x64/);
    assert.match(msg, /aarch64-pc-windows-msvc \(rustc\)/);
    // 关键：必须解释 ARM64 包"在本机装得好好的、到别人机器才炸"这个陷阱，
    // 否则下一个人会以为"本机能装 = 没问题"。x64 包永远在场正是为此。
    assert.match(msg, /32-bit x86 stub/);
    assert.match(msg, /Intel/);
  });

  it("也承认这个默认是有代价的（交叉编译慢），不能装作没有", () => {
    const msg = formatWindowsTargetUniversalChoice({
      host: armHostDesc,
      describeHost: describeHostArch,
    });
    assert.match(msg, /rustup target add x86_64-pc-windows-msvc/);
    assert.match(msg, /slow/i);
  });

  it("覆盖路径一条都不能少 —— 这是用户唯一能改变结果的机会", () => {
    const msg = formatWindowsTargetUniversalChoice({
      host: armHostDesc,
      describeHost: describeHostArch,
    });
    assert.match(msg, /CLAWDAO_BUILD_WIN_TARGET=arm64 yarn build/);
    assert.match(msg, /CLAWDAO_BUILD_WIN_STRICT=1 yarn build/);
    assert.match(msg, /CLAWDAO_BUILD_WIN_HOST_ONLY=1 yarn build/);
    assert.match(msg, /CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1 yarn build/);
    assert.match(msg, /yarn build:win:universal/);
  });
});

describe("formatWindowsTargetRefusal", () => {
  it("四个选项一个不少，且带上真实 host 来源", () => {
    const msg = formatWindowsTargetRefusal({
      host: { arch: ARCH_ARM64, triple: "aarch64-pc-windows-msvc", source: "rustc" },
      describeHost: describeHostArch,
    });
    assert.match(msg, /REFUSING to pick a Windows target/);
    assert.match(msg, /aarch64-pc-windows-msvc \(rustc\)/);
    assert.match(msg, /yarn build:win:x64/);
    assert.match(msg, /CLAWDAO_BUILD_WIN_TARGET=arm64 yarn build/);
    assert.match(msg, /yarn build:win:universal/);
    assert.match(msg, /CLAWDAO_BUILD_WIN_FOLLOW_HOST_ARCH=1 yarn build/);
  });

  it("选 arm64 那条必须标注它装不上 Intel（否则就是在害人）", () => {
    const msg = formatWindowsTargetRefusal({
      host: { arch: ARCH_ARM64, triple: "aarch64-pc-windows-msvc", source: "rustc" },
      describeHost: describeHostArch,
    });
    assert.match(msg, /will NOT run on Intel\/x64 Windows/);
  });
});

/**
 * 去掉注释与字符串字面量再扫：文档/提示文案里提到 `os.arch()` 是在**解释**
 * 为什么不能信它（那不是判定），真判定一定出现在代码里。
 */
function codeLines(src) {
  const out = [];
  let inBlock = false;
  for (const line of src.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes("*/")) inBlock = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlock = true;
      continue;
    }
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    const code = trimmed
      .replace(/"(?:[^"\\]|\\.)*"/g, '""')
      .replace(/'(?:[^'\\]|\\.)*'/g, "''")
      .replace(/`(?:[^`\\]|\\.)*`/g, "``");
    out.push(code);
  }
  return out;
}

/**
 * 回归守卫：这个 bug 的本质是"同一件事在多处各判一次，且判错了"。
 * 纯函数测试拦不住第三个调用点重新长出来 —— 那是下面这条 grep 的活。
 */
describe("守卫：判定宿主架构不许再出现 process.arch / os.arch", () => {
  // 2026-10-13 扩到 7 个站点：初版只守了 4 个，于是同一处 bug 在
  // build-mac.mjs / build-linux.mjs / consolidate-bundles.mjs 里各活了一份
  // —— 正是"改了一处、别处照旧坏"的形态。列进来才算真的守住。
  const SITES = [
    "scripts/check-toolchain.mjs",
    "apps/desktop/scripts/ci/build-desktop.mjs",
    "apps/desktop/scripts/ci/build-win.mjs",
    "apps/desktop/scripts/ci/build-win-universal.mjs",
    "apps/desktop/scripts/ci/build-mac.mjs",
    "apps/desktop/scripts/ci/build-linux.mjs",
    "apps/desktop/scripts/ci/consolidate-bundles.mjs",
  ];

  for (const rel of SITES) {
    it(`${rel} 不再用 process.arch / os.arch 判宿主`, () => {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      const offenders = codeLines(src).filter((line) => /process\.arch|os\.arch/.test(line));
      assert.deepEqual(
        offenders,
        [],
        `${rel} 仍在用 process.arch / os.arch 判宿主架构，改用 lib/host-arch.mjs 的 detectHostArch()`,
      );
    });
  }

  it("共享判定确实只有一个实现位置", () => {
    const src = fs.readFileSync(path.join(repoRoot, "apps/desktop/scripts/lib/host-arch.mjs"), "utf8");
    // lib 内自用 process.arch 兜底是允许的（且只有一处），但要显式可查。
    const fallbacks = codeLines(src).filter((line) => line.includes("nodeArch"));
    assert.ok(fallbacks.length > 0, "host-arch.mjs 的 node 兜底分支不见了");
  });
});