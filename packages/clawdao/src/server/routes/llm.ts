/**
 * LLM 直连端点 + provider 列表（Sub-Plan G） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { isStreamRequest } from '../llm-sse';

export function registerLlmRoutes(app: Hono) {
  // ── LLM chat endpoint (Sub-Plan G) ──────────────────────────────────
  //
  // POST /api/llm/chat — Direct LLM call via Pi runtime
  // This allows the renderer to route LLM calls through the Pi Gateway
  // instead of using ai-sdk directly.

  interface LlmChatRequest {
    provider: string; // 'anthropic', 'openai', 'deepseek', 'ollama', etc.
    model: string;
    messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
    /** Optional API key from renderer-side modelRegistry (overrides server-side). */
    apiKey?: string;
    /** Optional baseUrl override (required for ollama/lmstudio/custom). */
    baseUrl?: string;
    /**
     * v1.0.27-pi D — explicit API protocol override. When set,
     * `pi-chat.ts::resolveModel` synthesizes the model with this
     * api instead of the catalog default. Used by the renderer's
     * "API 协议" dropdown so a model like MiniMax-M3 can be routed
     * via Anthropic Messages even when the catalog default is
     * OpenAI. Optional; falls back to pi-ai's catalog lookup.
     */
    api?: string;
    temperature?: number;
    maxTokens?: number;
    stream?: boolean;
    /**
     * plan 065 §0.0 Δ37 — 官方网关幂等键（调用级 UUID），透传成
     * `x-idempotency-key` 请求头（`pi-chat.ts` 用 pi-ai 原生的
     * `StreamOptions.headers`，不需要改 pi-ai）。
     *
     * ⚠️ 刻意**不**在这里做「是不是官方网关」的判断：sidecar 对官方网关零认知
     * （那是渲染层的 ModelEntry 概念），判断放在渲染层。
     * 附带好处：调用方不给就不发这个头，对第三方厂商完全无感。
     */
    idempotencyKey?: string;
    /**
     * plan 065 G-11「按会话」—— 一段对话的标识。
     *
     * ⚠️⚠️ Δ155：这个字段**曾经根本没有接进这个接口，也根本没有被解构** ——
     *   渲染层每一轮都发它（`client.ts::buildRoutedRequest`），`pi-chat.ts`
     *   也会把它拼成 `x-clawdao-session-id` 头（`:342-343`），
     *   而**中间这一跳把字段整个丢掉了** ⇒ 头永远发不出去 ⇒
     *   服务端 `entitlement_consumption.metadata.sessionId` 恒为 `null`
     *   ⇒ 「我的权益」按会话聚合消耗**永远落进匿名桶**。
     *
     *   为什么两侧测试都发现不了：客户端有自己的用例证明「只在官方网关那一支带上」，
     *   `idempotencyHeaderSeam.test.ts` 证明 `pi-chat` 会生成那个头，
     *   服务端证明它会读那个头 —— **中间这一跳没有任何测试**。
     *   而本文件按 `idempotencyHeaderSeam.test.ts` 顶部记录的理由**不能被 import**
     *   （`main()` 在模块加载时无条件执行，导入即启动服务），
     *   所以只能静态钉 —— 见 `llmChatFieldForwarding.test.ts`。
     *
     * 与 `idempotencyKey` 同样的纪律：**空值绝不能发**（那是 `pi-chat` 的责任，
     * 这里只做纯透传）。
     */
    sessionId?: string;
  }

  interface LlmChatResponse {
    success: boolean;
    text?: string;
    usage?: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
    };
    error?: string;
  }

  app.post('/api/llm/chat', authMiddleware, async (c: Context) => {
    const body = await c.req.json<LlmChatRequest>();
    const { provider, model, messages, apiKey, baseUrl, api, temperature, maxTokens, stream, idempotencyKey, sessionId } = body;

    if (!provider || !model || !messages || !Array.isArray(messages)) {
      return c.json({ success: false, error: 'Missing required fields: provider, model, messages' }, 400);
    }

    console.log(`[gateway] POST /api/llm/chat: ${provider}/${model}, ${messages.length} messages, stream=${stream}`);
    console.log(`[gateway]   apiKey: ${apiKey ? apiKey.slice(0, 8) + '...' : '(none)'}, baseUrl: ${baseUrl ?? '(none)'}, api: ${api ?? '(catalog default)'}`);

    // plan 065 W3.5 / D8 — `stream` 之前被解构、被打印，然后**从不使用**：
    // 渲染层传了 stream:true 也只会拿回整段 JSON。这条分支把它接上。
    //
    // ⚠️ 别把这条分支当「没人调的死代码」删掉（`pi-chat.streamChat` 当了几个月
    // 死代码就是这么来的）。删掉的后果**没有任何报错**：所有 `llm-sse` 与
    // 渲染端测试照样全绿，用户只是悄悄退回非流式、逐字渲染消失。
    // 判据抽成 `isStreamRequest`（纯函数、可测），接线由 `llmSse.test.ts` 的
    // 静态守卫钉住 —— 见该文件里对本守卫能力边界的说明。
    if (isStreamRequest(body)) {
      const [{ createSseResponse }, { streamChat }] = await Promise.all([
        import('../llm-sse'),
        import('../pi-runtime'),
      ]);
      return createSseResponse(
        c,
        { provider, model, messages, apiKey, baseUrl, api, temperature, maxTokens, idempotencyKey, sessionId },
        streamChat,
      );
    }

    try {
      const { chat } = await import('../pi-runtime');
      const result = await chat({
        provider, model, messages,
        apiKey, baseUrl, api,
        temperature, maxTokens,
        // plan 065 Δ37 — 官方网关幂等键。不给就不发，纯透传。
        idempotencyKey,
        // plan 065 G-11 — 会话标识。⚠️ Δ155：曾经**漏了这一行** ⇒
        // `x-clawdao-session-id` 永远发不出去，按会话聚合消耗恒为空。
        sessionId,
        // plan 065 Δ226 —— 断开即中止上游（**三层闭环的第二层，此前一直是断的**）。
        //
        // 客户端 `client.ts` 早有两处注释白纸黑字承诺：「断连后 sidecar 的
        // `c.req.raw.signal` 会触发、中止上游 provider 调用」「三层闭环」。
        // ⛔ 但**本端点从未把 signal 传下去** ⇒ `opts.signal` 恒为 `undefined`，
        // 而 pi-ai 是 `...(options?.signal ? {signal} : {})` 才有 signal
        // （`pi-ai/dist/api/openai-completions.js:131`）⇒ 上游**没有信号可收**。
        //
        // 后果：**用户点「停止」/ 断网之后，厂商那次生成照跑到底**，
        // 官方网关照计费，而这段输出**一个人都没收到**。
        //
        // 四跳逐个实测过，只有本行是断的：
        //   ① 客户端 abort 自己的 fetch        ✅
        //   ② **本行**（此前缺失）             ❌ ⇒ 补上
        //   ③ `chat()` 把 opts.signal 交给 pi-ai（`pi-chat.ts:375`）✅
        //   ④ pi-ai 交给 fetch（dist `:131`）  ✅
        //
        // ⚠️ 刻意**不**加自己的超时：已有 `options.timeoutMs` 走客户端侧
        // （Plan 037-A），sidecar 再加一道会造出两套时长口径（D5 同族）。
        signal: c.req.raw.signal,
      });
      return c.json(result);
    } catch (err) {
      console.error('[gateway] LLM chat error:', err);
      return c.json({
        success: false,
        error: err instanceof Error ? err.message : String(err),
      }, 500);
    }
  });

  // GET /api/llm/providers — list all providers known to pi-ai + local-OpenAI.
  // Used by the renderer's ModelTab to render the provider picker, replacing
  // the hand-maintained BUILTIN_MODEL_TEMPLATES table.
  app.get('/api/llm/providers', authMiddleware, async (c: Context) => {
    try {
      const { listProviders } = await import('../pi-runtime');
      return c.json({ providers: listProviders() });
    } catch (err) {
      console.error('[gateway] list providers error:', err);
      return c.json({
        error: err instanceof Error ? err.message : String(err),
      }, 500);
    }
  });

  // POST /api/auth/reload — re-read auth.json from disk. The renderer
  // calls this right after writing a new apiKey via setApiKey so the
  // sidecar's in-memory AuthStorage picks it up without needing a
  // restart (Bun's AuthStorage only loads on construction).
  app.post('/api/auth/reload', authMiddleware, async (c: Context) => {
    try {
      const { reloadAuthStorage } = await import('../pi-runtime');
      reloadAuthStorage();
      return c.json({ success: true });
    } catch (err) {
      console.error('[gateway] auth reload error:', err);
      return c.json({
        success: false,
        error: err instanceof Error ? err.message : String(err),
      }, 500);
    }
  });
}
