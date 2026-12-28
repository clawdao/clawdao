/**
 * Tauri 命令代理 + exec steps 轮询（plan 076 W0/W3） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 为什么要拆：`launcher.ts` 一度 2235 行，把 72 条路由全塞在一个文件里
 *   ⇒ 撞仓里 800 行的硬阻断（豁免清单里写着「plan 076 W1 待拆」）
 *   ⇒ 且**路由缺一条不会有任何测试发现**（本仓只有 2 个端点族有路由级 HTTP 测试）
 *   ⇒ ⇒ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫）
 *   ⇒ **搬完之后路由集合必须一模一样**（快照 72 条不变 ⇒ 绿灯）。
 *
 * ⭐ 本模块的中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ 因为 `auth.ts` 不依赖 launcher ⇒ **无循环依赖** ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { extractExecStepsFromMessages } from '../exec-steps';
import { getOrCreateEmployeeSession } from '../pi-runtime';
import {
  commandResultToResponse,
  commandRoutingTable,
  runCommand,
} from '../commands/registry';
// ⭐ v1.0.39 / plan 186 W4 —— 诊断口径的唯一实现（纯函数 ⇒ 可单测）。
import { describeCommandObservation } from '../command-diagnostics';

export function registerTauriProxyRoutes(app: Hono) {
  // ── Exec steps polling (bug 003 fallback) ──────────────────────────
  //
  // GET /api/employee/:id/exec-steps — return structured exec steps from the
  // current employee session. The frontend polls this endpoint during a prompt
  // to get real-time execution progress, bypassing the SSE pipeline.
  app.get('/api/employee/:id/exec-steps', authMiddleware, async (c: Context) => {
    const employeeId = c.req.param('id');
    if (!employeeId) return c.json({ error: 'Missing employee id' }, 400);
    try {
      const entry = await getOrCreateEmployeeSession(employeeId, []);
      const steps = extractExecStepsFromMessages(entry.session?.messages);
      return c.json({ success: true, steps });
    } catch (err) {
      return c.json({ success: false, steps: [], error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ── Tauri command proxy ───────────────────────────────────────────────
  //
  // POST /api/tauri/:cmd — serve a Tauri command **natively** in the sidecar.
  //
  // ⭐ plan 076 W0：这条路由原先把命令转发到 `http://127.0.0.1:5292/tauri/<cmd>`，
  //   而 **Rust 侧从来没有这条路由**（`grep 'route("/tauri'` 零命中；5292 是
  //   toolbox 的端口）⇒ 这条转发**从来就不通**，web 形态下 297 个前端命令里
  //   只有 7 条兜底命令能用，其余全抛错。
  //   ⇒ 现在命令由 sidecar **自己实现**（`commands/registry.ts`），
  //     不再依赖那条不存在的通道。
  //
  // 三类结果（状态码分工见 registry.ts）：
  //   - 已实现 ⇒ 200
  //   - Tauri 原生能力（托盘/浮窗/快捷键/Updater/深链…）⇒ **503** + webMode:true
  //     （前端据此**条件隐藏**对应 UI）
  //   - 还没搬过来 ⇒ **501** + 已实现清单（这是**欠的债**，不是设计如此）
  /**
   * GET /api/tauri/commands —— ⭐ **路由表**：哪些命令由 sidecar 托管。
   *
   * plan 076 W3/W4：前端据此决定「这条命令该问 gateway 还是问 Tauri」。
   * ⇒ 这份清单由 `commands/registry.ts` 单源产出（不另维护一份）。
   */
  app.get('/api/tauri/commands', authMiddleware, (c: Context) =>
    c.json(commandRoutingTable()),
  );

  app.post('/api/tauri/:cmd', authMiddleware, async (c: Context) => {
    const cmd = c.req.param('cmd') ?? '';
    if (!cmd) return c.json({ error: 'Missing command name' }, 400);
    const args = await c.req.json<Record<string, unknown>>().catch(() => ({}));

    // ⭐⭐⭐ v1.0.39 / plan 186 W4 —— **「命令到底有没有到 sidecar」的可诊断性**。
    //
    //   真机事故（2026-12-11）：前端报
    //   `[tauri/web] Command "employee_update" timed out after 20000ms`，
    //   而 sidecar 侧**什么都查不到** —— 因为这条路由**只在失败时打日志**，
    //   成功时是**静默**的 ⇒ 「请求没到」与「到了但响应没回来」**无法区分**
    //   ⇒ 排查只能靠猜（本次最终靠 curl 实测 15ms + 连接数采样才定性）。
    //
    //   ⇒ 现在补两件事（都**只在需要时**打，不制造日志噪音）：
    //     ① 客户端**断开**（fetch 被超时/abort 掐掉）⇒ 记一行：
    //        「命令已到达并执行了，但客户端先放弃了」—— 这是本类故障的指纹。
    //     ② 命令**慢**（超过阈值）⇒ 记一行（含耗时）。
    const startedAt = Date.now();
    let clientGone = false;
    // ⚠️ `c.req.raw.signal` 在连接被关闭时 abort（Bun 实现）⇒ 用它判「客户端跑了」。
    // ⚠️ **已经 abort 的 signal 不会再派发 abort 事件** ⇒ 必须先读 `aborted`。
    const signal = c.req.raw.signal;
    if (signal?.aborted) {
      clientGone = true;
    } else {
      signal?.addEventListener('abort', () => {
        clientGone = true;
      });
    }

    const result = await runCommand(cmd, args);
    const elapsedMs = Date.now() - startedAt;

    if (result.kind === 'error') {
      console.error(`[gateway] command "${cmd}" failed: ${result.message}`);
    }
    const diagnostic = describeCommandObservation(cmd, { clientGone, elapsedMs });
    if (diagnostic) console.warn(diagnostic);
    return commandResultToResponse(c, cmd, result);
  });
}
