/**
 * 员工会话：工具清单 + 发起 prompt（plan 039 / plan 076 W3） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { type EmployeePromptRequest, type EmployeePromptResponse } from '../pi-runtime';
import { waitForSubscriber } from '../gateway-net';
import { logger } from '../logger';
import { getEmployeeEntry, promptEmployee } from '../pi-runtime';
// ⭐ v1.0.34 —— prompt 失败 → HTTP 状态 / body 的唯一映射（422 vs 500）。
import { failureHttpResponse } from '../assistant-failure';
// ⭐ v1.0.33 / fix-53 —— 会话 key 的唯一构造入口（派工 = 任务级会话）。
import { employeeSessionKeyOf } from '../session-identity';
import { withKeepalive } from '../http-keepalive';
// ⭐⭐ v1.0.34 / plan 105 W5 —— sidecar 侧的 prompt **硬上限**（防绕过 FE）。
import { applyPromptHardLimit } from '../prompt-limit';
// ⭐⭐ v1.0.35 / plan 126 W4 —— 老板页 issueMode 接线（令牌只进 sidecar 内存）。
import { getLease } from '../issue-agent/lease';
import { issueAgentClientFromCredentials } from '../issue-agent/client';

/**
 * ⭐⭐ v1.0.35 / plan 126 W4 —— **老板页 `issueMode` 接线**（C2：令牌不出渲染进程）。
 *
 * ## 契约（两端共用，服务端侧是真相源）
 *
 * - web → sidecar 的回合请求带 `issueMode: true` + `publicNo`（**只有编号**）；
 * - **sidecar 自己**查租约登记表 ⇒ 命中才注入 `issueToolContext`；
 * - ⇒ `tool-gating.ts` 才会放行 `ISSUE_TOOLS`（`issue_comment` / `issue_request_close` …）。
 *
 * ## ⛔ 三条红线（守卫 S2）
 *
 * 1. **`issueToolContext` 绝不由 web 传入** —— 它含**明文租约令牌** ⇒ 经过渲染进程
 *    就等于把「可提权到 issue 写操作」的凭据交到前端 ⇒ **无条件丢弃**。
 * 2. **普通会话永远拿不到 issue 工具** —— 必须**同时**满足：显式 `issueMode === true`
 *    + 带 `publicNo` + **sidecar 自己的登记表命中**。三条缺一 ⇒ 走普通会话。
 * 3. **判据不在客户端** —— 这里查的是**本机租约登记表**（sidecar 内存/磁盘里的事实），
 *    不是「这条能不能领 / 有没有到点」那种服务端判据。
 *
 * @returns 注入到 `promptEmployee` 请求里的字段（**空对象 = 普通会话**）。
 */
export function resolveIssueTurnContext(body: Record<string, unknown>): {
  issueMode?: true;
  issueToolContext?: {
    client: ReturnType<typeof issueAgentClientFromCredentials>;
    publicNo: string;
    leaseToken: string;
  };
} {
  // ① ⛔ web 传来的 `issueToolContext` **一律丢弃**（令牌不许经过渲染进程）。
  if (body.issueToolContext !== undefined) {
    logger.warn(
      { publicNo: body.publicNo ?? null },
      '[gateway] dropped client-provided issueToolContext (tokens must stay in sidecar)',
    );
  }
  // ② 只有**显式** `issueMode === true` 才继续（不许默认开 / 全局开）。
  if (body.issueMode !== true) return {};
  // ③ 必须带编号（只有编号，没有令牌）。
  const publicNo = String(body.publicNo ?? '').trim();
  if (!publicNo) return {};
  // ④ sidecar 自己的租约登记表命中 ⇒ 注入工具上下文（**明文令牌只进 sidecar 内存**）。
  const lease = getLease(publicNo);
  if (!lease) return {};
  try {
    return {
      issueMode: true,
      issueToolContext: {
        client: issueAgentClientFromCredentials(),
        publicNo,
        leaseToken: lease.leaseToken,
      },
    };
  } catch {
    // 没配对 ⇒ 没有设备令牌 ⇒ 租约内写操作发不出去 ⇒ 如实降级成普通会话。
    return {};
  }
}

