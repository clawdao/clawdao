/**
 * HTML 浏览模式（fix-34）—— 预览走 sidecar 的**独立源**，不再用 `srcDoc`。
 *
 * ## 为什么要单独一个组件 / 为什么不 `srcDoc`
 *
 * `srcDoc` 文档**继承宿主页 CSP**（Chromium / WKWebView 实测一致），而打包版
 * 宿主 CSP 是 `script-src 'self'`（`tauri.conf.json`，且
 * `dangerousDisableAssetCspModification` 含 `script-src`）⇒ 预览里的内联
 * `<script>` 全被拦 ⇒ agent 生成的交互式 HTML（演示稿、看板、原型）**按钮全哑**，
 * 只剩静态首屏（2026-10-27 用户实测）。
 *
 * 修复 = 换源：`/api/preview/<token>/<rel>` 由 sidecar 提供，带一条**只对预览生效**
 * 的宽松 CSP（见 `packages/clawdao/src/server/routes/preview.ts`）。
 * iframe 仍然是 `sandbox`（**不给 allow-same-origin** —— 否则预览页能读 sidecar
 * 的会话 cookie，等于把 gateway 控制权交给任意 HTML）。
 *
 * ## v1.0.33 / fix-47 —— 加了「可视化」入口
 *
 * 用户诉求：「这个 html 页面，希望添加可视化编辑器」。
 * ⇒ 工具条上多一个「可视化」按钮（打开右侧的可视化编辑面板），
 *   面板改完文件 ⇒ `refreshToken` 变 ⇒ **这里重新加载**（带 cache-buster）。
 */
import React, { useEffect, useState } from 'react';
import { PencilIcon, SparklesIcon } from '@heroicons/react/24/outline';

import { invoke } from '../../services/tauri';
import { buildHtmlPreviewSrc } from '../../services/preview/htmlPreview';
import { previewZoomCssValue } from '../../services/preview/previewZoom';

