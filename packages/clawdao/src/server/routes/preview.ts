/**
 * HTML 产物预览端点 —— 「源隔离」方案（plan fix-34）。
 *
 * ## 这一条路由解决的真问题
 *
 * FileManager 的「HTML 浏览模式」原来是 `<iframe srcDoc={content} sandbox="allow-scripts">`。
 * `srcDoc` 文档**继承宿主页面的 CSP**（Chromium 与 WKWebView 实测一致），
 * 而打包版宿主页的 CSP 是 `script-src 'self'`（`tauri.conf.json`，且
 * `dangerousDisableAssetCspModification` 含 `script-src` ⇒ 不注入 hash/nonce）
 * ⇒ 预览里的**每一段内联 `<script>` 都被拦掉** ⇒ 生成的 HTML 演示稿
 * 按钮全哑、只看得见静态首屏（2026-10-27 用户实测的截图）。
 *
 * ## 为什么不是「给主 CSP 加 'unsafe-inline'」
 *
 * 那会把**整个应用**的内联脚本都放开（主文档 = React 壳）。
 * 这里改成**换一个源**：预览文件由 sidecar 以普通 HTTP 文档提供
 * （`http://127.0.0.1:<port>/api/preview/...`）⇒ 它是**跨源文档**，
 * 父页面的 CSP **不**作用于它 ⇒ 它带**自己的**、只对这份内容生效的 CSP。
 *
 * ⭐ 父页面不需要放宽任何东西：`frame-src` 早就包含 `http://127.0.0.1:*`。
 *
 * ## 两条 URL 形态（为什么是「路径」而不是「查询参数」）
 *
 * 相对资源（同目录的 `./assets/x.png`）要能解析 ⇒ 预览 URL 必须**按路径**镜像
 * 文件系统，而不是 `?path=...`（相对引用会把 query 丢掉）：
 *
 *   POST /api/preview/session        { root }  → { token, expiresAt }
 *   GET  /api/preview/<token>/<rel>            → 文件本体（HTML 带 CSP）
 *
 * `<rel>` 相对 `<root>` 解析，`../` 一律拒绝（realpath 之后再比对前缀）。
 *
 * ## 鉴权模型（为什么 GET 不带 auth）
 *
 * iframe 的**导航请求**带不了 `Authorization` 头；跨站的 `SameSite=Strict`
 * cookie 也不会被发送 ⇒ 预览文档不可能走 `authMiddleware`。
 * ⇒ 改成**能力令牌**：只有**已鉴权**的 `POST /api/preview/session` 才能签发，
 * 令牌 = `base64url(payload).HMAC-SHA256`，payload 里带 `root` + 过期时间，
 * 密钥是 gateway 自己的 auth token ⇒ 服务端**无状态**、可校验、不可伪造。
 * - 令牌只对**一个 root** 有效（不能拿它读别的目录）；
 * - 30 分钟过期；
 * - 拿不到令牌的第三方页面（DNS rebinding / 恶意网页）一律 403。
 *
 * ## 预览文档的 CSP（比宿主宽松，但仍然是沙箱）
 *
 * 允许内联脚本/样式（**这正是修复的目的**）、允许同源相对资源与 data/blob；
 * 不允许连接外网（`connect-src 'none'` 会打断 `fetch`，这里给 `'self'`，
 * 本地文件之间互相取数够用，且不会把内容传出机器）。
 * ⚠️ 远程 CDN 脚本仍然禁止 —— 与修复前一致（宿主 CSP 也禁止），
 *    只是把「内联」这一条放开。
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve, sep } from 'node:path';

import type { Context } from 'hono';
import type { Hono } from 'hono';

import { authMiddleware, getAuthToken, writeGuard } from '../auth';
import { injectPreviewZoomRelay } from '../../shared/preview-zoom';
import { injectPreviewStorageShim } from '../../shared/preview-storage';

/** 预览会话有效期：30 分钟（够一次演示，又不会让令牌长期留在 URL 里）。 */
export const PREVIEW_SESSION_TTL_MS = 30 * 60 * 1000;

/**
 * 预览文档自己的 CSP。
 *
 * ⭐ 与宿主 CSP 的关键差别只有一条：`script-src` 含 `'unsafe-inline'`。
 *   其余按「沙箱内容」收紧（不许外连、不许 `<base>` 指到外站）。
 *
 * ⚠️ 不加 CSP 的 `sandbox` 指令：iframe 的 `sandbox` 属性已经给了同一组开关，
 *   而 `sandbox` 指令会把文档变成 opaque origin —— `'self'` 对相对资源的匹配
 *   在部分引擎上会随实现细节漂移，不值得用「图片可能加载不出来」去换一层重复防护。
 *   （`PreviewPanel` 侧有守卫测试钉住 `sandbox` 属性本身。）
 */
