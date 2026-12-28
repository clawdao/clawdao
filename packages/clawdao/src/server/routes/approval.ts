/**
 * 审批闸门 + 桌面命令回报 + 向用户提问的应答通道 —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { resolveApproval, setAlwaysApprove } from '../approval-state';
import { authMiddleware } from '../auth';

export function registerApprovalRoutes(app: Hono) {
  // ── ⭐⭐⭐ v1.0.33 — 「始终授权」实时同步通道 ──────────────────────────
  //
  // POST /api/approval/always-approve — 渲染层点开/关掉 🔓 时**立刻**调用。
  //
  // ## 为什么需要它（用户实测：授权是亮的，CEO 却仍被拦）
  //
  // 原来「始终授权」只在**回合开始**时被读一次（`promptEmployee` 里
  // `setApprovalContext(...)`）⇒ 用户在回合**进行中**打开开关，
  // sidecar 毫不知情 ⇒ 本回合继续弹审批 ⇒ 连 3 次 60s 超时 ⇒ 熔断 ⇒
  // CEO 回话「请开启始终授权」—— 而按钮明明是亮的。
  //
  // 真机证据（`~/ClawDao/sessions/ceo/ceo-1792902787233-1.jsonl`）：
  //   07:09:30Z / 07:10:33Z / 07:11:36Z 三次「审批超时（60s 无响应）」
  //   08:50:25Z 新回合 ⇒ 第一次 bash **+1ms 就成功** ⇒ 新回合的授权是好的
  //
  // ⇒ 这条端点把「用户意图」实时送到 sidecar ⇒ **当前回合立刻放行**。
  //
  // ⚠️ 必须注册在 `/api/approval/:id` **之前**（静态段优先于参数段）。
  app.post('/api/approval/always-approve', authMiddleware, async (c: Context) => {
    const body = await c.req
      .json<{ sessionKey?: string; always?: boolean }>()
      .catch(() => ({}) as { sessionKey?: string; always?: boolean });
    const sessionKey = String(body.sessionKey ?? '').trim();
    if (!sessionKey) {
      return c.json({ error: 'Missing sessionKey' }, 400);
    }
    if (typeof body.always !== 'boolean') {
      return c.json({ error: 'Missing always (boolean)' }, 400);
    }
    setAlwaysApprove(sessionKey, body.always);
    console.log(
      `[approval-gate] always-approve for ${sessionKey}: ${body.always ? 'ON' : 'OFF'}`,
    );
    return c.json({ success: true, sessionKey, always: body.always });
  });

  // ── Approval gate decision channel ──────────────────────────────────
  //
  // POST /api/approval/:id — the renderer's answer to an `approval_required`
  // bus event emitted by extensions/approval-gate.ts. Resolves the pending
  // gate Promise so the intercepted tool call either proceeds (approved)
  // or is blocked before execution (denied / timeout). 404 when the id is
  // unknown or already resolved (e.g. the 60s timeout fired first).
  app.post('/api/approval/:id', authMiddleware, async (c: Context) => {
    const approvalId = c.req.param('id') ?? '';
    if (!approvalId) {
      return c.json({ error: 'Missing approval id' }, 400);
    }
    const body = await c.req
      .json<{ approved?: boolean; reason?: string }>()
      .catch(() => ({}) as { approved?: boolean; reason?: string });
    const ok = resolveApproval(approvalId, {
      approved: body.approved === true,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
    });
    // ponytail: idempotent — duplicate POST (SSE replay / 60s timeout-first /
    // double-mount) returns 200 with `idempotent: true` instead of 404 so the
    // renderer never logs a 404 for a previously-handled approval. Real first
    // hit still returns `{success: true}`.
    if (!ok) {
      return c.json({ success: true, idempotent: true });
    }
    return c.json({ success: true });
  });

  // ── Ask-user-question answer channel (Plan 047 W8) ─────────────────────
  //
  // POST /api/desktop-command/result — 桌面端执行完 `create-employee-request`
  // 之后的结果回填。Resolves the Promise that `create-employee.ts` awaits.
  //
  // ⚠️ v1.0.33：这条路由存在的原因，是实施期核实发现
  // **sidecar → 5292 的 Tauri 代理根本不存在**（5292 是 toolbox，
  // Rust 侧没有 /tauri 路由）⇒ 只能走 ws bus 往返，与 ask-user-question 同构。
  //
  // 404 = callId 未知 / 已超时（桌面那边 Modal 已经走掉了，幂等忽略）。
  app.post('/api/desktop-command/result', authMiddleware, async (c: Context) => {
    const body = await c.req
      .json<{ callId?: string; result?: unknown }>()
      // ⚠️ v1.0.33：`.catch(() => ({}))` 会把类型收窄成 `{}`
      //   ⇒ 下面读 `body.callId` / `body.result` 全是 TS2339。
      //   ⇒ 兜底值补上同一个类型（行为不变，只是类型对齐）。
      .catch(() => ({}) as { callId?: string; result?: unknown });
    const callId = String(body.callId ?? '').trim();
    if (!callId) return c.json({ error: 'Missing callId' }, 400);
    if (!body.result || typeof body.result !== 'object') {
      return c.json({ error: 'Missing result' }, 400);
    }
    // ⭐⭐ v1.0.34 / plan 086 W1 —— 回执**完整**转发（白名单投影）。
    //
    // ⚠️ 旧实现手抄了 4 个字段（ok, id, name, error）⇒ `errorCode` /
    //   `method` / `path` / `manualDownloadUrl` 被**静默丢掉** ⇒
    //   `install_app` 的两个错误分支永远不命中、安装方式文案恒为「下载源码包」。
    // ⇒ 现在字段集来自 `DESKTOP_COMMAND_RESULT_FIELDS`（唯一真相源），
    //   未知字段仍然丢弃（白名单，G-3）。
    const { submitDesktopCommandResult, normalizeDesktopCommandResult } = await import(
      '../extensions/desktop-command'
    );
    const ok = submitDesktopCommandResult(callId, normalizeDesktopCommandResult(body.result));
    return c.json({ ok });
  });

  // POST /api/ask-user-question/answer — the renderer's reply to an
  // `ask:user-question` bus event emitted by
  // extensions/ask-user-question.ts. Resolves the per-call Promise that
  // execute() is awaiting; 404 when the callId is unknown or already
  // timed out (the FE Modal already moved on).
  app.post('/api/ask-user-question/answer', authMiddleware, async (c: Context) => {
    const body = await c.req
      .json<{
        callId?: string;
        answer?: {
          kind?: string;
          labels?: string[];
          text?: string;
        };
      }>()
      .catch(() => ({}) as { callId?: string; answer?: { kind?: string; labels?: string[]; text?: string } });
    const callId = String(body.callId ?? '').trim();
    if (!callId) {
      return c.json({ error: 'Missing callId' }, 400);
    }
    const a = body.answer;
    if (!a || typeof a !== 'object') {
      return c.json({ error: 'Missing answer' }, 400);
    }
    const { submitAnswer } = await import('../extensions/ask-user-question');
    let ok = false;
    if (a.kind === 'options' && Array.isArray(a.labels)) {
      ok = submitAnswer(callId, { kind: 'options', labels: a.labels.map(String) });
    } else if (a.kind === 'custom' && typeof a.text === 'string') {
      ok = submitAnswer(callId, { kind: 'custom', text: a.text });
    } else if (a.kind === 'cancelled') {
      ok = submitAnswer(callId, { kind: 'cancelled' });
    } else if (a.kind === 'timeout') {
      // v1.0.30 — the Modal's countdown hit zero while the user was away.
      // Resolves to exactly what the sidecar's own timer would have
      // produced (the recommended option), so the two paths are
      // idempotent: whichever fires first wins, and the loser's POST just
      // gets a harmless 404.
      ok = submitAnswer(callId, { kind: 'timeout' });
    } else {
      return c.json({ error: 'Invalid answer.kind' }, 400);
    }
    if (!ok) {
      return c.json({ error: 'Unknown or expired callId' }, 404);
    }
    return c.json({ success: true });
  });

  /**
   * GET /api/ask-user-question/pending —— **待答问题清单**（v1.0.37 / plan 147）。
   *
   * ## 为什么必须有它
   *
   * 弹窗事件只走「提问所在会话」的 SSE，而桌面端只为**当前打开的会话**
   * 持有订阅 ⇒ 用户不在那个会话 ⇒ **收不到** ⇒ 前端**不知道**有个问题
   * 在等他 ⇒ 员工只能退化成「在正文里手写选项」（真机 2026-11-24）。
   *
   * ⇒ 这里给出**全局**清单 ⇒ 前端据此
   *   ① 在「员工 Tab / 应用分组 / 会话标题」上逐级显示「有问题需要回答」；
   *   ② 把弹窗补画出来（复用同一个队列，不新增弹窗 UI）。
   *
   * ⭐ 清单里的 `callId` 就是弹窗的 callId ⇒ 前端提交答案仍走
   *   `POST /api/ask-user-question/answer`（**同一套机制**）。
   */
  app.get('/api/ask-user-question/pending', authMiddleware, async (c: Context) => {
    const { listPendingQuestions } = await import('../extensions/ask-user-question');
    return c.json({ questions: listPendingQuestions() });
  });

  // plan 159 — web 回传「选中的组织 daoId」，resolve select_tenant 的阻塞 Promise。
  // 与 ask-user-question/answer 同构；callId 未知/已超时 → 404（幂等）。
  app.post('/api/select-org/answer', authMiddleware, async (c: Context) => {
    const body = await c.req
      .json<{ callId?: string; answer?: { kind?: string; daoId?: string; daoName?: string } }>()
      .catch(() => ({}) as { callId?: string; answer?: { kind?: string; daoId?: string; daoName?: string } });
    const callId = String(body.callId ?? '').trim();
    if (!callId) return c.json({ error: 'Missing callId' }, 400);
    const a = body.answer;
    if (!a || typeof a !== 'object' || typeof a.kind !== 'string') {
      return c.json({ error: 'Missing answer' }, 400);
    }
    const { submitAnswer } = await import('../extensions/select-tenant');
    let ok = false;
    if (a.kind === 'selected' && typeof a.daoId === 'string' && a.daoId.trim()) {
      ok = submitAnswer(callId, {
        kind: 'selected',
        daoId: a.daoId.trim(),
        daoName: typeof a.daoName === 'string' ? a.daoName.trim() : a.daoId.trim(),
      });
    } else if (a.kind === 'cancelled') {
      ok = submitAnswer(callId, { kind: 'cancelled' });
    } else if (a.kind === 'timeout') {
      ok = submitAnswer(callId, { kind: 'timeout' });
    } else {
      return c.json({ error: 'Invalid answer.kind' }, 400);
    }
    if (!ok) return c.json({ error: 'Unknown or expired callId' }, 404);
    return c.json({ success: true });
  });

  /**
   * MCP tools list —— ⭐ 2026-10-22 / plan 076 W4：**从占位改成真实实现**。
   *
   * ## 为什么原来能挂着占位
   *
   * 旧实现恒返回 `{ tools: [], total: 0, note: 'MCP tools will be populated in Sub-Plan F-2' }`
   * ⇒ 浏览器形态下「MCP 工具列表」永远是空的。
   * ⭐ 但**能力早就有了**：`commands/mcp.ts` 里有完整的 stdio MCP 客户端
   * （`mcp_start_server` / `mcp_list_servers` / `mcp_list_tools` / `mcp_call_tool`）
   * ⇒ 这条路由只是**没接上**。
   *
   * ## 现在的行为
   *
   * 遍历**正在运行**的 MCP 服务器 ⇒ 逐个 `tools/list` ⇒ 汇总。
   * ⭐ 单个服务器失败**不影响**其它服务器（返回它能拿到的）。
   */
}
