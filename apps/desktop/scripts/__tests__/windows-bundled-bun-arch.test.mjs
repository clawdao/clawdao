#!/usr/bin/env node
/**
 * Windows 上「按架构分发的二进制不止一个」的守卫测试。
 *
 * 一个 Windows 安装包会带**两个**按架构分发的二进制：
 *   - `clawdao.exe`  ← cargo（`tauri build --target <triple>` 说了算）
 *   - `bun.exe`      ← setup-embedded-services.cjs（`CLAWDAO_BUN_TARGET_TRIPLE` 说了算）
 *
 * 它们**由两条完全不同的路径产生**，所以"主程序架构对了"不等于"包里的架构对了"。
 *
 * 2026-10-15 在这台 ARM64 构建宿主上真踩了一次：
 *   `yarn build` 打三个包 → universal 的 Phase 1 编 ARM64 →
 *   clawdao.exe 确实是 ARM64 (0xAA64)，但内嵌的 bun.exe 是**上一次 x64 构建**
 *   留在 resources/ 里、被原样拷进来的 x64。
 *
 *   装得上、ClawDao.exe 起得来，**第一次跑 agent 任务时**内嵌 bun 才以
 *   `ERROR_BAD_EXE_FORMAT` 崩 —— 比主程序架构错更难查，因为启动阶段一切正常。
 *
 * 根因：`readBinaryArch()` 当时**没有 PE 分支**，Windows 上恒返回 `'unknown'`，
 * 于是 setupBun 里那道「缓存架构不对就重下载」的守卫被 `unknown` 短路掉了。
 * 而它当时依赖的替代品是 `spawnSync --version` 的退出码 —— 那个前提也是错的：
 * **Windows-on-ARM 能通过系统自带的 x64 模拟层正常执行 x64 的 bun**，
 * 退出码 0、版本号也对。两道本该拦住它的检查**同时失效**。
 *
 * 本测试钉死三件事：
 *   1. `readBinaryArch` 必须认 PE（且缓冲区读得满 `e_lfanew`）
 *   2. 落地/下载后必须校验架构，且失败时要删掉那份错的，不能让它冒充"已缓存"
 *   3. build-win.mjs 出包后必须同时断言 clawdao.exe **和** bun.exe
 *
 *   node --test apps/desktop/scripts/__tests__/windows-bundled-bun-arch.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { assertPeArch, readPeArch } from "../lib/pe-arch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(desktopRoot, rel), "utf8");

const setupSrc = read(path.join("scripts", "ci", "setup-embedded-services.cjs"));
const buildWinSrc = read(path.join("scripts", "ci", "build-win.mjs"));

/**
 * 把 setup-embedded-services.cjs 里的 `readBinaryArch` 单独抠出来跑。
 *
 * 为什么要抠：那个文件是 CJS 且顶层有大量副作用（读 manifest、跑 setup），
 * 不能直接 import；而这个函数是纯的（只读文件头），抠出来能拿**真的 PE 文件**
 * 做行为断言，而不只是 grep 源码。
 *
 * 常量必须**传数值进去** —— 第一次写这个 helper 时传的是常量名字符串，
 * 于是 Windows 上全部返回 'unknown'，看起来像修复没生效。
 */
function loadReadBinaryArch() {
  const body = setupSrc.match(/function readBinaryArch\(p\) \{[\s\S]*?\n\}/);
  assert.ok(body, "setup-embedded-services.cjs 里找不到 readBinaryArch");
  const K = {
    PE_DOS_MAGIC: 0x5a4d,
    PE_SIGNATURE: 0x00004550,
    PE_MACHINE_AMD64: 0x8664,
    PE_MACHINE_ARM64: 0xaa64,
    PE_MACHINE_ARM64EC: 0xa641,
    MACHO_MAGIC_LE: 0xfeedfacf,
    MACHO_MAGIC_BE: 0xcffaedfe,
    ELF_MAGIC: 0x7f454c46,
    MACHO_CPU_X86_64: 0x01000007,
    MACHO_CPU_ARM64: 0x0100000c,
    ELF_MACHINE_X86_64: 0x003e,
    ELF_MACHINE_AARCH64: 0x00b7,
  };
  return new Function("fs", ...Object.keys(K), `${body[0]}; return readBinaryArch;`)(
    fs,
    ...Object.values(K),
  );
}

