/**
 * 完整 Pi SessionManager API（v1.0.27-pi plan 19 stage 3） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { appendSessionMessage, cloneSession, compactSession, exportSession, forkSession, getSessionBranch, getSessionDir, getSessionModelContextWindow, getSessionTree, recordModelChange } from '../pi-runtime';
import { readSessionTokenStats, readTokenCount, resolveSessionFile } from '../token-count';
import { busPublish } from '../ws-bus';
import { statSync } from 'node:fs';

export function registerSessionManagerRoutes(app: Hono) {
  // ── v1.0.27-pi — plan 19 stage 3: full Pi SessionManager API ─────────────
  //
  // Wraps the SDK's `createBranchedSession / newSession({parentSession}) /
  // appendCompaction / getTree / getBranch / appendModelChange /
  // appendLabelChange` behind `/api/sessions/:key/{fork,clone,compact,
  // tree,branch,model,label,export}`. The FE consumes these to implement
  // the `/fork /clone /compact /tree /model /label /export` slash
  // commands without bespoke JS code (plan 19 §3).
  //
  // All routes return 404 when the session file is missing and 400 when
  // required fields are absent — both are easy to surface as toast
  // notifications in the renderer.

  app.post('/api/sessions/:key/fork', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{ leafId?: string }>();
    const leafId = String(body.leafId ?? '').trim();
    if (!leafId) return c.json({ error: 'Missing or invalid "leafId" field' }, 400);
    const newKey = await forkSession(sessionKey, leafId);
    if (!newKey) return c.json({ error: `Cannot fork ${sessionKey} at ${leafId}` }, 404);
    return c.json({ success: true, sessionKey, newSessionKey: newKey });
  });

  app.post('/api/sessions/:key/clone', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const newKey = await cloneSession(sessionKey);
    if (!newKey) return c.json({ error: `Session ${sessionKey} not found on disk` }, 404);
    return c.json({ success: true, sessionKey, newSessionKey: newKey });
  });

  app.post('/api/sessions/:key/compact', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{ summary?: string; firstKeptEntryId?: string; tokensBefore?: number }>();
    const summary = String(body.summary ?? '').trim();
    const firstKeptEntryId = body.firstKeptEntryId ? String(body.firstKeptEntryId) : null;
    const tokensBefore = Number(body.tokensBefore ?? 0);
    if (!summary) return c.json({ error: 'Missing or invalid "summary" field' }, 400);
    if (!firstKeptEntryId) return c.json({ error: 'Missing or invalid "firstKeptEntryId" field' }, 400);
    const ok = await compactSession(sessionKey, summary, firstKeptEntryId, tokensBefore);
    if (!ok) return c.json({ error: `Cannot compact ${sessionKey}` }, 400);
    return c.json({ success: true, sessionKey });
  });

  app.post('/api/sessions/:key/model', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{ provider?: string; modelId?: string }>();
    const provider = String(body.provider ?? '').trim();
    const modelId = String(body.modelId ?? '').trim();
    if (!provider || !modelId) {
      return c.json({ error: 'Missing or invalid "provider"/"modelId" fields' }, 400);
    }
    const ok = await recordModelChange(sessionKey, provider, modelId);
    if (!ok) return c.json({ error: `Cannot record model change for ${sessionKey}` }, 400);
    return c.json({ success: true, sessionKey, provider, modelId });
  });

  // Plan 048 W4 — live token count for the chat-input pill.
  // Polled every 5s by TokenUsageStrip.
  //
  // v1.0.33 — 响应里同时给出三样口径，避免前端自己猜：
  //   - `contextTokens`  provider 权威口径的当前上下文占用
  //                     （= 最后一次响应的 usage.totalTokens）。
  //   - `estimatedTokens` 文件估算（provider 还没回过话时的冷启动值）。
  //   - `cumulative*`    会话累计消耗（用户要的「总消耗的 token」）。
  //   - `contextWindow`  模型真实窗口（前端不再用 1,000,000 兜底）。
  app.get('/api/sessions/:key/archives', authMiddleware, async (c: Context) => {
    // v1.0.33 / plan 074 W3 —— 列出被轮转裁掉的会话历史归档。
    // 轮转只把「已被 compaction 取代的死历史」移出活动文件 ⇒ 用户仍然
    // 能在这里找回原文（归档**不删**）。
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const file = resolveSessionFile(sessionKey, getSessionDir());
    const { listSessionArchives } = await import('../session-rotation');
    const archives = listSessionArchives(file).map((p) => {
      let bytes = 0;
      try {
        bytes = statSync(p).size;
      } catch {
        /* 文件可能已被手工删掉 */
      }
      return { path: p, bytes };
    });
    return c.json({ sessionKey, archives });
  });

  app.get('/api/sessions/:key/token-count', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const file = resolveSessionFile(sessionKey, getSessionDir());
    const r = readSessionTokenStats(file);
    // ponytail: 诊断 log（2026-09-07 起按需开）。5s 轮询每次打一行 → stdout
    // 刷屏，用户反馈影响观察；已默认关闭，设 CLAWDAO_DEBUG=1 再开。
    // 排查 token 问题时看 `[token-count] sessionKey=… file=… result=…`，
    // 一眼分辨是 (a) sessionKey 不匹配 → resolve 出错的文件路径，
    //        还是 (b) 文件存在但为空 → readTokenCount 返回 0,
    //        还是 (c) 文件不存在 → 走 exists:false 分支。
    if (process.env.CLAWDAO_DEBUG) {
      console.log(`[token-count] sessionKey=${sessionKey} file=${file} result=${r ? JSON.stringify(r) : 'null'}`);
    }
    if (!r) {
      // ponytail: cold-start 是合法状态，不是错误。新会话在 `createSession` 后到
      // 第一次 prompt 落地之间 JSONL 文件还不存在（pi-runtime 通过 `appendSessionMessage`
      // 写第一条 entry 才会落盘，见 pi-runtime.ts:1842）。再返 404 会让前端
      // 5s 一次 console error 刷屏；改成 200 + exists:false 让前端 setUsage({0,0})
      // 静默显示 "消耗 0 / 0%"，第一次 prompt 响应后下一次轮询就会拿到真实数字。
      return c.json({
        sessionKey,
        chars: 0,
        tokens: 0,
        estimatedTokens: 0,
        contextTokens: null,
        cumulativeInputTokens: 0,
        cumulativeOutputTokens: 0,
        cumulativeTotalTokens: 0,
        lastEntryId: null,
        exists: false,
      });
    }
    // 真实窗口：同一个来源（侧写的模型解析），前端不再需要自己猜。
    let contextWindow: number | null = null;
    try {
      const { getSessionModelContextWindow } = await import('../pi-runtime');
      const info = await getSessionModelContextWindow(sessionKey);
      contextWindow = info?.contextWindow ?? null;
    } catch {
      contextWindow = null;
    }
    return c.json({
      sessionKey,
      chars: r.chars,
      tokens: r.contextTokens ?? r.estimatedTokens,
      estimatedTokens: r.estimatedTokens,
      contextTokens: r.contextTokens,
      cumulativeInputTokens: r.cumulativeInputTokens,
      cumulativeOutputTokens: r.cumulativeOutputTokens,
      cumulativeTotalTokens: r.cumulativeTotalTokens,
      cumulativeCacheReadTokens: r.cumulativeCacheReadTokens ?? 0,
      lastEntryId: r.lastEntryId,
      contextWindow,
      exists: true,
    });
  });

  // v1.0.32 — Plan 049 follow-up: live model contextWindow for the
  // token-usage pill. Returns the in-memory session's bound model's
  // real `contextWindow` (same source `maybeAutoCompact` reads at
  // prompt time) so the pill's percent display matches the engine
  // exactly.
  app.get('/api/sessions/:key/model', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    try {
      const { getSessionModelContextWindow } = await import('../pi-runtime');
      const info = await getSessionModelContextWindow(sessionKey);
      // ponytail: "no bound model yet" is a legitimate cold start (session
      // file not created until the first prompt lands a model_change entry),
      // not an error — same call the `/token-count` route above already made.
      // A 404 here made the FE's poll log a red console error on every tick.
      // `fetchSessionContextWindow` reads a non-numeric `contextWindow` as
      // "unknown" and keeps its 1M default, so the shape stays compatible.
      if (!info) {
        return c.json({ sessionKey, provider: null, modelId: null, contextWindow: null });
      }
      return c.json({ sessionKey, ...info });
    } catch (err) {
      console.error('[gateway] get session model failed:', err);
      return c.json({
        error: err instanceof Error ? err.message : String(err),
      }, 500);
    }
  });

  // Plan 048 W4 — manual compact triggered by the FE's Modal.
  // Caller provides contextWindow so we can compute tokensBefore/After
  // and emit a `session.compacted` bus event with both numbers (the
  // TokenUsageStrip re-polls immediately and shows the new %).
  app.post('/api/sessions/:key/compact-now', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{ summary?: string; contextWindow?: number }>();
    // v1.0.33 / plan 075 W2 —— **没传 contextWindow 就自己查**。
    //
    // 为什么要查：`contextWindow` 只在**降级折叠**路径上用（预算式保留多少
    // token）。调用方若传错（太大）⇒ 折叠后几乎没压；传 1M 兜底更是错的。
    // 而 `/compact` 斜杠命令（FE 侧）**不知道**当前模型的真实窗口
    // ⇒ 让侧写按「会话当前绑定的模型」自己解析更准（同一个来源：
    // `getSessionModelContextWindow`，与自动压缩用的是同一份真值）。
    let contextWindow = Number(body.contextWindow);
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
      const info = await getSessionModelContextWindow(sessionKey);
      contextWindow = info?.contextWindow ?? 1_000_000;
    }
    contextWindow = Math.max(1, Math.floor(contextWindow));

    const file = resolveSessionFile(sessionKey, getSessionDir());
    const before = readTokenCount(file);
    if (!before) {
      return c.json({ error: `Session ${sessionKey} not found or empty` }, 404);
    }

    // ── v1.0.33：委托 Pi SDK 压缩 ─────────────────────────────────────
    //
    // 老实现是 `compactSession(sessionKey, summary, before.lastEntryId, …)`
    // —— 把 firstKeptEntryId 设成**最后一条 entry**。折叠语义是「丢掉
    // firstKeptEntryId 之前的一切」，于是点一次「点击压缩」就把整个会话
    // 折到只剩最后一条：模型当场失忆，用户完全没收到任何提示。
    //
    // 现在统一走 `session.compact()`：LLM 生成摘要 + SDK 安全切点 + 保留
    // 最近 2 万 token 原文。SDK 压缩不可用（会话没加载 / 没鉴权）时降级到
    // 预算式折叠（同样不会再把上下文清空）。
    const { compactSessionWithSummary, foldSessionWithoutSummary } = await import('../pi-runtime');
    let outcome: Awaited<ReturnType<typeof compactSessionWithSummary>>;
    try {
      outcome = await compactSessionWithSummary(sessionKey);
    } catch (err) {
      // ⭐ plan 101 —— 不把异常吞成 Hono 的 "Internal server error"：
      //   带上真实原因（用户/日志都能看懂）。
      console.error('[gateway] compact-now failed:', err);
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
    let tokensBefore = outcome.tokensBefore || before.tokens;
    let tokensAfter = outcome.tokensAfter;
    let via: 'sdk' | 'fallback' = 'sdk';

    if (!outcome.ok) {
      // ⭐ v1.0.34 / plan 101 —— 这三种是**正常拒绝**，不是「SDK 不可用」：
      //   已经压过 / 没什么可压 / 正忙。降级折叠会再写一条**占位摘要**
      //   （`foldSessionWithoutSummary`），把刚压好的真摘要盖掉 ⇒ 越点越糟。
      //   冷启动（not-loaded）与真失败（failed）才允许降级折叠。
      if (
        outcome.reason === 'already-compacted' ||
        outcome.reason === 'nothing-to-compact'
      ) {
        // ⭐ 目标状态已达成（刚压过 / 内容太少）⇒ **no-op 成功**。
        //   为什么不是 409：用户此刻最需要的是「弹窗关掉 + 药丸刷新」，
        //   红色报错会让人以为又坏了；而 `manualCompactNow` 在 2xx 时才
        //   会 `fetchTokenUsage()` ⇒ 药丸才会从陈旧的 267k 跳到压缩后的真值。
        const tokens = before.tokens;
        const percent = Math.min(100, Math.round((tokens / contextWindow) * 100));
        return c.json({
          success: true,
          sessionKey,
          tokensBefore: tokens,
          tokensAfter: tokens,
          percentBefore: percent,
          percentAfter: percent,
          noop: true,
          reason: outcome.reason,
          message:
            outcome.reason === 'already-compacted'
              ? '这个会话刚刚压缩过，暂时没有可压缩的内容。'
              : '会话内容还太少，不需要压缩。',
        });
      }
      if (outcome.reason === 'busy') {
        return c.json(
          { error: '当前会话正在执行任务，等它结束后再压缩。', reason: outcome.reason },
          409,
        );
      }
      const folded = await foldSessionWithoutSummary(sessionKey, contextWindow);
      if (!folded) {
        return c.json(
          { error: outcome.error ?? `Cannot compact ${sessionKey} (${outcome.reason})` },
          400,
        );
      }
      via = 'fallback';
      tokensBefore = before.tokens;
      tokensAfter = folded.tokensAfter;
    }

    const after = readTokenCount(file);

    // Emit a bus event so the FE can drop the in-flight "compacting…"
    // spinner and refresh the strip without polling.
    //
    // ⚠️ v1.0.33：老代码发到**字面量 topic** `'session.compacted'` ——
    // 而前端订阅的是**会话 topic**（`sessionKey`）⇒ 这个事件从来没人收。
    // 改成和自动压缩、和 `session.token_usage` 同一个漏斗。
    busPublish(sessionKey, {
      type: 'session.compacted',
      sessionKey,
      tokensBefore,
      tokensAfter,
      manual: true,
      via,
    } as never);

    return c.json({
      success: true,
      sessionKey,
      tokensBefore,
      tokensAfter,
      percentBefore: Math.min(100, Math.round((tokensBefore / contextWindow) * 100)),
      percentAfter: Math.min(100, Math.round((tokensAfter / contextWindow) * 100)),
    });
  });

  app.get('/api/sessions/:key/tree', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const tree = await getSessionTree(sessionKey);
    if (!tree) return c.json({ error: `Session ${sessionKey} not found on disk` }, 404);
    return c.json({ sessionKey, tree });
  });

  app.get('/api/sessions/:key/branch', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const fromId = c.req.query('fromId');
    const branch = await getSessionBranch(sessionKey, fromId);
    return c.json({ sessionKey, branch });
  });

  app.get('/api/sessions/:key/export', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const exp = await exportSession(sessionKey);
    if (!exp) return c.json({ error: `Session ${sessionKey} not found on disk` }, 404);
    // ponytail: serve as `application/json` so the FE can `<a download>`
    // or pipe through the FE's HTML renderer (plan 19 §2.5).
    return c.json(exp);
  });
}
