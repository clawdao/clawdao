/**
 * 代理的「方法 + 请求体」契约 —— v1.0.34 / plan 111。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────────
 *
 * plan 076 W3/W4 把代理族从 Rust 迁到 sidecar 时，`httpBuffer` 是从 toolbox
 * 那份「**下载器**」照搬的 —— 它只会 `lib.get(...)`，**从不写请求体**。
 * ⇒ sidecar 的 `proxy_http_request` 把**每一个 POST 都降级成了无体 GET**。
 *
 * ⇒ 用户的崩溃提交报 `HTTP 404`（2026-11-12 用户截图）：
 *   `POST https://limschain.com/api/v1/issues` 被发成 `GET /api/v1/issues`
 *   ⇒ ddn-hub 只注册了 POST 路由 ⇒ Egg.js 回 404 HTML ⇒ 客户端只看到 `HTTP 404`。
 *
 * ⭐⭐ **为什么这个测试必须是「行为级」**（而不是「读源码找 `lib.request`」）：
 * 源码能证明的只是「调用了某个东西」，**证明不了「服务端真的收到了 POST 和体」**。
 * 而这条 bug 的判定依据恰恰是运行时事实 —— 所以这里**真起一个 HTTP 服务**，
 * 让它把「方法 / 路径 / 头 / 体」原样录下来，然后逐字断言。
 *
 * ⭐ 判据清单：
 *   G1 POST + bodyJson ⇒ 服务端收到 **POST** + **逐字相同**的 JSON 体
 *   G2 POST + fileField/formFields ⇒ 收到 **multipart** 且含文件名与字段值
 *   G3 DELETE **不被**降级成 POST（有 DELETE 路由的服务端才收得到）
 *   G4 GET ⇒ 仍是 GET 且**不带体**
 *   G5 自定义头（Authorization / X-Dao-Id）**逐字**透传
 *   G6 二进制代理（`proxy_http_request_binary`）同样**保方法保体**
 *   G7 状态码与响应体**原样**回传（404 HTML 那种形状也要能原样回来）
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import type { AddressInfo } from 'net';

import { proxyHttpRequest, proxyHttpRequestBinary } from '../commands/proxy';

/** 服务端录下来的「一次请求」。 */
interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

let server: Server;
let baseUrl = '';
let recorded: Recorded[] = [];
/** 服务端回什么（默认 200 + JSON）；可按次改。 */
let respond: (res: ServerResponse) => void = (res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 0, msg: 'success', data: { ok: true } }));
};

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      recorded.push({
        method: req.method || '',
        url: req.url || '',
        headers: Object.fromEntries(
          Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v ?? '')]),
        ),
        body: Buffer.concat(chunks).toString('utf-8'),
      });
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** 每次断言前清空录下来的请求。 */
function reset(): void {
  recorded = [];
  respond = (res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 0, msg: 'success', data: { ok: true } }));
  };
}

/**
 * ⭐ loopback 端点必须带 `localEndpoint` 标记（plan 076 的 SSRF 判据：
 * loopback 默认拒绝，带标记才放行）—— 这与生产形态的调用点**逐字同构**。
 */
function localReq(url: string) {
  return { url, localEndpoint: true };
}

describe('proxy_http_request —— 方法与请求体（plan 111）', () => {
  test('G1 ⭐ POST + bodyJson ⇒ 服务端真的收到 POST 和逐字相同的 JSON', async () => {
    reset();
    const payload = { type: 'crash', title: '未捕获异常 / Promise 拒绝', visibility: 'public' };
    const res = await proxyHttpRequest({
      req: {
        ...localReq(`${baseUrl}/api/v1/issues`),
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        bodyJson: payload,
      },
    });
    expect(res.status).toBe(200);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].method).toBe('POST');
    expect(recorded[0].url).toBe('/api/v1/issues');
    expect(recorded[0].headers['content-type']).toContain('application/json');
    expect(JSON.parse(recorded[0].body)).toEqual(payload);
  });

  test('G2 ⭐ POST + fileField/formFields ⇒ multipart 体到达（含文件名与字段值）', async () => {
    reset();
    await proxyHttpRequest({
      req: {
        ...localReq(`${baseUrl}/asr`),
        method: 'POST',
        fileField: {
          fieldName: 'file',
          fileName: 'audio.webm',
          contentType: 'audio/webm',
          data: Array.from(Buffer.from('FAKE-AUDIO-BYTES')),
        },
        formFields: [['language', 'zh']],
      },
    });
    expect(recorded[0].method).toBe('POST');
    expect(recorded[0].headers['content-type']).toContain('multipart/form-data');
    expect(recorded[0].body).toContain('name="file"');
    expect(recorded[0].body).toContain('filename="audio.webm"');
    expect(recorded[0].body).toContain('FAKE-AUDIO-BYTES');
    expect(recorded[0].body).toContain('zh');
  });

  test('G3 ⭐ DELETE **不被**降级成 POST（Rust 文本版的旧行为会把它变成 POST）', async () => {
    reset();
    await proxyHttpRequest({
      req: { ...localReq(`${baseUrl}/api/v1/issues/NO-1/vote`), method: 'DELETE' },
    });
    expect(recorded[0].method).toBe('DELETE');
  });

  test('G4 GET ⇒ 仍是 GET 且不带请求体', async () => {
    reset();
    await proxyHttpRequest({
      req: { ...localReq(`${baseUrl}/api/v1/public/issues`), method: 'GET' },
    });
    expect(recorded[0].method).toBe('GET');
    expect(recorded[0].body).toBe('');
  });

  test('G5 ⭐ 自定义头逐字透传（Authorization / X-Dao-Id）', async () => {
    reset();
    await proxyHttpRequest({
      req: {
        ...localReq(`${baseUrl}/api/v1/issues`),
        method: 'POST',
        headers: { Authorization: 'Bearer test-token', 'X-Dao-Id': 'dao-42' },
        bodyJson: { a: 1 },
      },
    });
    expect(recorded[0].headers['authorization']).toBe('Bearer test-token');
    expect(recorded[0].headers['x-dao-id']).toBe('dao-42');
  });

  test('G6 ⭐ 二进制代理同样保方法保体', async () => {
    reset();
    await proxyHttpRequestBinary({
      req: {
        ...localReq(`${baseUrl}/upload`),
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        bodyJson: { hi: 1 },
      },
    });
    expect(recorded[0].method).toBe('POST');
    expect(JSON.parse(recorded[0].body)).toEqual({ hi: 1 });
  });

  test('G7 状态码与响应体原样回传（404 HTML 的形状也要能原样回来）', async () => {
    reset();
    respond = (res) => {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('<h1>404 Not Found</h1>');
    };
    const res = await proxyHttpRequest({
      req: { ...localReq(`${baseUrl}/api/v1/issues`), method: 'POST', bodyJson: { x: 1 } },
    });
    expect(res.status).toBe(404);
    expect(res.body).toBe('<h1>404 Not Found</h1>');
  });
});
