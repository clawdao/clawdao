#!/usr/bin/env node
/**
 * msvc-env —— Windows 上 cargo 编译 C 依赖所需的 MSVC 环境解析。
 *
 * 这个模块存在的理由是一次 2026-10-13 的真实失败：`yarn build` 越过架构守卫
 * 后，编译 20~40 分钟，死在：
 *
 *   "clang" "--target=aarch64-pc-windows-msvc" ... -c curve25519.c
 *   fatal error: 'assert.h' file not found
 *
 * 因果有两跳（详见 lib/msvc-env.mjs 顶部）：
 *   1. `ring` 的 build.rs 在 win-arm64 上**强制 `c.compiler("clang")`**；
 *   2. PATH 上第一个 clang 是 llvm-mingw 的 UCRT clang，它不认识 MSVC 的
 *      include/lib 布局 ⇒ `--target=aarch64-pc-windows-msvc` 也找不到头文件。
 *
 * 所以修法不是"再装个 clang"，而是把 MSVC 的 INCLUDE/LIB/Path 喂给它。
 *
 *   node --test apps/desktop/scripts/__tests__/msvc-env.test.mjs
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getEnvVar,
  isMsvcEnvReady,
  mergeEnv,
  msvcEnvForChild,
  parseSetOutput,
  resolveMsvcEnv,
  vcvarsArchArg,
} from "../lib/msvc-env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("parseSetOutput", () => {
  it("解析 KEY=VALUE 行", () => {
    assert.deepEqual(parseSetOutput("INCLUDE=a\nLIB=b"), { INCLUDE: "a", LIB: "b" });
  });

  it("值里有 `=` 也不能切错（按第一个 = 切）", () => {
    const v = parseSetOutput("RUSTFLAGS=-C target-feature=+crt-static").RUSTFLAGS;
    assert.equal(v, "-C target-feature=+crt-static");
  });

  it("跳过空行 / 没有 `=` 的行 / 空键", () => {
    assert.deepEqual(parseSetOutput("\nno equals here\n=novalue\nA=1"), { A: "1" });
  });

  it("空输入返回空对象而不是抛错", () => {
    assert.deepEqual(parseSetOutput(""), {});
    assert.deepEqual(parseSetOutput(undefined), {});
  });

  it("保留空值（`A=` 是合法的「设了个空变量」）", () => {
    assert.equal(parseSetOutput("A=").A, "");
  });
});

describe("getEnvVar —— cmd 的 set 打印的是 `Path` 不是 `PATH`", () => {
  it("大小写不敏感命中", () => {
    assert.equal(getEnvVar({ Path: "C:\\x" }, "PATH"), "C:\\x");
    assert.equal(getEnvVar({ PATH: "C:\\y" }, "path"), "C:\\y");
  });

  it("找不到返回 undefined 而不是抛错", () => {
    assert.equal(getEnvVar({ A: "1" }, "PATH"), undefined);
    assert.equal(getEnvVar({}, "PATH"), undefined);
  });
});

describe("mergeEnv —— 同名不同大小写必须视为同一个键", () => {
  it("base 的 PATH 被 overlay 的 Path 覆盖，而不是产生两个键", () => {
    const merged = mergeEnv({ PATH: "old", Keep: "1" }, { Path: "new" });
    assert.equal(merged.Path, "new");
    assert.equal(merged.PATH, undefined, "不能同时留下 PATH 和 Path —— 子进程查哪个不确定");
    assert.equal(merged.Keep, "1");
  });

  it("undefined 的 overlay 值不会把 base 抹掉", () => {
    assert.equal(mergeEnv({ A: "1" }, { A: undefined }).A, "1");
  });

  it("不改 base 本身", () => {
    const base = { A: "1" };
    mergeEnv(base, { A: "2" });
    assert.equal(base.A, "1");
  });
});

describe("isMsvcEnvReady", () => {
  it("三个标记变量齐全才算就绪", () => {
    assert.equal(
      isMsvcEnvReady({ INCLUDE: "a", LIB: "b", VCToolsInstallDir: "c" }),
      true,
    );
  });

  it("大小写变体算存在（Windows 环境变量本身大小写不敏感）", () => {
    assert.equal(isMsvcEnvReady({ include: "a", lib: "b", vctoolsinstalldir: "c" }), true);
  });

  it("真的缺一个就不算", () => {
    assert.equal(isMsvcEnvReady({ INCLUDE: "a", LIB: "b" }), false);
    assert.equal(isMsvcEnvReady({ LIB: "b", VCToolsInstallDir: "c" }), false);
  });

  it("空字符串不算就绪", () => {
    assert.equal(isMsvcEnvReady({ INCLUDE: "  ", LIB: "b", VCToolsInstallDir: "c" }), false);
  });
});

describe("vcvarsArchArg", () => {
  it("ARM64 用 x64_arm64（host 工具走 x64 那套最稳）", () => {
    assert.equal(vcvarsArchArg("arm64"), "x64_arm64");
  });

  it("x64 用 x64", () => {
    assert.equal(vcvarsArchArg("x64"), "x64");
  });
});

describe("resolveMsvcEnv —— 短路分支", () => {
  it("非 Windows 直接放行且不做任何事", () => {
    const r = resolveMsvcEnv({ env: { CLAWDAO_PLATFORM: "darwin" } });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, "not-windows");
    assert.deepEqual(r.vars, {});
  });

  it("已在 MSVC 环境里就跳过，不覆盖用户自己设的值", () => {
    const r = resolveMsvcEnv({
      env: { CLAWDAO_PLATFORM: "win32", INCLUDE: "x", LIB: "y", VCToolsInstallDir: "z" },
    });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, "already-initialized");
    assert.deepEqual(r.vars, {}, "已有环境时不能再去跑 vcvarsall 覆盖");
  });
});

describe("resolveMsvcEnv —— 找不到 VS 时如实失败，不静默返回空", () => {
  it("既没 vswhere 也没常见安装路径 → ok:false + 原因", () => {
    const r = resolveMsvcEnv({
      env: { CLAWDAO_PLATFORM: "win32", ProgramFiles: "C:\\nonexistent", "ProgramFiles(x86)": "C:\\nonexistent" },
      exists: () => false,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /Visual Studio/);
  });

  it("VS 在但缺 vcvarsall.bat → 单独报出来（可能只装了部分组件）", () => {
    const r = resolveMsvcEnv({
      env: { CLAWDAO_PLATFORM: "win32", ProgramFiles: "C:\\fake", "ProgramFiles(x86)": "C:\\fake" },
      exists: (p) => !p.endsWith("vcvarsall.bat"),
      run: () => "C:\\fake\\Microsoft Visual Studio\\2022\\Community",
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /vcvarsall\.bat/);
  });
});

/**
 * 真实环境集成断言：只在 Windows 上跑，且**只验证解析**，不触发构建。
 *
 * 这条锁的是三件在真机上才暴露、mock 永远测不到的事：
 *   1. `windowsVerbatimArguments: true` 缺了就会 `系统找不到指定的路径`
 *      （Node 会把参数里的引号转义成 `\"`，cmd.exe 不认）；
 *   2. 输出里是 `Path` 而不是 `PATH`；
 *   3. LIB 必须真的指向 **ARM64** 的库（vcvarsall arch arg 传错就会给 x64 的）。
 */
