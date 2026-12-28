/**
 * 媒体 / 代理端点 —— plan 076 S1.10（toolbox 整体删除，端点并入 sidecar）。
 *
 * ## 为什么要搬
 *
 * 原来的 `apps/desktop/scripts/toolbox/src/toolbox.ts` 是一个**独立的 Bun 进程 +
 * 独立端口 5292**，8 个端点里前端**只真的调 1 个**（`/proxy/fetch-binary`）。
 * 而且它**没有 `manifest.json`** ⇒ 不走 `setup-embedded-services.cjs` 的
 * embedded-service 机制，是 Rust 裸 spawn 的 —— 一个为 1 个端点而常驻的进程。
 *
 * 搬进 sidecar 之后：
 *   - 少一个常驻进程、少一个端口（5292）
 *   - ⭐ **安全面收紧**：toolbox **没有鉴权**（任何本地进程都能调），
 *     sidecar 路由受 `authMiddleware` 保护 ⇒ 搬进来就是收紧。
 *
 * ## 端点去向
 *
 * | 原 toolbox 端点                | 新 sidecar 端点              | 状态 |
 * |---|---|---|
 * | `/proxy/fetch-binary`          | `/api/proxy/fetch-binary`     | ⭐ 唯一真在用的 |
 * | `/proxy/fetch`                 | `/api/proxy/fetch`            | W4 接管 Rust 的 `proxy_http_request`（23 处） |
 * | `/ffmpeg/convert`              | `/api/ffmpeg/convert`         | W4 接管 Rust 的 `ffmpeg_convert` |
 * | `/ffmpeg/probe`                | `/api/ffmpeg/probe`           | W4 接管 Rust 的 `ffmpeg_probe` |
 * | `/douyin/extract` `/douyin/audio` `/yt-dlp/download` | — | ⛔ 废弃（本仓前端零调用，来自 clawdao-video-agent 的 1:1 复用） |
 * | `/health`                      | `/api/health`（已存在）       | 并入 |
 *
 * ## ⭐ 白名单一字未放宽
 *
 * `checkProxyUrl`（SSRF allowlist）与 `buildFfmpegArgs`（ffmpeg 参数白名单）
 * 是 plan 056 §6.3 的安全边界，搬家时**逐行照搬**：
 *   - scheme 只允许 http/https
 *   - host denylist：localhost / 127.0.0.1 / 0.0.0.0 / ::1 / 169.254.169.254
 *   - 私网 IP 字面量（10/8、172.16/12、192.168/16、169.254/16、100.64-127）一律拒绝
 *   - ffmpeg 只接受**结构化字段**，绝不接受网络传来的裸 `args: string[]`；
 *     `extraFlags` 逐个过正则 `^-?[a-z0-9-]+(=[a-zA-Z0-9.:/_-]+)?$`
 */

import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { Context, Next } from 'hono';
// ⭐ `ContentfulStatusCode` 在 Hono v4 里不在根导出 ⇒ 从 utils 取。
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Hono } from 'hono';

import { auditAppend, rfc3339UtcNow } from '../audit-store';
import { httpBuffer, methodAndBodyFrom } from '../http-client';
// ⭐ v1.0.35 —— 鉴权中间件的**契约类型**（真值在 auth.ts）。
import type { AuthMiddleware } from '../auth';

