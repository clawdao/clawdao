/**
 * HtmlCanvasEditor —— **画布编辑器**（fix-48，基于 vendored 的 slide-editor）。
 *
 * ## 它是什么
 *
 * 一个**直接在预览画布上**编辑幻灯片的编辑器：
 * 点元素选中 → 拖动移动 / 拖角改尺寸 → 双击改文字 → 右侧属性面板改样式。
 *
 * ⭐ 编辑器本体（bundle + 工具条 + 属性面板 + 页面导航器）**跑在预览 iframe 里面**
 *   （它必须与被编辑的文档同源才能操作 DOM）⇒ 宿主这边只有一个**薄控制条**：
 *   「保存到文件」+ 状态 + 关闭。
 *
 * ## 保存链路（为什么这么绕）
 *
 * ```
 * 宿主 ──postMessage(令牌)──▶ iframe ──▶ slide-editor.export()
 *                                             │
 *        ◀──postMessage(html, 令牌)──────────┘
 * 宿主：清洗（剔除编辑器注入的脚本）→ write_text_file → 落盘
 * ```
 *
 * - ⭐ **令牌**：预览 iframe 是 opaque origin（`sandbox` 无 `allow-same-origin`）
 *   ⇒ `event.origin` 恒为 `"null"` ⇒ 消息真伪**只能**靠随机令牌校验；
 * - ⭐ **清洗**：上游 `exportClean()` 会给多页 deck **追加一段 nav script**
 *   （用户的 deck 自带翻页脚本 ⇒ 一次按键翻两页），
 *   且**只剔内联脚本** ⇒ 我们注入的 `<script src>` 会漏进去
 *   ⇒ 由 `exportSanitizer.ts` 按特征串精确剔除（见该文件注释）。
 *
 * ## 什么时候用哪个编辑器
 *
 * - **deck**（有 `.slide`）⇒ 本组件（画布编辑）；
 * - 普通 HTML ⇒ fix-47 的属性检视面板（`HtmlVisualEditor`）。
 *   判定见 `deckDetect.ts`。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownTrayIcon, CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';

import { invoke } from '../../services/tauri';
import { getGatewayUrl } from '../../services/http/gatewayBase';
import { buildPreviewFileUrl, createPreviewSession } from '../../services/preview/htmlPreview';
import { EDITOR_MESSAGE, type EditorInboundMessage } from './editorProtocol';
import { composeEditorScript, createEditorToken } from './editorScript';
import { sanitizeExportedHtml } from './exportSanitizer';

export interface HtmlCanvasEditorProps {
  rootPath: string;
  filePath: string;
  fileName: string;
  /** 内容写盘后通知外层。 */
  onContentChanged?: () => void;
  /** 关闭画布编辑。 */
  onClose?: () => void;
}

type CanvasStatus = 'loading' | 'ready' | 'saving' | 'saved' | 'error';

