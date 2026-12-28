/**
 * gateway 的**静态托管** —— plan 076 W1（单源化）。
 *
 * ## 为什么要有
 *
 * 目标形态是「**一个 npm 包 + 一条命令 + 浏览器就是完整客户端**」：
 *
 * ```
 * npm i -g @clawdao/clawdao
 * clawdao gateway start      # → 起 gateway，托管前端，打开浏览器
 * ```
 *
 * ⇒ 前端的静态资源必须**由 gateway 自己托管**（同一个进程、同一个端口）。
 * 这带来两个直接好处：
 *
 *   1. **同源** ⇒ 不需要 CORS ⇒ CORS 的通配配置可以删掉（验收 A5）
 *      ⇒ 顺带关掉「任何本地网页都能调本机 API」这个面。
 *   2. **一条 URL** ⇒ 浏览器形态与 Tauri 形态加载**同一份** dist
 *      （验收 A12：同一份前端，两种形态）。
 *
 * ## 静态资源从哪来
 *
 * `packages/clawdao/web/` —— 由 `packages/web`（前端源码）构建后拷进来。
 * npm 包发布时它就在 `files` 白名单里（验收 A9）。
 *
 * ⭐ **找不到时不能静默** —— 那意味着「装完了打开是一片空白」，
 *   而用户根本不知道该去构建前端。⇒ 这里返回一段**可操作的**提示。
 */

import type { Hono, Context } from 'hono';
import { existsSync, statSync } from 'fs';
import { join, resolve, extname, sep } from 'path';

import { setSessionCookie } from './auth';

/** 前端产物目录（相对包根）。 */
export const WEB_DIST_REL = 'web';

/**
 * 解析前端产物目录的**绝对路径**。
 *
 * 查找顺序：
 *   1. `CLAWDAO_WEB_DIR` 环境变量（显式覆盖）
 *   2. `<包根>/web/`（npm 包形态：产物就在包里）
 *   3. `<包根>/../web/dist/`（仓库开发态：前端源码在 packages/web，构建产物在 dist）
 */
export function resolveWebDist(pkgRoot: string): string | null {
  const candidates = [
    process.env.CLAWDAO_WEB_DIR,
    join(pkgRoot, WEB_DIST_REL),
    join(pkgRoot, '..', 'web', 'dist'),
  ].filter(Boolean) as string[];

  for (const c of candidates) {
    const abs = resolve(c);
    if (existsSync(join(abs, 'index.html'))) return abs;
  }
  return null;
}

/** 极简 MIME 表（只覆盖前端产物真正会用到的类型）。 */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/** 文件名里带 hash 的产物（`index-abc123.js`）⇒ 长期缓存。 */
function cacheControlFor(file: string): string {
  if (/-[A-Za-z0-9_]{8,}\.(js|mjs|css|png|jpg|jpeg|svg|woff2?|ttf|webp)$/.test(file)) {
    return 'public, max-age=31536000, immutable';
  }
  return 'no-cache';
}

/**
 * 把静态托管挂到 app 上。
 *
 * @param app      Hono 实例
 * @param pkgRoot  包根（`packages/clawdao/` 或 npm 安装目录）
 */
export function registerStaticRoutes(app: Hono, pkgRoot: string): void {
  const dist = resolveWebDist(pkgRoot);
  const indexHtml = dist ? join(dist, 'index.html') : null;

  // SPA fallback：任何**不是** `/api/` 的 GET，若不是真实文件 ⇒ 回 index.html。
  // ⭐ 前端**没有 client-side router**（plan 076 §1.16 实测：`createBrowserRouter` /
  //   `BrowserRouter` / `HashRouter` 全仓零命中，只有 `/overlay` 一个特例）
  //   ⇒ fallback 逻辑极简。
  app.get('*', async (c: Context) => {
    const path = new URL(c.req.url).pathname;

    // `/api/*` 一律不落到静态资源（404 要说清楚是 API 404）。
    if (path.startsWith('/api/')) {
      return c.json({ error: `No such API route: ${path}` }, 404);
    }

    if (!dist || !indexHtml) {
      return c.text(
        [
          'ClawDao gateway 已在运行，但**没有找到前端产物**。',
          '',
          '前端产物目录（任选其一）：',
          '  · <包根>/web/            ← npm 安装形态（npm i -g @clawdao/clawdao 时就在包里）',
          '  · <包根>/../web/dist/    ← 仓库开发形态（先跑前端构建）',
          '',
          '也可以用 CLAWDAO_WEB_DIR 环境变量显式指定。',
          '',
          `API 本身是可用的（例：/api/health）。`,
        ].join('\n'),
        503,
      );
    }

    // 1) 命中真实文件？⇒ 直接发它。
    const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
    const candidate = resolve(dist, rel);
    // ⭐ 防目录穿越：解析后的路径必须仍在 dist 之内。
    //
    // ⚠️⚠️ **分隔符必须用 `sep`，不能写死 '/'**（2026-10-22 实测踩到）：
    //   `dist` 与 `candidate` 在 Windows 上是**反斜杠**（`C:\...\web\logo.svg`），
    //   而 `dist + '/'` 是**正斜杠**（`C:\...\web/`）⇒ `startsWith` **恒为 false**
    //   ⇒ **每一个**静态资源都走不到「命中真实文件」那条路 ⇒ 全部回落到
    //   SPA fallback（index.html）。
    //   症状：浏览器打开 gateway 后**永远停在静态 splash**（React 根本没启动，
    //   因为 `<script src="/assets/index-xxx.js">` 拿到的是 HTML ⇒ 语法错误）。
    //   macOS / Linux 上 `sep === '/'` ⇒ 恰好没事 ⇒ **只在 Windows 上炸**。
    const withinDist = candidate === dist || candidate.startsWith(dist + sep);
    if (withinDist && existsSync(candidate) && statSync(candidate).isFile()) {
      const body = await Bun.file(candidate).arrayBuffer();
      c.header('Content-Type', MIME[extname(candidate).toLowerCase()] ?? 'application/octet-stream');
      c.header('Cache-Control', cacheControlFor(rel));
      // ⭐ plan 076 W1：**发 HTML 时顺带种下会话 cookie**（HttpOnly + SameSite=Strict）。
      //   前端第一次拿到页面时浏览器就把会话建立好了 ⇒ 之后所有同源 `/api/*`
      //   请求都自动带 cookie ⇒ 前端**不需要**再管 token。
      //   （只在 HTML 上种：静态资源不需要每次都种。）
      if (extname(candidate).toLowerCase() === '.html') {
        setSessionCookie(c);
      }
      return c.body(body);
    }

    // 2) 否则 ⇒ SPA fallback（回 index.html）。
    const body = await Bun.file(indexHtml).arrayBuffer();
    c.header('Content-Type', MIME['.html']);
    c.header('Cache-Control', 'no-cache');
    // ⭐ plan 076 W1：顺带**种下会话 cookie**（HttpOnly + SameSite=Strict）。
    //   前端第一次拿到页面时，浏览器就把会话建立好了 ⇒ 之后所有同源
    //   `/api/*` 请求都自动带 cookie ⇒ 前端**不需要**再管 token。
    setSessionCookie(c);
    return c.body(body);
  });
}