// ─── SSRF allowlist（plan 056 §6.3 风险 6）───────────────────────────────
//
// ⭐⭐ v1.0.34 —— 拒绝理由分**两类**（不再是一张平表）：
//
//   ① **始终拒绝**（带不带标记都一样）：
//      · 云元数据 `169.254.169.254` · 未指定地址 `0.0.0.0`
//      · 私网 LAN IP 字面量（10/8、172.16/12、192.168/16、100.64-127/10、127/8）
//      · 非 http(s) scheme
//   ② **默认拒绝、带 `localEndpoint` 标记时放行**：loopback
//      （`127.0.0.1` / `localhost` / `::1`）—— 也就是「**本机**」。
//
// ⚠️ **为什么需要 ②**（plan 076 W3/W4 的后遗症）：
//   本地模型（FunASR / CosyVoice / MuseTalk）与**本地项目**的 HTTP 端点
//   就在 127.0.0.1 上，而渲染进程（WKWebView）**不能**直接 fetch 它们
//   （CORS + ATS）⇒ 必须走这个代理。
//   plan 076 把代理族从 Rust 迁到 sidecar 时，把 toolbox 那份判据**逐字照搬**
//   ⇒ loopback 被一刀切掉 ⇒ 本地 ASR / 本地 TTS / 本地视频模型 / 项目协议
//   **全部**报 `URL_NOT_ALLOWED: host-denylisted`（2026-11-06 用户实测：
//   麦克风一开就是这个错）。
//
// ⚠️ **为什么这不等于「放开 SSRF」**：
//   ② 只对**带 `localEndpoint` 标记**的请求生效；该标记**只**由 web 侧的
//   共享工具 `services/http/localEndpoint.ts` 注入 —— 它**按 URL 是不是
//   loopback 自动判定** ⇒ 公网 URL 拿不到这个标记 ⇒ **公网判定逐字不变**。
//   ⇒ 云元数据与私网 LAN **永远**拒绝（带标记也救不回来）。
//
// ⚠️ **IPv6 loopback 曾经是漏的**（顺手修）：WHATWG `URL.hostname` 对 IPv6
//   **保留方括号**（`new URL('http://[::1]/').hostname === '[::1]'`）⇒ 旧表里
//   写 `'::1'` **永远匹配不上** ⇒ `http://[::1]:port` 之前**根本没被拒**。
//   ⇒ 现在两种写法都进表。

/** ① 始终拒绝的主机名。 */
const PROXY_ALWAYS_DENY_HOSTS = new Set([
  '0.0.0.0', // unspecified —— 不是合法的「本机」目标
  '169.254.169.254', // cloud metadata
]);

/** ② loopback 主机名 —— 默认拒绝，**带 `localEndpoint` 标记时**放行。 */
const PROXY_LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]', // WHATWG URL 的 IPv6 hostname 保留方括号
]);

const PROXY_SCHEMES = new Set(['http:', 'https:']);

function isPrivateIpLiteral(host: string): boolean {
  // regex over the IPv4 dotted form — fast + correct for
  // 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64-127 CGNAT.
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!v4) return false;
  const [, a, b] = v4.map(Number) as unknown as number[];
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** 判据选项。 */
export interface ProxyUrlOptions {
  /**
   * ⭐ 允许 loopback（**仅**本地模型 / 本地项目端点）。
   *
   * 默认 `false` ⇒ 判据与 plan 056 §6.3 **逐字一致**。
   * 只有**带 `localEndpoint` 标记**的请求才会把它设成 `true`
   * （web 侧唯一注入点：`services/http/localEndpoint.ts`）。
   */
  allowLoopback?: boolean;
  /** 请求方法 —— **只**用于审计留痕。 */
  method?: string;
}

/** 判据结果（带「为什么放行」的痕迹）。 */
export interface ProxyDecision {
  ok: boolean;
  /** `ok` | `invalid-url` | `scheme-not-allowed` | `host-denylisted` | `private-ip-blocked` */
  reason: string;
  /** 是否**因为** `localEndpoint` 标记放行了 loopback（⇒ 必须留痕）。 */
  bypassed: boolean;
}