export const HtmlCanvasEditor: React.FC<HtmlCanvasEditorProps> = ({
  rootPath,
  filePath,
  fileName,
  onContentChanged,
  onClose,
}) => {
  const [src, setSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<CanvasStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  /** ⭐ 消息令牌（每次打开换一个）。 */
  const tokenRef = useRef<string>('');

  // ── 建会话（带编辑器脚本）──────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    setStatus('loading');
    setError(null);
    setNotice(null);
    setSrc(null);

    (async () => {
      try {
        const token = createEditorToken();
        const script = composeEditorScript(token);
        const session = await createPreviewSession(rootPath, { editorScript: script });
        if (!alive) return;
        tokenRef.current = token;
        setSrc(buildPreviewFileUrl(getGatewayUrl(), session.token, filePath));
      } catch (err) {
        if (!alive) return;
        setError(String(err));
        setStatus('error');
      }
    })();

    return () => {
      alive = false;
    };
  }, [rootPath, filePath]);

  // ── 写盘 ──────────────────────────────────────────────────────────
  const writeToDisk = useCallback(
    async (html: string) => {
      setStatus('saving');
      setError(null);
      try {
        const { html: clean, report } = sanitizeExportedHtml(html);
        await invoke('write_text_file', { root: rootPath, path: filePath, content: clean });
        setStatus('saved');
        setNotice(
          report.removed > 0
            ? `已保存（已剔除 ${report.removed} 处编辑器脚本）`
            : '已保存',
        );
        onContentChanged?.();
      } catch (err) {
        console.error('[HtmlCanvasEditor] 写盘失败:', err);
        setStatus('error');
        setError(String(err));
      }
    },
    [rootPath, filePath, onContentChanged],
  );

  // ── 收消息 ────────────────────────────────────────────────────────
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // ⭐ 只认「我们这个 iframe」发来的。
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as EditorInboundMessage | null;
      if (!data || typeof data !== 'object') return;
      // ⭐ 令牌校验（opaque origin ⇒ 不能靠 origin）。
      if (!tokenRef.current || data.token !== tokenRef.current) return;

      if (data.type === EDITOR_MESSAGE.ready) {
        setStatus('ready');
        setNotice(null);
        return;
      }
      if (data.type === EDITOR_MESSAGE.exportResult) {
        if (typeof data.html === 'string') void writeToDisk(data.html);
        return;
      }
      if (data.type === EDITOR_MESSAGE.error) {
        setStatus('error');
        setError(data.message ?? '编辑器出错');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [writeToDisk]);

  const requestExport = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !tokenRef.current) return;
    win.postMessage({ type: EDITOR_MESSAGE.requestExport, token: tokenRef.current }, '*');
  }, []);

  const statusLabel =
    status === 'loading'
      ? '加载中…'
      : status === 'ready'
        ? '画布编辑中'
        : status === 'saving'
          ? '保存中…'
          : status === 'saved'
            ? '已保存'
            : status === 'error'
              ? '出错了'
              : '';

  return (
    <div className="h-full flex flex-col" data-testid="html-canvas-editor">
      {/* 薄控制条 —— 编辑器本体（工具条/属性面板/导航器）在 iframe 里 */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-border shrink-0 bg-claude-surfaceInset/30">
        <span className="text-[10px] text-claude-textSecondary bg-claude-surfaceInset px-1.5 py-0.5 rounded">
          画布编辑
        </span>
        <span className="text-xs text-claude-textSecondary" data-testid="html-canvas-editor-status">
          {statusLabel}
        </span>
        {notice && (
          <span className="text-[10px] text-claude-textTertiary" data-testid="html-canvas-editor-notice">
            {notice}
          </span>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={requestExport}
          disabled={status === 'loading' || status === 'error'}
          data-testid="html-canvas-editor-save"
          className="flex items-center gap-1 px-2 py-1 text-xs rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-opacity"
          title="把当前画布内容写回源文件（编辑器里按 Ctrl+S 同效）"
        >
          {status === 'saved' ? <CheckIcon className="w-3.5 h-3.5" /> : <ArrowDownTrayIcon className="w-3.5 h-3.5" />}
          保存到文件
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭画布编辑"
            data-testid="html-canvas-editor-close"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text"
          >
            <XMarkIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {error && status === 'error' ? (
        <div className="flex-1 p-4 text-xs text-red-500">{error}</div>
      ) : (
        <div className="flex-1 bg-white">
          {src ? (
            <iframe
              ref={iframeRef}
              title={fileName}
              src={src}
              data-preview-mode="server"
              data-canvas-editor="1"
              className="w-full h-full border-0"
              // 与浏览模式同一套 sandbox：**不给 allow-same-origin**
              //   （否则预览页能读 sidecar 的会话 cookie）。
              sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-modals"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="h-full flex items-center justify-center text-claude-textSecondary text-sm">
              <span className="w-4 h-4 border-2 border-claude-accent border-t-transparent rounded-full animate-spin mr-2" />
              加载中...
            </div>
          )}
        </div>
      )}
    </div>
  );
};