const readBinaryArch = loadReadBinaryArch();

/**
 * ⭐ 合成一个**最小但结构合法**的 PE 文件（写到临时目录，跑完即弃）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────
 *   这个测试要证明的是「**PE 分支真的能读出 Machine**」——
 *   而 `packages/clawdao/bin/bun.exe` 是 **Windows 打包机才产出的**文件，
 *   且 `packages/clawdao/bin/*` 是 gitignore 的 ⇒ **任何 fresh checkout
 *   （包括 CI 的 ubuntu-latest）都拿不到它** ⇒ 原来那句
 *   「找不到任何真实 PE 文件，测试无法自证」会**在每台机器上恒红**。
 *
 *   ⇒ 合成一个合法的 PE 头（DOS magic + e_lfanew + PE signature + Machine），
 *     **走的是与真实 bun.exe 完全相同的读取路径**（同样的偏移、同样的
 *     两次 read、同样的字段）⇒ 测试在任何平台都能自证。
 *
 *   ⭐ 同时**保留真产物校验**：Windows 打包机上 `bun.exe` 真的在时，
 *     一并拿它跑同一套断言 ⇒ 「合成的头对不对」与「真产物判得对不对」
 *     两件事都被覆盖。
 */
function makePeFixture(machine, label) {
  const dir = mkdtempSync(join(tmpdir(), "pe-fixture-"));
  const file = join(dir, `${label}.exe`);
  const buf = Buffer.alloc(0x100);
  buf.writeUInt16LE(0x5a4d, 0x00); // "MZ"（DOS 头 magic）
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew → PE 头偏移
  buf.writeUInt32LE(0x00004550, 0x80); // "PE\0\0"
  buf.writeUInt16LE(machine, 0x84); // Machine（IMAGE_FILE_MACHINE_*）
  writeFileSync(file, buf);
  return file;
}

/**
 * 待验的 PE 文件：合成 fixture（永远在）+ 真产物（存在时）。
 *
 * ⚠️ 这里**不再允许「一个都找不到」**：找不到 ⇒ 断言直接红（而不是跳过），
 *   因为「PE 分支没被验证过」和「PE 分支验过了」长得一模一样。
 */
function realPeFiles() {
  const out = [
    { abs: makePeFixture(0x8664, "pe-x64"), label: "合成 PE（x64）" },
    { abs: makePeFixture(0xaa64, "pe-arm64"), label: "合成 PE（ARM64）" },
  ];
  // 真产物：只有 Windows 打包机上才有 ⇒ 有就验，没有就跳过这一条。
  const real = path.resolve(desktopRoot, "..", "..", "packages", "clawdao", "bin", "bun.exe");
  if (fs.existsSync(real)) out.push({ abs: real, label: "embedded bun" });
  return out;
}

describe("readBinaryArch 必须认 PE（2026-10-15 加，之前 Windows 上恒为 unknown）", () => {
  it("读得回真实 PE 文件的架构，且与 pe-arch.mjs 一致", () => {
    const files = realPeFiles();
    assert.ok(files.length > 0, "找不到任何真实 PE 文件，测试无法自证");
    for (const { abs, label } of files) {
      const expected = readPeArch(abs); // 权威实现（ESM）
      const actual = readBinaryArch(abs); // setup-embedded-services 的副本（CJS）
      assert.notEqual(
        actual,
        "unknown",
        `${label}: readBinaryArch 返回 unknown —— 重下载守卫会被 'unknown' 短路掉`,
      );
      assert.equal(
        actual,
        expected.arch === "x64" ? "x86_64" : "arm64",
        `${label}: 两个实现的判定不一致（pe-arch 说 ${expected.arch}，readBinaryArch 说 ${actual}）`,
      );
    }
  });

  it("缓冲区读得满 e_lfanew（0x3C..0x40 = 64 字节）", () => {
    // 加 PE 分支时最容易漏的一步：原缓冲区是 24 字节，读 PE 的 e_lfanew
    // 会 RangeError → 被 catch 吞掉 → Windows 上又变回 'unknown'，
    // 也就是把这次要修的 bug 原样保留。
    const fn = setupSrc.match(/function readBinaryArch\(p\) \{[\s\S]*?\n\}/)[0];
    const alloc = fn.match(/Buffer\.alloc\((\d+)\)/);
    assert.ok(alloc, "readBinaryArch 里没有 Buffer.alloc");
    assert.ok(
      Number(alloc[1]) >= 0x40,
      `readBinaryArch 的首读缓冲区只有 ${alloc[1]} 字节，读不到 PE 的 e_lfanew（需要 64）`,
    );
  });

  it("PE 分支判 ARM64EC 为 unknown（混合产物不算纯 ARM64，宁可重下载）", () => {
    assert.match(
      setupSrc,
      /PE_MACHINE_ARM64EC[\s\S]{0,200}return 'unknown'/,
      "ARM64EC 必须判成 unknown —— 对 bun 我们只信纯架构",
    );
  });

  it("非二进制文件返回 unknown 而不是抛错", () => {
    const pkg = path.resolve(desktopRoot, "package.json");
    assert.equal(readBinaryArch(pkg), "unknown");
  });
});

