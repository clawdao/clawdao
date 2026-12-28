/**
 * 代理命令的 **sidecar 原生实现** —— plan 076 W3/W4。
 *
 * ## 为什么迁
 *
 * Rust 的 `proxy_http_request` / `proxy_http_request_binary` 是「业务逻辑」，
 * 而浏览器形态**根本走不到 Rust**（web 形态没有 Tauri IPC）⇒
 * 它们必须是 gateway 的一部分，否则浏览器形态下 LLM/TTS/模型那些
 * 「要出网」的功能全废。
 *
 * ⭐ 契约**逐字对齐** Rust 版（前端调用点**不用改**）：
 *   - 入参：`{ req: { url, method, headers?, bodyJson?, formFields?, fileField? } }`
 *   - 出参：`{ status, body }`（文本）/ `{ status, body: number[] }`（二进制）
 *
 * ## ⭐ SSRF 防护：与 Rust 版**同源**
 *
 * Rust 用 `crate::security::resolve_proxy_url`；sidecar 用 `resolveProxyUrl`
 * （plan 076 S1.10 从 toolbox 搬过来的那份）。⇒ 两边**判据同源**，
 * 不会出现「Rust 放行、sidecar 拦」的分歧。
 *
 * ⭐⭐ **v1.0.34 —— 「本地端点」通道**（本文件头注里原来那句断言是**错的**）：
 *   原文写「前端**没有**任何走代理访问 loopback 的调用点（已核：stt.ts /
 *   aigc.ts / modelRunner.ts / tauriFetch.ts 全是外网）」——
 *   **实测反例**：`stt.ts` 的 `funasr-local` 分支、`asrExecutor.ts`、
 *   `cosyvoice.ts`、`talkingHead.ts`（本地 MuseTalk/FeatherTalk）、
 *   `project/protocol.ts`（本地项目 HTTP 协议）**全是 127.0.0.1**。
 *   ⇒ plan 076 把代理族迁到 sidecar 时（判据逐字照搬 toolbox），
 *     **本地 ASR / 本地 TTS / 本地视频模型 / 项目协议全部**报
 *     `URL_NOT_ALLOWED: host-denylisted`（2026-11-06 用户实测：麦克风一开就报）。
 *
 *   ⇒ 修法（用户 2026-11-06 拍板「标记式放行」）：
 *     请求带 `localEndpoint: true` ⇒ **只**额外放行 loopback；
 *     云元数据（169.254.169.254）、私网 LAN IP、非 http(s) **永远拒绝**；
 *     公网 URL 的判定**逐字不变**（标记对它没有任何影响）。
 *     该标记**只**由 web 侧共享工具 `services/http/localEndpoint.ts` 注入 ——
 *     它按 URL 是不是 loopback **自动**判定 ⇒ 公网 URL 拿不到这个标记。
 *     每次放行**留痕**（audit `kind='proxy_url_bypass'`）。
 */

import { readFileSync } from 'fs';

import { resolveProxyUrl } from '../routes/media';
import { httpBuffer } from '../http-client';

/** 与 Rust `ProxyHttpRequest` 对齐。 */
export interface ProxyHttpRequest {
  url: string;
  method: string;
  headers?: Record<string, string> | null;
  bodyJson?: unknown;
  formFields?: Array<[string, string]> | null;
  fileField?: {
    fieldName?: string;
    fileName?: string;
    contentType?: string;
    filePath?: string;
    data?: number[];
  } | null;
  /**
   * ⭐ v1.0.34 ——「本地端点」标记。
   *
   * `true` ⇒ **只**额外放行 loopback（127.0.0.1 / localhost / ::1）。
   * 云元数据与私网 LAN IP **照旧拒绝**。
   * ⭐ **只**由 web 侧 `services/http/localEndpoint.ts` 注入（按 URL 自动判定）。
   */
  localEndpoint?: boolean;
}

export interface ProxyHttpResponse {
  status: number;
  body: string;
}

export interface ProxyHttpBinaryResponse {
  status: number;
  body: number[];
}

/** 生成 multipart 边界（与 Rust 的 `generate_boundary` 同思路：时间戳）。 */
function generateBoundary(): string {
  return `----ClawDaoFormBoundary${Date.now()}${Math.floor(Math.random() * 1e9)}`;
}

/**
 * 把请求体组装成 `{ body: Buffer; contentType: string }`。
 *
 * ⭐ 优先级与 Rust 版**一致**：`file_field` > `body_json` > `form_fields`。
 */
