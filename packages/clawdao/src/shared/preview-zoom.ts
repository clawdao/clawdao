/**
 * shared/preview-zoom.ts —— **HTML 预览的 ctrl+滚轮中继协议**（sidecar ↔ 宿主 同源）
 *
 * ## 为什么需要「中继」
 *
 * 文件管理器的 HTML 预览是 **sidecar 提供的跨源文档**
 * （`/api/preview/<token>/<rel>`，`server/app/routes/preview.ts`）⇒
 * **iframe 内的 wheel 事件不会冒泡到父页** ⇒ 宿主挂在预览容器上的
 * wheel 监听**收不到** iframe 里的 ctrl+滚轮。
 *
 * ⇒ 由 sidecar 在返回 HTML 时注入一小段 relay 脚本（**预览同源**执行），
 *   监听 ctrl/⌘ + 滚轮 ⇒ `window.parent.postMessage(...)` ⇒ 宿主收到后调整缩放。
 *
 * ## 为什么协议写在共享包里
 *
 * 注入脚本（sidecar）与接收方（web）必须**说同一种话** ⇒ 一份定义、两个消费者
 * （与本仓 `shared/exec-summary.ts` / `shared/dispatch-tool-name.ts` 同一范式）。
 *
 * @module shared/preview-zoom
 */

/** postMessage 载荷的来源标记（宿主据此过滤别的 frame 的消息）。 */
export const PREVIEW_ZOOM_MESSAGE_SOURCE = 'clawdao-preview-zoom';

/** 注入脚本在标签上打的标记（宿主导出时按它精确剔除 ⇒ 不污染用户源文件）。 */
export const PREVIEW_ZOOM_SCRIPT_MARKER_ATTR = 'data-clawdao-zoom';

/**
 * 注入到 HTML 预览里的 relay 脚本正文。
 *
 * ⚠️ **必须极简**：它跑在用户自己的 HTML 里，任何异常都不许影响页面 ⇒ 全程 try/catch。
 * ⚠️ `{ passive: false }`：要 `preventDefault()` 阻止页面自身被滚轮缩放。
 */
export const PREVIEW_ZOOM_RELAY_SCRIPT = `(function(){try{
  window.addEventListener('wheel',function(e){
    if(!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    try{ window.parent.postMessage({ source: ${JSON.stringify(PREVIEW_ZOOM_MESSAGE_SOURCE)}, deltaY: Number(e.deltaY) || 0 }, '*'); }catch(_){}
  },{ passive:false });
}catch(_){}})();`;

/**
 * 把 relay 脚本注入 HTML（在 `</body>` 之前；没有 `</body>` 就追加到末尾）。
 *
 * ⚠️ 注入发生在**预览响应**里 ⇒ 磁盘上的源文件始终是干净的。
 */
export function injectPreviewZoomRelay(html: string): string {
  if (!html) return html;
  const tag = `<script ${PREVIEW_ZOOM_SCRIPT_MARKER_ATTR}="1">${PREVIEW_ZOOM_RELAY_SCRIPT}</script>`;
  const idx = html.lastIndexOf('</body>');
  if (idx < 0) return `${html}${tag}`;
  return `${html.slice(0, idx)}${tag}${html.slice(idx)}`;
}

/** relay 消息的形状。 */
export interface PreviewZoomMessage {
  source: string;
  deltaY: number;
}

/**
 * 判断一条 `message` 事件是不是缩放中继消息。
 *
 * ⚠️ 只认**自己约定的来源标记 + 数字 deltaY** ⇒ 别的 frame 乱发消息不会误触发。
 */
export function isPreviewZoomMessage(data: unknown): data is PreviewZoomMessage {
  if (!data || typeof data !== 'object') return false;
  const record = data as Record<string, unknown>;
  if (record.source !== PREVIEW_ZOOM_MESSAGE_SOURCE) return false;
  return typeof record.deltaY === 'number' && Number.isFinite(record.deltaY);
}