describe("集成：在本机解析 MSVC 环境（仅 Windows）", () => {
  const win = process.platform === "win32";

  it("能解析出可用的 INCLUDE/LIB，且 arm64 时 LIB 指向 ARM64", { skip: !win }, () => {
    const r = resolveMsvcEnv({ arch: "arm64" });
    if (!r.ok && r.skipped) return; // 已在 MSVC 环境里，跳过解析
    assert.equal(r.ok, true, `解析失败：${r.reason}`);

    assert.ok(getEnvVar(r.vars, "INCLUDE"), "INCLUDE 必须有值");
    const lib = getEnvVar(r.vars, "LIB");
    assert.ok(lib, "LIB 必须有值");
    assert.match(lib, /arm64/i, `arm64 构建的 LIB 必须指向 ARM64 库，实际：${lib}`);

    // Path（含 MSVC 工具目录）必须能拿到 —— 这正是 clang 需要的。
    const pathVar = getEnvVar(r.vars, "Path");
    assert.ok(pathVar, "Path 必须有值");
    assert.match(pathVar, /MSVC/i);
  });

  it("合并后的 env 能真的启动子进程并让 MSVC 头文件路径可见", { skip: !win }, () => {
    const { env, msvc } = msvcEnvForChild({ arch: "arm64" });
    if (msvc.skipped === "already-initialized") return;

    // 用合并后的 env 起一个进程，读回它看到的 INCLUDE —— 端到端证明
    // 这些变量真的传下去了（而不是只在一个对象里躺着）。
    const r = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(String(process.env.INCLUDE || ''))"],
      { env, encoding: "utf8", timeout: 60000 },
    );
    assert.equal(r.status, 0, `子进程启动失败：${r.stderr}`);
    assert.match(r.stdout || "", /MSVC/i, "子进程里应能看到 MSVC 的 INCLUDE");
  });
});

/**
 * 回归守卫：`windowsVerbatimArguments` 那行是**必需**的，不是优化。
 * 删掉它 → vcvarsall 路径里的引号被 Node 转义成 `\"` → cmd 报
 * 「'\"...bat\"' 不是内部或外部命令」→ 环境解析永远失败 → ring 编译失败。
 */
describe("守卫：解析 vcvarsall 必须带 windowsVerbatimArguments", () => {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "lib", "msvc-env.mjs"),
    "utf8",
  );

  it("源码里有 windowsVerbatimArguments: true", () => {
    assert.match(src, /windowsVerbatimArguments:\s*true/);
  });

  it("用 `call` 调 .bat（直接跑批处理在 && 链里可能不交还控制权）", () => {
    assert.match(src, /call "\$\{vcvars\}"/);
  });
});
