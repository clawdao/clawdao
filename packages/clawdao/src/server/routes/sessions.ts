/**
 * 会话列表 / 活跃会话 / 单会话增删改（plan 076 W3） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { appendSessionCustomMessage, appendSessionMessage, deleteSessionFile, getSessionEntries, listAllSessionsFromDisk, renameSession, setSessionProject } from '../pi-runtime';
// ⭐ v1.0.33 / fix-52 —— 派工可见：进行中 + 最近完成（内存态）
import { listActiveDispatches } from '../extensions/dispatch-async';

export function registerSessionsRoutes(app: Hono) {
  app.get('/api/sessions', authMiddleware, async (c: Context) => {
    const sessions = await listAllSessionsFromDisk();
    return c.json({ sessions });
  });

  /**
   * ⭐ v1.0.33 / fix-52 —— 派工列表（任务 Tab 的数据源）。
   *
   * 为什么必须有这条端点：派工改成 sidecar 异步执行后（fix-43），
   * 前端只在 SSE 在线时才知道有单在跑；刷新/重连后「正在执行」就消失了。
   * 内存表 + 最近 10 分钟完成 ⇒ 刷新后照样能恢复列表。
   */
  app.get('/api/dispatches/active', authMiddleware, (c: Context) => {
    return c.json({ dispatches: listActiveDispatches() });
  });

  // Plan 045 (v1.0.29) Day 5 P1 — durable active-session snapshot.
  // The renderer's `chatTaskRegistry` is process-local, so on app
  // restart it forgets every in-flight task. The mirror in
  // `active_session_state` (active-session-state.ts) survives the
  // sidecar going down, and the renderer asks for it on boot to
  // rebuild ghost entries + resume the EventSource with
  // `?since=<lastSeq>`. Without this, the "切回 tab 续上" UX only
  // works within a single process lifetime; the user closes the
  // app while a CEO prompt is streaming, reopens, and the bubble
  // is stuck on "处理中" forever because no event ever comes back.
  app.get('/api/active-sessions', authMiddleware, async (c: Context) => {
    const { listActiveSessions } = await import('../active-session-state');
    const active = listActiveSessions();
    return c.json({ active });
  });

  // Plan 045 (v1.0.29) Day 5 P1 — upsert a snapshot. The renderer's
  // `lifecycle/active-session-sync.ts` calls this from
  // `chatTaskRegistry.register` (fire-and-forget, network failures
  // are logged but never block the in-memory op).
  app.post('/api/active-sessions', authMiddleware, async (c: Context) => {
    const body = await c.req.json<{
      topic?: string;
      sessionId?: string;
      employeeId?: string;
      lastSeq?: number;
      lastEventType?: string | null;
      isProcessing?: boolean;
    }>();
    if (
      typeof body.topic !== 'string' ||
      typeof body.sessionId !== 'string' ||
      typeof body.employeeId !== 'string' ||
      typeof body.lastSeq !== 'number'
    ) {
      return c.json({ error: 'Missing required field: topic / sessionId / employeeId / lastSeq' }, 400);
    }
    const { upsertActiveSession } = await import('../active-session-state');
    upsertActiveSession({
      topic: body.topic,
      sessionId: body.sessionId,
      employeeId: body.employeeId,
      lastSeq: body.lastSeq,
      lastEventType: body.lastEventType ?? null,
      isProcessing: body.isProcessing !== false,
    });
    return c.json({ ok: true });
  });

  // Plan 045 (v1.0.29) Day 5 P1 — flip a session to "finished" in
  // the durable snapshot. Keeps the row (so a renderer that comes
  // back within the prune window still has the lastSeq) but stops
  // returning it from `listActiveSessions`.
  app.post('/api/active-sessions/finish', authMiddleware, async (c: Context) => {
    const body = await c.req.json<{ topic?: string }>();
    if (typeof body.topic !== 'string') {
      return c.json({ error: 'Missing required field: topic' }, 400);
    }
    const { markFinished } = await import('../active-session-state');
    markFinished(body.topic);
    return c.json({ ok: true });
  });

  // v1.0.26-pi — rename a session. Writes a `session_info` entry via
  // `SessionManager.appendSessionInfo()`, which is the SDK's canonical
  // way to set a human-readable name (kept across reopens).
  app.post('/api/sessions/:key/name', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) {
      return c.json({ error: 'Missing session key' }, 400);
    }
    const body = await c.req.json<{ name?: string }>();
    const name = String(body.name ?? '').trim();
    if (!name) {
      return c.json({ error: 'Missing or invalid "name" field' }, 400);
    }
    const ok = await renameSession(sessionKey, name);
    if (!ok) {
      return c.json({ error: `Session ${sessionKey} not found on disk` }, 404);
    }
    return c.json({ success: true, sessionKey, name });
  });

  // v1.0.30+ 应用 ↔ 会话 1 对 1：把会话绑定的 projectId 存到 sidecar 自己
  // 维护的绑定表（`sessions/ceo/session-projects.json`，读回见
  // listAllSessionsFromDisk 的行字段 projectId）。不写 .jsonl：SDK 的
  // _persist 在没有 assistant 消息时会静默丢弃 appendCustomEntry，而绑定
  // 恰好发生在第一条消息那一刻（详见 pi-runtime.setSessionProject）。
  // projectId=null 表示显式解绑。
  //
  // v1.0.30+ 接受 `projectPath` 字段（项目文件夹绝对路径），跟 projectId
  // 一起落盘。Path 是磁盘上的真身 —— 项目列表（localStorage `clawdao.projects.v1`）
  // 被清空或重置后，path 仍能找回项目；UUID 是 app handle，清缓存就废。
  // 旧调用（只传 projectId）继续兼容，新调用同时传两个字段。
  app.post('/api/sessions/:key/project', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) {
      return c.json({ error: 'Missing session key' }, 400);
    }
    const body = await c.req.json<{ projectId?: string | null; projectPath?: string | null }>();
    const projectId =
      body.projectId === null || typeof body.projectId === 'string'
        ? body.projectId
        : undefined;
    const projectPath =
      body.projectPath === null || typeof body.projectPath === 'string'
        ? body.projectPath
        : undefined;
    if (projectId === undefined && projectPath === undefined) {
      return c.json({ error: 'Missing "projectId" or "projectPath" field' }, 400);
    }
    const ok = await setSessionProject(
      sessionKey,
      projectId === undefined ? null : projectId,
      projectPath ?? undefined,
    );
    if (!ok) {
      // 只对非 `clawdao:ceo:<id>` 的 key 失败（.jsonl 不存在没关系 ——
      // 新会话的绑定往往先于文件落盘）。
      return c.json({ error: `Not a CEO session key: ${sessionKey}` }, 400);
    }
    return c.json({ success: true, sessionKey, projectId: projectId ?? null, projectPath: projectPath ?? null });
  });

  // v1.0.26-pi — plan 18 stage 4: replace the renderer's hand-written
  // JSONL parser (`apps/desktop/src/services/pi/sessionJsonl.ts`, deleted)
  // with HTTP calls that proxy `SessionManager.getEntries() / appendMessage()`.
  // The Pi SDK now owns the file end-to-end; the renderer is a view cache.
  app.get('/api/sessions/:key/entries', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const entries = await getSessionEntries(sessionKey);
    return c.json({ sessionKey, entries });
  });

  app.post('/api/sessions/:key/messages', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{
      id: string;
      role: 'user' | 'agent' | 'system';
      content: string;
      timestamp: string;
      agentId?: string | null;
      agentName?: string | null;
    }>();
    if (!body.id || !body.content || !body.timestamp) {
      return c.json({ error: 'Missing id/content/timestamp' }, 400);
    }
    await appendSessionMessage(sessionKey, body);
    return c.json({ success: true, sessionKey, id: body.id });
  });

  /**
   * ⭐ v1.0.34 / plan 109 —— 往会话 JSONL 追加一条 **custom 消息**。
   *
   * ## 为什么不用 `/api/sessions/:key/messages`
   *
   * 那条路由写的是**普通 assistant 消息**（裸文件追加）⇒
   * ① 会**参与 LLM 上下文**（CEO 下一轮会把它当成一条对话内容读）；
   * ② 会话正忙时可能把消息插到「assistant 工具调用」与「工具结果」中间
   *    ⇒ provider 校验消息顺序时会拒绝。
   *
   * ⇒ 这里走 `appendSessionCustomMessage`：会话**空闲**时立刻追加，
   * **正忙**时排队到回合结束 ⇒ 顺序永远合法；会话不在内存表里时
   * 走文件级兜底 ⇒ 侧写重启过也能落。
   *
   * ## 谁在用
   *
   * 前端的任务通知（`⏳ 任务执行中 / ✅ 任务完成 / ❌ 任务失败`）
   * 与派工回报（`dispatch-report`）⇒ 落盘 ⇒ **刷新后仍在**。
   */
  app.post('/api/sessions/:key/custom-message', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const body = await c.req.json<{ customType?: string; text?: string }>();
    const customType = (body?.customType ?? '').trim();
    const text = (body?.text ?? '').trim();
    if (!customType || !text) return c.json({ error: 'Missing customType/text' }, 400);
    const ok = await appendSessionCustomMessage(sessionKey, customType, text);
    return c.json({ success: ok, sessionKey, customType });
  });

  app.delete('/api/sessions/:key', authMiddleware, async (c: Context) => {
    const sessionKey = c.req.param('key');
    if (!sessionKey) return c.json({ error: 'Missing session key' }, 400);
    const deleted = await deleteSessionFile(sessionKey);
    return c.json({ success: true, sessionKey, deleted });
  });
}