export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' blob: data:",
  "frame-src 'self' https:",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/**
 * ⭐ v1.0.33 / fix-48 —— 「画布编辑器」的注入点。
 *
 * ## 为什么编辑器脚本由**前端**提供，而不是 sidecar 自带
 *
 * 编辑器本体（slide-editor bundle，86KB）住在**前端包**里（`packages/web`），
 * 而预览文档是 sidecar 以**跨源**方式提供的 ⇒ 预览文档的 CSP 是
 * `script-src 'self' 'unsafe-inline' blob:` ⇒ 脚本必须由**预览同源**提供
 * ⇒ 只能由 sidecar 送出去。
 *
 * 若让 sidecar 自带一份 bundle ⇒ 同一份编辑器要**存两份**（前端 + sidecar），
 * 还得改 Tauri 的资源打包 ⇒ 天然会漂移。
 *
 * ⇒ 折中：**前端把 bundle 随 session 请求一起 POST 上来**，sidecar 只在内存里
 * 按 token 存一份并按需提供 ⇒ **单一真相源仍是前端那份**，
 * sidecar 不新增任何打包资产。
 *
 * ## 安全边界（为什么这不是「任意脚本注入」）
 *
 * - 只有**已鉴权**的 `POST /api/preview/session`（`writeGuard`）能带 editor 载荷；
 * - 载荷只对**那一个**预览 token 生效（30 分钟过期），换 token 取不到；
 * - 注入的 `<script>` 带 `data-clawdao-editor="1"` 标记 ⇒ 宿主导出时能精确剔除，
 *   不会把「预览期脚本」写进用户的源文件。
 */
export const EDITOR_SCRIPT_NAME = '__clawdao_editor.js';

/** editor 载荷的大小上限（bundle ≈ 86KB ⇒ 2MB 足够宽松，也挡住滥用）。 */
export const MAX_EDITOR_SCRIPT_BYTES = 2 * 1024 * 1024;

/**
 * 预览会话附带的编辑器脚本。
 *
 * ⭐ **只存内存**：sidecar 重启即失效（预览会话本来也是 30 分钟就过期）。
 */
interface EditorPayload {
  /** 要提供的脚本正文（bundle + 胶水）。 */
  script: string;
  /** 过期时间（与预览会话同寿）。 */
  expiresAt: number;
}

const editorPayloads = new Map<string, EditorPayload>();

/**
 * 清理过期载荷（顺带防止 map 无限增长）。
 *
 * ⭐ 为什么要专门清理：每个预览会话的载荷是**一份 86KB 的编辑器脚本**
 *   ⇒ 不清理 ⇒ 用户开 100 次预览就常驻 8MB ⇒ 是个**真泄漏**。
 *
 * ⭐ 纯函数（store 传进来）⇒ 可单测（私有 map 没法直接构造）。
 *
 * @returns 被清掉的条数
 */
export function pruneEditorPayloads(store: Map<string, EditorPayload>, now: number): number {
  let removed = 0;
  for (const [token, payload] of store) {
    if (payload.expiresAt <= now) {
      store.delete(token);
      removed += 1;
    }
  }
  return removed;
}

/**
 * 把编辑器脚本标签注入 HTML（在 `</body>` 之前）。
 *
 * - 纯函数（便于单测）；
 * - 标签带 `data-clawdao-editor="1"` ⇒ 宿主侧导出时能**精确**剔除
 *   （上游 `exportClean()` 只认 `textContent`，`<script src>` 的 `textContent`
 *   是空串 ⇒ 会被漏进导出结果）；
 * - `src` 用**根相对**路径 ⇒ 解析到预览自身的源（预览 CSP 只放行 `'self'`）。
 */
export function injectEditorScript(html: string, token: string): string {
  const tag = `<script data-clawdao-editor="1" src="/api/preview/${encodeURIComponent(token)}/${EDITOR_SCRIPT_NAME}"></script>`;
  const idx = html.lastIndexOf('</body>');
  if (idx < 0) return `${html}${tag}`;
  return `${html.slice(0, idx)}${tag}${html.slice(idx)}`;
}

/** 扩展名 → Content-Type（够预览用；未命中一律 octet-stream，绝不猜成 html）。 */
const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
};

