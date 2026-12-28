/**
 * scripts/llm-auth.mjs —— 进程内脚本回调本 gateway `/api/llm/chat` 的鉴权单一入口。
 *
 * ── 为什么需要它（真机 401，梦境/记忆 LLM 链路长期静默失效）──
 *
 * plan 076 给 `/api/llm/chat` 补了 `authMiddleware`，浏览器侧靠 HttpOnly
 * cookie 过门；但四个记忆脚本跑在 sidecar 进程内，只能用裸 fetch 打
 * `http://127.0.0.1:5291/api/llm/chat`，拿不到 cookie ⇒ 每次都
 * `401 {"error":"Missing Authorization header or session cookie"}`。
 * 表现：REM 永久 skipped ⇒ DREAMS.md 从不写入；Deep 无 REM 评分 ⇒
 * 打分门永远不过 ⇒「今日已提升」恒 0。
 *
 * ── 令牌从哪来 ─────────────────────────────────────────────
 *
 * 由 `script-runner.ts` 在已鉴权的 `/api/scripts/run` 之后调用
 * `getAuthToken()` 注入到 input 的 `__gatewayAuthToken` 字段；调用方传的
 * 同名字段会被无条件覆盖，外部无法伪造。
 *
 * ⚠️ 只在目标是本机 gateway 时才带令牌 —— `LLM_PROXY_URL` 是可配的，
 * 不能把 gateway token 发给外部地址。
 *
 * @module server/scripts/llm-auth
 */

const GATEWAY_AUTH_FIELD = '__gatewayAuthToken';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * 解析脚本回调本 gateway `/api/llm/chat` 的端点。
 *
 * ⚠️ 端口必须跟随网关的**运行时端口**（`gateway-net.ts::PORT` 读
 * `process.env.PORT`）：生产形态 5291、`tauri dev` 注入 5292。脚本与网关
 * 在**同一进程**内（`runScript` 用 `import()` 加载），共享 `process.env`，
 * 所以硬编码 5291 会让 dev 形态下脚本打到一个没人在听的端口 ⇒
 * Bun fetch 抛「Unable to connect. Is the computer able to access the url?」
 * ⇒ 合并 / 记忆抽取 / 梦境全部静默失效。
 *
 * `LLM_PROXY_URL` 显式指定时仍优先（允许指向外部 LLM 代理，令牌不随行）。
 *
 * @returns {string}
 */
export function resolveLlmEndpoint() {
  if (process.env.LLM_PROXY_URL) return process.env.LLM_PROXY_URL;
  const port = process.env.PORT || '5291';
  return `http://127.0.0.1:${port}/api/llm/chat`;
}

/**
 * 构造脚本调用 LLM 代理的请求头。
 *
 * @param {Record<string, unknown>} input 脚本入参（含 ScriptRunner 注入的内部令牌）
 * @param {string} [endpoint] 实际请求的 LLM 端点；非本机时不附令牌
 * @returns {Record<string, string>}
 */
export function llmHeaders(input, endpoint) {
  const headers = { 'Content-Type': 'application/json' };
  const token = input && typeof input[GATEWAY_AUTH_FIELD] === 'string'
    ? input[GATEWAY_AUTH_FIELD]
    : '';
  if (!token) return headers;
  if (endpoint) {
    try {
      if (!LOOPBACK_HOSTS.has(new URL(endpoint).hostname)) return headers;
    } catch {
      return headers;
    }
  }
  headers.Authorization = `Bearer ${token}`;
  return headers;
}
