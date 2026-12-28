#!/usr/bin/env node
/**
 * pe-arch —— 打包后架构断言。
 *
 * 这个模块存在的理由是一次真实事故：`build-desktop.mjs` 的 win32 路径
 * 跑 `tauri build` 不带 `--target`，于是在 ARM64 Windows VM 上产出了
 * ARM64 安装包。NSIS 的 setup.exe 是 32 位 x86 stub，照装不误；失败推迟
 * 到用户双击 ClawDao.exe 那一步，变成系统弹窗「此应用无法在你的电脑上
 * 运行」。断言必须在**构建机**上把这件事变成一条明确的失败。
 *
 *   node --test apps/desktop/scripts/__tests__/pe-arch.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PE_MACHINE, assertPeArch, peMachineName, readPeArch } from "../lib/pe-arch.mjs";

/**
 * 造一个最小的、只有我们关心的那几个字段的 PE 头。
 * e_lfanew 默认 0x80（真实 Windows exe 的典型值），故意留一段 DOS stub
 * 是为了能测"e_lfanew 不在 0 处"这条路径。
 */
function makePe(machine, { eLfanew = 0x80 } = {}) {
  const buf = Buffer.alloc(eLfanew + 6);
  buf.writeUInt16LE(0x5a4d, 0); // "MZ"
  buf.writeUInt32LE(eLfanew, 0x3c);
  buf.writeUInt32LE(0x00004550, eLfanew); // "PE\0\0"
  buf.writeUInt16LE(machine, eLfanew + 4);
  return buf;
}

function withTempPe(contents, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-arch-"));
  try {
    const file = path.join(dir, "test.exe");
    fs.writeFileSync(file, contents);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("peMachineName", () => {
  it("把 IMAGE_FILE_MACHINE_* 映射成人类可读名", () => {
    assert.equal(peMachineName(PE_MACHINE.I386), "x86");
    assert.equal(peMachineName(PE_MACHINE.AMD64), "x64");
    assert.equal(peMachineName(PE_MACHINE.ARM64), "ARM64");
  });

  it("未知 machine 保留数值，不静默返回 undefined", () => {
    // 调用点拿这个名字写进构建失败信息；返回 undefined 会让消息变成
    // "expected x64, got undefined"，把排查方向带偏。
    assert.equal(peMachineName(0x1234), "unknown(0x1234)");
  });
});

describe("readPeArch", () => {
  it("读出 x64 (0x8664)", () => {
    withTempPe(makePe(PE_MACHINE.AMD64), (file) => {
      const r = readPeArch(file);
      assert.equal(r.arch, "x64");
      assert.equal(r.machine, 0x8664);
    });
  });

  it("读出 ARM64 (0xAA64)", () => {
    withTempPe(makePe(PE_MACHINE.ARM64), (file) => {
      assert.equal(readPeArch(file).arch, "ARM64");
    });
  });

  it("区分 ARM64EC —— 它能跑但不是原生 ARM64，不能当成 ARM64 放行", () => {
    // ARM64EC 是"ARM64 主程序调用 x64 依赖"的混合产物。把它误判成
    // ARM64 会让断言对"其实还带着 x64 段"的产物放行。
    withTempPe(makePe(PE_MACHINE.ARM64EC), (file) => {
      assert.equal(readPeArch(file).arch, "ARM64EC");
    });
  });

  it("e_lfanew 不为 0 时同样正确解析", () => {
    withTempPe(makePe(PE_MACHINE.AMD64, { eLfanew: 0x200 }), (file) => {
      assert.equal(readPeArch(file).arch, "x64");
    });
  });

  it("没有 MZ 头时报错而不是返回垃圾值", () => {
    withTempPe(Buffer.alloc(512), (file) => {
      assert.throws(() => readPeArch(file), /no MZ signature/);
    });
  });

  it("文件被截断（下载不完整）时报错", () => {
    // 下载到一半的安装包是这个断言最常见的实战触发场景。截断必须在
    // 造完之后做 —— 边造边截会先撞上 Buffer 的 offset 越界。
    withTempPe(makePe(PE_MACHINE.AMD64).subarray(0, 40), (file) => {
      assert.throws(() => readPeArch(file), /too short to be a PE image/);
    });
  });

  it("PE 头本身被截断时报错", () => {
    // 文件够长、MZ 也在，但 e_lfanew 指向的 PE signature 读不出来。
    withTempPe(makePe(PE_MACHINE.AMD64, { eLfanew: 0x200 }).subarray(0, 0x100), (file) => {
      assert.throws(() => readPeArch(file), /PE header at offset 512 is truncated/);
    });
  });

  it("PE signature 缺失时报错", () => {
    withTempPe(makePe(PE_MACHINE.AMD64).fill(0, 0x80, 0x86), (file) => {
      assert.throws(() => readPeArch(file), /no PE signature/);
    });
  });

  it("文件不存在时错误信息带上路径", () => {
    assert.throws(
      () => readPeArch(path.join(os.tmpdir(), "definitely-not-here-12345.exe")),
      /cannot open/,
    );
  });
});

describe("assertPeArch", () => {
  it("架构匹配时返回实际读到的结果", () => {
    withTempPe(makePe(PE_MACHINE.AMD64), (file) => {
      const r = assertPeArch(file, "x64");
      assert.equal(r.arch, "x64");
    });
  });

  it("x64 包里混进 ARM64 → 失败，且错误信息说清双向后果", () => {
    // 这就是事故现场：ARM64 VM 上打出来的包。
    withTempPe(makePe(PE_MACHINE.ARM64), (file) => {
      assert.throws(
        () => assertPeArch(file, "x64", { context: "test" }),
        (err) => {
          assert.match(err.message, /is ARM64, expected x64/);
          assert.match(err.message, /0xaa64/); // 说清期望的 machine
          assert.match(err.message, /Intel \/ x64/); // 说清会在哪类机器上炸
          return true;
        },
      );
    });
  });

  it("hint 被透传进错误信息", () => {
    withTempPe(makePe(PE_MACHINE.AMD64), (file) => {
      assert.throws(
        () => assertPeArch(file, "ARM64", { hint: "try turning it off and on" }),
        /try turning it off and on/,
      );
    });
  });
});
