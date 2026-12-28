/**
 * `routes/uploads.ts` —— 附件落盘端点（v1.0.34 / plan 105 W6）
 *
 * ## 为什么单独开一条路由（而不是复用 `POST /api/tauri/:cmd`）
 *
 * `POST /api/tauri/:cmd` 是**通用命令代理**：`cmd` 由调用方给
 * ⇒ 它能被拿去调**任意**已注册命令（sidecar 有 200+ 条）
 * ⇒ 而桌面端那条 IPC 通道（`gateway_upload_file`）的路径是**写死**的
 * ⇒ 两边一对比就清楚了：
 *
 * | | 通用代理 `/api/tauri/:cmd` | 本路由 `/api/upload/data-url-file` |
 * |---|---|---|
 * | 目标 | 调用方自选 `cmd` | **固定**（就这一件事） |
 * | 副作用 | 任意已注册命令 | **只**落一个 data URL 文件 |
 * | 路径语义 | 无（cmd 在 URL 里） | `root` + `path`（**受越界防护**） |
 *
 * ⇒ 本路由**结构上**不可能变成 confused deputy。
 *
 * ## 越界防护（必须与 Rust 侧一致）
 *
 * `root` 是「允许写入的根目录」，`path` 相对 `root`。
 * ⇒ 用 `commands/fs-path.ts` 的 `resolvePath()`（**Rust `resolve_path` 的逐行移植**）
 * ⇒ 词法归一 + 符号链接解析 + root 内断言 ⇒ `..` 逃不出去。
 *
 * ⚠️ `root` **必须已存在**（`resolvePath` 会对它 `realpathSync`）
 * ⇒ 不存在 ⇒ 400 + 人话错误（实测：`Invalid root directory '…': ENOENT`）
 * ⇒ 这与 `save_data_url_file` 的既有语义**一致**（不是新行为）。
 *
 * ## 为什么走这条路能解决 10:22 的事故
 *
 * 真机 2026-11-10 10:22：落盘走**渲染进程的 `fetch`** ⇒ 与 SSE 长连接
 * **共用 WKWebView 每主机 6 条连接池** ⇒ 长跑进程里连接池占满
 * ⇒ `fetch` 排队等一个永远不来的 socket ⇒ 20s 超时 ⇒ 落盘失败
 * ⇒ FE 把 base64 内联进正文 ⇒ **788,833 字符**的 prompt ⇒ 压死 sidecar。
 *
 * ⇒ 本路由由**桌面端的 Rust IPC**（`gateway_upload_file`）打过来
 * ⇒ Rust 有**自己的连接池** ⇒ SSE 挤不到 ⇒ 落盘不再受连接池影响。
 *
 * @module routes/uploads
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { resolvePath } from '../commands/fs-path';
import { logger } from '../logger';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';

/** ⭐ 本路由的**唯一**路径（Rust 侧 `UPLOAD_PATH` 的镜像）。 */
export const UPLOAD_DATA_URL_FILE_PATH = '/api/upload/data-url-file';

/** 单个 data URL 的**最大**解码字节数（10 MiB）。 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface UploadRequest {
  /** 允许写入的根目录（必须已存在）。 */
  root?: unknown;
  /** 相对 `root` 的目标路径。 */
  path?: unknown;
  /** `data:<mime>;base64,<payload>`。 */
  dataUrl?: unknown;
}

export function registerUploadRoutes(app: Hono) {
  app.post(UPLOAD_DATA_URL_FILE_PATH, authMiddleware, async (c: Context) => {
    const body = (await c.req.json<UploadRequest>().catch(() => ({}))) as UploadRequest;

    const root = typeof body.root === 'string' ? body.root : '';
    const relPath = typeof body.path === 'string' ? body.path : '';
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';

    if (!root) return c.json({ error: 'Missing "root"' }, 400);
    if (!relPath) return c.json({ error: 'Missing "path"' }, 400);
    if (!dataUrl) return c.json({ error: 'Missing "dataUrl"' }, 400);

    // ── data URL 解析 ────────────────────────────────────────────────
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return c.json({ error: 'Invalid data URL: no comma separator' }, 400);
    const meta = dataUrl.slice(0, comma);
    if (!meta.includes(';base64')) {
      return c.json({ error: `Only base64 data URLs are supported (got: ${meta})` }, 400);
    }
    const payload = dataUrl.slice(comma + 1).trim();
    const bytes = Buffer.from(payload, 'base64');
    if (bytes.byteLength > MAX_UPLOAD_BYTES) {
      return c.json(
        { error: `Upload too large: ${bytes.byteLength} bytes (max ${MAX_UPLOAD_BYTES})` },
        413,
      );
    }

    // ── 越界防护（与 Rust 侧逐字一致）────────────────────────────────
    let filePath: string;
    try {
      filePath = resolvePath(root, relPath);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }

    try {
      const parent = dirname(filePath);
      if (!existsSync(parent)) mkdirSync(parent, { recursive: true });
      writeFileSync(filePath, bytes);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error({ err, root, path: relPath }, '[upload] write failed');
      return c.json({ error: message }, 500);
    }

    logger.info(
      { bytes: bytes.byteLength, path: relPath },
      '[upload] data-url file saved',
    );
    // 与 `save_data_url_file` 的返回形状一致（空 body）⇒ 调用方无分支。
    return c.json({ ok: true, bytes: bytes.byteLength });
  });
}
