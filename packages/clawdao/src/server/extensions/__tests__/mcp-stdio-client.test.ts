/**
 * v1.0.39 浏览器操控排查 —— `StdioMcpClient` 的**挂死防护**行为测试。
 *
 * ── 它守的是哪一种坏（2026-12-17 真机事故）─────────────────────────────
 * 用户开「浏览器操控」后员工回合「没有响应」、`/api/mcp/tools` total=0。
 * 根因之一：`request()` 无超时、子进程退出也不 reject pending ⇒
 * `npx -y …` 冷下载卡网络 / 子进程启动即退出时，`spawnAndInit()` 永久挂起
 * ⇒ `reloadMcpServers()` / `loadAll()` / `getMcpReady()` 整条链卡死。
 *
 * ── 守卫分层 ──────────────────────────────────────────────────────────
 * T1 行为级：正常 server ⇒ spawnAndInit 成功（基线，防误伤）
 * T2 行为级：子进程启动即退出 ⇒ spawnAndInit **快速返回错误**（含 stderr 尾巴），不挂死
 * T3 行为级：子进程活着但永不回应 ⇒ initialize 超时返回错误，且进程被 kill
 * T4 行为级：请求发出后子进程退出 ⇒ pending 被 reject（不永久 await）
 * T5 行为级：子进程已退出后再发请求 ⇒ 立即报错（不永久 await）
 *
 * 全部用 `process.execPath`（bun）起真实子进程 —— 不起会话、不下载包。
 */
import { describe, it, expect } from "vitest";
import { StdioMcpClient, DEFAULT_MCP_INIT_TIMEOUT_MS } from "../mcp-stdio-client";

const BUN = process.execPath;

/** 一个最小 MCP server：回应 initialize；可选在收到 tools/list 时退出。 */
function fakeServerScript(opts: { exitOnToolsList?: boolean; stderrBeforeInit?: string } = {}): string {
  return `
    let buf = '';
    ${opts.stderrBeforeInit ? `process.stderr.write(${JSON.stringify(opts.stderrBeforeInit)});` : ''}
    process.stdin.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.method === 'initialize') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {
            protocolVersion: '2024-11-05', capabilities: { tools: {} },
            serverInfo: { name: 'fake', version: '0.0.1' },
          }}));
        } else if (m.method === 'tools/list') {
          ${opts.exitOnToolsList ? 'process.exit(7);' : `console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [] } }));`}
        }
      }
    });
  `;
}

function makeClient(id: string, script: string, initTimeoutMs?: number): StdioMcpClient {
  return new StdioMcpClient(id, BUN, ["-e", script], {}, initTimeoutMs ? { initTimeoutMs } : undefined);
}

describe("StdioMcpClient — 挂死防护（v1.0.39 浏览器操控排查）", () => {
  it("T1 正常 server ⇒ spawnAndInit 成功（基线）", async () => {
    const c = makeClient("fake-ok", fakeServerScript());
    const r = await c.spawnAndInit();
    expect(r.ok).toBe(true);
    expect(c.isAlive()).toBe(true);
    const list = await c.request("tools/list", {});
    expect(list.ok).toBe(true);
    c.kill();
  });

  it("T2 子进程启动即退出 ⇒ 快速返回错误（含 stderr 尾巴），不挂死", async () => {
    const c = makeClient("fake-exit", "process.stderr.write('boom reason\\n'); process.exit(3);");
    const t0 = Date.now();
    const r = await c.spawnAndInit();
    expect(Date.now() - t0).toBeLessThan(5000); // 旧实现：永久挂起
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("exited");
      expect(r.error).toContain("boom reason");
    }
  });

  it("T3 活着但永不回应 ⇒ initialize 超时返回错误，进程被 kill", async () => {
    // stdin 保持打开、永不回包 —— 正是 npx 冷下载卡网络的形态。
    const c = makeClient("fake-silent", "process.stdin.resume();", 300);
    const t0 = Date.now();
    const r = await c.spawnAndInit();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("timed out after 300ms");
    expect(c.isAlive()).toBe(false); // 超时即 kill，不留半死进程
  });

  it("T4 请求发出后子进程退出 ⇒ pending 被 reject，不永久 await", async () => {
    const c = makeClient("fake-mid-exit", fakeServerScript({ exitOnToolsList: true }));
    const init = await c.spawnAndInit();
    expect(init.ok).toBe(true);
    const t0 = Date.now();
    const r = await c.request("tools/list", {});
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("exited");
  });

  it("T5 子进程已退出后再发请求 ⇒ 立即报错", async () => {
    const c = makeClient("fake-post-exit", fakeServerScript({ exitOnToolsList: true }));
    await c.spawnAndInit();
    await c.request("tools/list", {}); // 触发退出
    await new Promise((r) => setTimeout(r, 100)); // 等退出落地
    const r = await c.request("tools/list", {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("exited");
  });

  it("默认 initialize 超时是有限值（不是 Infinity / 0）", () => {
    expect(DEFAULT_MCP_INIT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(Number.isFinite(DEFAULT_MCP_INIT_TIMEOUT_MS)).toBe(true);
  });
});