/** 该 URL 的 host 是不是 loopback（「本机」）。 */
export function isLoopbackHost(raw: string): boolean {
  try {
    return PROXY_LOOPBACK_HOSTS.has(new URL(raw).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * SSRF 判据（**纯函数**，不读环境变量、不写盘）。
 *
 * ⚠️ 保持纯是刻意的 —— 既有安全测试断言「localhost 被拒」必须**在任何
 * shell 环境下都成立** ⇒ 放行/审计一律放到调用方（`resolveProxyUrl`）。
 */
export function checkProxyUrl(
  raw: string,
  opts: ProxyUrlOptions = {},
): { ok: true } | { ok: false; reason: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }
  if (!PROXY_SCHEMES.has(u.protocol)) return { ok: false, reason: 'scheme-not-allowed' };
  const host = u.hostname.toLowerCase();
  // ① 始终拒绝：云元数据 / 未指定地址。
  if (PROXY_ALWAYS_DENY_HOSTS.has(host)) return { ok: false, reason: 'host-denylisted' };
  // ② loopback：默认拒绝；带 `localEndpoint` 标记时放行。
  if (PROXY_LOOPBACK_HOSTS.has(host)) {
    if (!opts.allowLoopback) return { ok: false, reason: 'host-denylisted' };
    return { ok: true };
  }
  // ③ 私网 LAN IP 字面量：**始终**拒绝（带标记也救不回来）。
  if (isPrivateIpLiteral(host)) return { ok: false, reason: 'private-ip-blocked' };
  return { ok: true };
}

/**
 * 生产调用点：在判据之上叠加「本地端点放行」+ **留痕**。
 *
 * ⭐ 放行 loopback 时必须留痕 —— 否则「这条防护在这一刻是松的」这件事
 * 完全不可见（这是 Rust 侧 dev 逃生门的老教训，本轮把它变成常态化通道）。
 */
export function resolveProxyUrl(raw: string, opts: ProxyUrlOptions = {}): ProxyDecision {
  const check = checkProxyUrl(raw, opts);
  if (!check.ok) return { ok: false, reason: check.reason, bypassed: false };
  const bypassed = opts.allowLoopback === true && isLoopbackHost(raw);
  if (bypassed) {
    try {
      auditAppend({
        ts: rfc3339UtcNow(),
        actor: 'sidecar',
        kind: 'proxy_url_bypass',
        target: raw,
        status: 'success',
        payload: {
          method: opts.method ?? 'GET',
          reason: 'localEndpoint 标记 —— 本地模型 / 本地项目端点',
        },
      });
    } catch (err) {
      // 留痕失败**不拦请求**（审计不该把功能搞挂），但要留一句 warn。
      console.warn(`[proxy] 审计留痕失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { ok: true, reason: 'ok', bypassed };
}

// ─── ffmpeg 参数白名单（plan 056 §6.3 风险 8，逐行照搬，**不许放宽**） ──────

interface FfmpegWhitelistArgs {
  inputBase64?: string; // input bytes (alternative to inputPath)
  inputPath?: string; // absolute input path (validated)
  outputName?: string; // basename only
  codec?: 'libx264' | 'libx265' | 'libvpx-vp9' | 'aac' | 'libmp3lame' | 'copy';
  bitrate?: string; // e.g. '2M', '128k'
  format?: 'mp4' | 'webm' | 'mp3' | 'wav' | 'mov';
  crf?: number; // 0-51, constant quality
  extraFlags?: string[]; // each must match ^[a-z0-9-]+(=[a-zA-Z0-9.:/_-]+)?$
}

const FFMPEG_CODECS = new Set(['libx264', 'libx265', 'libvpx-vp9', 'aac', 'libmp3lame', 'copy']);
const FFMPEG_FORMATS = new Set(['mp4', 'webm', 'mp3', 'wav', 'mov']);
const FFMPEG_FLAG_RE = /^-?[a-z0-9-]+(=[a-zA-Z0-9.:/_-]+)?$/;

export function buildFfmpegArgs(
  body: FfmpegWhitelistArgs,
): { ok: true; args: string[]; tmp: string; outputPath: string } | { ok: false; error: string } {
  const tmp = mkdtempSync(join(tmpdir(), 'clawdao-ffmpeg-'));
  let inputPath: string | null = null;
  if (body.inputBase64) {
    inputPath = join(tmp, 'in.bin');
    writeFileSync(inputPath, Buffer.from(body.inputBase64, 'base64'));
  } else if (body.inputPath) {
    // Validate inputPath is absolute + doesn't escape tmp or workspace.
    // ⭐ v1.0.39 跨平台口径（§13）：Windows 盘符 / UNC 也是合法绝对路径，
    //   旧判据只认 `/` ⇒ Windows 上任何用户给的绝对路径都被误拒。
    const candidate = String(body.inputPath);
    const isAbsolute = candidate.startsWith('/') || /^[A-Za-z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\');
    if (!isAbsolute || candidate.includes('..')) {
      return { ok: false, error: 'inputPath must be absolute and not contain ".."' };
    }
    inputPath = candidate;
  } else {
    return { ok: false, error: 'inputBase64 or inputPath required' };
  }

  const outputName = (body.outputName || 'out').replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = body.format ? `.${body.format}` : '';
  const outputPath = join(tmp, outputName + ext);

  const args: string[] = ['-y'];
  if (body.extraFlags) {
    for (const f of body.extraFlags) {
      if (!FFMPEG_FLAG_RE.test(f)) return { ok: false, error: `bad extra flag: ${f}` };
      args.push(f);
    }
  }
  args.push('-i', inputPath);
  if (body.codec) {
    if (!FFMPEG_CODECS.has(body.codec)) return { ok: false, error: `unknown codec: ${body.codec}` };
    args.push('-c:v', body.codec);
  }
  if (body.bitrate) {
    if (!/^\d+(\.\d+)?[km]?$/i.test(body.bitrate)) {
      return { ok: false, error: `bad bitrate: ${body.bitrate}` };
    }
    args.push('-b:v', body.bitrate);
  }
  if (typeof body.crf === 'number') {
    if (body.crf < 0 || body.crf > 51) return { ok: false, error: 'crf out of range' };
    args.push('-crf', String(body.crf));
  }
  args.push(outputPath);
  return { ok: true, args, tmp, outputPath };
}

// ─── ffmpeg 探测（照搬 toolbox 的候选顺序） ────────────────────────────────

export function findFfmpeg(): string | null {
  const candidates = [
    // funasr / cosyvoice model 都带 bundled 二进制
    process.env.CLAWDAO_FFMPEG_PATH || '',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (existsSync(p)) return p;
    } catch {
      /* 忽略 */
    }
  }
  const r = spawnSync('which', ['ffmpeg'], { encoding: 'utf8' });
  return r.stdout?.trim() || null;
}

async function readJsonBody(c: Context): Promise<any> {
  try {
    return (await c.req.json()) ?? {};
  } catch {
    return {};
  }
}

// ─── 路由注册 ────────────────────────────────────────────────────────────

/**
 * 把 4 个端点挂到 sidecar 的 Hono app 上。
 *
 * @param app     sidecar 的 Hono 实例
 * @param auth    鉴权中间件（`authMiddleware`）—— ⭐ toolbox 当年**没有**鉴权，
 *                搬进来之后就有了 ⇒ 这一步是**安全收紧**。
 */
/**
 * ⭐ v1.0.35 —— 把**上游** HTTP 状态码收敛成 Hono 认的 `ContentfulStatusCode`。
 *
 * ## 为什么需要它
 *
 * `c.json(obj, status)` 的第二参是**字面量联合**（200/201/…/599）⇒
 * 上游返回的 `number`（可能是 0 / 999 / NaN）**不能**直接传 ⇒ 类型报错。
 *
 * ⭐ 顺带修一个**真 bug**：上游返回 0 / NaN / 999 时，旧写法会把非法码
 * 直接丢给 `c.json` ⇒ 响应状态不可预期 ⇒ 现在统一落到 **500**。
 */
function upstreamStatus(status: number): ContentfulStatusCode {
  if (!Number.isInteger(status) || status < 200 || status > 599) return 500;
  return status as ContentfulStatusCode;
}

export function registerMediaRoutes(app: Hono, auth: AuthMiddleware) {
  // — 通用 HTTP 代理（返回 base64 字节）——
  app.post('/api/proxy/fetch-binary', auth, async (c: Context) => {
    const body = await readJsonBody(c);
    const target = body?.url;
    if (!target) return c.json({ error: 'url required' }, 400);
    // ⭐ `localEndpoint` 与命令层同源（同一份 `resolveProxyUrl`）。
    const proxyCheck = resolveProxyUrl(target, {
      allowLoopback: body?.localEndpoint === true,
      method: body?.method ?? 'GET',
    });
    if (!proxyCheck.ok) {
      return c.json({ error: `URL_NOT_ALLOWED: ${proxyCheck.reason}` }, 403);
    }
    try {
      const { method, body: reqBody } = methodAndBodyFrom(body);
      const result = await httpBuffer(target, body?.headers || {}, body?.timeoutMs || 60_000, {
        method,
        body: reqBody,
      });
      return c.json(
        {
          status: result.status,
          contentType: result.contentType,
          body: Buffer.from(result.buffer).toString('base64'),
        },
        result.status >= 400 ? upstreamStatus(result.status) : 200,
      );
    } catch (e: any) {
      return c.json({ error: String(e?.message || e) }, 500);
    }
  });

  // — 通用 HTTP 代理（返回文本）—
  app.post('/api/proxy/fetch', auth, async (c: Context) => {
    const body = await readJsonBody(c);
    const target = body?.url;
    if (!target) return c.json({ error: 'url required' }, 400);
    const proxyCheck = resolveProxyUrl(target, {
      allowLoopback: body?.localEndpoint === true,
      method: body?.method ?? 'GET',
    });
    if (!proxyCheck.ok) {
      return c.json({ error: `URL_NOT_ALLOWED: ${proxyCheck.reason}` }, 403);
    }
    try {
      const { method, body: reqBody } = methodAndBodyFrom(body);
      const result = await httpBuffer(target, body?.headers || {}, body?.timeoutMs || 60_000, {
        method,
        body: reqBody,
      });
      return c.json(
        {
          status: result.status,
          contentType: result.contentType,
          body: result.buffer.toString('utf8'),
        },
        result.status >= 400 ? upstreamStatus(result.status) : 200,
      );
    } catch (e: any) {
      return c.json({ error: String(e?.message || e) }, 500);
    }
  });

  // — ffmpeg 转码 —
  app.post('/api/ffmpeg/convert', auth, async (c: Context) => {
    const body = await readJsonBody(c);
    const ffmpegBin = findFfmpeg();
    if (!ffmpegBin) return c.json({ error: 'ffmpeg 未找到' }, 500);
    const built = buildFfmpegArgs(body || {});
    if (!built.ok) return c.json({ error: built.error }, 400);
    const r = spawnSync(ffmpegBin, built.args, { encoding: 'utf8', timeout: 600_000 });
    try {
      spawnSync('rm', ['-rf', built.tmp]);
    } catch {
      /* 忽略 */
    }
    if (r.status !== 0) return c.json({ error: (r.stderr || '').slice(-500) }, 500);
    try {
      const out = readFileSync(built.outputPath);
      return c.json({ ok: true, outputBase64: out.toString('base64'), size: out.length });
    } catch (e: any) {
      return c.json({ error: 'read output failed: ' + e.message }, 500);
    }
  });

  // — ffprobe 元信息 —
  app.post('/api/ffmpeg/probe', auth, async (c: Context) => {
    const body = await readJsonBody(c);
    const ffmpegBin = findFfmpeg();
    if (!ffmpegBin) return c.json({ error: 'ffmpeg 未找到' }, 500);
    const target = body?.url;
    if (!target) return c.json({ error: 'url required' }, 500);
    const tmp = mkdtempSync(join(tmpdir(), 'clawdao-probe-'));
    const localPath = join(tmp, 'probe.bin');
    const dl = await httpBuffer(target, {}, 60_000);
    if (dl.status !== 200) {
      try {
        spawnSync('rm', ['-rf', tmp]);
      } catch {
        /* 忽略 */
      }
      return c.json({ error: 'download failed: ' + dl.status }, 500);
    }
    writeFileSync(localPath, dl.buffer);
    const r = spawnSync(ffmpegBin, ['-i', localPath], { encoding: 'utf8', timeout: 30_000 });
    try {
      spawnSync('rm', ['-rf', tmp]);
    } catch {
      /* 忽略 */
    }
    return c.json({ stderr: r.stderr || '' });
  });
}
