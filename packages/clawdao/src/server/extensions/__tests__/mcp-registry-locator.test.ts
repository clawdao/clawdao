/**
 * __tests__/mcp-registry-locator.test.ts —— v1.0.37 / plan 163
 *
 * 「桌面端装亿检链MCP 报 `Executable not found in $PATH: 'bun'`」的回归测试。
 *
 * ── 真机故障链（2026-12-01，Windows）────────────────────────────────────
 *
 *  ① 官方清单随包发布在 `<包根>/web/data/mcpRegistry.json`；
 *  ② 桌面端 sidecar 跑的是 **`bin/launcher.js`（bun build 的单文件 bundle）**
 *     ⇒ `import.meta.url` 指向 `<包根>/bin/launcher.js`；
 *  ③ 旧写法把清单位置写死成 `dirname(import.meta.url) + "../../../web/data/..."`
 *     ⇒ 只对源码形态成立 ⇒ bundle 形态下算到不存在的路径；
 *  ④ ⇒ sidecar 侧**官方条目一条都读不到**
 *     ⇒ 官方条目的 `runtimeFallback: "self"`（PATH 上没 bun 就回落 sidecar 自带 bun）取不到；
 *  ⑤ ⇒ 直接 spawn 字面量 `bun` ⇒ 用户机器 PATH 上没有 bun
 *     ⇒ Bun 报 `Executable not found in $PATH: "bun"`。
 *
 * ── 本文件盯的判据 ─────────────────────────────────────────────────────
 *
 *  ① **源码形态**（默认调用）：定位到 `<包根>/web/data/mcpRegistry.json`；
 *  ② **打包形态**（端到端）：真的把 sidecar 打成 bundle 跑一遍，
 *     在仿真打包布局里 `loadMcpRegistry()` 必须读得到官方条目 —— **这就是用户故障的复现**；
 *  ③ 候选顺序：官方清单在前、用户清单在后（用户可覆盖官方条目，语义不能被改坏）。
 *
 * ⚠️ ② 是「变异跑 0 绿」的重灾区：包根解析一旦退回「写死层级」，
 *   bundle 形态就读不到清单 ⇒ 条目为空 ⇒ 断言会红 ⇒ 守卫有牙齿。
 */
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { mcpRegistryCandidates } from "../mcp-registry-locator";

/** 本文件所在目录 ⇒ `packages/clawdao/src/server/extensions/__tests__`。 */
const HERE = dirname(fileURLToPath(import.meta.url));
/**
 * sidecar 包根（`packages/clawdao`）—— 仓内那份 agent-server 的位置。
 * ⚠️ 层级：`__tests__` → `extensions` → `server` → `src` → **包根**（4 级）。
 */
const PKG_ROOT = resolvePath(HERE, "../../../..");
/** 本仓 sidecar 源码目录（端到端测试要把 bridge 打成 bundle）。 */
const BRIDGE_SRC = join(PKG_ROOT, "src", "server", "extensions", "clawdao-mcp-bridge.ts");

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length) {
    const dir = tmpDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** 造一个「打包版 agent-server 包根」：manifest.json + 随包的官方清单。 */
function makePackagedAgentServer(root: string, entry: { id: string; command: string; runtimeFallback?: string } = {
  id: "limschain",
  command: "bun",
  runtimeFallback: "self",
}): string {
  mkdirSync(join(root, "web", "data"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({ name: "agent-server", version: "1.0.0", runtime: "bun", entry: "bin/launcher.js" }),
  );
  writeFileSync(
    join(root, "web", "data", "mcpRegistry.json"),
    JSON.stringify({ servers: [entry] }),
  );
  return join(root, "web", "data", "mcpRegistry.json");
}

function tmpRoot(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `mcp-registry-${tag}-`));
  tmpDirs.push(dir);
  return dir;
}

