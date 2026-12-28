/**
 * session-fingerprint.test.ts — v1.0.27-pi follow-up
 *
 * Regression coverage for the "browser skill auto-load" fix:
 *
 *   When the user pins a `browser-*` skill in the chat-input
 *   CapabilityDropdown, the renderer pushes
 *   `CLAWDAO_MCP_ENABLED_PLAYWRIGHT=1` into the sidecar's
 *   `process.env`. `getOrCreateEmployeeSession` reads this via
 *   `enabledMcpServerFingerprint()` and rebuilds the session if the
 *   enabled-MCP set changed (the rebuild fires `session_start` again,
 *   which calls `loadAll()`, which spawns playwright and registers
 *   `mcp__playwright__*` tools via `pi.registerTool()`).
 *
 * Without the `mcp=` segment, `setActiveToolsByName` could only narrow
 * the existing tool set — it could not surface newly-spawned
 * `mcp__playwright__*` tools on a cached session. The LLM would
 * continue to report "no browser tools available" forever.
 *
 * Run with `bun test src/__tests__/session-fingerprint.test.ts`
 * from the agent-server root.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __test__ } from "../session-fingerprint";

const { sessionFingerprint, enabledMcpServerFingerprint } = __test__;

// Env vars we touch — save & restore around the suite.
const ENABLED_PREFIX = "CLAWDAO_MCP_ENABLED_";
const trackedKeys: string[] = [];

beforeEach(() => {
  // Wipe every CLAWDAO_MCP_ENABLED_* so each test starts from a known
  // baseline. We don't un-save here because the keys we save below
  // include any leftover from previous test runs.
  for (const k of Object.keys(process.env)) {
    if (k.startsWith(ENABLED_PREFIX)) {
      trackedKeys.push(k);
      delete process.env[k];
    }
  }
});

afterEach(() => {
  for (const k of trackedKeys) {
    delete process.env[k];
  }
  trackedKeys.length = 0;
});

describe("enabledMcpServerFingerprint", () => {
  test("returns empty string when no MCP servers are enabled", () => {
    expect(enabledMcpServerFingerprint()).toBe("");
  });

  test("lists enabled server ids sorted, lowercased", () => {
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    process.env.CLAWDAO_MCP_ENABLED_CHROME_DEVTOOLS = "1";
    expect(enabledMcpServerFingerprint()).toBe("chrome_devtools,playwright");
  });

  test("ignores env vars not set to '1'", () => {
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "0";
    process.env.CLAWDAO_MCP_ENABLED_GITLAB = "true";
    process.env.CLAWDAO_MCP_ENABLED_FOO = "1";
    expect(enabledMcpServerFingerprint()).toBe("foo");
  });

  test("ignores unrelated env vars (no prefix match)", () => {
    // ⚠️ v1.0.33 / fix-12：PATH 必须**还原**。
    // 这条用例原本直接把 `process.env.PATH` 改成 "/usr/bin" 且从不还原
    // ⇒ 整个 bun test 进程后续都带着这个残 PATH ⇒ 任何依赖 PATH 的用例
    // （例如 shell-timeout 的端到端超时用例跑 `sleep`）会**假红**：
    // 命令 127 立刻退出，根本走不到超时分支。
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = "/usr/bin";
      process.env.CLAWDAO_MCP_ENV_PLAYWRIGHT_API_KEY = "secret";
      expect(enabledMcpServerFingerprint()).toBe("");
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });
});

describe("sessionFingerprint — mcp segment (v1.0.27-pi)", () => {
  test("includes the mcp= segment in the output", () => {
    const fp = sessionFingerprint([], "/tmp/cwd");
    expect(fp).toMatch(/\|mcp=\|/);
  });

  test("changes when an MCP server is enabled", () => {
    const before = sessionFingerprint([], "/tmp/cwd");
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    const after = sessionFingerprint([], "/tmp/cwd");
    expect(after).not.toBe(before);
    expect(after).toMatch(/\|mcp=playwright\|/);
  });

  test("changes when an MCP server is disabled (back to empty)", () => {
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    const withEnabled = sessionFingerprint([], "/tmp/cwd");
    delete process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT;
    const afterDisable = sessionFingerprint([], "/tmp/cwd");
    expect(afterDisable).not.toBe(withEnabled);
    expect(afterDisable).toMatch(/\|mcp=\|/);
  });

  test("orders MCP ids deterministically (sort, not insertion)", () => {
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    process.env.CLAWDAO_MCP_ENABLED_CHROME_DEVTOOLS = "1";
    const a = sessionFingerprint([], "/tmp/cwd");
    delete process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT;
    delete process.env.CLAWDAO_MCP_ENABLED_CHROME_DEVTOOLS;
    process.env.CLAWDAO_MCP_ENABLED_CHROME_DEVTOOLS = "1";
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    const b = sessionFingerprint([], "/tmp/cwd");
    expect(a).toBe(b);
  });

  test("regression — playwright enable must change fingerprint (the bug)", () => {
    // This is the exact failure mode: user pins browser-navigate,
    // the renderer pushes CLAWDAO_MCP_ENABLED_PLAYWRIGHT=1, the
    // session's `setActiveToolsByName` cannot ADD new tools, so the
    // LLM keeps seeing zero mcp__playwright__* tools. The fingerprint
    // change is what forces `getOrCreateEmployeeSession` to dispose
    // the old session and rebuild (which then re-runs `loadAll` and
    // registers the tools via `pi.registerTool`).
    const before = sessionFingerprint([], "/tmp/cwd");
    process.env.CLAWDAO_MCP_ENABLED_PLAYWRIGHT = "1";
    const after = sessionFingerprint([], "/tmp/cwd");
    expect(after).not.toBe(before);
  });
});

describe("sessionFingerprint — prompt segment (v1.0.30)", () => {
  test("includes the prompt= segment even when undefined (8-char hash slot)", () => {
    const fp = sessionFingerprint([], "/tmp/cwd");
    expect(fp).toMatch(/\|prompt=[0-9a-f]{0,8}$/);
  });

  test("changes when system prompt content changes", () => {
    const a = sessionFingerprint([], "/tmp/cwd", "you are employee ceo");
    const b = sessionFingerprint([], "/tmp/cwd", "you are employee ceo with extensions");
    expect(a).not.toBe(b);
  });

  test("same prompt produces stable fingerprint (8-char SHA-256 prefix)", () => {
    const a = sessionFingerprint([], "/tmp/cwd", "stable prompt content");
    const b = sessionFingerprint([], "/tmp/cwd", "stable prompt content");
    expect(a).toBe(b);
    // 8 hex chars = 32 bits, plenty for collision avoidance at per-employee scale.
    expect(a).toMatch(/\|prompt=[0-9a-f]{8}$/);
  });

  test("regression — CEO prompt bump must invalidate cached session", () => {
    // The exact failure mode observed 2026-09-07: buildCeoSystemPrompt
    // got an extension-tools section added in commit d3206563, but the
    // cached `_employeeEntries` Map still held the pre-bump session
    // pinned to the OLD system prompt (SDK has no setter). Without
    // the prompt segment the fingerprint was identical and the LLM
    // kept seeing 5 tools instead of 7+.
    const before = sessionFingerprint([], "/tmp/cwd", "old prompt without extension section");
    const after = sessionFingerprint([], "/tmp/cwd", "new prompt WITH extension section");
    expect(after).not.toBe(before);
  });
});