export const HtmlBrowseView: React.FC<{
  rootPath: string;
  filePath: string;
  fileName: string;
  onEdit: () => void;
  /** 打开「可视化编辑」面板（可选）。 */
  onVisualEdit?: () => void;
  /** 变了就重新加载预览（可视化编辑写盘后由父组件 bump）。 */
  refreshToken?: number;
  /**
   * ⭐ v1.0.34 / plan 121 —— 预览缩放倍率（1 = 100%）。
   *
   * 作用在 **iframe 元素**上（CSS `zoom`）⇒ iframe 的**视口**按倍率缩小、
   * 画面按倍率放大 ⇒ 页面里的文字**真重排**（与浏览器页面缩放同义）。
   *
   * ⚠️ ctrl+滚轮在 iframe **内部**收不到宿主的事件（跨源 ⇒ wheel 不冒泡）
   *   ⇒ 由 sidecar 注入的 relay 脚本代为上报（`shared/preview-zoom.ts`）。
   */
  zoom?: number;
}> = ({ rootPath, filePath, fileName, onEdit, onVisualEdit, refreshToken = 0, zoom = 1 }) => {
  // ⭐ fix-34：预览走 sidecar 的**独立源**（`/api/preview/<token>/<rel>`），不再用 `srcDoc`。
  //
  //   为什么：`srcDoc` 文档**继承宿主页 CSP**（Chromium / WKWebView 实测一致），
  //   而打包版宿主 CSP 是 `script-src 'self'` ⇒ 预览里的内联 `<script>` 全被拦
  //   ⇒ 交互式 HTML（演示稿、看板、原型）按钮全哑，只剩静态首屏
  //   （2026-10-27 用户截图实测）。换源之后它是跨源文档 ⇒ 父页 CSP 不再作用于它，
  //   sidecar 会给它一条**只对预览生效**的宽松 CSP（见 `routes/preview.ts`）。
  const [src, setSrc] = useState<string | null>(null);
  // 兼容兜底：旧 sidecar 没有 `/api/preview`（或 gateway 未起）时退回 `srcDoc`
  //   —— 至少内容可见，只是没有交互。
  const [fallbackHtml, setFallbackHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setSrc(null);
    setFallbackHtml(null);

    (async () => {
      try {
        const url = await buildHtmlPreviewSrc(rootPath, filePath);
        if (!alive) return;
        // ⭐ cache-buster：可视化编辑写盘后要**真的重新加载**，
        //   否则浏览器会拿缓存里的旧内容（URL 不变 ⇒ 不重新请求）。
        //   ⚠️ query 不会影响 sidecar 的路由（它只读 pathname）。
        setSrc(refreshToken > 0 ? `${url}${url.includes('?') ? '&' : '?'}v=${refreshToken}` : url);
        setLoading(false);
        return;
      } catch (err) {
        console.warn('[HtmlBrowseView] preview session unavailable, falling back to srcDoc:', err);
      }
      try {
        const html = await invoke<string>('read_text_file', { root: rootPath, path: filePath });
        // ⭐ web 形态下 `invoke` 对原生命令回的是**对象**（`{webMode:true,...}`）而不是抛错
        //   ⇒ 非字符串一律当失败处理，免得把对象塞进 `srcDoc`。
        if (!alive) return;
        if (typeof html === 'string') setFallbackHtml(html);
        else setError('无法读取文件内容（当前形态不支持原生文件读取）');
      } catch (err) {
        if (alive) setError(String(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [rootPath, filePath, refreshToken]);

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar — 标记 HTML 模式 + 预览通道 + 触发编辑 */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-border shrink-0 bg-claude-surfaceInset/30">
        <span className="text-[10px] text-claude-textSecondary bg-claude-surfaceInset px-1.5 py-0.5 rounded">HTML</span>
        <span className="text-xs text-claude-textSecondary">
          {src ? '浏览模式 · 沙箱内可交互' : '浏览模式 · 兼容模式（脚本可能被拦截）'}
        </span>
        <div className="flex-1" />
        {/* ⭐ fix-47：可视化编辑入口（文本/图片/视频/背景色的可视化调整）。
            ⭐ fix-48：deck 会走「画布编辑」（slide-editor），普通 HTML 走属性检视面板
            —— 具体走哪条由父组件读源文件判定（见 `deckDetect.ts`）。 */}
        {onVisualEdit && (
          <button
            onClick={onVisualEdit}
            disabled={loading || !!error}
            data-testid="html-visual-edit-button"
            className="flex items-center gap-1 px-2 py-1 text-xs rounded bg-claude-surface border border-claude-border text-claude-text hover:border-claude-accent/50 hover:bg-claude-surfaceInset disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            title="打开可视化编辑器（幻灯片 deck 走画布编辑；普通 HTML 走文本 / 图片 / 视频 / 背景色面板）"
          >
            <SparklesIcon className="w-3.5 h-3.5" />
            可视化
          </button>
        )}
        <button
          onClick={onEdit}
          disabled={loading || !!error}
          className="flex items-center gap-1 px-2 py-1 text-xs rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
          title="切换到 RichEditor 编辑 HTML 源码"
        >
          <PencilIcon className="w-3.5 h-3.5" />
          编辑
        </button>
      </div>

      {/* iframe sandbox 渲染, 隔离脚本不污染宿主页 */}
      <div className="flex-1 bg-white">
        {loading ? (
          <div className="h-full flex items-center justify-center text-claude-textSecondary text-sm">
            <span className="w-4 h-4 border-2 border-claude-accent border-t-transparent rounded-full animate-spin mr-2" />
            加载中...
          </div>
        ) : error ? (
          <div className="p-4 text-sm text-red-500">{error}</div>
        ) : (
          <iframe
            title={fileName}
            src={src ?? undefined}
            srcDoc={src ? undefined : (fallbackHtml ?? '')}
            data-preview-mode={src ? 'server' : 'srcdoc'}
            className="w-full h-full border-0"
            data-preview-zoom={zoom}
            style={{ zoom: previewZoomCssValue(zoom) }}
            // 预览是「不可信内容」：只要脚本/表单/弹窗/下载，**不给 allow-same-origin**
            //   （否则预览页能读 sidecar 的会话 cookie，等于拿到 gateway 控制权）。
            sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-modals"
            referrerPolicy="no-referrer"
          />
        )}
      </div>
    </div>
  );
};