export function mimeForPreviewPath(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 签名密钥。
 *
 * 正常形态用 gateway 的 auth token（重启/换 token ⇒ 旧预览自动失效，
 * 这是**想要**的行为）；开放模式（`CLAWDAO_AGENT_SERVER_OPEN=1`）没有 token
 * ⇒ 退化成进程内随机密钥（重启即失效）。
 */
let fallbackSecret: string | null = null;
function previewSecret(): string {
  const token = getAuthToken();
  if (token) return token;
  if (!fallbackSecret) fallbackSecret = randomBytes(32).toString('hex');
  return fallbackSecret;
}

/**
 * 签发预览令牌。`root` 必须已经过调用方的合法性校验（这里只做签名）。
 *
 * ⭐⭐ payload 里带一个**随机 nonce** —— 否则**同一毫秒**内发的两个会话
 * 会拿到**完全相同**的令牌（payload 只由 `root` + 过期时间决定）：
 *   - 令牌是**能力凭证** ⇒ 同一个令牌发两次 ⇒ 两次会话互相可见；
 *   - fix-48 之后更严重 ⇒ **编辑器脚本载荷按令牌存** ⇒ 后发的会覆盖先发的
 *     ⇒ 出现了「我明明没带编辑器，却拿到了别人的编辑器脚本」。
 * ⇒ 令牌必须**每次唯一**。
 */
export function issuePreviewToken(root: string, now: number = Date.now()): { token: string; expiresAt: number } {
  const expiresAt = now + PREVIEW_SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ r: root, e: expiresAt, n: randomBytes(12).toString('hex') }),
    'utf-8',
  ).toString('base64url');
  const sig = createHmac('sha256', previewSecret()).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

/** 校验预览令牌；失败（格式/签名/过期）一律返回 `null`。 */
export function verifyPreviewToken(token: string, now: number = Date.now()): { root: string } | null {
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return null;

  const expected = createHmac('sha256', previewSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expected, 'utf-8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let data: { r?: unknown; e?: unknown };
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as { r?: unknown; e?: unknown };
  } catch {
    return null;
  }
  if (typeof data.r !== 'string' || !isAbsolute(data.r)) return null;
  if (typeof data.e !== 'number' || !Number.isFinite(data.e) || data.e <= now) return null;
  return { root: data.r };
}

/**
 * 把 `<root>/<rel>` 解析成**真实文件路径**（唯一的安全边界）。
 *
 * 三条不变式：
 *   1. `root` 必须是**已存在的绝对目录**（realpath 之后做比较，防符号链接绕过）；
 *   2. 目标文件 realpath 之后必须仍在 root 之下（`..` / 软链逃逸一律拒绝）；
 *   3. 必须是**普通文件**（目录不列、设备文件不读）。
 */
export function resolvePreviewPath(
  root: string,
  rel: string,
): { ok: true; path: string } | { ok: false; reason: 'bad-root' | 'outside-root' | 'not-found' | 'not-a-file' } {
  if (!isAbsolute(root)) return { ok: false, reason: 'bad-root' };

  let realRoot: string;
  try {
    realRoot = realpathSync(root);
    if (!statSync(realRoot).isDirectory()) return { ok: false, reason: 'bad-root' };
  } catch {
    return { ok: false, reason: 'bad-root' };
  }

  const target = resolve(realRoot, rel);
  let realTarget: string;
  try {
    realTarget = realpathSync(target);
  } catch {
    return { ok: false, reason: 'not-found' };
  }

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    return { ok: false, reason: 'outside-root' };
  }
  try {
    if (!statSync(realTarget).isFile()) return { ok: false, reason: 'not-a-file' };
  } catch {
    return { ok: false, reason: 'not-found' };
  }
  return { ok: true, path: realTarget };
}

