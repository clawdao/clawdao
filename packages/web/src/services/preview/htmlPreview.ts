/**
 * HTML 产物预览的「会话 URL」—— fix-34（源隔离方案）。
 *
 * ## 为什么需要它
 *
 * `srcDoc` 会把**宿主页面的 CSP** 一起带进预览文档（Chromium / WKWebView 实测一致）。
 * 打包版宿主的 CSP 是 `script-src 'self'`（`tauri.conf.json`，且
 * `dangerousDisableAssetCspModification` 含 `script-src`）⇒ 预览里的内联 `<script>`
 * 全被拦 ⇒ agent 生成的交互式 HTML（演示稿、看板、原型）在 App 里**按钮全哑**。
 *
 * fix-34 改成**换源**：sidecar 用自带宽松 CSP 的 `/api/preview/<token>/<rel>` 提供文件，
 * iframe 用 `src=` 加载（跨源文档 ⇒ 父页面 CSP 不作用于它）。
 *
 * ## 令牌从哪里来
 *
 * `POST /api/preview/session { root }` —— **已鉴权**的接口（Bearer / 会话 cookie），
 * 返回一个 30 分钟、只对**这一个 root** 有效的 HMAC 令牌。
 * iframe 的导航请求带不了 `Authorization`（跨源 cookie 也不会带）⇒ 令牌走 URL。
 */

import { getGatewayUrl } from '../http/gatewayBase';
import { fetchWithAuth } from '../http/gatewayService';

/** `/api/preview/session` 的响应。 */
export interface PreviewSession {
  /** 只对签发时的 root 有效、30 分钟过期的能力令牌。 */
  token: string;
  /** 过期时间（epoch ms）；0 表示服务端没给（兼容旧实现）。 */
  expiresAt: number;
}

/**
 * 拼预览文件 URL。
 *
 * ⭐ 逐段 `encodeURIComponent` 但**保留 `/`** —— 文件名里可能有空格 / 中文 / `#`，
 * 而 `#` 若不编码会被浏览器当成 fragment（`a#b.html` ⇒ 只请求 `a`）。
 * 保留 `/` 是必须的：sidecar 按路径镜像文件系统，相对资源（`./assets/x.png`）
 * 才能沿着同一棵目录树解析。
 *
 * `baseUrl` 允许为空串（浏览器形态同源）。
 */
export function buildPreviewFileUrl(baseUrl: string, token: string, relPath: string): string {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const encodedPath = String(relPath ?? '')
    .split('/')
    .filter((seg) => seg.length > 0)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${base}/api/preview/${encodeURIComponent(token)}/${encodedPath}`;
}

/**
 * 建会话时的可选项。
 */
export interface PreviewSessionOptions {
  /**
   * ⭐ fix-48：要注入预览文档的**编辑器脚本**（bundle + token + 胶水）。
   *
   * 给了 ⇒ sidecar 会在返回 HTML 时注入 `<script data-clawdao-editor="1" …>`
   * 并在 `/api/preview/<token>/__clawdao_editor.js` 提供脚本本体。
   */
  editorScript?: string;
}

/**
 * 为某个目录申请预览会话。
 *
 * 失败时抛错（调用方负责降级到 `srcDoc`）——降级路径在旧 sidecar
 * （没有这条路由）或 gateway 未起时仍然能「看见内容」，只是没有交互。
 */
export async function createPreviewSession(
  rootPath: string,
  options: PreviewSessionOptions = {},
): Promise<PreviewSession> {
  const payload: Record<string, unknown> = { root: rootPath };
  if (options.editorScript) payload.editor = { script: options.editorScript };

  const res = await fetchWithAuth('/api/preview/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 8000,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`preview session failed: HTTP ${res.status}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
  }
  const data = (await res.json().catch(() => null)) as Partial<PreviewSession> | null;
  if (!data || typeof data.token !== 'string' || !data.token) {
    throw new Error('preview session failed: response missing token');
  }
  return {
    token: data.token,
    expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : 0,
  };
}

/**
 * 一步到位：`root` + 相对路径 ⇒ iframe 可直接用的 `src`。
 */
export async function buildHtmlPreviewSrc(rootPath: string, relPath: string): Promise<string> {
  const session = await createPreviewSession(rootPath);
  return buildPreviewFileUrl(getGatewayUrl(), session.token, relPath);
}