describe("mcpRegistryCandidates —— 官方清单位置（plan 163 的正解）", () => {
  it("源码形态（默认调用）：定位到 <包根>/web/data/mcpRegistry.json", () => {
    // 默认 pkgRoot = `resolvePackageRoot()`（按 manifest.json 向上找 ⇒ 三种形态都对）。
    const candidates = mcpRegistryCandidates();
    expect(candidates).toContain(join(PKG_ROOT, "web", "data", "mcpRegistry.json"));
  });

  it("打包形态：包根锚定 ⇒ <包根>/web/data/mcpRegistry.json（不依赖 cwd 摆在哪）", () => {
    const root = tmpRoot("bundle");
    const expected = makePackagedAgentServer(root);
    // cwd 故意指到别处 ⇒ 只有「包根锚点」这条候选能命中
    const candidates = mcpRegistryCandidates({
      pkgRoot: root,
      cwd: join(root, "somewhere-else"),
    });
    expect(candidates).toContain(expected);
    expect(existsSync(expected)).toBe(true);
  });

  it("cwd 候选也在列表里（桌面端 cwd = agent-server 根，是第二条兜底）", () => {
    const root = tmpRoot("cwd");
    const candidates = mcpRegistryCandidates({ pkgRoot: root, cwd: root });
    expect(candidates).toContain(join(root, "web", "data", "mcpRegistry.json"));
  });

  it("用户清单候选排在官方清单之后（用户可覆盖官方条目）", () => {
    const root = tmpRoot("order");
    const expected = makePackagedAgentServer(root);
    const candidates = mcpRegistryCandidates({
      pkgRoot: root,
      cwd: join(root, "somewhere-else"),
    });
    const officialIdx = candidates.indexOf(expected);
    const userIdx = candidates.findIndex((c) => c.endsWith(join("ClawDao", "mcpRegistry.json")));
    const configIdx = candidates.findIndex((c) => c.endsWith(join(".clawdao", "mcpRegistry.json")));
    expect(officialIdx).toBeGreaterThanOrEqual(0);
    expect(configIdx).toBeGreaterThan(officialIdx);
    // ⭐ v1.0.38 / plan 168 W1 —— **空间根那条用户清单候选已删**
    //   （它让程序配置长在人会参与的空间里）。
    expect(userIdx).toBe(-1);
  });

  it("⭐ plan 168：用户清单只有配置根一条（空间根那条必须不存在）", () => {
    const candidates = mcpRegistryCandidates();
    const spaceOnes = candidates.filter((c) =>
      c.endsWith(join("ClawDao", "mcpRegistry.json")),
    );
    expect(spaceOnes).toEqual([]);
    const configOnes = candidates.filter((c) =>
      c.endsWith(join(".clawdao", "mcpRegistry.json")),
    );
    expect(configOnes.length).toBe(1);
  });
});

describe("端到端 —— 仿真打包版布局跑 sidecar（bundle）", () => {
  it("bundle 形态下 loadMcpRegistry 读得到官方条目（= 真机故障的复现）", () => {
    const root = tmpRoot("e2e");
    makePackagedAgentServer(root);
    const launcher = join(root, "bin", "launcher.js");
    const probeEntry = join(root, "probe-entry.ts");
    const elsewhere = join(root, "somewhere-else");
    mkdirSync(elsewhere, { recursive: true });

    // 探针：打印「包根」与「读到的 limschain 条目」，便于断言。
    writeFileSync(
      probeEntry,
      `import { loadMcpRegistry } from ${JSON.stringify(BRIDGE_SRC)};\n` +
        `import { resolvePackageRoot } from ${JSON.stringify(join(PKG_ROOT, "src", "package-info.ts"))};\n` +
        `const found = loadMcpRegistry().filter((s: any) => s.id === "limschain");\n` +
        `console.log("PKG_ROOT:" + resolvePackageRoot());\n` +
        `console.log("PROBE:" + JSON.stringify(found));\n`,
    );

    // ⭐ 打成**单文件 bundle** —— 这正是桌面端 sidecar 的形态
    //   （`bun build --target bun` ⇒ `import.meta.url` 变成 launcher.js 的位置）。
    const build = Bun.spawnSync({
      cmd: [process.execPath, "build", "--target", "bun", probeEntry, "--outfile", launcher],
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(build.exitCode, `bun build stderr:\n${build.stderr.toString()}`).toBe(0);
    expect(existsSync(launcher)).toBe(true);

    // 在「cwd 指向别处」的条件下跑 bundle（桌面端 cwd = agent-server 根，这里更苛刻）。
    // 用户清单重定向到空临时目录 ⇒ 读到的**只能**是随包的官方清单。
    const emptyHome = join(root, "empty-home");
    const emptyConfig = join(root, "empty-config");
    mkdirSync(emptyHome, { recursive: true });
    mkdirSync(emptyConfig, { recursive: true });

    const run = Bun.spawnSync({
      cmd: [process.execPath, launcher],
      cwd: elsewhere,
      env: {
        ...process.env,
        CLAWDAO_HOME: emptyHome,
        CLAWDAO_CONFIG_HOME: emptyConfig,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = run.stdout.toString();
    expect(stdout).toContain("PROBE:");

    // ⭐ 包根解析在 **bundle 形态**下必须找得到（= `resolvePackageRoot()` 的既有能力）。
    // ⚠️ 用 realpath 归一化：macOS 上 `/var` 是 `/private/var` 的符号链接，
    //   `mkdtempSync` 给的是 `/var/…`、解析出来的是 `/private/var/…`（同一目录，不同写法）。
    const pkgRootLine = stdout.split("\n").find((l) => l.startsWith("PKG_ROOT:")) ?? "";
    const resolvedRoot = pkgRootLine.slice("PKG_ROOT:".length).trim();
    expect(realpathSync(resolvedRoot)).toBe(realpathSync(root));

    // ⭐ 核心断言：官方条目**读得到**，且带 `runtimeFallback`（免 Node 回落的依据）。
    const line = stdout.split("\n").find((l) => l.startsWith("PROBE:")) ?? "";
    const found = JSON.parse(line.slice("PROBE:".length)) as Array<{
      id: string;
      command: string;
      runtimeFallback?: string;
    }>;
    expect(found.length).toBe(1);
    expect(found[0].command).toBe("bun");
    expect(found[0].runtimeFallback).toBe("self");
  });
});
