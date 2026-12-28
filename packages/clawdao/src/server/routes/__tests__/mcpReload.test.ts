/**
 * plan fix-08 守卫：`POST /api/mcp/reload` 的**指定 serverId 强制重启**。
 *
 * ── 它守的是哪一种坏 ──────────────────────────────────────────────────────
 * MCP server 是**常驻子进程**，env 在 spawn 那一刻就固定了。
 * 用户在客户端切了亿检链组织 ⇒ 渲染进程推了新 env（`DDN_HUB_DAO_ID`）
 * ⇒ 但老进程还拿着**旧组织** ⇒ 智能体把内容发到旧组织（= 2026-11-27 事故形态）。
 *
 * `reloadMcpServers()` 只会「补起没活着的」，活着的直接跳过（alreadyAlive）
 * ⇒ 想让新 env 生效必须**先杀掉**它。
 *
 * ── 守卫分层 ──────────────────────────────────────────────────────────────
 * R1 行为级：带 serverId ⇒ 目标 server 的常驻子进程**被杀掉**，且从表里移除
 * R2 行为级：响应里如实回报 `killed`
 * R3 行为级：不带 serverId ⇒ 不杀任何东西（保持旧语义）
 * R4 单元级：`killMcpServer` 对不存在的 server 返回 false（不假装杀成功）
 * R5 行为级（v1.0.39）：带 serverId ⇒ **只热启这一个** server（不被别的拖死）
 * R6 行为级（v1.0.39）：失败原因进 `failedDetails` 并随响应返回（不再静默）
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

import { registerMcpRoutes } from "../mcp";
import { __test__, killMcpServer } from "../../extensions/clawdao-mcp-bridge";

const { _moduleClients } = __test__;

/** 造一个「活着的 MCP client」替身：只需要 kill() / isAlive() */
function makeFakeClient() {
  const state = { killed: false };
  return {
    state,
    kill() {
      state.killed = true;
    },
    isAlive() {
      return !state.killed;
    },
  };
}

describe("POST /api/mcp/reload —— 指定 serverId 强制重启", () => {
  let registryPath: string;
  let previousRegistry: string | undefined;
  let previousToken: string | undefined;

  const TEST_TOKEN = "mcp-reload-test-token";

  beforeEach(() => {
    // ⚠️ 把官方清单换成一个**空**清单 ⇒ reloadMcpServers 不会真的 spawn 任何子进程
    //   （否则测试会去 `bun x --bun clawdao-limschain-agent` 真下载包 —— 副作用不可接受）。
    const dir = mkdtempSync(join(tmpdir(), "mcp-reload-test-"));
    registryPath = join(dir, "registry.json");
    writeFileSync(registryPath, JSON.stringify({ servers: [] }));
    previousRegistry = process.env.CLAWDAO_MCP_REGISTRY;
    process.env.CLAWDAO_MCP_REGISTRY = registryPath;
    // ⚠️ sidecar 的 authMiddleware：没配 PI_GATEWAY_TOKEN 时会去读/生成一个
    //   持久化 token 文件 ⇒ 测试必须自带 token，否则一律 401。
    previousToken = process.env.PI_GATEWAY_TOKEN;
    process.env.PI_GATEWAY_TOKEN = TEST_TOKEN;
    _moduleClients.clear();
  });

  afterEach(() => {
    _moduleClients.clear();
    if (previousRegistry === undefined) delete process.env.CLAWDAO_MCP_REGISTRY;
    else process.env.CLAWDAO_MCP_REGISTRY = previousRegistry;
    if (previousToken === undefined) delete process.env.PI_GATEWAY_TOKEN;
    else process.env.PI_GATEWAY_TOKEN = previousToken;
    try {
      rmSync(join(registryPath, ".."), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  const callReload = async (body: unknown) => {
    const app = new Hono();
    registerMcpRoutes(app);
    const res = await app.request("/api/mcp/reload", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as Record<string, any>;
    return { status: res.status, json };
  };

  it("R1 带 serverId ⇒ 目标 server 的常驻子进程被杀掉，且从表里移除", async () => {
    const client = makeFakeClient();
    _moduleClients.set("limschain", client as never);

    await callReload({ serverId: "limschain" });

    expect(client.state.killed).toBe(true);
    expect(_moduleClients.has("limschain")).toBe(false);
  });

  it("R2 响应里如实回报 killed", async () => {
    _moduleClients.set("limschain", makeFakeClient() as never);

    const { status, json } = await callReload({ serverId: "limschain" });

    expect(status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.killed).toEqual(["limschain"]);
  });

  it("R3 不带 serverId ⇒ 不杀任何东西（保持旧语义）", async () => {
    const client = makeFakeClient();
    _moduleClients.set("limschain", client as never);

    const { json } = await callReload({});

    expect(client.state.killed).toBe(false);
    expect(json.killed).toEqual([]);
    expect(_moduleClients.has("limschain")).toBe(true);
  });

  it("R4 killMcpServer 对不存在的 server 返回 false（不假装杀成功）", () => {
    expect(killMcpServer("never-existed")).toBe(false);
  });

  // ── v1.0.39 浏览器操控排查 ────────────────────────────────────────────
  // 用「命令不存在」的假条目 ⇒ spawn 立即 ENOENT（不下载包、不起真进程），
  // 验证定向 reload 与 failedDetails 透传。
  const writeTwoFakeServers = () => {
    writeFileSync(
      registryPath,
      JSON.stringify({
        servers: [
          { id: "fake-a", name: "A", command: "clawdao-no-such-cmd-a", enabled: true },
          { id: "fake-b", name: "B", command: "clawdao-no-such-cmd-b", enabled: true },
        ],
      }),
    );
  };

  it("R5 带 serverId ⇒ 只热启目标 server，不碰其它 enabled server", async () => {
    writeTwoFakeServers();
    const { status, json } = await callReload({ serverId: "fake-a" });
    expect(status).toBe(200);
    expect(json.failed).toEqual(["fake-a"]);
    expect(json.spawned).toEqual([]);
    expect(json.failedDetails["fake-b"]).toBeUndefined();
  });

  it("R6 不带 serverId ⇒ 全部 enabled server 都尝试，失败原因进 failedDetails", async () => {
    writeTwoFakeServers();
    const { status, json } = await callReload({});
    expect(status).toBe(200);
    expect(json.failed.sort()).toEqual(["fake-a", "fake-b"]);
    expect(typeof json.failedDetails["fake-a"]).toBe("string");
    expect(json.failedDetails["fake-a"].length).toBeGreaterThan(0);
    expect(typeof json.failedDetails["fake-b"]).toBe("string");
  });
});