function buildBody(req: ProxyHttpRequest): { body: Buffer; contentType: string } {
  if (req.fileField) {
    const file = req.fileField;
    const data = file.filePath
      ? readFileSync(file.filePath)
      : file.data
        ? Buffer.from(file.data)
        : null;
    if (!data) {
      throw new Error('file_field requires either `filePath` or `data`');
    }
    const boundary = generateBoundary();
    const chunks: Buffer[] = [];
    for (const [name, value] of req.formFields ?? []) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        ),
      );
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName ?? 'file'}"; ` +
          `filename="${file.fileName ?? 'file'}"\r\nContent-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ),
    );
    chunks.push(data);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    return {
      body: Buffer.concat(chunks),
      contentType: `multipart/form-data; boundary=${boundary}`,
    };
  }
  if (req.bodyJson !== undefined && req.bodyJson !== null) {
    return {
      body: Buffer.from(JSON.stringify(req.bodyJson), 'utf-8'),
      contentType: 'application/json',
    };
  }
  if (req.formFields && req.formFields.length) {
    const encoded = req.formFields
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    return { body: Buffer.from(encoded, 'utf-8'), contentType: 'application/x-www-form-urlencoded' };
  }
  return { body: Buffer.alloc(0), contentType: 'application/json' };
}

/**
 * 请求方法的归一。
 *
 * ⭐⭐ v1.0.34 / plan 111 —— 以前这里是「GET 特殊，其余**一律 POST**」
 * （照搬 Rust 文本版的旧行为）⇒ `DELETE /api/v1/issues/:publicNo/vote`
 * 这类**有路由但方法不对**的请求会变成 POST ⇒ 服务端同样回 404。
 *
 * ⇒ 现在**逐字 honored**：POST / PUT / DELETE / PATCH 就是它自己。
 *   （Rust 的**二进制**版本来就是这个语义 —— 文本版才是那个例外。）
 */
function httpMethod(method: string): string {
  const m = String(method ?? 'GET').trim().toUpperCase();
  return /^[A-Z]{1,16}$/.test(m) ? m : 'GET';
}

/** GET / HEAD 不带请求体（与 Rust 版一致）。 */
function methodCarriesBody(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD';
}

/** 抽出 `{ req }` 外壳。 */
function unwrap(args: Record<string, unknown>): ProxyHttpRequest {
  const req = (args?.req ?? args) as ProxyHttpRequest;
  if (!req || typeof req.url !== 'string' || !req.url) {
    throw new Error('proxy request requires a url');
  }
  return req;
}

/**
 * 文本代理 —— 对齐 Rust `proxy_http_request`。
 */
export async function proxyHttpRequest(
  args: Record<string, unknown>,
): Promise<ProxyHttpResponse> {
  const req = unwrap(args);
  const check = resolveProxyUrl(req.url, {
    allowLoopback: req.localEndpoint === true,
    method: req.method,
  });
  if (!check.ok) {
    throw new Error(`URL_NOT_ALLOWED: ${check.reason}`);
  }

  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  const method = httpMethod(req.method);
  let body: Buffer | undefined;
  if (methodCarriesBody(method)) {
    const built = buildBody(req);
    body = built.body;
    // 显式给的 Content-Type 优先（Rust 版在 multipart/json 分支里是**覆盖**的，
    // 这里保持一致：构造出来的 content-type 覆盖同名头）。
    headers['Content-Type'] = built.contentType;
  }

  const result = await httpBuffer(req.url, headers, 1800 * 1000, { method, body });
  return {
    status: result.status,
    body: result.buffer.toString('utf-8'),
  };
}

/**
 * 二进制代理 —— 对齐 Rust `proxy_http_request_binary`。
 *
 * ⭐ 出参是 **字节数组**（Rust 的 `Vec<u8>` 序列化的形状）⇒ 前端不用改。
 */
export async function proxyHttpRequestBinary(
  args: Record<string, unknown>,
): Promise<ProxyHttpBinaryResponse> {
  const req = unwrap(args);
  const check = resolveProxyUrl(req.url, {
    allowLoopback: req.localEndpoint === true,
    method: req.method,
  });
  if (!check.ok) {
    throw new Error(`URL_NOT_ALLOWED: ${check.reason}`);
  }

  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  const method = httpMethod(req.method);
  let body: Buffer | undefined;
  if (methodCarriesBody(method)) {
    const built = buildBody(req);
    body = built.body;
    headers['Content-Type'] = built.contentType;
  }

  const result = await httpBuffer(req.url, headers, 1800 * 1000, { method, body });
  return {
    status: result.status,
    body: Array.from(result.buffer),
  };
}