describe("bun 架构校验不能只靠 `--version` 退出码", () => {
  it("setupBun 在把下载结果落到 bin/ 之后校验架构", () => {
    const i = setupSrc.indexOf("copyBunIntoPlace(extracted, bunPath)");
    assert.ok(i > 0, "找不到把解压出来的 bun 拷到 bin/ 的那一行（copyBunIntoPlace）");
    const after = setupSrc.slice(i, i + 2000);
    assert.match(
      after,
      /readBinaryArch\(bunPath\)/,
      "落地后必须校验架构：Windows-on-ARM 能正常执行 x64 的 bun，`--version` 抓不到错架构。",
    );
  });

  it("校验失败时删掉那份错的，不让它冒充『已缓存』", () => {
    const i = setupSrc.indexOf("copyBunIntoPlace(extracted, bunPath)");
    const after = setupSrc.slice(i, i + 2000);
    assert.match(
      after,
      /rmSync\(bunPath[\s\S]{0,400}throw new Error/,
      "错架构的 bun 必须在抛错前删掉 —— 否则下次 setup 会走『已缓存』分支继续用它。",
    );
  });

  it("缓存架构不对时确实会重下载（守卫没有被 unknown 短路）", () => {
    assert.match(
      setupSrc,
      /cachedArch !== 'unknown' && cachedArch !== targetArch/,
      "setupBun 的重下载守卫必须保留 —— 它现在真的能在 Windows 上生效了（readBinaryArch 认 PE）。",
    );
  });
});

describe("build-win.mjs 出包后必须同时断言两个二进制", () => {
  it("有 bun 架构断言，且调用点带 !args.noBundle 守卫", () => {
    assert.match(
      buildWinSrc,
      /function verifyBundledBunArch\(/,
      "build-win.mjs 缺 bun 架构断言 —— 单架构的 arm64 / x64 包没有任何 bun 检查。",
    );
    assert.match(
      buildWinSrc,
      /if \(!args\.noBundle\) verifyBundledBunArch\(arch, cfg\)/,
      "bun 断言必须在 --no-bundle 时跳过：那一趟 target/ 里未必有 resources 副本" +
        "（universal 的 bun 由 Phase 2 单独断言）。",
    );
  });

  it("bun 断言用的是同一个 arch 期望值（cfg.peArch），不会与主程序判定分叉", () => {
    const fn = buildWinSrc.match(/function verifyBundledBunArch\([\s\S]*?\n\}/);
    assert.ok(fn);
    assert.match(
      fn[0],
      /assertPeArch\(bun, cfg\.peArch/,
      "bun 的期望架构必须复用 cfg.peArch —— 两处各写一份 literal 迟早会漂移。",
    );
  });

  it("报错文案说明后果是『第一次跑 agent 任务才崩』", () => {
    assert.match(
      buildWinSrc,
      /ERROR_BAD_EXE_FORMAT/,
      "bun 架构错的后果必须在错误里说清楚：装得上、起得来，跑任务才崩。",
    );
  });
});

describe("assertPeArch 对缺失文件是硬失败（第二道闸要真的响）", () => {
  it("文件不存在时抛出并带路径", () => {
    assert.throws(
      () => assertPeArch(path.join(desktopRoot, "does-not-exist.exe"), "x64", { context: "test" }),
      /does-not-exist\.exe/,
    );
  });
});
