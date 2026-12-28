#!/usr/bin/env node
/**
 * pe-arch.mjs — 读 PE (Portable Executable) 头里的 `Machine` 字段，判断一个
 * Windows .exe 到底是 x64 / ARM64 / x86。
 *
 * ── 为什么需要它 ───────────────────────────────────────────────────────
 *
 * 对偶于 build-mac.mjs 的 `verifyBundledBunArch()`（读 Mach-O header）。
 * Windows 侧之前完全没有这道闸，后果是"打错架构的包"能一路静默走到用户
 * 机器上：NSIS 的 `setup.exe` 是 32 位 x86 stub，两边都装得进去，失败发生在
 * **启动 ClawDao.exe 那一刻**，用户看到的是系统级弹窗
 * 「此应用无法在你的电脑上运行」—— 一个对终端用户毫无信息量的错误。
 *
 * 这个模块的职责是在**打包机**上把这件事变成一条明确的构建失败。
 *
 * ── PE 头布局（只关心这几处）────────────────────────────────────────
 *
 *   0x00  u16  "MZ"                 DOS 头 magic
 *   0x3C  u32  e_lfanew             PE 头偏移（几乎总是 0x80/0x100）
 *   e_lfanew    u32  "PE\0\0"       PE signature
 *   e_lfanew+4  u16  Machine        ← 我们要的字段
 *
 * Machine 取值（IMAGE_FILE_MACHINE_*，只有一部分在本项目里可能出现）：
 *   0x014c IMAGE_FILE_MACHINE_I386
 *   0x8664 IMAGE_FILE_MACHINE_AMD64
 *   0xAA64 IMAGE_FILE_MACHINE_ARM64
 *   0xA641 IMAGE_FILE_MACHINE_ARM64EC  ← ARM64 可调用 x64 依赖的混合产物
 *   0x01c0 IMAGE_FILE_MACHINE_ARM
 *
 * 全部小端（PE 头恒为 little-endian，与 Mach-O 不同）。
 *
 * ── 为什么 Windows 没有 "universal binary" ─────────────────────────────
 *
 * macOS 有 universal2（lipo 把两个 slice 塞进一个 Mach-O，运行时按 CPU 选），
 * Windows 生态**没有对应机制**：一个 PE 只能有一种 Machine。行业里"一个安装
 * 包兼容双架构"的做法一律是**包里带两份二进制，安装期由安装器按 CPU 选择**
 * （本仓库的 build-win-universal.mjs + scripts/installer.nsh 就是这条路线）。
 * 所以本模块只需要"如实读出 Machine"，不需要表达 'universal' 这种取值。
 */

import fs from "node:fs";

/** IMAGE_FILE_MACHINE_* 常量。名字沿用微软官方命名。 */
export const PE_MACHINE = {
  I386: 0x014c,
  ARM: 0x01c0,
  AMD64: 0x8664,
  ARM64EC: 0xa641,
  ARM64: 0xaa64,
};

const MACHINE_NAMES = {
  [PE_MACHINE.I386]: "x86",
  [PE_MACHINE.ARM]: "ARM",
  [PE_MACHINE.AMD64]: "x64",
  [PE_MACHINE.ARM64EC]: "ARM64EC",
  [PE_MACHINE.ARM64]: "ARM64",
};

/** machine 数值 → 人类可读名字。未知值返回 `unknown(0x....)`。 */
export function peMachineName(machine) {
  const known = MACHINE_NAMES[machine];
  if (known) return known;
  return `unknown(0x${machine.toString(16).padStart(4, "0")})`;
}

/**
 * 读一个 Windows .exe 的架构。
 *
 * @param {string} filePath
 * @returns {{ machine: number, arch: string, file: string }}
 * @throws  文件不存在 / 不是 PE / 头被截断 —— 全部抛出带路径的错误，
 *          不用返回 null：调用点都是"断言"语义，静默返回 null 会把
 *          构建失败推迟成用户的运行期崩溃。
 */
export function readPeArch(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch (error) {
    throw new Error(`readPeArch: cannot open ${filePath}: ${error.message}`);
  }

  try {
    // 一次读 64 字节足够覆盖 DOS 头 + e_lfanew 字段（0x3C..0x40）。
    const dos = Buffer.alloc(64);
    const dosRead = fs.readSync(fd, dos, 0, 64, 0);
    if (dosRead < 64) {
      throw new Error(
        `readPeArch: ${filePath} is only ${dosRead} bytes — too short to be a PE image`,
      );
    }
    if (dos.readUInt16LE(0) !== 0x5a4d /* "MZ" */) {
      throw new Error(
        `readPeArch: ${filePath} has no MZ signature (first 2 bytes = ` +
          `0x${dos.readUInt16LE(0).toString(16)}) — not a Windows PE executable`,
      );
    }

    // e_lfanew 是 u32，指向 PE signature。实际值通常 < 0x1000，但规范允许
    // 到 4GB-1，所以不能假设第二次读也紧邻着。
    const peOffset = dos.readUInt32LE(0x3c);
    const sig = Buffer.alloc(6);
    const sigRead = fs.readSync(fd, sig, 0, 6, peOffset);
    if (sigRead < 6) {
      throw new Error(
        `readPeArch: ${filePath} PE header at offset ${peOffset} is truncated`,
      );
    }
    if (sig.readUInt32LE(0) !== 0x00004550 /* "PE\0\0" */) {
      throw new Error(
        `readPeArch: ${filePath} has no PE signature at offset ${peOffset} — ` +
          `file is corrupt or truncated (a partial download will land here)`,
      );
    }

    const machine = sig.readUInt16LE(4);
    return { machine, arch: peMachineName(machine), file: filePath };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 断言某个 .exe 的架构等于期望值，否则抛出一条"人话"错误。
 *
 * 错误信息里刻意带上**两种架构分别意味着什么**——因为踩到这条断言的人
 * 十有八九是在 ARM64 Windows VM 上打包却想出 x64 包，光说"arch mismatch"
 * 只会让人更困惑。
 *
 * @param {string} filePath
 * @param {"x64"|"ARM64"|"x86"} expected
 * @param {{ context?: string, hint?: string }} [opts]
 * @returns {{ machine: number, arch: string, file: string }} 读到的实际架构
 */
export function assertPeArch(filePath, expected, opts = {}) {
  const actual = readPeArch(filePath);
  if (actual.arch === expected) return actual;

  const targetTriple =
    expected === "x64" ? "x86_64-pc-windows-msvc" : "aarch64-pc-windows-msvc";
  const lines = [
    `${opts.context ?? "架构断言失败"}: ${filePath} is ${actual.arch}, expected ${expected}.`,
    ``,
    `  machine = 0x${actual.machine.toString(16).padStart(4, "0")} (${actual.arch})`,
    `  expected machine = ${
      expected === "x64" ? "0x8664" : "0xaa64"
    } (${expected}) for triple ${targetTriple}`,
    ``,
    `  这个包在 ${actual.arch === "ARM64" ? "Intel / x64" : "ARM64"} Windows 上会弹`,
    `  「此应用无法在你的电脑上运行」—— 安装能装完，失败发生在启动那一刻。`,
  ];
  if (opts.hint) {
    lines.push(``, `  ${opts.hint}`);
  }
  throw new Error(lines.join("\n"));
}
