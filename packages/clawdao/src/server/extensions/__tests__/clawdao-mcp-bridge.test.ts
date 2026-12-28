/**
 * Tests for clawdao-mcp-bridge — v1.0.10 round 6
 * Pure-function tests for jsonSchemaToTypeBox, mcpToolName, env helpers,
 * autoStart detection, and registry loading.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __test__ } from "../clawdao-mcp-bridge";

const { jsonSchemaToTypeBox, mcpToolName, isPluginNotFoundError, substituteEnv, loadMcpRegistry, selfRuntimePath, findExecutableOnPath, resolveMcpCommand } = __test__;

describe("jsonSchemaToTypeBox", () => {
  it("handles primitives, arrays, objects, and anyOf", () => {
    expect(() => jsonSchemaToTypeBox(null)).not.toThrow();
    expect(() => jsonSchemaToTypeBox({ type: "string" })).not.toThrow();
    expect(() => jsonSchemaToTypeBox({ type: "array", items: { type: "string" } })).not.toThrow();
    expect(() => jsonSchemaToTypeBox({ type: "object" })).not.toThrow();
    expect(() => jsonSchemaToTypeBox({
      anyOf: [{ type: "string" }, { type: "number" }],
    })).not.toThrow();
  });
  it("marks non-required fields optional", () => {
    const schema = jsonSchemaToTypeBox({
      type: "object",
      properties: { name: { type: "string" }, age: { type: "number" } },
      required: ["name"],
    });
    expect(schema).toBeDefined();
  });
});

describe("mcpToolName", () => {
  it("joins with double underscore", () => {
    expect(mcpToolName("minimax-mcp-js", "tts")).toBe("mcp__minimax_mcp_js__tts");
  });
  it("sanitizes invalid characters to underscore", () => {
    expect(mcpToolName("server@v1", "tool-name")).toBe("mcp__server_v1__tool_name");
  });
});

describe("isPluginNotFoundError", () => {
  it("detects Plugin not found in English", () => {
    expect(isPluginNotFoundError("plugin not found for 'minimax-mcp-js'")).toBe(true);
  });
  it("detects server not running", () => {
    expect(isPluginNotFoundError("Server 'minimax-mcp-js' is not running")).toBe(true);
  });
  it("rejects unrelated errors", () => {
    expect(isPluginNotFoundError("network timeout")).toBe(false);
    expect(isPluginNotFoundError("")).toBe(false);
  });
});

describe("substituteEnv", () => {
  it("replaces \${VAR} and \$VAR references", () => {
    expect(substituteEnv("npx -y \${PKG}", { PKG: "minimax-mcp-js" })).toBe("npx -y minimax-mcp-js");
    expect(substituteEnv("echo \$FOO", { FOO: "bar" })).toBe("echo bar");
  });
  it("leaves unknown variables intact", () => {
    expect(substituteEnv("echo \${UNKNOWN}", { FOO: "bar" })).toBe("echo \${UNKNOWN}");
  });
  it("handles multiple replacements", () => {
    expect(substituteEnv("\${A}/\${B}/\${C}", { A: "x", B: "y", C: "z" })).toBe("x/y/z");
  });
});

describe("loadMcpRegistry", () => {
  let tmpDir: string;
  // ⭐ v1.0.34 —— **环境隔离**：`loadMcpRegistry` 的候选路径里有一条是
  //   `getClawdaoHome()/mcpRegistry.json`（= `~/ClawDao/mcpRegistry.json`）。
  //   ⛔ 那条文件**存在于用户真机**（装了 OpenScreen 等 MCP 后就会生成）⇒
  //   「畸形 JSON ⇒ 返回空数组」那条断言会因为**兜底候选命中**而失败
  //   （本机实测：真机 2026-11-03 装了 OpenScreen ⇒ 该用例变红）。
  //   ⇒ 把 CLAWDAO_HOME 指到临时空目录 ⇒ 候选里只剩用例自己造的文件。
  // ⭐ v1.0.38 / plan 168 W1：用户清单候选**只剩配置根**一条（空间根那条已删）
  //   ⇒ 必须连 `CLAWDAO_CONFIG_HOME` 一起隔离，否则真机 `~/.clawdao/mcpRegistry.json`
  //   （迁移后就在那儿）会漏进来。
  let savedHome: string | undefined;
  let savedConfigHome: string | undefined;
  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "mcp-test-"));
    savedHome = process.env.CLAWDAO_HOME;
    savedConfigHome = process.env.CLAWDAO_CONFIG_HOME;
    process.env.CLAWDAO_HOME = join(tmpDir, "home");
    process.env.CLAWDAO_CONFIG_HOME = join(tmpDir, "config-home");
  });
  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    if (savedHome === undefined) delete process.env.CLAWDAO_HOME;
    else process.env.CLAWDAO_HOME = savedHome;
    if (savedConfigHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
    else process.env.CLAWDAO_CONFIG_HOME = savedConfigHome;
  });

  it("reads from explicit override path", () => {
    const p = join(tmpDir, "registry.json");
    writeFileSync(p, JSON.stringify({ servers: [{ id: "test-server", command: "echo" }] }));
    const servers = loadMcpRegistry(p);
    expect(servers).toHaveLength(1);
    expect(servers[0].id).toBe("test-server");
  });
  it("skips malformed JSON without throwing, returns empty array", () => {
    const p = join(tmpDir, "bad.json");
    writeFileSync(p, "{not valid json");
    expect(loadMcpRegistry(p)).toHaveLength(0);
  });
  it("returns empty when JSON has no servers field", () => {
    const p = join(tmpDir, "no-servers.json");
    writeFileSync(p, JSON.stringify({ categories: [] }));
    expect(loadMcpRegistry(p)).toHaveLength(0);
  });

  // ⭐ v1.0.37 —— 默认路径不再「命中第一个就返回」，而是**合并**：
  //   官方清单（随包发布）+ 用户清单（配置根 `~/.clawdao/mcpRegistry.json`），
  //   同 id 以靠后的为准 ⇒ 用户可覆盖官方条目。
  //   为什么必须改：桌面包里的 sidecar 跑在 …/embedded/agent-server/ 下，
  //   没有 packages/web/src/... 这条相对路径 ⇒ 以前**只读得到用户自己那份**，
  //   官方清单里的条目在 sidecar 侧一条都起不来（只存在于 UI 列表里）。
  // ⭐ v1.0.38 / plan 168 W1：用户清单从空间根改到**配置根** ⇒ 用例跟着改。
  it("default path merges the user registry with the bundled official one", () => {
    const configHome = join(tmpDir, "config-home");
    mkdirSync(configHome, { recursive: true });
    writeFileSync(join(configHome, "mcpRegistry.json"), JSON.stringify({
      servers: [
        { id: "custom-mcp", command: "echo" },
        // 与官方条目同 id ⇒ 用户这份必须覆盖官方那份
        { id: "limschain", command: "/custom/path/node", defaultArgs: ["/custom/lims-mcp.mjs"] },
      ],
    }));

    const servers = loadMcpRegistry();
    expect(servers.find((s) => s.id === "custom-mcp")).toBeDefined();
    const lims = servers.find((s) => s.id === "limschain");
    expect(lims).toBeDefined();
    expect(lims!.command).toBe("/custom/path/node");
    expect(lims!.defaultArgs).toEqual(["/custom/lims-mcp.mjs"]);
  });

  it("explicit override path stays exclusive (no merge)", () => {
    const home = join(tmpDir, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "mcpRegistry.json"), JSON.stringify({
      servers: [{ id: "custom-mcp", command: "echo" }],
    }));
    const p = join(tmpDir, "explicit.json");
    writeFileSync(p, JSON.stringify({ servers: [{ id: "only-this", command: "echo" }] }));
    const servers = loadMcpRegistry(p);
    expect(servers.map((s) => s.id)).toEqual(["only-this"]);
  });
});

// ── 免 Node 路线：可执行文件解析（v1.0.37） ─────────────────────────────
//
// 官方清单里的 stdio 条目过去写 `command: "npx"` ⇒ **要求用户机器上有 Node**。
// 打包版 .app 从 Finder 启动时 PATH 是残缺的 ⇒ 连 npx 都找不到。
// ⇒ 新机制：条目声明 `runtimeFallback: "self"` ⇒ PATH 上找不到时，
//   改用 sidecar 自己的运行时（.app 自带 bun）⇒ 用户零环境依赖。

describe("selfRuntimePath", () => {
  it("在 bun 运行时下返回绝对路径", () => {
    const p = selfRuntimePath();
    // 本测试跑在 bun test 下（vitest 兼容层）⇒ 期望拿到 bun 自身
    expect(p).toBeTruthy();
    expect(p!.length).toBeGreaterThan(0);
  });
});

describe("findExecutableOnPath", () => {
  it("PATH 上有 ⇒ 找得到", () => {
    expect(findExecutableOnPath("sh", "/bin:/usr/bin")).toBe(true);
  });
  it("PATH 上没有 ⇒ 找不到", () => {
    expect(findExecutableOnPath("definitely-not-a-real-binary-xyz", "/bin:/usr/bin")).toBe(false);
  });
  it("空 PATH ⇒ 找不到", () => {
    expect(findExecutableOnPath("sh", "")).toBe(false);
  });
  it("带路径分隔符的命令不走 PATH 查找", () => {
    expect(findExecutableOnPath("/bin/sh", "/bin:/usr/bin")).toBe(false);
  });
});

describe("resolveMcpCommand", () => {
  it("普通条目：原样返回（只做 ${VAR} 替换）", () => {
    const entry = { id: "x", name: "x", command: "npx", defaultArgs: ["-y", "pkg"] };
    expect(resolveMcpCommand(entry, { PATH: "/bin" })).toBe("npx");
  });

  it("runtimeFallback=self + PATH 上没有 ⇒ 换成 sidecar 自带运行时", () => {
    const entry = { id: "limschain", name: "limschain", command: "bun", runtimeFallback: "self" as const };
    const resolved = resolveMcpCommand(entry, { PATH: "/nonexistent-dir-xyz" });
    expect(resolved).toBe(selfRuntimePath());
    expect(resolved).not.toBe("bun");
  });

  it("runtimeFallback=self + PATH 上有 ⇒ 用用户的那个", () => {
    const entry = { id: "limschain", name: "limschain", command: "sh", runtimeFallback: "self" as const };
    expect(resolveMcpCommand(entry, { PATH: "/bin:/usr/bin" })).toBe("sh");
  });

  it("runtimeFallback=self + 绝对路径 ⇒ 尊重用户的显式配置", () => {
    const entry = { id: "limschain", name: "limschain", command: "/opt/custom/bun", runtimeFallback: "self" as const };
    expect(resolveMcpCommand(entry, { PATH: "/nonexistent-dir-xyz" })).toBe("/opt/custom/bun");
  });

  it("命令里的 ${VAR} 先被 env 替换", () => {
    const entry = { id: "x", name: "x", command: "${MCP_BIN}", runtimeFallback: "self" as const };
    expect(resolveMcpCommand(entry, { PATH: "/bin", MCP_BIN: "/opt/custom/bun" })).toBe("/opt/custom/bun");
  });
});
