// @ts-nocheck
// file-length-exempt: RichEditor/index.tsx: 1259 行（Markdown 主题/导出 + WechatFormatter + v1.0.28 PDF 切片 + 临时 style 挂 head
//   + v1.0.35/plan124 的 minHeight/className 两个 prop）；后续再拆。
// v1.0.x 删除 valueFormat 双向 HTML↔markdown 转换后瘦身到 700 行左右;后续再拆。

import {
  BoldOutlined,
  CaretRightOutlined,
  CodeOutlined,
  CommentOutlined,
  CopyOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileTextOutlined,
  FormOutlined,
  InsertRowAboveOutlined,
  ItalicOutlined,
  LinkOutlined,
  MinusOutlined,
  OrderedListOutlined,
  PictureOutlined,
  SearchOutlined,
  SettingOutlined,
  SplitCellsOutlined,
  SwapOutlined,
  TableOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import {
  Button,
  Card,
  Divider,
  message,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Tabs,
  Tooltip,
} from 'antd';
import DOMPurify from 'dompurify';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { marked } from 'marked';
import React, {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { resolveHtmlLocalImages } from '../../services/markdown/resolveLocalImages';
import { previewZoomCssValue } from '../../services/preview/previewZoom';
import { openSearchPanel } from '@codemirror/search';
import { toggleComment } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';

import './index.less';
import CodeMirrorSource, { type CodeMirrorLanguage } from './CodeMirrorSource';
import StyleConfigPanel, {
  DEFAULT_STYLE_CONFIG,
  StyleConfigState,
} from './StyleConfigPanel';
import { generateThemeCss } from './themeUtils';
import WechatFormatter from './WechatFormatter';

export type EditorMode = 'source' | 'preview' | 'split';
export type SplitDirection = 'row' | 'column';

export interface RichEditorHandle {
  getWechatHtml: () => Promise<string>;
  /** Open the CodeMirror search panel (Ctrl+F) on the current source editor. */
  openFind?: () => void;
  /** Open the CodeMirror replace panel (Ctrl+H) on the current source editor. */
  openReplace?: () => void;
  /** Open the export modal (HTML / PDF / Markdown / PNG). */
  openExport?: () => void;
}

interface RichEditorProps {
  value?: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  mode?: EditorMode;
  onModeChange?: (mode: EditorMode) => void;
  /**
   * Reserved for fullscreen mode where the caller wants a fixed pixel height
   * (e.g. `window.innerHeight - 120`). When omitted, the editor fills the
   * parent container via CSS `height: 100%` (preferred — works with
   * flexbox parents in any layout).
   */
  height?: number;
  /** Split-mode layout direction. `'row'` = left source + right preview (default); `'column'` = top source + bottom preview. */
  splitDirection?: SplitDirection;
  /**
   * v1.0.x: 文件类型语言。决定 CodeMirror 语法高亮 + preview 渲染策略:
   * - `markdown`: marked 渲染 + wechat 主题 + 导出 (full toolbar)
   * - `html`: iframe sandbox 渲染 (无主题/导出)
   * - `json` / `javascript` / `plain`: 仅源码编辑,preview 显示"无预览"提示
   */
  language?: CodeMirrorLanguage;
  showToolbar?: boolean;
  wechatFormatterLabels?: { copy?: string; preview?: string; export?: string };
  enableCopyModal?: boolean;
  showCopyButton?: boolean;
  filePath?: string;
  rootPath?: string;
  /**
   * ⭐ v1.0.34 / plan 121 —— **预览缩放倍率**（1 = 100%）。
   *
   * 作用在 `.preview-content`（`#output`）上，用的是 CSS `zoom` 而**不是**
   * `transform: scale()`：前者**改变布局** ⇒ 文字在更窄的版心里真重排、
   * 滚动高度自动跟随；后者不改布局 ⇒ 放大后滚不到底。
   */
  zoom?: number;
  /**
   * v1.0.35 / plan 124 —— 编辑器区**最小高度**（px，默认 300）。
   *
   * 以前是写死的 `minHeight: '300px'` ⇒ 调用方没法把编辑器做小
   * （例如嵌在任务弹窗里、默认只想给 200px）。
   * ⇒ 抽成 prop：默认行为**一字不变**，只有显式传值时才生效。
   */
  minHeight?: number;
  /** v1.0.35 / plan 124 —— 追加到根 Card 的 className（用于去边框 / 改圆角）。 */
  className?: string;
}

const RichEditor = React.forwardRef(
  (props: RichEditorProps, ref: React.ForwardedRef<RichEditorHandle>) => {
    const {
      value = '',
      onChange,
      readOnly = false,
      placeholder = '请输入内容...',
      mode = 'split',
      onModeChange,
      height,
      splitDirection = 'row',
      language = 'markdown',
      showToolbar = true,
      wechatFormatterLabels = { copy: '复制到公众号', preview: '预览', export: '导出' },
      enableCopyModal = true,
      showCopyButton = true,
      filePath,
      rootPath,
      zoom = 1,
      minHeight = 300,
      className = '',
    } = props;

    const [currentMode, setCurrentMode] = useState<EditorMode>(mode);
    const [isLoading, setIsLoading] = useState(false);
    const [previewHtml, setPreviewHtml] = useState('');
    const [previewDevice, setPreviewDevice] = useState<'web' | 'mobile'>('web');

    // Theme state
    const [editorTheme, setEditorTheme] = useState<string>('classic');
    const handleThemeChange = (theme: string) => {
      setEditorTheme(theme);
    };

    // Style config
    const [styleConfig, setStyleConfig] = useState<StyleConfigState>(
      DEFAULT_STYLE_CONFIG,
    );

    const generatedCss = useMemo(() => {
      return generateThemeCss(styleConfig);
    }, [styleConfig]);

    // Update style config on theme change
    useEffect(() => {
      if (editorTheme === 'warm') {
        setStyleConfig((prev) => ({
          ...prev,
          themePreset: 'grace',
          primaryColor: '#fa8c16',
          headingStyles: { h2: 'border-bottom' },
        }));
      } else if (editorTheme === 'clean') {
        setStyleConfig((prev) => ({
          ...prev,
          themePreset: 'simple',
          primaryColor: '#1890ff',
          headingStyles: {},
        }));
      } else if (editorTheme === 'classic') {
        setStyleConfig(DEFAULT_STYLE_CONFIG);
      }
    }, [editorTheme]);

    const editorContainerRef = useRef<HTMLDivElement | null>(null);
    const editorMainRef = useRef<HTMLDivElement | null>(null);
    const cmViewRef = useRef<EditorView | null>(null);
    const previewScrollRef = useRef<HTMLDivElement | null>(null);
    const scrollSyncingRef = useRef(false);

    // Obsidian 式滚动联动：对照模式下源码与预览按比例同步滚动。
    const syncPreviewScrollFromSource = (info: { scrollTop: number; maxScrollTop: number }) => {
      const preview = previewScrollRef.current;
      if (!preview || scrollSyncingRef.current) return;
      scrollSyncingRef.current = true;
      const maxPreview = Math.max(0, preview.scrollHeight - preview.clientHeight);
      preview.scrollTop = maxPreview > 0 && info.maxScrollTop > 0
        ? (info.scrollTop / info.maxScrollTop) * maxPreview
        : 0;
      requestAnimationFrame(() => { scrollSyncingRef.current = false; });
    };

    const syncSourceScrollFromPreview = () => {
      const preview = previewScrollRef.current;
      const view = cmViewRef.current;
      if (!preview || !view || scrollSyncingRef.current) return;
      scrollSyncingRef.current = true;
      const scroller = view.scrollDOM;
      const maxSource = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const maxPreview = Math.max(0, preview.scrollHeight - preview.clientHeight);
      scroller.scrollTop = maxSource > 0 && maxPreview > 0
        ? (preview.scrollTop / maxPreview) * maxSource
        : 0;
      requestAnimationFrame(() => { scrollSyncingRef.current = false; });
    };

    // v1.0.28 — 等一个 root 下的所有 <img> 加载完成才返回,用于
    // html2canvas 截图前消除 race condition。规则:
    //   - 已经 complete (loaded 或 error) 的图立刻 resolve,不计 timeout
    //   - 还在加载的图等 load / error 事件,单张 perImageMs 封顶
    //   - 整体 totalMs 封顶 (默认 15s),防止单张死链卡住整个导出
    //   - 超时后用 onReject = () => {} 静默吞错,不抛 promise rejection
    //     (单张图失败不应阻塞其它图)
    const waitForImagesLoaded = (
      root: HTMLElement,
      opts: { perImageMs?: number; totalMs?: number } = {},
    ): Promise<void> => {
      const perImageMs = opts.perImageMs ?? 5000;
      const totalMs = opts.totalMs ?? 15000;
      const imgs = Array.from(root.querySelectorAll('img'));
      if (!imgs.length) return Promise.resolve();
      const overallTimer = new Promise<void>((resolve) =>
        setTimeout(resolve, totalMs),
      );
      const perImage = (img: HTMLImageElement) => new Promise<void>((resolve) => {
        if (img.complete && img.naturalWidth > 0) return resolve();
        if (img.complete) return resolve(); // 加载失败也放行,不让单张图卡死
        const onSettle = () => resolve();
        img.addEventListener('load', onSettle, { once: true });
        img.addEventListener('error', onSettle, { once: true });
        setTimeout(() => {
          img.removeEventListener('load', onSettle);
          img.removeEventListener('error', onSettle);
          resolve();
        }, perImageMs);
      });
      return Promise.race([
        Promise.all(imgs.map(perImage)).then(() => undefined),
        overallTimer,
      ]);
    };

    // v1.0.x: 内部 markdown → HTML,只用于 export 路径 (HTML / PDF / PNG / WechatFormatter)
    // 和 preview 渲染。绝对不再被 valueFormat 触发去转换 incoming value。
    const convertMarkdownToHtml = (markdown: string) => {
      const html = marked.parse(markdown || '');
      return DOMPurify.sanitize(html as string);
    };

    const INLINE_STYLE_PROPERTIES = [
      'color', 'background-color', 'background-image', 'background-position',
      'background-repeat', 'background-size', 'font-family', 'font-size',
      'font-weight', 'font-style', 'line-height', 'letter-spacing',
      'text-align', 'text-decoration', 'text-indent', 'white-space',
      'word-break', 'word-wrap', 'list-style-type', 'list-style-position',
      'list-style-image', 'box-shadow', 'border', 'border-top', 'border-right',
      'border-bottom', 'border-left', 'border-width', 'border-style',
      'border-color', 'border-radius', 'border-top-left-radius',
      'border-top-right-radius', 'border-bottom-left-radius',
      'border-bottom-right-radius', 'margin', 'margin-top', 'margin-right',
      'margin-bottom', 'margin-left', 'padding', 'padding-top', 'padding-right',
      'padding-bottom', 'padding-left', 'display', 'vertical-align', 'float', 'clear',
    ];

    const applyInlineStyles = (sourceRoot: HTMLElement, targetRoot: HTMLElement) => {
      const sourceWalker = document.createTreeWalker(sourceRoot, NodeFilter.SHOW_ELEMENT);
      const targetWalker = document.createTreeWalker(targetRoot, NodeFilter.SHOW_ELEMENT);
      let sourceNode = sourceRoot;
      let targetNode = targetRoot;

      const copyStyles = (s: HTMLElement, t: HTMLElement) => {
        const computed = window.getComputedStyle(s);
        let styleText = INLINE_STYLE_PROPERTIES.map((prop) => {
          const value = computed.getPropertyValue(prop);
          if (!value || value === 'none' || value === 'auto' || value === '0px' ||
              value === 'rgba(0, 0, 0, 0)' || value === 'normal') {
            return (prop === 'display' && value === 'none') ? `${prop}: ${value};` : '';
          }
          return `${prop}: ${value};`;
        }).filter(Boolean).join(' ');

        const tagName = s.tagName.toLowerCase();
        if (['img', 'video', 'iframe', 'table', 'hr'].includes(tagName)) {
          const w = computed.getPropertyValue('width');
          const h = computed.getPropertyValue('height');
          if (w && w !== 'auto') styleText += ` width: ${w};`;
          if (h && h !== 'auto') styleText += ` height: ${h};`;
        }

        if (styleText) t.setAttribute('style', styleText.trim());
        t.removeAttribute('class');
        t.removeAttribute('id');
        t.removeAttribute('contenteditable');
        t.removeAttribute('spellcheck');
      };

      copyStyles(sourceNode, targetNode);
      while (sourceWalker.nextNode() && targetWalker.nextNode()) {
        sourceNode = sourceWalker.currentNode as HTMLElement;
        targetNode = targetWalker.currentNode as HTMLElement;
        copyStyles(sourceNode, targetNode);
      }
    };

    const buildInlineCopyPayload = (markdown: string) => {
      const wrapper = document.createElement('div');
      wrapper.id = 'wechat-inline-copy';
      let themeClass = 'theme-clean';
      if (editorTheme === 'warm') themeClass = 'theme-warm';
      else if (editorTheme === 'classic') themeClass = 'theme-classic';
      wrapper.className = `wechat-theme-wrapper ${themeClass}`;
      wrapper.style.position = 'fixed';
      wrapper.style.left = '-99999px';
      wrapper.style.top = '0';
      wrapper.style.width = '750px';
      wrapper.innerHTML = convertMarkdownToHtml(markdown);

      const styleEl = document.createElement('style');
      styleEl.innerHTML = generatedCss.replace(/#output/g, '.wechat-theme-wrapper');
      document.head.appendChild(styleEl);
      document.body.appendChild(wrapper);

      const targetWrapper = wrapper.cloneNode(true) as HTMLElement;
      applyInlineStyles(wrapper, targetWrapper);
      document.head.removeChild(styleEl);
      document.body.removeChild(wrapper);

      const finalHtml = targetWrapper.outerHTML;
      const plainText = targetWrapper.textContent || '';
      return { html: finalHtml, plainText };
    };

    // v1.0.x: 删除 isHtmlLike + normalizeIncomingValue。value 直接进 editor
    // 状态不做任何转换,避免:
    //   - HTML 文件 (有 <!DOCTYPE> / <html>) 被偷偷转 markdown → 用户编辑
    //     的是 markdown,保存时 markdown 写回 .html → 文件被毁
    //   - .md 文件里 Git URL 模板 `<owner>` / `<URL>` 等尖括号被误判为 HTML
    //     标签,整篇走 Turndown 改写 (历史 bug:出现 `\#` `\*\*` 转义)
    //
    // 替代方案:由调用方按文件扩展名传 `language='html'`,RichEditor 用
    // CodeMirror HTML 高亮 + iframe sandbox 预览,直接编辑 HTML 原文。

    const [editorMarkdown, setEditorMarkdown] = useState<string>(value || '');

    // Copy & Export state
    const [copyModalOpen, setCopyModalOpen] = useState(false);
    const [copyMode, setCopyMode] = useState<'html' | 'markdown' | 'rich'>('html');
    const [exportModalOpen, setExportModalOpen] = useState(false);
    const [exportFormat, setExportFormat] = useState<'html' | 'pdf' | 'markdown' | 'image'>('html');
    // v1.0.28 — 导出专用 HTML。preview 路径已经在 useEffect 里把
    // <img src="./assets/...png"> 解析成 blob URL,但 export 容器直接
    // 渲染 convertMarkdownToHtml(buildMarkdown()) 原文,图片 src 还是
    // 相对路径 → html2canvas 截图时浏览器加载不到这些图(Tauri webview
    // 没有 file:// 协议,CORS 一律 fail)→ 导出的 PDF/PNG 全部缺图。
    // 修:handleExportConfirmed 里先 await resolveHtmlLocalImages 把
    // 相对路径 → blob URL,写进 exportResolvedHtml,触发 React 重渲染;
    // 然后等待所有 <img> 加载完再 html2canvas,避免 race condition。
    const [exportResolvedHtml, setExportResolvedHtml] = useState<string>('');

    // Right panel
    const [rightPanelOpen, setRightPanelOpen] = useState(false);

    // Sync external mode
    useEffect(() => { setCurrentMode(mode); }, [mode]);

    // v1.0.x: 同步 external value。直接 sync,不做任何格式转换。
    useEffect(() => {
      if (value !== editorMarkdown) setEditorMarkdown(value || '');
    }, [value]);

    const handleChange = (newValue: string) => {
      setEditorMarkdown(newValue);
      onChange?.(newValue);
    };

    // Update preview — v1.0.x: 按 language 选 rendering pipeline。
    // markdown: marked + wechat theme + 本地图片解析
    // html: 直接把 value 当 srcDoc,preview 用 iframe sandbox 渲染(见 renderEditor)
    // json / javascript / plain: preview 显示"无预览"提示,source 模式即可编辑
    useEffect(() => {
      if (currentMode === 'preview' || currentMode === 'split') {
        if (language === 'markdown') {
          setIsLoading(true);
          let cancelled = false;
          (async () => {
            try {
              const html = convertMarkdownToHtml(editorMarkdown || '');
              const resolved = rootPath
                ? await resolveHtmlLocalImages(html, rootPath, filePath)
                : html;
              if (!cancelled) setPreviewHtml(resolved);
            } catch {
              if (!cancelled) setPreviewHtml('<p>预览解析失败</p>');
            } finally {
              if (!cancelled) setIsLoading(false);
            }
          })();
          return () => { cancelled = true; };
        } else {
          // html / json / javascript / plain: 渲染在 renderEditor 里按 language 分支处理,
          // 这里不需要 setPreviewHtml。
          setIsLoading(false);
        }
      }
    }, [editorMarkdown, currentMode, rootPath, filePath, language]);

    const handleModeChange = (newMode: EditorMode) => {
      setCurrentMode(newMode);
      onModeChange?.(newMode);
    };

    const handleCopy = async () => {
      try {
        await navigator.clipboard.writeText(value);
        message.success('内容已复制到剪贴板');
      } catch { message.error('复制失败'); }
    };

    const buildMarkdown = () => {
      // v1.0.x: 直接返回 value。WechatFormatter / export 路径用 markdown
      // 内容;HTML 文件不应被这个编辑器处理 (HTML 走 language='html' +
      // iframe sandbox,WechatFormatter / markdown 导出对 HTML 无意义)。
      // 调用方应在 markdown 文件才调 WechatFormatter / 导出。
      return value || editorMarkdown || '';
    };

    const copyHtmlToClipboard = async (html: string, plainText: string) => {
      if (typeof ClipboardItem !== 'undefined') {
        try {
          const textBlob = new Blob([plainText], { type: 'text/plain' });
          const htmlBlob = new Blob([html], { type: 'text/html' });
          await navigator.clipboard.write([
            new ClipboardItem({ 'text/plain': textBlob, 'text/html': htmlBlob }),
          ]);
          return;
        } catch {}
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(plainText);
        return;
      }
      const textarea = document.createElement('textarea');
      textarea.value = plainText;
      textarea.style.position = 'fixed';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      try { document.execCommand('copy'); } catch { throw new Error('Fallback copy failed'); }
      finally { document.body.removeChild(textarea); }
    };

    const getWechatHtml = async () => {
      const metaTag = `<meta name="ddn-theme" content="${editorTheme}">`;
      const charsetTag = "<meta charset='utf-8'>";

      if (['preview', 'split'].includes(currentMode)) {
        const editorContainer = document.querySelector(
          '.enhanced-editor-content .wechat-theme-wrapper',
        ) as HTMLElement;
        if (editorContainer) {
          const wrapper = editorContainer.cloneNode(true) as HTMLElement;
          applyInlineStyles(editorContainer, wrapper);
          wrapper.style.height = '';
          wrapper.style.minHeight = '';
          wrapper.style.maxHeight = '';
          wrapper.style.overflow = '';
          wrapper.style.overflowY = '';
          return `${charsetTag}\n${metaTag}\n${wrapper.outerHTML}`;
        }
      }

      const { html } = buildInlineCopyPayload(buildMarkdown());
      return `${charsetTag}\n${metaTag}\n${html}`;
    };

    useImperativeHandle(ref, () => ({
      getWechatHtml,
      openFind: () => {
        const view = cmViewRef.current;
        if (!view) {
          message.warning('当前模式没有源码编辑器可搜索');
          return;
        }
        view.dispatch({ effects: openSearchPanel.of(true) });
      },
      openReplace: () => {
        const view = cmViewRef.current;
        if (!view) {
          message.warning('当前模式没有源码编辑器可替换');
          return;
        }
        view.dispatch({ effects: openSearchPanel.of(true) });
      },
      openExport: () => setExportModalOpen(true),
    }));

    // v1.0.x: 模式操作栏的 3 个 dispatch 辅助。CodeMirror 是源码编辑器,
    // 没有内置的 markdown 格式化 command,所有「加粗 / 列表 / 表格」都靠
    // 这些 helper 在 transaction 里改 selection + doc 文本实现。
    // 统一 try-get ref,保证预览模式 (无 EditorView) 调用不爆。
    const wrapSelection = (prefix: string, suffix: string, placeholder: string = '') => {
      const view = cmViewRef.current;
      if (!view) {
        message.warning('当前模式没有源码编辑器可编辑');
        return;
      }
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const inner = selected || placeholder;
      const insert = prefix + inner + suffix;
      const innerStart = from + prefix.length;
      const innerEnd = innerStart + inner.length;
      view.dispatch({
        changes: { from, to, insert },
        // 选中新插入的内层文本,方便用户直接覆盖
        selection: { anchor: innerStart, head: innerEnd },
      });
      view.focus();
    };

    const prefixLines = (prefix: string) => {
      const view = cmViewRef.current;
      if (!view) {
        message.warning('当前模式没有源码编辑器可编辑');
        return;
      }
      const { from, to } = view.state.selection.main;
      const startLineNo = view.state.doc.lineAt(from).number;
      const endLineNo = view.state.doc.lineAt(to).number;
      const changes = [];
      for (let n = startLineNo; n <= endLineNo; n++) {
        const line = view.state.doc.line(n);
        changes.push({ from: line.from, insert: prefix });
      }
      view.dispatch({ changes });
      view.focus();
    };

    const insertText = (text: string) => {
      const view = cmViewRef.current;
      if (!view) {
        message.warning('当前模式没有源码编辑器可编辑');
        return;
      }
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        // 光标定位到插入文本末尾
        selection: { anchor: from + text.length },
      });
      view.focus();
    };

    const handleCopyModalConfirm = async () => {
      try {
        const markdown = buildMarkdown();
        if (copyMode === 'markdown') {
          await navigator.clipboard.writeText(markdown);
          message.success('已复制 Markdown 内容');
        } else if (copyMode === 'html' || copyMode === 'rich') {
          let success = false;
          if (['preview', 'split'].includes(currentMode)) {
            try {
              const editorContainer = document.querySelector('.enhanced-editor-content .wechat-theme-wrapper') ||
                document.querySelector('.wechat-theme-wrapper');
              const contentEditable = editorContainer?.querySelector('[contenteditable="true"]');
              const target = contentEditable || editorContainer;
              if (target) {
                const wrapper = target.cloneNode(true) as HTMLElement;
                applyInlineStyles(target as HTMLElement, wrapper);
                const htmlContent = `<meta charset='utf-8'>\n${wrapper.innerHTML}`.trim();
                const textContent = wrapper.innerText || wrapper.textContent || '';
                const copyHandler = (e: ClipboardEvent) => {
                  e.preventDefault();
                  if (e.clipboardData) {
                    e.clipboardData.setData('text/html', htmlContent);
                    e.clipboardData.setData('text/plain', textContent);
                    success = true;
                  }
                };
                document.addEventListener('copy', copyHandler);
                const dummy = document.createElement('div');
                dummy.contentEditable = 'true';
                dummy.innerHTML = ' ';
                dummy.style.position = 'fixed';
                dummy.style.left = '-9999px';
                document.body.appendChild(dummy);
                try {
                  dummy.focus();
                  const range = document.createRange();
                  range.selectNodeContents(dummy);
                  const selection = window.getSelection();
                  if (selection) {
                    selection.removeAllRanges();
                    selection.addRange(range);
                    document.execCommand('copy');
                  }
                } finally {
                  document.removeEventListener('copy', copyHandler);
                  document.body.removeChild(dummy);
                  window.getSelection()?.removeAllRanges();
                }
              }
            } catch {}
          }
          if (success) {
            message.success('已复制');
          } else {
            const { html, plainText } = buildInlineCopyPayload(markdown);
            await copyHtmlToClipboard(html, plainText);
            message.success(copyMode === 'html' ? '已复制公众号可用格式' : '已复制富文本内容');
          }
        }
        setCopyModalOpen(false);
      } catch { message.error('复制失败'); }
    };

    const getDefaultExportPath = (ext: string) => {
      if (!filePath) return `article-${Date.now()}.${ext}`;
      const lastDot = filePath.lastIndexOf('.');
      const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
      const baseName = lastDot > lastSlash ? filePath.slice(lastSlash + 1, lastDot) : filePath.slice(lastSlash + 1);
      const dirPath = lastSlash >= 0 ? filePath.slice(0, lastSlash) : '';
      return dirPath ? `${dirPath}/${baseName}.${ext}` : `${baseName}.${ext}`;
    };

    const handleExportConfirmed = async () => {
      try {
        const markdown = buildMarkdown();
        const { save: dialogSave } = await import('@tauri-apps/plugin-dialog');
        const { writeFile, writeTextFile } = await import('@tauri-apps/plugin-fs');

        let path: string | null = null;

        if (exportFormat === 'markdown') {
          path = await dialogSave({
            defaultPath: getDefaultExportPath('md'),
            filters: [{ name: 'Markdown', extensions: ['md'] }],
          });
          if (path) {
            await writeTextFile(path, markdown);
            message.success(`Markdown 已导出到 ${path}`);
          }
        } else if (exportFormat === 'html') {
          // v1.0.28 — HTML 导出也走 resolveHtmlLocalImages,把
          // <img src="./assets/...png"> 转 blob URL。否则用户在浏览器
          // 打开导出的 HTML 时图片全部 404(相对路径没有基准 URL,
          // 同源策略也拦 file://)。
          const rawHtml = convertMarkdownToHtml(markdown);
          const resolvedHtml = rootPath
            ? await resolveHtmlLocalImages(rawHtml, rootPath, filePath)
            : rawHtml;
          path = await dialogSave({
            defaultPath: getDefaultExportPath('html'),
            filters: [{ name: 'HTML', extensions: ['html'] }],
          });
          if (path) {
            await writeTextFile(path, resolvedHtml);
            message.success(`HTML 已导出到 ${path}`);
          }
        } else if (exportFormat === 'pdf' || exportFormat === 'image') {
          const element = document.getElementById('preview-content-for-export');
          if (!element) {
            message.error('无法获取编辑器内容，请尝试预览模式下操作');
            return;
          }

          // v1.0.28 — PDF/PNG 导出图片修复。
          //
          // 之前实现直接把 convertMarkdownToHtml(buildMarkdown()) 渲染
          // 到 hidden div,图片 src 是相对路径 (./assets/...png)。
          // html2canvas 截图时,这些相对路径在 Tauri webview 里:
          //   1. 没有对应的 web origin,浏览器解析失败
          //   2. 即使有路径,CORS / file:// 协议会被拦
          //   3. 即使加载成功,html2canvas 在图片异步加载过程中就开始
          //      截图 → race condition,经常缺图
          // 结果:用户 8/27 反馈「导出的文档里没有图片,都丢失了」。
          //
          // 修:跟预览路径一致,先调 resolveHtmlLocalImages 把所有本地
          // <img> src 转 blob URL,再 setState 触发 React 重渲染,
          // 然后等所有 <img> 加载完成(load 事件或超时)才调 html2canvas。
          const rawHtml = convertMarkdownToHtml(markdown);
          const resolvedHtml = rootPath
            ? await resolveHtmlLocalImages(rawHtml, rootPath, filePath)
            : rawHtml;
          setExportResolvedHtml(resolvedHtml);
          // 等 React 把 exportResolvedHtml commit 到 DOM + 浏览器开
          // 始加载 <img> 资源。两帧 setTimeout(0) 通常够
          // (jsdom 没 RAF,用 setTimeout 兼容测试;生产环境浏览器
          // setTimeout(0) 至少一帧,这里用两次保证 React 19 自动批
          // 处理完成)。
          await new Promise((r) => setTimeout(r, 0));
          await new Promise((r) => setTimeout(r, 0));
          // 再等所有 <img> 完成(complete)或超时(单张 5s 总 15s 封顶,
          // 避免某张死链/极慢资源卡住整个导出流程)。
          await waitForImagesLoaded(element, { perImageMs: 5000, totalMs: 15000 });

          // v1.0.28 — html2canvas + body-scoped <style> 不稳。
          // 原实现把 <style> 放在 #preview-content-for-export 内部,
          // html2canvas 在某些 webview 里读不到 body 里的 <style>,
          // 导致 H1/H2 的 display:table + margin:auto + text-align:center
          // 全部失效 → 导出 PDF/PNG 时所有标题左对齐 + 蓝色背景贴左
          // 一直顶到页面 60% 宽度。修:把同一份 CSS 临时挂到
          // document.head,html2canvas 跑完再摘掉。id 用动态后缀
          // 避免和已存在的冲突;finally 块保证异常路径也清理。
          const exportStyleTag = document.createElement('style');
          exportStyleTag.id = `rich-editor-export-style-${Date.now()}`;
          exportStyleTag.textContent =
            generatedCss.replace(/#output/g, '.wechat-theme-wrapper.theme-dynamic');
          document.head.appendChild(exportStyleTag);

          let canvas: HTMLCanvasElement;
          try {
            canvas = await html2canvas(element, { useCORS: true, scale: 2 });
          } finally {
            if (exportStyleTag.parentNode) {
              exportStyleTag.parentNode.removeChild(exportStyleTag);
            }
          }

          if (exportFormat === 'image') {
            path = await dialogSave({
              defaultPath: getDefaultExportPath('png'),
              filters: [{ name: 'PNG Image', extensions: ['png'] }],
            });
            if (path) {
              const dataUrl = canvas.toDataURL('image/png');
              const base64 = dataUrl.split(',')[1];
              const binary = atob(base64);
              const bytes = new Uint8Array(binary.length);
              for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
              }
              await writeFile(path, bytes);
              message.success(`图片已导出到 ${path}`);
            }
          } else {
            path = await dialogSave({
              defaultPath: getDefaultExportPath('pdf'),
              filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
            });
            if (path) {
              // v1.0.28 → v1.0.28 followup — PDF 取消分页。
              //
              // 之前两版都在「切页」上打转:
              //   - 旧版:每页 addImage 同一张完整图 + 负 y 偏移,
              //     每页都看到上一页已显示过的内容 (用户 8/27 反馈
              //     「默认分页」)
              //   - 中间版:按 A4 切成多页,每页一份独立切片 →
              //     「第 3 步:安装应用」标题把段落切两半 (用户 8/27
              //     二次反馈)
              //
              // 改:用 jsPDF 自定义纸张尺寸,把整张 canvas 作为**单页**。
              // 纸张宽 = 210mm (A4 宽),纸张高 = canvas 等比缩放到
              // 210mm 宽对应的高度 → 整图刚好一页,内容连续不断开。
              // 用户在 PDF 阅读器里可滚动/缩放查看 (页高可能是 3-4 个
              // A4 高,这是用户预期的「一篇文章 = 一个长页面」)。
              //
              // 打印时由打印机驱动自动分页,与我们的导出无关 —— 用户要
              // 的是数字阅读体验,不是打印输出。
              const imgData = canvas.toDataURL('image/png');
              // jsPDF 自定义 format 接受 [width, height] mm 元组
              const pageWidthMm = 210;
              const pageHeightMm = (canvas.height * pageWidthMm) / canvas.width;
              const pdf = new jsPDF('p', 'mm', [pageWidthMm, pageHeightMm]);
              pdf.addImage(
                imgData,
                'PNG',
                0, 0, pageWidthMm, pageHeightMm,
              );

              const pdfArrayBuffer = pdf.output('arraybuffer');
              const bytes = new Uint8Array(pdfArrayBuffer);
              await writeFile(path, bytes);
              message.success(`PDF 已导出到 ${path}`);
            }
          }
        }
        setExportModalOpen(false);
      } catch (error) {
        console.error('[RichEditor] Export failed:', error);
        message.error(`导出失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    };

    const renderToolbar = () => {
      if (!showToolbar) return null;
      // v1.0.x: markdown 才有 wechat 主题 / Web/移动端切换 / 导出 / 样式面板。
      // 其他语言只保留模式切换 + 复制。
      //
      // v1.0.x 简化: 三个模式按钮都是「单击 = 切到该模式」单一动作,
      // 当前激活的按钮用 type="primary" 给蓝色背景高亮 (Antd 5 必须用 type
      // 而不是 className="ant-btn-primary" —— 后者是底层 hook 兼容写法,
      // 不一定触发主题色;type 才是规范 API)。原来「退出对照」等 toggle
      // 文字已统一去掉,只看背景色就知道当前模式。
      const isMarkdown = language === 'markdown';
      return (
        <div className="enhanced-editor-toolbar">
          <Space>
            <Button size="small"
              type={currentMode === 'preview' ? 'primary' : 'default'}
              icon={currentMode === 'preview' ? <FormOutlined /> : <EyeOutlined />}
              onClick={() => handleModeChange('preview')}
            >
              预览
            </Button>
            <Button size="small"
              type={currentMode === 'source' ? 'primary' : 'default'}
              icon={currentMode === 'source' ? <FormOutlined /> : <CodeOutlined />}
              onClick={() => handleModeChange('source')}
            >
              编辑
            </Button>
            <Button size="small"
              type={currentMode === 'split' ? 'primary' : 'default'}
              icon={currentMode === 'split' ? <FormOutlined /> : <SplitCellsOutlined />}
              onClick={() => handleModeChange('split')}
            >
              对照模式
            </Button>

            {isMarkdown && currentMode === 'preview' && (
              <>
                <Radio.Group value={previewDevice}
                  onChange={(e) => setPreviewDevice(e.target.value)}
                  buttonStyle="solid" size="small"
                >
                  <Radio.Button value="web">Web 端</Radio.Button>
                  <Radio.Button value="mobile">移动端</Radio.Button>
                </Radio.Group>
                <Button size="small" icon={<DownloadOutlined />}
                  onClick={() => setExportModalOpen(true)}>导出</Button>
              </>
            )}

            {isMarkdown && !readOnly && showCopyButton && (
              <>
                <WechatFormatter
                  content={value}
                  contentFormat="markdown"
                  onCopy={() => message.success('已复制到剪贴板')}
                  selectedTheme={editorTheme}
                  copyLabel={wechatFormatterLabels?.copy}
                  previewLabel={wechatFormatterLabels?.preview}
                  exportLabel={wechatFormatterLabels?.export}
                  showCopyButton={false}
                  showPreviewButton={false}
                  showExportButton={false}
                />
                {enableCopyModal ? (
                  <Button size="small" icon={<CopyOutlined />}
                    onClick={() => setCopyModalOpen(true)}>复制</Button>
                ) : (
                  <Button size="small" icon={<CopyOutlined />}
                    onClick={handleCopy}>复制内容</Button>
                )}
              </>
            )}
          </Space>

          {isMarkdown && (
            <Space>
              {!readOnly && (
                <Select size="small" value={editorTheme}
                  onChange={(v) => handleThemeChange(v)}
                  options={[
                    { label: '经典主题', value: 'classic' },
                    { label: '温暖主题', value: 'warm' },
                    { label: '简洁主题', value: 'clean' },
                  ]}
                  style={{ width: 120 }} placeholder="选择主题"
                />
              )}
              <Button size="small"
                type={rightPanelOpen ? 'primary' : 'default'}
                icon={<SettingOutlined />}
                onClick={() => setRightPanelOpen((prev) => !prev)}
              >
                样式
              </Button>
            </Space>
          )}
        </div>
      );
    };

    // v1.0.x: 按 language 选 preview 渲染。
    // markdown: wechat-theme 渲染 (existing path, 给 marked 输出套主题)
    // html: iframe sandbox, 隔离脚本,直接显示 value
    // json / javascript / plain: 无 preview,显示"请在源码模式编辑"提示
    const renderPreviewContent = (containerStyle: React.CSSProperties) => {
      if (language === 'html') {
        // iframe sandbox:脚本不污染宿主页。
        return (
          <div className="enhanced-editor-html-preview"
            style={{ ...containerStyle, backgroundColor: '#fff' }}>
            <iframe
              title="HTML 预览"
              srcDoc={editorMarkdown}
              sandbox="allow-scripts"
              className="w-full h-full border-0"
            />
          </div>
        );
      }
      if (language === 'json' || language === 'javascript' || language === 'plain') {
        return (
          <div className="enhanced-editor-no-preview"
            style={{ ...containerStyle, display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: '#fafafa', flexDirection: 'column', gap: 8, color: '#8c8c8c' }}>
            <div style={{ fontSize: 32 }}>📝</div>
            <div className="text-sm">
              {language === 'json' && 'JSON 格式请在源码模式编辑（语法高亮 + 折行）'}
              {language === 'javascript' && 'JavaScript / TypeScript 请在源码模式编辑（语法高亮 + 折行）'}
              {language === 'plain' && '纯文本格式请在源码模式编辑'}
            </div>
            <div className="text-xs opacity-60">点工具栏 [编辑] 或 [对照模式] 切到编辑视图</div>
          </div>
        );
      }
      // markdown: 现有路径
      if (isLoading) {
        return (
          <div className="preview-loading" style={{ ...containerStyle, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#8c8c8c' }}>
            <Spin size="large" />
            <div style={{ marginTop: 16 }}>正在生成预览...</div>
          </div>
        );
      }
      // v1.0.x fix: dynamicStyleTag 必须定义在 renderPreviewContent 内 (或在
      // 它的词法作用域内),不能放在 renderEditor 内部。renderPreviewContent
      // 是在 renderEditor 外定义的独立函数,词法上看不到 renderEditor 的局部
      // 变量。case 'preview' 走 markdown 分支时会报 ReferenceError。
      const dynamicStyleTag = (
        <style>{generatedCss.replace(/#output/g, '.wechat-theme-wrapper.theme-dynamic')}</style>
      );
      return (
        // v1.0.x: 滚动同步的 onScroll 挂在这层 (.enhanced-editor-preview) 而不是
        // 父 wrapper,因为这层才有 overflowY: 'auto' 真正产生 scroll 事件。
        // 父 wrapper 在 split 模式下 overflow 不可见,onScroll 永远不会触发。
        // preview-only 模式下没有 source 可同步,handler 是 no-op (cmViewRef.current 为 null)。
        <div ref={previewScrollRef} onScroll={syncSourceScrollFromPreview}
          className={`enhanced-editor-preview preview-${previewDevice}`}
          style={{ ...containerStyle, overflowY: 'auto', padding: '16px' }}>
          {/* ⭐ v1.0.34 / plan 121 —— 预览缩放挂在**正文**（`.preview-content`）上。
              用 CSS `zoom`（改变布局 ⇒ 文字真重排 + 滚动高度跟随），
              不是 `transform: scale()`（不改布局 ⇒ 放大后滚不到底）。
              ⚠️ 隐藏的导出容器**不缩放** —— 导出有自己的固定版心宽度。 */}
          <div className="wechat-theme-wrapper theme-dynamic preview-content" id="output"
            data-preview-zoom={zoom}
            style={{ zoom: previewZoomCssValue(zoom) }}>
            {dynamicStyleTag}
            <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
          </div>
        </div>
      );
    };

    const renderEditor = () => {
      // v1.0.x: prefer 100% of parent so flexbox layouts fill the panel
      // (split / dual-pane / reader 视图都依赖父容器 flex 自适应)。Only fall
      // back to a pixel height when the caller explicitly passed one (used
      // for fullscreen, where the parent has no natural height).
      const editorStyle: React.CSSProperties = height != null
        ? { height: `${height}px`, minHeight: `${minHeight}px` }
        : { height: '100%', minHeight: `${minHeight}px` };

      switch (currentMode) {
        case 'source':
          return (
            <div className="enhanced-editor-source" style={{ ...editorStyle, overflow: 'hidden' }}>
              {/* 源码模式挂 ref,让顶部 icon 按钮 (查找/替换/注释) 能 dispatch 到当前 EditorView */}
              <CodeMirrorSource ref={cmViewRef} value={editorMarkdown} onChange={handleChange}
                readOnly={readOnly} placeholderText={placeholder} language={language} />
            </div>
          );
        case 'split':
          return (
            <div className="enhanced-editor-split"
              style={{ ...editorStyle, display: 'flex', flexDirection: splitDirection }}>
              <div style={{ flex: 1, minWidth: 0, minHeight: 0, height: splitDirection === 'column' ? '50%' : '100%', width: splitDirection === 'row' ? '50%' : '100%', overflow: 'hidden' }}>
                <CodeMirrorSource ref={cmViewRef} value={editorMarkdown} onChange={handleChange}
                  readOnly={readOnly} placeholderText={placeholder} language={language}
                  onScroll={language === 'markdown' ? syncPreviewScrollFromSource : undefined} />
              </div>
              {/* preview wrapper 只负责布局,真正的 ref + onScroll 已经在 renderPreviewContent
                  内部挂到 .enhanced-editor-preview (overflowY: auto 的内层) 上 */}
              <div style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: '#fff' }}>
                {renderPreviewContent({ width: '100%', height: '100%' })}
              </div>
            </div>
          );
        case 'preview':
          return renderPreviewContent(editorStyle);
        default:
          return null;
      }
    };

    // v1.0.x: 模式操作栏。所有 markdown 编辑按钮 + CodeMirror 内置命令
    // (查找/替换/注释) 都通过这个函数渲染,挂在 .enhanced-editor-mode-hint
    // 同一行。preview 模式 cmViewRef.current 为空,按钮自动 disabled。
    const renderEditorActions = () => {
      const hasEditor = currentMode === 'source' || currentMode === 'split';
      const onText = (fn: () => void) => () => {
        if (!hasEditor) {
          message.warning('当前模式没有源码编辑器可编辑');
          return;
        }
        fn();
      };
      return (
        <Space size={2} className="enhanced-editor-source-actions" wrap>
          {/* 文本格式: B I U S */}
          <Tooltip title="粗体 **text**">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('**', '**', '粗体文本'))}>
              <strong style={{ fontSize: 13 }}>B</strong>
            </Button>
          </Tooltip>
          <Tooltip title="斜体 *text*">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('*', '*', '斜体文本'))}>
              <em style={{ fontSize: 13 }}>I</em>
            </Button>
          </Tooltip>
          <Tooltip title="下划线 (HTML <u>)">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('<u>', '</u>', '下划线文本'))}>
              <u style={{ fontSize: 13 }}>U</u>
            </Button>
          </Tooltip>
          <Tooltip title="删除线 ~~text~~">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('~~', '~~', '删除线文本'))}>
              <s style={{ fontSize: 13 }}>S</s>
            </Button>
          </Tooltip>
          {/* 上下标 */}
          <Tooltip title="上标 <sup>">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('<sup>', '</sup>', '上标'))}>
              <span style={{ fontSize: 12 }}>X<sup style={{ fontSize: 9 }}>2</sup></span>
            </Button>
          </Tooltip>
          <Tooltip title="下标 <sub>">
            <Button size="small" type="text" disabled={!hasEditor} onClick={onText(() => wrapSelection('<sub>', '</sub>', '下标'))}>
              <span style={{ fontSize: 12 }}>X<sub style={{ fontSize: 9 }}>2</sub></span>
            </Button>
          </Tooltip>

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* 标题下拉 */}
          <Select
            size="small"
            defaultValue="h1"
            style={{ width: 88 }}
            disabled={!hasEditor}
            onChange={(value: string) => {
              const level = parseInt(value.replace('h', ''), 10);
              if (Number.isFinite(level) && level >= 1 && level <= 6) {
                prefixLines('#'.repeat(level) + ' ');
              }
            }}
            options={[
              { value: 'h1', label: '标题 1' },
              { value: 'h2', label: '标题 2' },
              { value: 'h3', label: '标题 3' },
              { value: 'h4', label: '标题 4' },
              { value: 'h5', label: '标题 5' },
              { value: 'h6', label: '标题 6' },
            ]}
          />

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* 引用 / 链接 / 代码 */}
          <Tooltip title="引用 > ">
            <Button size="small" type="text" disabled={!hasEditor} icon={<CaretRightOutlined />}
              onClick={onText(() => prefixLines('> '))} />
          </Tooltip>
          <Tooltip title="链接 [text](url)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<LinkOutlined />}
              onClick={onText(() => wrapSelection('[', '](https://)', '链接文本'))} />
          </Tooltip>
          <Tooltip title="行内代码 `text`">
            <Button size="small" type="text" disabled={!hasEditor} icon={<CodeOutlined />}
              onClick={onText(() => wrapSelection('`', '`', 'code'))} />
          </Tooltip>

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* 列表 */}
          <Tooltip title="无序列表 - ">
            <Button size="small" type="text" disabled={!hasEditor} icon={<UnorderedListOutlined />}
              onClick={onText(() => prefixLines('- '))} />
          </Tooltip>
          <Tooltip title="有序列表 1. ">
            <Button size="small" type="text" disabled={!hasEditor} icon={<OrderedListOutlined />}
              onClick={onText(() => prefixLines('1. '))} />
          </Tooltip>

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* 表格 / 分割线 */}
          <Tooltip title="插入表格">
            <Button size="small" type="text" disabled={!hasEditor} icon={<TableOutlined />}
              onClick={onText(() => insertText(
                '| 列1 | 列2 | 列3 |\n'
                + '| --- | --- | --- |\n'
                + '| 内容 | 内容 | 内容 |\n',
              ))} />
          </Tooltip>
          <Tooltip title="水平分割线 ---">
            <Button size="small" type="text" disabled={!hasEditor} icon={<MinusOutlined />}
              onClick={onText(() => insertText('\n---\n'))} />
          </Tooltip>

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* 表格行 / 图片 / 文件 */}
          <Tooltip title="插入表格行">
            <Button size="small" type="text" disabled={!hasEditor} icon={<InsertRowAboveOutlined />}
              onClick={onText(() => insertText('\n|  |  |\n| --- | --- |\n|  |  |\n'))} />
          </Tooltip>
          <Tooltip title="图片 ![alt](url)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<PictureOutlined />}
              onClick={onText(() => wrapSelection('![', '](https://)', '图片描述'))} />
          </Tooltip>
          <Tooltip title="附件链接 [name](path)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<FileTextOutlined />}
              onClick={onText(() => wrapSelection('[', '](path/to/file)', '文件名'))} />
          </Tooltip>

          <Divider orientation="vertical" style={{ height: 16, margin: '0 2px' }} />

          {/* CodeMirror 内置: 查找 / 替换 / 行注释 */}
          <Tooltip title="查找 (Ctrl+F)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<SearchOutlined />}
              onClick={onText(() => {
                const view = cmViewRef.current!;
                view.dispatch({ effects: openSearchPanel.of(true) });
              })} />
          </Tooltip>
          <Tooltip title="替换 (Ctrl+H)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<SwapOutlined />}
              onClick={onText(() => {
                const view = cmViewRef.current!;
                view.dispatch({ effects: openSearchPanel.of(true) });
              })} />
          </Tooltip>
          <Tooltip title="行注释 / 取消注释 (Ctrl+/)">
            <Button size="small" type="text" disabled={!hasEditor} icon={<CommentOutlined />}
              onClick={onText(() => {
                const view = cmViewRef.current!;
                toggleComment({ state: view.state, dispatch: view.dispatch });
              })} />
          </Tooltip>
        </Space>
      );
    };

    return (
      <Card className={`enhanced-rich-editor theme-${editorTheme} ${className}`}
        styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', height: '100%' } }}>
        {renderToolbar()}
        {/* v1.0.x: 模式操作栏。CodeMirror 是源码编辑器,不是 WYSIWYG;
            模式提示横幅统一渲染为 markdown 格式 + CodeMirror 命令的 icon 操作栏,
            替代之前的「实时预览模式 / 对照模式 / 源码模式」文字说明。preview 模式
            没有源码编辑器,按钮自动 disabled。 */}
        {showToolbar && (
          <div className="enhanced-editor-mode-hint" data-mode={currentMode}>
            {renderEditorActions()}
          </div>
        )}
        <div className="enhanced-editor-content" ref={editorContainerRef}>
          <div className="enhanced-editor-main" ref={editorMainRef}>
            {renderEditor()}
          </div>

          {rightPanelOpen && (
            <div className="enhanced-editor-right-panel"
              style={{ width: 300, display: 'flex', flexDirection: 'column' }}>
              <div style={{
                padding: '8px 12px', borderBottom: '1px solid #f0f0f0',
                fontWeight: 'bold', fontSize: 13, display: 'flex',
                alignItems: 'center', justifyContent: 'space-between',
              }}>
                <span>样式设置</span>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '12px 8px 40px 8px' }}>
                <StyleConfigPanel config={styleConfig} onChange={setStyleConfig}
                  onReset={() => setStyleConfig(DEFAULT_STYLE_CONFIG)} />
              </div>
            </div>
          )}
        </div>

        {/* Copy Modal */}
        <Modal title="复制内容" open={copyModalOpen}
          onCancel={() => setCopyModalOpen(false)} onOk={handleCopyModalConfirm} okText="确认复制">
          <Radio.Group value={copyMode} onChange={(e) => setCopyMode(e.target.value)}
            style={{ display: 'grid', gap: 12 }}>
            <Radio value="html">复制到公众号（HTML）</Radio>
            <Radio value="markdown">复制 Markdown</Radio>
            <Radio value="rich">复制文本与格式（富文本）</Radio>
          </Radio.Group>
        </Modal>

        {/* Export Modal */}
        <Modal title="导出内容" open={exportModalOpen}
          onCancel={() => setExportModalOpen(false)} onOk={handleExportConfirmed} okText="确认导出">
          <div style={{ marginBottom: 16 }}>请选择导出格式：</div>
          <Radio.Group value={exportFormat} onChange={(e) => setExportFormat(e.target.value)}
            style={{ display: 'grid', gap: 12 }}>
            <Radio value="markdown">导出为 Markdown (.md)</Radio>
            <Radio value="html">导出为 HTML (.html)</Radio>
            <Radio value="pdf">导出为 PDF (.pdf)</Radio>
            <Radio value="image">导出为图片 (.png)</Radio>
          </Radio.Group>
          {(exportFormat === 'pdf' || exportFormat === 'image') && (
            <div style={{ marginTop: 16, fontSize: 12, color: '#8c8c8c' }}>
              注：导出 PDF 或图片将基于当前选中的主题样式生成。
            </div>
          )}
        </Modal>

        {/* Hidden export render container */}
        <div className={`enhanced-editor-preview preview-${previewDevice}`}
          style={{ position: 'absolute', top: -9999, left: -9999,
            width: previewDevice === 'mobile' ? 375 : 820 }}>
          <div id="preview-content-for-export"
            className="wechat-theme-wrapper theme-dynamic preview-content"
            style={{ width: '100%', margin: 0 }}>
            <style>{generatedCss.replace(/#output/g, '.wechat-theme-wrapper.theme-dynamic')}</style>
            <div dangerouslySetInnerHTML={{ __html: exportResolvedHtml }} />
          </div>
        </div>
      </Card>
    );
  },
);

RichEditor.displayName = 'RichEditor';

export default RichEditor;
