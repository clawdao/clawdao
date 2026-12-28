/**
 * `server/http-client.ts` —— sidecar 的**出网 HTTP 客户端**（v1.0.34 / plan 111）。
 *
 * ## 为什么单独一个模块
 *
 * 以前这个函数叫 `httpBuffer`，住在 `routes/media.ts` 里 —— 那儿是「媒体 / ffmpeg /
 * 代理端点」的路由文件，而它其实是**通用出网客户端**（代理族 + ffmpeg 下载都用它）。
 * plan 111 把它挪出来 ⇒ 一份实现、一个名字、两个消费者（`routes/media.ts` 与
 * `commands/proxy.ts`）不会各写各的。
 *
 * ## ⭐⭐⭐ 这里曾经是「GET 专用」的（v1.0.34 / plan 111 的根因）
 *
 * plan 076 W3/W4（commit `c7bde54d`）把代理族从 Rust 迁到 sidecar 时，
 * 这个函数是**照搬 toolbox 那份「下载器」**来的 —— 它只会 `lib.get(...)`，
 * **从不写请求体** ⇒ sidecar 的 `proxy_http_request` 把**每一个 POST 都降级成了无体 GET**。
 *
 * ⇒ 用户的崩溃提交报 `HTTP 404`（2026-11-12 用户截图）：
 *   `POST https://limschain.com/api/v1/issues` 被发成 `GET /api/v1/issues`
 *   ⇒ ddn-hub 只注册了 POST 路由 ⇒ Egg.js 回 404 HTML ⇒ 客户端只看到 `HTTP 404`。
 *
 * Rust 原版（`git show c7bde54d^:apps/desktop/src-tauri/src/commands/system.rs`）
 * 是对的：`if GET { agent.get(url) } else { agent.post(url) }` + **真的写 body**。
 * ⇒ **迁移时契约照搬了、行为没照搬**。
 *
 * ## 现在的契约
 *
 * - **方法逐字 honored**（`POST` / `PUT` / `DELETE` / `PATCH` 就是它自己）；
 * - **请求体会真的写出去**（`Content-Length` 缺省时自动补）；
 * - `GET` / `HEAD` **不带体**（与 Rust 原版一致）；
 * - **重定向**：301/302/303 降级成 `GET` 并丢体（浏览器 / ureq 口径），
 *   307/308 **保持方法与体**；
 * - 状态码与响应体**原样**回传（4xx/5xx 的 body 不被替换）。
 *
 * @module server/http-client
 */
import http from 'http';
import https from 'https';

/** `httpBuffer` 的额外参数（方法 + 请求体）。 */
export interface HttpBufferOptions {
  /** 请求方法（默认 `GET`）。 */
  method?: string;
  /** 请求体（`GET` / `HEAD` 会被忽略）。 */
  body?: Buffer;
}

/** 方法归一：只认 http(s) 的大写方法名；非法值退回 `GET`。 */
export function normalizeMethod(raw: unknown): string {
  const m = String(raw ?? 'GET').trim().toUpperCase();
  return /^[A-Z]{1,16}$/.test(m) ? m : 'GET';
}

/**
 * 从路由载荷里取「方法 + 请求体」。
 *
 * 兼容 toolbox 的旧形状（只有 `url` / `headers` ⇒ 等价于 GET），
 * 同时支持 `body`（字符串）/ `bodyJson`（对象）。
 */
export function methodAndBodyFrom(payload: any): { method: string; body?: Buffer } {
  const method = normalizeMethod(payload?.method);
  if (method === 'GET' || method === 'HEAD') return { method };
  if (typeof payload?.body === 'string') {
    return { method, body: Buffer.from(payload.body, 'utf-8') };
  }
  if (Buffer.isBuffer(payload?.body)) {
    return { method, body: payload.body };
  }
  if (payload?.bodyJson !== undefined && payload?.bodyJson !== null) {
    return { method, body: Buffer.from(JSON.stringify(payload.bodyJson), 'utf-8') };
  }
  return { method };
}

/**
 * 出网请求，拿回完整响应（状态码 + 字节 + content-type）。
 *
 * ⭐ 这是代理族（`proxy_http_request` / `proxy_http_request_binary`）与
 *   ffmpeg 下载共用的**唯一**出网实现 —— 方法与体的语义只有这一份。
 */
export async function httpBuffer(
  urlStr: string,
  headers?: Record<string, string>,
  timeoutMs = 300_000,
  opts: HttpBufferOptions = {},
): Promise<{ status: number; buffer: Buffer; contentType: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const method = normalizeMethod(opts.method);
    const bodyAllowed = method !== 'GET' && method !== 'HEAD';
    const body = bodyAllowed && opts.body && opts.body.length > 0 ? opts.body : undefined;

    const requestHeaders: Record<string, string> = { ...(headers || {}) };
    if (body && requestHeaders['Content-Length'] === undefined) {
      requestHeaders['Content-Length'] = String(body.length);
    }

    const req = lib.request(
      {
        method,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        headers: requestHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        if (
          res.statusCode &&
          [301, 302, 303, 307, 308].includes(res.statusCode) &&
          res.headers.location
        ) {
          const next = new URL(res.headers.location, urlStr).toString();
          res.resume();
          // ⭐ 301/302/303 ⇒ 按 HTTP 语义降级成 GET 并**丢掉请求体**
          //   （浏览器与 ureq 都是这样）；307/308 ⇒ 方法与体**原样**保留。
          const keepMethod = res.statusCode === 307 || res.statusCode === 308;
          const nextHeaders = keepMethod
            ? headers
            : Object.fromEntries(
                Object.entries(headers || {}).filter(
                  ([k]) => k.toLowerCase() !== 'content-length' && k.toLowerCase() !== 'content-type',
                ),
              );
          httpBuffer(
            next,
            nextHeaders,
            timeoutMs,
            keepMethod ? { method, body } : { method: 'GET' },
          ).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode || 0,
            buffer: Buffer.concat(chunks),
            contentType: res.headers['content-type'] || 'application/octet-stream',
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