export function registerEmployeeRoutes(app: Hono) {
  app.get('/api/employee/:id/tools', authMiddleware, async (c: Context) => {
    const employeeId = c.req.param('id');
    if (!employeeId) {
      return c.json({ error: 'Missing employee id' }, 400);
    }
    try {
      const entry = getEmployeeEntry(employeeId);
      // ponytail: never 500 just because no prompt has materialised a session yet —
      // FE polls this endpoint on page load. Empty array = "no tools known yet".
      if (!entry) return c.json({ tools: [] });
      // plan 039 — `activeToolNames` is the runtime-snapshotted
      // active set (captured on every `promptEmployee` call when
      // `setActiveToolsByName` is invoked). `null` means no
      // prompt has been issued yet → surface all tools as
      // `active: true` (matches the "no gating" default).
      const activeSet = new Set(entry.activeToolNames ?? []);
      const allTools = entry.session.getAllTools();
      const { getToolKind } = await import('../tool-gating');
      const tools = allTools.map((t: { name: string; description?: string }) => {
        const kind = getToolKind(t.name);
        const out: {
          name: string;
          kind: 'native' | 'extension' | 'mcp';
          serverId?: string;
          description?: string;
          active: boolean;
        } = {
          name: t.name,
          kind,
          active: entry.activeToolNames === null ? true : activeSet.has(t.name),
        };
        if (kind === 'mcp') {
          // mcp__playwright__navigate → serverId = "playwright"
          const parts = t.name.split('__');
          if (parts.length >= 3) out.serverId = parts[1];
        }
        if (t.description) out.description = t.description;
        return out;
      });
      return c.json({ tools });
    } catch (err) {
      // plan 039 — never 500 on this path. The CEO 老板页 uses
      // the response to render a passive "extension tools"
      // badge; a 5xx would render an empty badge and the user
      // can't tell why. Log + return empty list with 200.
      logger.error({ err, employeeId }, 'failed to list employee tools');
      return c.json({ tools: [] });
    }
  });

  // Employee prompt — auth required
  app.post('/api/employee/:id/prompt', authMiddleware, async (c: Context) => {
    const employeeId = c.req.param('id');
    if (!employeeId) {
      return c.json({ error: 'Missing employee id' }, 400);
    }
    const body = await c.req.json<EmployeePromptRequest>();
    if (!body.prompt || typeof body.prompt !== 'string') {
      return c.json({ error: 'Missing or invalid "prompt" field' }, 400);
    }

    // ⭐⭐⭐ v1.0.34 / plan 105 W5 —— **sidecar 侧的最后一道 prompt 闸**。
    //
    // 为什么 FE 那道不够（FE 已有 `services/chat/promptBudget.ts`）：
    //   `POST /api/employee/:id/prompt` 是**公开 HTTP 端点**（只需 token）
    //   ⇒ CLI / 脚本 / 第三方客户端 / 旧版 FE 都能**绕过 FE 出口**直接 POST。
    //   `gateway_prompt`（Rust IPC 代理）同样不经过 FE 出口 ⇒ 也能绕。
    //
    // 真机 2026-11-10 10:22 就是这个洞的证据：
    //   一张 578KB 的图 ⇒ `promptChars=788833` ⇒ 7 条并发回合压死 sidecar。
    //
    // ⚠️ 这里**截断**而不是拒绝（413）：
    //   拒绝会让「客户端版本旧 ⇒ 整个功能不可用」；
    //   截断保底可用（最坏是模型少看一段尾巴，而不是整轮失败）。
    const promptOriginalChars = body.prompt.length;
    const limited = applyPromptHardLimit(body.prompt);
    if (limited.stripped > 0 || limited.truncated) {
      // ⚠️ 必须**看得见**：这类载荷异常就是事故的前兆（真机那次若早有这条日志，
      //   能省一整轮排查）。
      logger.warn(
        {
          employeeId,
          strippedDataUrls: limited.stripped,
          truncated: limited.truncated,
          promptOriginalChars: limited.originalChars,
          promptFinalChars: limited.finalChars,
        },
        '[gateway] prompt hard limit applied',
      );
      body.prompt = limited.text;
    }
    // ponytail: route prompt diagnostics through pino so they land in the
    // log file too — `console.*` only reaches the inherited terminal, which
    // is invisible when the sidecar is launched by the Tauri parent. Without
    // this every 500 from promptEmployee is a black box (the FE only sees
    // the bare "Internal Server Error" line and the rendered `[Gateway] ...`
    // toast has no follow-up). Log length / flag context, never prompt text.
    //
    // Bug 004-006 — also log the renderer-pinned model so the FE / sidecar
    // mismatch (empty auth.json + no model pin) shows up immediately in
    // grep instead of as a vague "No API key found" 500.
    // 侧写合成后的提示词长度（角色段 + 空间段 + FE 提示词）—— 真机「发出去的那份」。
    // ⭐ v1.0.38 / plan 166 W1-8 —— **必须把空间段算进去**，否则量具对新段失明
    // （AGENTS.md 膨胀事故的同款病：量具不含新段 ⇒ 报「达标」而实际已超）。
    const effectivePromptChars = (() => {
      try {
        const { buildRoleSectionFor } = require('../prompt/system-prompt') as typeof import('../prompt/system-prompt');
        const { resolveSpaceSection } = require('../prompt/space-section') as typeof import('../prompt/space-section');
        const role = buildRoleSectionFor(employeeId);
        const space = resolveSpaceSection(body.cwd);
        const fe = (body.systemPrompt ?? '').trim();
        return (role ? role.length + 2 : 0) + (space ? space.length + 2 : 0) + fe.length;
      } catch {
        return null;
      }
    })();

    logger.info(
      {
        employeeId,
        promptChars: body.prompt?.length ?? 0,
        // ⭐⭐ v1.0.34 / plan 105 W5 —— **原长**（截断前）。
        //
        // ⚠️ 为什么必须**单独记**：上面的 `promptChars` 记的是**截断后**的长度
        //   ⇒ 一旦 sidecar 这道闸生效，异常载荷会被记录成「正常长度」
        //   ⇒ **量具失明**（事故最关键的证据 `promptChars=788833` 就没了）。
        // ⇒ 原长是「载荷异常」的**权威信号**，必须始终可见。
        promptOriginalChars,
        promptLimitApplied: promptOriginalChars !== (body.prompt?.length ?? 0),
        // ⭐ v1.0.32 / plan 071 W2 —— **量具修正**。
        //
        // 此前这里记的是 `body.systemPrompt?.length` —— 那个对象**会被丢弃**
        // （sidecar 拼自己的角色段 + SDK 的 sections）⇒ 075 的「≤9,000 字符」
        // 闸门量的是空气 ⇒ 瘦身「全绿」但真机 prompt 仍是 151,447 字符。
        //
        // 现在记**真正发出去的两段**：
        //   ① 侧写合成的提示词（角色段 + FE 提示词）
        //   ② SDK 注入的 sections（preamble/project_context/skills/cwd）
        // ⇒ 「token 优化到底有没有生效」从此有据可查。
        systemPromptChars: body.systemPrompt?.length ?? 0,
        effectivePromptChars: effectivePromptChars ?? null,
        hasSystemPromptOverride: Boolean(body.systemPromptOverride),
        // ⚠️ v1.0.33 / plan 053 §3.10：**删掉 toolsCount**。
        // 它记的是 `body.tools`，而渲染层从 v1.0.29 起就把该字段改名为
        // `UNUSED_LEGACY_FIELD`（见 ceo-chat-service.ts 的注释）——
        // 真实工具走 Pi 的 extensionFactories，与它无关。
        // ⇒ 这个字段**恒为 0**，却长得像个真实工具数，排障时会持续误导人
        //   （本次事故排查就被它绊过一次）。
        //
        // 真实激活工具数要从 pi-runtime 的 `entry.activeToolNames` 取，
        // 它由每次 prompt 的 `computeActiveTools` 写入；真实工具调用数由
        // 渲染层的 `[ceo-turn] tool_call:` 日志给出。
        legacyToolsFieldPresent: body.tools !== undefined,
        cwd: body.cwd ?? null,
        modelProvider: body.modelProvider ?? null,
        modelName: body.modelName ?? null,
        // v1.0.27-pi bug 022 — trace the streamingBehavior choice so we
        // can confirm a followUp retry hit the SDK's queue path vs a
        // throw path. Without this the log just says "prompt succeeded"
        // and we can't tell whether the FE retry actually engaged.
        streamingBehavior: body.streamingBehavior ?? null,
        // ⭐ v1.0.33 / fix-31 — 记录**本回合请求里带过来的授权态**。
        //
        // 为什么加这个字段（取证盲点）：
        //   「用户说授权开了，sidecar 却还在拦」时，**唯一**能一锤定音的证据
        //   就是「这次请求里 alwaysApprove 到底是 true 还是 false」。
        //   之前这个字段**根本没进日志** ⇒ 只能靠 JSONL 反推（本次排查就吃了这个亏）。
        //   ⇒ 从此不必再猜。
        alwaysApprove: body.alwaysApprove ?? null,
      },
      `[gateway] POST /api/employee/${employeeId}/prompt`,
    );
    // See CEO prompt — same SSE race mitigation.
    //
    // ⭐ v1.0.33 / fix-53 —— **必须与 `promptEmployee` 用同一个 key**：
    //   派工带 `sessionId` 时事件发到 `clawdao:employee:<id>:<sid>`；
    //   这里若还用历史 key ⇒ 等的是一个没人订阅的 topic ⇒ SSE 帧全丢
    //   （表现：派工会话里「什么都不显示」）。
    await waitForSubscriber(employeeSessionKeyOf(employeeId, body.sessionId), 250);

    // ⭐⭐⭐ v1.0.33 fix-23 —— 长回合的响应**必须持续写字节**。
    //
    // 原来这里是 `await promptEmployee(...)` 然后 `c.json(result)`：
    // ⇒ **整个回合期间响应体一个字节都不写** ⇒ 调用方（sidecar 的 `postSelf`）
    //   的 socket **全程空闲** ⇒ Bun 的 fetch **空闲超时**必然在配的 `timeout`
    //   处砍断（fix-21 把它从 360s 抬到 30min ⇒ 30 分钟以上的回合照样全丢，
    //   用户实测报「gateway_prompt: request failed: The operation timed out.」）。
    //
    // ⇒ 现在：回合进行中每 15s 往响应体写 1 个空格（心跳）⇒ socket 永不空闲
    // ⇒ 空闲超时永不触发 ⇒ **回合时长不再被任何魔法数字限制**。
    //
    // ⚠️ 状态码契约：
    //   - **快速通道**（回合在首个心跳窗口内结束）⇒ 一字不变（失败仍 500 + {error}）。
    //   - **慢通道**（已过窗口 ⇒ 状态码已提交为 200）⇒ 失败信息只能进 body
    //     （`{ success:false, error }`）⇒ 消费方按 `success` 字段判失败。
    const run = (async (): Promise<
      | { ok: true; result: EmployeePromptResponse }
      | { ok: false; error: string }
    > => {
      try {
        // ⭐⭐⭐ fix-43 —— **客户端断连信号**。
        //
        // ⚠️ 旧实现：前端 abort 掉 fetch 后，**服务端完全不知道**
        // ⇒ 回合继续跑（真机实测：员工回合跑满 20 分钟）
        // ⇒ 而这个 HTTP 请求仍然挂着 ⇒ 「服务端那个挂起的请求仍挂着」。
        //
        // ⇒ 现在把 `c.req.raw.signal` 传下去 ⇒ 客户端一断，服务端立刻
        //   ① 中止该会话的回合；② **结算**这个请求（立刻返回，不再挂着）。
        // ⭐⭐ v1.0.35 / plan 126 W4 —— 老板页 issue 回合的接线（见 resolveIssueTurnContext）。
        //
        // ⚠️ 顺序很重要：web 带来的 `issueMode` / `issueToolContext` **先剥掉**，
        //   再由 sidecar 自己的租约登记表决定要不要重新给一份 ⇒
        //   渲染进程**永远**碰不到租约令牌（守卫 S2），
        //   而且「普通会话拿到 issue 工具」在结构上**不可能**（守卫 S2 的另一半）。
        const issueTurn = resolveIssueTurnContext(body as unknown as Record<string, unknown>);
        const {
          issueToolContext: _clientProvidedContext,
          issueMode: _clientProvidedMode,
          ...restBody
        } = body as unknown as Record<string, unknown> & {
          issueToolContext?: unknown;
          issueMode?: unknown;
        };
        const result = await promptEmployee(employeeId, {
          ...restBody,
          ...issueTurn,
          ...(c.req.raw.signal ? { signal: c.req.raw.signal } : {}),
        } as EmployeePromptRequest);
        logger.info({ employeeId, success: result.success }, '[gateway] promptEmployee returned');
        if (!result.success) {
          logger.error({ employeeId, err: result.error }, '[gateway] employee prompt failed');
          console.error('[gateway] employee prompt failed:', employeeId, result.error);
        }
        return { ok: true, result };
      } catch (unhandledErr) {
        const msg = unhandledErr instanceof Error ? unhandledErr.message : String(unhandledErr);
        const stack = unhandledErr instanceof Error ? unhandledErr.stack : undefined;
        logger.error({ employeeId, err: msg, stack }, '[gateway] UNHANDLED employee prompt exception');
        console.error('[gateway] UNHANDLED employee prompt exception:', employeeId, msg);
        return { ok: false, error: 'Internal server error' };
      }
    })();

    const outcome = await withKeepalive(run, {
      toBody: (out) => JSON.stringify(out.ok ? out.result : { success: false, error: out.error }),
    });

    if (outcome.kind === 'streaming') {
      // 已过心跳窗口 ⇒ 状态码已提交（200）⇒ 用 chunked 流把心跳与最终 body 送出去。
      // ⚠️ body 以空格开头（心跳字节）⇒ `JSON.parse()` 对前后空白宽容 ⇒ 消费方零改动。
      return new Response(outcome.stream, {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    const out = outcome.value;
    if (!out.ok) return c.json({ error: out.error }, 500);
    if (!out.result.success) {
      // ⭐ v1.0.34 —— 「模型不支持对话」不是平台故障，别用 500 掩盖它。
      //
      // 现场（2026-11 用户实测）：CEO 模型被绑到 Ollama 的
      // `x/flux2-klein:latest`（图像生成）⇒ provider 400
      // `does not support chat` ⇒ 这里统一包成 500 ⇒ 用户只能看到
      // "Gateway error: 500 Internal Server Error"。
      //
      // ⇒ 映射收在 `failureHttpResponse()`（唯一实现）：已知可归因时 422 +
      //   `model_not_chat_capable`；其它失败（provider 报错 / 截断）保持 500。
      const failure = failureHttpResponse(out.result);
      return c.json(failure.body, failure.status);
    }
    return c.json(out.result);
  });

  // v1.0.27-pi — plan 23 stage 5+ (ponytail). Removed the
  // duplicate memory-only `listSessions()` route that was overriding the
  // disk-based handler below, causing sessions to disappear after reload.
  // Backed by `SessionManager.list()` so renaming / compaction / forking
  // just work.
}