/** 从请求路径里取出 `<rel>`（token 之后的部分），做一次百分号解码。 */
export function relPathFromPreviewUrl(url: string, token: string): string | null {
  const prefix = `/api/preview/${token}/`;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith(prefix)) return null;
  const raw = pathname.slice(prefix.length);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function registerPreviewRoutes(app: Hono) {
  /**
   * 建立预览会话 —— **必须已鉴权**（`writeGuard`：来源 + 身份）。
   *
   * Body: `{ root: string, editor?: { script: string } }` —— 绝对目录。
   * 返回 `{ token, expiresAt }`。
   *
   * ⭐ fix-48：`editor.script` 是**前端送上来的编辑器脚本**（bundle + 胶水），
   *   sidecar 只在内存里按 token 存一份 —— 见 `EDITOR_SCRIPT_NAME` 的注释。
   */
  app.post('/api/preview/session', writeGuard, async (c: Context) => {
    const body = await c.req
      .json<{ root?: unknown; editor?: { script?: unknown } }>()
      .catch(() => ({ root: undefined, editor: undefined }));
    const root = typeof body.root === 'string' ? body.root.trim() : '';
    if (!root || !isAbsolute(root)) {
      return c.json({ error: 'root must be an absolute directory path' }, 400);
    }
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
      if (!statSync(realRoot).isDirectory()) throw new Error('not a directory');
    } catch {
      return c.json({ error: 'root is not a readable directory' }, 400);
    }
    const { token, expiresAt } = issuePreviewToken(realRoot);

    // ⭐ fix-48：附带编辑器脚本（可选）。**只有已鉴权的这条路由能带** ⇒
    //   第三方页面拿不到令牌，也就无法往别人的预览里注入脚本。
    const script = body.editor?.script;
    if (typeof script === 'string' && script.length > 0) {
      if (script.length > MAX_EDITOR_SCRIPT_BYTES) {
        return c.json({ error: 'editor script too large' }, 413);
      }
      pruneEditorPayloads(editorPayloads, Date.now());
      editorPayloads.set(token, { script, expiresAt });
    }

    return c.json({ token, expiresAt });
  });

  /**
   * 预览文件本体 —— **不带 `authMiddleware`**（iframe 导航带不了头/跨站 cookie）。
   * 凭令牌访问，令牌只对一个 root 有效。
   */
  app.get('/api/preview/:token/*', async (c: Context) => {
    const token = c.req.param('token') ?? '';
    const verified = verifyPreviewToken(token);
    if (!verified) return c.text('Preview session expired or invalid', 403);

    const rel = relPathFromPreviewUrl(c.req.url, token);
    if (!rel) return c.text('Bad Request', 400);

    // ⭐ fix-48：编辑器脚本本体（**不是磁盘上的文件** ⇒ 必须在这里特判，
    //   否则会掉进下面的「按路径找文件」分支 ⇒ 404）。
    if (rel === EDITOR_SCRIPT_NAME) {
      pruneEditorPayloads(editorPayloads, Date.now());
      const payload = editorPayloads.get(token);
      if (!payload) return c.text('Not Found', 404);
      return new Response(payload.script, {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    const resolved = resolvePreviewPath(verified.root, rel);
    if (!resolved.ok) {
      if (resolved.reason === 'outside-root') return c.text('Forbidden', 403);
      if (resolved.reason === 'not-a-file') return c.text('Not Found', 404);
      if (resolved.reason === 'not-found') return c.text('Not Found', 404);
      return c.text('Bad Request', 400);
    }

    const contentType = mimeForPreviewPath(resolved.path);
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      // 预览是「打开时读一次」的语义：不缓存，避免改写文件后看到旧内容。
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // 不把预览 URL（含令牌）带到外部站点。
      'Referrer-Policy': 'no-referrer',
      // ⭐ 预览 iframe 是**不透明源**（sandbox 没有 allow-same-origin）⇒ 页面里
      //   `fetch('同目录.json')` 的 Origin 头是字面量 `null` ⇒ 不在 CORS 白名单里
      //   ⇒ 被浏览器拦掉（2026-12-02 实测：页面因此拿不到同目录数据）。
      //   ⇒ 预览文件按「凭令牌访问」设计（令牌是 HMAC + 随机 nonce，不可猜），
      //   所以这里放开跨源读取；`*` 同时意味着**不带 cookie**（浏览器会拒绝
      //   带凭据的请求）⇒ 预览页依然碰不到 gateway 的会话 cookie。
      'Access-Control-Allow-Origin': '*',
    };
    if (contentType.startsWith('text/html')) {
      headers['Content-Security-Policy'] = PREVIEW_CSP;

      // ⭐ fix-48：给带编辑器的会话**注入**编辑器脚本标签。
      //   （注入发生在**预览响应**里 ⇒ 磁盘上的源文件始终是干净的。）
      //
      // ⭐ v1.0.34 / plan 121 —— HTML 预览**总是**注入**缩放中继脚本**：
      //   预览是**跨源文档** ⇒ iframe 里的 wheel 事件不会冒泡到父页
      //   ⇒ 宿主的 ctrl+滚轮监听收不到 ⇒ 由这段 relay 代为上报。
      //
      // ⭐ 存储兜底（`shared/preview-storage.ts`）：不透明源里 `localStorage`
      //   会抛 SecurityError ⇒ 页面只要在渲染路径上碰它就整页崩 ⇒ 注入内存版兜底。
      pruneEditorPayloads(editorPayloads, Date.now());
      const source = await Bun.file(resolved.path).text();
      const withZoom = injectPreviewZoomRelay(source);
      if (editorPayloads.has(token)) {
        return new Response(injectPreviewStorageShim(injectEditorScript(withZoom, token)), { headers });
      }
      return new Response(injectPreviewStorageShim(withZoom), { headers });
    }

    if (!existsSync(resolved.path)) return c.text('Not Found', 404);
    return new Response(Bun.file(resolved.path), { headers });
  });
}
