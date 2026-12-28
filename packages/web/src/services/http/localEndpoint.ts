/**
 * services/http/localEndpoint.ts —— **「本地端点」标记的唯一注入点**
 * （v1.0.34，用户 2026-11-06 拍板「标记式放行」）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────────
 *
 * 本地模型（FunASR / CosyVoice / MuseTalk）与**本地项目**的 HTTP 端点
 * 都在 `127.0.0.1` 上，而渲染进程（WKWebView）**不能**直接 fetch 它们
 * （CORS + ATS）⇒ 必须走 sidecar 的 `proxy_http_request`。
 *
 * 而 sidecar 的 SSRF 判据（plan 056 §6.3）默认**拒绝 loopback** ——
 * plan 076 把代理族从 Rust 迁到 sidecar 时把 toolbox 那份判据逐字照搬，
 * 于是本地 ASR / 本地 TTS / 本地视频模型 / 项目协议**全部**报
 * `URL_NOT_ALLOWED: host-denylisted`（2026-11-06 用户实测：麦克风一开就报）。
 *
 * ── 为什么是「按 URL 自动判定」而不是「每个调用点手工标 true」───────────────
 *
 * ① **漏标就会坏**：本地端点散落在 stt / asrExecutor / cosyvoice /
 *    talkingHead / project-protocol 五处 ⇒ 手工标 ⇒ 迟早漏一处 ⇒
 *    「同一个功能，不同页面表现不同」这类幽灵 bug。
 * ② **手标容易标错**：把公网 URL 标成 local 看着无害，但**判据会变复杂**
 *    （读者要判断「这个标记为什么在这里」）。
 * ③ **规则只有一份才可审计**：「loopback = 本机」是**事实**，
 *    不是「这个调用点我信得过」的主观判断。
 *
 * ⇒ 本模块是**唯一**能产出 `localEndpoint: true` 的地方；
 *   它按 URL 的 host 是不是 loopback 自动判定 ⇒
 *   **公网 URL 拿不到这个标记** ⇒ 公网的 SSRF 判定**逐字不变**。
 *
 * ── sidecar 侧的对应实现 ───────────────────────────────────────────────────
 *
 * `packages/clawdao/src/server/routes/media.ts`：
 *   - `checkProxyUrl(raw, { allowLoopback })` —— **纯函数**判据；
 *   - `resolveProxyUrl(raw, { allowLoopback, method })` —— 生产调用点，
 *     放行 loopback 时**留痕**（audit `kind='proxy_url_bypass'`）。
 *   云元数据（169.254.169.254）、私网 LAN IP、非 http(s) **永远拒绝**。
 */

/** 请求契约里「本地端点」标记的字段名（与 sidecar 的 `ProxyHttpRequest` 对齐）。 */
export const LOCAL_ENDPOINT_FIELD = 'localEndpoint' as const;

/**
 * loopback 主机名。
 *
 * ⚠️ IPv6 写**两种**形式：WHATWG `URL.hostname` 对 IPv6 **保留方括号**
 * （`new URL('http://[::1]/').hostname === '[::1]'`）⇒ 只写 `::1` 会漏。
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** 该 host 是不是 loopback（「本机」）。 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/**
 * 该 URL 是不是 loopback（「本机」）URL。
 *
 * ⚠️ 解析失败 ⇒ **false**（拿不准就当「不是本地」⇒ 不带标记 ⇒ 判据从严）。
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

/** 带 `url` 字段的代理请求体（`proxy_http_request` 的 `req` 形状）。 */
export interface ProxyRequestLike {
  url: string;
}

/**
 * ⭐ **唯一**的标记注入点：URL 是 loopback ⇒ 带上 `localEndpoint: true`。
 *
 * 非 loopback ⇒ **原样返回**（不新增字段）⇒ 公网请求的字节形状不变。
 */
export function withLocalEndpoint<T extends ProxyRequestLike>(req: T): T & { localEndpoint?: boolean } {
  if (!isLoopbackUrl(req.url)) return req;
  return { ...req, [LOCAL_ENDPOINT_FIELD]: true };
}
