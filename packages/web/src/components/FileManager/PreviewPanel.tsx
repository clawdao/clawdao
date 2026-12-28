import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { message } from 'antd';
import {
  CheckIcon,
  EllipsisHorizontalIcon,
  XMarkIcon,
  ArrowsPointingOutIcon,
  ArrowsPointingInIcon,
} from '@heroicons/react/24/outline';
import type { AppDispatch } from '../../store';
import {
  deleteFiles,
  renameFile,
} from '../../store/slices/file.slice';
import { selectArtifactByPath } from '../../store/slices/artifact.slice';
import { switchActiveSession } from '../../store/sessionSlice';
import { HtmlBrowseView } from './HtmlBrowseView';
import { HtmlVisualEditor } from '../../features/html-editor/HtmlVisualEditor';
import { HtmlCanvasEditor } from '../../features/html-editor/HtmlCanvasEditor';
import { resolveVisualEditorMode, type VisualEditorMode } from '../../features/html-editor/visualEditorMode';
import { ImagePreview } from './previews/ImagePreview';
import { AudioPreview } from './previews/AudioPreview';
import { VideoPreview } from './previews/VideoPreview';
import { FallbackPreview } from './previews/FallbackPreview';
import { TooLargePreview, TruncatedHeadBanner } from './previews/TooLargePreview';
import { usePreviewTextContent } from './usePreviewTextContent';
import { PreviewZoomToolbar } from './PreviewZoomToolbar';
import { MenuDivider, MenuItem } from './PreviewPanelMenu';
import { usePreviewZoom } from './usePreviewZoom';
import { PREVIEW_ZOOM_DEFAULT } from '../../services/preview/previewZoom';
import { RenameDialog } from './FileOperations/RenameDialog';
import { DeleteConfirm } from './FileOperations/DeleteConfirm';
import { useFileActions, useFileScopeState, usePreviewTabPrefs } from './index';
import { PreviewTabs } from './PreviewTabs';
import RichEditor, { type EditorMode, type RichEditorHandle, type SplitDirection } from '../RichEditor';
import type { CodeMirrorLanguage } from '../RichEditor/CodeMirrorSource';
import { invoke } from '../../services/tauri';
import { openInFolder, openWithDefaultApp } from '../../services/openFile';
import { unescapeMarkdown } from '../../services/markdown/unescapeOverEscaped';
import { joinDirectoryPath, parentDirectoryPath, resolveEntryPath } from '../../services/fs/pathUtils';

const textExtensions = ['txt', 'text', 'srt'];
const codeExtensions = ['ts', 'tsx', 'js', 'jsx', 'py', 'rs', 'go', 'java', 'c', 'cpp', 'h', 'hpp', 'rb', 'php', 'swift', 'kt', 'scala', 'sh', 'bash', 'zsh', 'css', 'scss', 'less', 'xml', 'sql'];
const markdownExtensions = ['md', 'mdx'];
const htmlExtensions = ['html', 'htm'];
const imageExtensions = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp'];
const audioExtensions = ['wav', 'mp3', 'ogg', 'm4a', 'flac', 'aac', 'wma'];
const jsonYamlExtensions = ['json', 'yaml', 'yml'];
const videoExtensions = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'];

/** v1.0.x: 二分到 binary vs text vs html。
 * - binary (image/audio/video) + fallback → 各自轻量 Preview 组件
 * - html → 默认 HtmlBrowseView (iframe), 点 [✏️ 编辑] → RichEditor
 * - 其他 text (md/json/yaml/code/txt) → RichEditor (markdown 默认 preview, 其他 source) */
function getPreviewType(extension: string | null): 'image' | 'audio' | 'video' | 'html' | 'text' | 'fallback' {
  const ext = extension?.toLowerCase() || '';
  if (imageExtensions.includes(ext)) return 'image';
  if (audioExtensions.includes(ext)) return 'audio';
  if (videoExtensions.includes(ext)) return 'video';
  if (htmlExtensions.includes(ext)) return 'html';
  if (markdownExtensions.includes(ext)) return 'text';
  if (jsonYamlExtensions.includes(ext)) return 'text';
  if (codeExtensions.includes(ext) || textExtensions.includes(ext)) return 'text';
  return 'fallback';
}

/** v1.0.x: 按扩展名选 CodeMirror language。HTML 也走 'html' language pack (高亮)。 */
function getEditorLanguage(extension: string | null): CodeMirrorLanguage {
  const ext = extension?.toLowerCase() || '';
  if (markdownExtensions.includes(ext)) return 'markdown';
  if (htmlExtensions.includes(ext)) return 'html';
  if (ext === 'json' || ext === 'jsonc' || ext === 'json5') return 'json';
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'javascript';
  return 'plain';
}

function formatProvenanceTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

const PreviewPanel: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const {
    loadDirectory,
    setPreviewFile,
    setPreviewFullscreen,
    activatePreviewTab,
    closePreviewTab,
    closeOtherPreviewTabs,
    closeAllPreviewTabs,
  } = useFileActions();
  const { rootPath, previewFile, previewFullscreen, currentPath, previewTabs } =
    useFileScopeState();
  // ⭐ v1.0.33 / fix-51 —— 多标签页偏好：关闭时退回「一次只看一个文件」的旧行为。
  const tabPrefs = usePreviewTabPrefs();
  const showTabs = tabPrefs.tabsEnabled && previewTabs.length > 0 && !!previewFile;
  // v1.0.x: markdown 默认 preview (实时渲染),json/代码/txt 默认 source (直接进编辑),
  // HTML 默认走 HtmlBrowseView (iframe 浏览),点 [✏️ 编辑] 才切到 RichEditor 编辑。
  const [editorMode, setEditorMode] = useState<EditorMode>('preview');
  const [splitDirection, setSplitDirection] = useState<SplitDirection>('row');
  // v1.0.x: HTML 的「浏览/编辑」状态分离,只有 HTML 走这个 toggle。
  const [editingHtml, setEditingHtml] = useState(false);
  // ⭐ v1.0.33 / fix-47 —— HTML 的「可视化编辑」面板开关 + 预览刷新令牌。
  const [htmlVisualOpen, setHtmlVisualOpen] = useState(false);
  // ⭐ v1.0.33 / fix-48 —— HTML 的「画布编辑」开关（deck 专用，基于 slide-editor）。
  const [htmlCanvasOpen, setHtmlCanvasOpen] = useState(false);
  // ⭐ fix-48 —— 这份 HTML 属于哪一类（deck ⇒ 画布编辑 / 普通 ⇒ 属性检视面板）。
  //   ⭐ 用 ref 而不是 state：它**只影响点击行为**，不影响渲染（见下方 effect 的注释）。
  const visualModeRef = useRef<VisualEditorMode>('inspector');
  const [previewRefreshToken, setPreviewRefreshToken] = useState(0);

  // v1.0.x: 顶部 header 右上角 [⋯] 下拉菜单
  const [menuOpen, setMenuOpen] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const richEditorRef = useRef<RichEditorHandle | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ⭐ v1.0.34 / plan 121 —— 预览区缩放（Ctrl/⌘ + 滚轮 / 浮层 pill / 快捷键）。
  //   换文件 ⇒ 回到 100%（`resetKey` = 当前预览文件路径）。
  const {
    zoom,
    percent,
    zoomIn,
    zoomOut,
    resetZoom,
    containerRef: zoomContainerRef,
    hovered: zoomHovered,
    setHovered: setZoomHovered,
  } = usePreviewZoom(previewFile?.path);
  /**
   * ⭐ fix-51 —— 等待写盘的内容（debounce 窗口内的编辑）。
   * 单独用 ref 记住「文件路径 + 内容」而不只靠 timer 闭包，才能在
   * **切标签 / 关标签 / 组件卸载**时主动 flush（见 `flushPendingSave`）。
   */
  const pendingSaveRef = useRef<{ rootPath: string; path: string; content: string } | null>(null);

  /**
   * 把 debounce 里的编辑立刻写盘（没有 pending 就是 no-op）。
   *
   * ⚠️ 必须是「稳定引用」：它出现在下面 load effect 的依赖里，每次渲染换一个
   *   函数会让 effect 反复重跑（等于每渲染一次就重读文件）。
   */
  const flushPendingSave = React.useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (!pending) return;
    invoke('write_text_file', { root: pending.rootPath, path: pending.path, content: pending.content })
      .catch((err) => console.error('[PreviewPanel] Auto-save failed:', err));
  }, []);

  // 卸载（切走 dock tab / 关掉文件页）时把没落盘的内容补写一次。
  useEffect(() => {
    return () => flushPendingSave();
  }, [flushPendingSave]);

  /**
   * ⭐ fix-51 —— 用户把「多文件标签页」关掉时，把隐藏着的其他标签也收掉。
   * 否则它们会留在 redux 里：界面看着是单文件模式，重新打开开关时突然冒出
   * 一堆「不知道什么时候开的」标签。
   */
  useEffect(() => {
    if (tabPrefs.tabsEnabled) return;
    if (!previewFile || previewTabs.length <= 1) return;
    closeOtherPreviewTabs(previewFile.path);
  }, [
    tabPrefs.tabsEnabled,
    previewFile?.path,
    previewTabs.length,
    closeOtherPreviewTabs,
  ]);

  // Close the [⋯] dropdown on outside click / Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (menuButtonRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // v1.0.33 / fix-35 —— 全屏预览用 Esc 退出（用户不必再找那个 ⤢ 图标）。
  // ⚠️ 捕获阶段 + stopPropagation：右栏 dock 自己也监听 Esc（退出 dock 全屏），
  //    不拦的话一次 Esc 会把两层全屏一起退掉，看起来像"点了没反应又全没了"。
  useEffect(() => {
    if (!previewFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setPreviewFullscreen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [previewFullscreen, setPreviewFullscreen]);

  // U8: Look up provenance for the current preview file
  const artifactEntry = useSelector(
    previewFile ? selectArtifactByPath(previewFile.path) : () => undefined
  );

  const previewType = previewFile ? getPreviewType(previewFile.extension) : 'fallback';
  const isHtmlFile = previewType === 'html';
  const isTextFile = previewType === 'text';
  const isMarkdownFile = isTextFile && markdownExtensions.includes(previewFile?.extension?.toLowerCase() || '');
  // v1.0.x: 在 RichEditor 内编辑的文件类型 — markdown / json / 代码 / 文本 / **HTML 编辑模式**
  const isRichEditorFile = isTextFile || (isHtmlFile && editingHtml);
  const editorLanguage: CodeMirrorLanguage = previewFile
    ? getEditorLanguage(previewFile.extension)
    : 'plain';

  // v1.0.x: 切到新文件时,按文件类型重置默认 mode + 退出 HTML 编辑状态。
  //  HTML 默认进浏览模式(不是 RichEditor),editingHtml 切回 false。
  useEffect(() => {
    if (isMarkdownFile) {
      setEditorMode('preview');
    } else {
      setEditorMode('source');
    }
    setSplitDirection('row');
    setEditingHtml(false);
    // ⭐ fix-47 —— 换文件时关掉可视化面板（否则会对着上一个文件编辑）。
    setHtmlVisualOpen(false);
    // ⭐ fix-48 —— 画布编辑同理（它绑定了上一个文件的预览会话）。
    setHtmlCanvasOpen(false);
  }, [previewFile?.path, isMarkdownFile]);

  // ⭐⭐ v1.0.37 / plan 148 —— 文本内容的加载 + **体积闸门**都搬进了
  // `usePreviewTextContent`（见该文件的注释）：
  //   ① **超预算的文件压根不读**（大文件在 WebView 里排版要十几秒 ⇒ 会卡死整个界面）；
  //   ② 「只看开头」模式（`headOnly`）的内容是**截断的** ⇒ 编辑器只读、且**不落盘**；
  //   ③ fix-51 的两条（切标签前落盘 / 丢弃过期响应）也在那个 hook 里。
  const {
    content: editorContent,
    updateContent: updatePreviewContent,
    loading: editorLoading,
    oversized: previewOversized,
    headOnly: previewHeadOnly,
    showHead: showPreviewHead,
    exitHead: exitPreviewHead,
  } = usePreviewTextContent({
    rootPath,
    path: previewFile?.path,
    enabled: isRichEditorFile,
    isMarkdown: isMarkdownFile,
    sizeBytes: previewFile?.size ?? 0,
    beforeLoad: flushPendingSave,
  });

  // v1.0.x: 统一 auto-save。所有进入 RichEditor 的文件类型走同一份 debounce 写盘,
  // 不再每种格式各写一份。HTML 编辑时也走这个路径(浏览模式不存盘)。
  //
  // ⭐ fix-51 —— pending 内容放进 ref（而不是闭包里的 `clean`），这样
  //   `flushPendingSave()` 在「切标签 / 关闭标签 / 组件卸载」时都能把它写出去。
  const handleRichEditorChange = React.useCallback((newValue: string) => {
    const clean = isMarkdownFile ? unescapeMarkdown(newValue) : newValue;
    updatePreviewContent(clean);
    // ⭐⭐ plan 148 —— 「只看开头」模式下的内容是**截断的** ⇒ 绝不能写回文件
    //   （否则一次编辑就会把整份文件覆盖成前 64KB）。
    if (previewHeadOnly) return;
    if (!rootPath || !previewFile) return;
    pendingSaveRef.current = { rootPath, path: previewFile.path, content: clean };
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      flushPendingSave();
    }, 1500);
  }, [rootPath, previewFile?.path, isMarkdownFile, flushPendingSave, previewHeadOnly, updatePreviewContent]);

  /**
   * ⭐ fix-48 —— **预先**判定这份 HTML 是 deck 还是普通页面。
   *
   * ⭐ 为什么是「预先判定」而不是「点击时再判」：
   *   点击时再判 ⇒ 判定是**异步**的 ⇒ 连点两次会**打架**
   *   （两次判定都还没回来 ⇒ 收起/展开互相抵消）⇒ fix-47 的「再点一次 ⇒ 收起」就废了。
   * ⇒ 判定放在**换文件时**做，点击保持**同步**（一次点击 = 一次确定的动作）。
   *
   * ⭐ 为什么存 **ref** 而不是 state：这个判定**只影响点击时打开哪个编辑器**，
   *   **不影响渲染** ⇒ 用 state 只会多一次无谓的重渲染（还会给测试带来
   *   “update not wrapped in act” 警告）⇒ ref 就够。
   */
  useEffect(() => {
    let alive = true;
    visualModeRef.current = 'inspector';
    if (!rootPath || !previewFile || !isHtmlFile) {
      return () => { alive = false; };
    }
    void resolveVisualEditorMode(rootPath, previewFile.path).then((mode) => {
      if (alive) visualModeRef.current = mode;
    });
    return () => { alive = false; };
  }, [rootPath, previewFile?.path, isHtmlFile]);

  /**
   * ⭐ fix-48 —— 「可视化编辑」按**文档类型分治**。
   *
   * | 文档类型 | 用哪个编辑器 | 为什么 |
   * |---|---|---|
   * | **deck**（有 `.slide`） | **画布编辑**（slide-editor） | 能直接在页面上点选/拖动/改字 |
   * | 普通 HTML | 属性检视面板（fix-47） | slide-editor 没有 `.slide` 就**什么也编辑不了** |
   *
   * ⭐ 判据在 `visualEditorMode.ts`（读**源文件**判定 ⇒ 与用户看到的内容一致）。
   *
   * ⚠️ **必须是 Hook ⇒ 必须放在下面的 `if (!previewFile) return` 之前**，
   *   否则「没有预览文件」时这个 Hook 不会被调用 ⇒ 再切到有文件的页面时
   *   **Hook 顺序变了** ⇒ React 直接报 “change in the order of Hooks”。
   */
  const handleOpenVisual = useCallback(() => {
    if (visualModeRef.current === 'canvas') {
      setHtmlCanvasOpen(true);
      setHtmlVisualOpen(false);
      return;
    }
    setHtmlVisualOpen((v) => !v);
  }, []);

  // Cleanup save timer —— 已经在上面 `flushPendingSave` 的卸载 effect 里统一处理
  // （先 flush 再清 timer，避免「卸载即丢最后一次编辑」）。

  if (!previewFile) {
    return (
      <div className="h-full flex items-center justify-center text-claude-textSecondary text-sm p-4">
        <div className="text-center">
          <div className="text-4xl mb-2">👁️</div>
          <p>选择一个文件以预览</p>
        </div>
      </div>
    );
  }

  // ⭐ fix-51 + v1.0.39 路径兼容 —— 绝对路径（`revealInDock` 合成的那种）不能盲目拼
  // root（会变成 `/root//abs/path`）；相对路径必须由 `resolveEntryPath` 按 root 形态拼，
  // 否则 Windows 上 `C:\Users\me\proj` + `/sub/file.md` 会混用 `\` 与 `/`。
  const fullPath = resolveEntryPath(rootPath, previewFile.path);

  // ── [⋯] menu handlers ────────────────────────────────────────────────
  const closeMenu = () => setMenuOpen(false);

  const handleMenuPreview = () => { setEditorMode('preview'); closeMenu(); };
  const handleMenuSource = () => { setEditorMode('source'); closeMenu(); };
  const handleMenuSplitLR = () => { setEditorMode('split'); setSplitDirection('row'); closeMenu(); };
  const handleMenuSplitTB = () => { setEditorMode('split'); setSplitDirection('column'); closeMenu(); };
  const handleMenuFind = () => { richEditorRef.current?.openFind?.(); closeMenu(); };
  const handleMenuReplace = () => { richEditorRef.current?.openReplace?.(); closeMenu(); };
  const handleMenuExport = () => { richEditorRef.current?.openExport?.(); closeMenu(); };
  const handleMenuEnterEditHtml = () => { setEditingHtml(true); closeMenu(); };

  const handleMenuShowInFinder = async () => {
    try { await openInFolder(fullPath); }
    catch (err) { console.error('Failed to open in finder:', err); }
    closeMenu();
  };
  const handleMenuCopyPath = async () => {
    try { await navigator.clipboard.writeText(fullPath); }
    catch (err) { console.error('Failed to copy path:', err); }
    closeMenu();
  };
  const handleMenuOpenExternal = async () => {
    try { await openWithDefaultApp(fullPath); }
    catch (err) { console.error('Failed to open file:', err); }
    closeMenu();
  };
  const handleMenuRename = () => { setShowRename(true); closeMenu(); };
  const handleMenuDelete = () => { setShowDelete(true); closeMenu(); };

  const handleRenameConfirm = async (newName: string) => {
    const parentDir = parentDirectoryPath(previewFile.path) ?? '.';
    const newPath = parentDir === '.' ? newName : joinDirectoryPath(parentDir, newName);
    try {
      await dispatch(renameFile({ rootPath, oldPath: previewFile.path, newPath })).unwrap();
      // hotfix-12: pass `scope` so the refresh hits THIS
      // FileManager's slot — see ContextMenu.tsx for the
      // full rationale (without it, the dock's
      // current-app tree never refreshes).
      loadDirectory({ rootPath, path: currentPath });
      setShowRename(false);
      setPreviewFile({
        ...previewFile,
        name: newName,
        path: newPath,
      });
    } catch (err) {
      console.error('Failed to rename:', err);
      throw err;
    }
  };

  const handleDeleteConfirm = async () => {
    setDeleting(true);
    try {
      await dispatch(deleteFiles({ rootPath, paths: [previewFile.path] })).unwrap();
      // hotfix-12: see ContextMenu.tsx.
      loadDirectory({ rootPath, path: currentPath });
      // ⭐ fix-51 —— 不再 `setPreviewFile(null)`（那会**关掉全部标签**）：
      //   deleteFiles.fulfilled 已经移除被删文件的标签，并在被删的是当前文件时
      //   激活相邻标签。其他标签跟这次删除无关。
      setShowDelete(false);
    } catch (err) {
      console.error('Failed to delete:', err);
    } finally {
      setDeleting(false);
    }
  };

  // ── render ───────────────────────────────────────────────────────────
  return (
    <div className="h-full flex flex-col">
      {/* ⭐ v1.0.33 / fix-51 —— 多文件标签栏（设置里可关）。
          放最上面：标签是「容器」，下面三行（文件头 / provenance / 内容）
          都属于当前激活的那个标签。全屏时同样保留标签栏 —— 全屏只是放大区域，
          不是把导航都收走。 */}
      {showTabs && (
        <PreviewTabs
          tabs={previewTabs}
          activePath={previewFile.path}
          onActivate={activatePreviewTab}
          onClose={closePreviewTab}
          onCloseOthers={closeOtherPreviewTabs}
          onCloseAll={closeAllPreviewTabs}
        />
      )}

      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-border shrink-0">
        <div className="flex-1 truncate text-sm font-medium text-claude-text">
          {/* 有标签栏时文件名已经在标签上显示 ⇒ 这里改成相对路径，
              给「同名不同目录」的文件一个可区分的上下文。 */}
          {showTabs ? (
            <span className="text-[11px] font-normal text-claude-textSecondary" title={previewFile.path}>
              {previewFile.path}
            </span>
          ) : (
            previewFile.name
          )}
        </div>

        {/* v1.0.x: HTML 编辑模式下,header 加 [✓ 完成] 按钮 — 切回 iframe 浏览模式。
            内容已通过 RichEditor auto-save 写盘,这里只是 UI 状态切换。 */}
        {isHtmlFile && editingHtml && (
          <button
            onClick={() => setEditingHtml(false)}
            className="flex items-center gap-1 px-2 py-1 text-xs rounded bg-claude-accent text-white hover:opacity-90 transition-opacity"
            title="切回 iframe 浏览模式（内容已自动保存）"
          >
            <CheckIcon className="w-3.5 h-3.5" />
            完成
          </button>
        )}

        {/* v1.0.x: 顶部 [⋯] 下拉菜单。HTML 浏览模式额外有「进入编辑」入口;
            其他文本文件显示模式/搜索/复制/导出项;binary 只显示文件操作。 */}
        <div className="relative">
          <button
            ref={menuButtonRef}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors"
            title="更多操作"
            aria-label="更多操作"
          >
            <EllipsisHorizontalIcon className="w-4 h-4" />
          </button>
          {menuOpen && (
            <div
              ref={menuRef}
              role="menu"
              className="absolute right-0 top-full mt-1 z-50 w-56 bg-claude-surface border border-claude-border rounded-lg shadow-xl py-1 text-sm"
            >
              {/* v1.0.x: HTML 浏览模式 → [进入编辑] 入口;HTML 编辑模式 → 走 RichEditor 模式组 */}
              {isHtmlFile && !editingHtml && (
                <MenuItem
                  label="进入编辑"
                  shortcut="切换到 RichEditor · CodeMirror HTML"
                  onClick={handleMenuEnterEditHtml}
                />
              )}

              {isRichEditorFile && (
                <>
                  {isHtmlFile && <MenuDivider />}
                  {/* Mode group */}
                  <MenuItem
                    label="预览模式"
                    shortcut="iframe 实时渲染"
                    active={editorMode === 'preview'}
                    onClick={handleMenuPreview}
                  />
                  <MenuItem
                    label="源码模式"
                    shortcut={`CodeMirror · ${editorLanguage}`}
                    active={editorMode === 'source'}
                    onClick={handleMenuSource}
                  />
                  <MenuItem
                    label="左右分屏"
                    shortcut="左源码 + 右预览"
                    active={editorMode === 'split' && splitDirection === 'row'}
                    onClick={handleMenuSplitLR}
                  />
                  <MenuItem
                    label="上下分屏"
                    shortcut="上源码 + 下预览"
                    active={editorMode === 'split' && splitDirection === 'column'}
                    onClick={handleMenuSplitTB}
                  />
                  <MenuDivider />

                  {/* Search group */}
                  <MenuItem
                    label="查找…"
                    shortcut="Ctrl+F"
                    disabled={editorMode === 'preview'}
                    onClick={handleMenuFind}
                  />
                  <MenuItem
                    label="替换…"
                    shortcut="Ctrl+H"
                    disabled={editorMode === 'preview'}
                    onClick={handleMenuReplace}
                  />
                  <MenuDivider />
                </>
              )}

              {/* File ops — 所有类型都有 */}
              <MenuItem label="重命名" onClick={handleMenuRename} />
              <MenuItem label="复制路径" onClick={handleMenuCopyPath} />
              <MenuItem label="在访达中显示" onClick={handleMenuShowInFinder} />
              <MenuItem label="在默认应用中打开" onClick={handleMenuOpenExternal} />
              {isTextFile && isMarkdownFile && (
                <>
                  <MenuDivider />
                  <MenuItem
                    label="导出为…"
                    shortcut="HTML / PDF / MD / PNG"
                    onClick={handleMenuExport}
                  />
                </>
              )}
              <MenuDivider />
              <MenuItem
                label="删除文件"
                danger
                onClick={handleMenuDelete}
              />
            </div>
          )}
        </div>

        <button
          onClick={() => setPreviewFullscreen(!previewFullscreen)}
          className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors"
          title={previewFullscreen ? '退出全屏（Esc）' : '全屏预览（占满文件管理器区域）'}
          aria-label={previewFullscreen ? '退出全屏预览' : '全屏预览'}
          aria-pressed={previewFullscreen}
          data-testid="preview-fullscreen-toggle"
        >
          {previewFullscreen ? (
            <ArrowsPointingInIcon className="w-4 h-4" />
          ) : (
            <ArrowsPointingOutIcon className="w-4 h-4" />
          )}
        </button>
        <button
          onClick={() =>
            // 正常情况一定有标签（单文件模式也有一个）；没有时退回旧的「关预览」，
            // 避免历史状态 / 热更新残留让这个按钮变成空操作。
            previewTabs.length > 0 ? closePreviewTab(previewFile.path) : setPreviewFile(null)
          }
          className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors"
          title={showTabs ? '关闭当前标签页' : '关闭预览'}
          aria-label={showTabs ? '关闭当前标签页' : '关闭预览'}
        >
          <XMarkIcon className="w-4 h-4" />
        </button>
      </div>

      {/* U8: Provenance metadata bar */}
      {artifactEntry && (
        <div className="flex items-center gap-3 px-3 py-1.5 text-xs text-claude-textSecondary border-b border-claude-border bg-claude-surfaceInset/30 shrink-0">
          {artifactEntry.agentName && (
            <span>
              🤖 <span className="text-claude-accent">{artifactEntry.agentName}</span>
            </span>
          )}
          {artifactEntry.sessionId && (
            <button
              onClick={() => dispatch(switchActiveSession(artifactEntry.sessionId!))}
              className="hover:text-claude-accent transition-colors"
            >
              💬 {artifactEntry.sessionTitle || artifactEntry.sessionId.slice(0, 8)}
            </button>
          )}
          {artifactEntry.detectedAt && (
            <span>🕐 {formatProvenanceTime(artifactEntry.detectedAt)}</span>
          )}
          <span className="ml-auto text-[10px] opacity-60">
            {artifactEntry.source === 'bus-event' ? 'Bus' : artifactEntry.source === 'watcher' ? 'Watcher' : 'Manual'}
          </span>
        </div>
      )}

      {/* ⭐⭐ v1.0.37 / plan 148 —— 「只看开头」横幅（内容是截断的 ⇒ 只读）。 */}
      {previewHeadOnly && (
        <TruncatedHeadBanner
          sizeBytes={previewFile.size}
          onExit={exitPreviewHead}
        />
      )}

      {/* Content */}
      {/* ⭐ v1.0.34 / plan 121 —— 内容区同时是**缩放宿主**：
          · `overflow-auto`：图片放大后要能滚（原来 `overflow-hidden` 会直接裁掉）；
          · `zoomContainerRef`：ctrl/⌘ + 滚轮的**原生非 passive**监听挂这里；
          · `relative`：缩放浮层（pill）定位在它里面。 */}
      <div
        ref={zoomContainerRef}
        className="flex-1 overflow-auto relative"
        onMouseEnter={() => setZoomHovered(true)}
        onMouseLeave={() => setZoomHovered(false)}
      >
        {isHtmlFile && !editingHtml ? (
          // v1.0.x: HTML 默认 iframe 浏览,跟原 HtmlPreview 行为一致
          // ⭐ v1.0.33 / fix-47 —— 右侧可以挂「可视化编辑」面板（改完自动刷新预览）。
          // ⭐ v1.0.33 / fix-48 —— deck 走「画布编辑」（占满整块，画布要空间）。
          <div className="h-full flex flex-col">
            {htmlCanvasOpen ? (
              <HtmlCanvasEditor
                rootPath={rootPath}
                filePath={previewFile.path}
                fileName={previewFile.name}
                onContentChanged={() => setPreviewRefreshToken((t) => t + 1)}
                onClose={() => setHtmlCanvasOpen(false)}
              />
            ) : (
              <div className="h-full flex">
                <div className="flex-1 min-w-0 overflow-hidden">
                  <HtmlBrowseView
                    rootPath={rootPath}
                    filePath={previewFile.path}
                    fileName={previewFile.name}
                    onEdit={() => setEditingHtml(true)}
                    onVisualEdit={handleOpenVisual}
                    refreshToken={previewRefreshToken}
                    zoom={zoom}
                  />
                </div>
                {htmlVisualOpen && (
                  <HtmlVisualEditor
                    rootPath={rootPath}
                    filePath={previewFile.path}
                    onContentChanged={() => setPreviewRefreshToken((t) => t + 1)}
                    onClose={() => setHtmlVisualOpen(false)}
                  />
                )}
              </div>
            )}
          </div>
        ) : isRichEditorFile ? (
          previewOversized ? (
            // ⭐⭐ plan 148 —— 文件超预算 ⇒ **没有读、也没有渲染**（不会卡）。
            <TooLargePreview
              sizeBytes={previewFile.size}
              onShowHead={showPreviewHead}
              onOpenExternal={handleMenuOpenExternal}
              onShowInFinder={handleMenuShowInFinder}
            />
          ) : editorLoading ? (
            <div className="h-full flex items-center justify-center">
              <div className="text-sm text-claude-textSecondary">加载中...</div>
            </div>
          ) : (
            <RichEditor
              ref={richEditorRef}
              value={editorContent}
              onChange={handleRichEditorChange}
              onModeChange={setEditorMode}
              mode={editorMode}
              splitDirection={splitDirection}
              language={editorLanguage}
              // ⭐ plan 148 —— 「只看开头」模式下内容是截断的 ⇒ 编辑器只读。
              readOnly={previewHeadOnly}
              // v1.0.33 / fix-35 —— 不再传死的高度。
              // 老代码在全屏时塞 `window.innerHeight - 120`（父容器当时没有
              // 确定高度，只能猜），还会在窗口 resize 后失准。现在全屏容器
              // 是 `flex-1` 的确定高度 ⇒ 交给 `height: 100%` 自适应。
              filePath={previewFile?.path}
              rootPath={rootPath}
              zoom={zoom}
            />
          )
        ) : (
          <>
            {previewType === 'image' && (
              <ImagePreview
                rootPath={rootPath}
                filePath={previewFile.path}
                fileName={previewFile.name}
                zoom={zoom}
              />
            )}
            {previewType === 'audio' && (
              <AudioPreview rootPath={rootPath} filePath={previewFile.path} fileName={previewFile.name} />
            )}
            {previewType === 'video' && (
              <VideoPreview rootPath={rootPath} filePath={previewFile.path} fileName={previewFile.name} />
            )}
            {previewType === 'fallback' && (
              <FallbackPreview rootPath={rootPath} filePath={previewFile.path} fileName={previewFile.name} />
            )}
          </>
        )}

        {/* ⭐ v1.0.34 / plan 121 —— 缩放浮层（用户 2026-11-14 图1 同款）：
            悬停预览区时浮现；倍率 ≠ 100% 时**常驻**（否则没法「重置」）。 */}
        <PreviewZoomToolbar
          percent={percent}
          visible={zoomHovered || zoom !== PREVIEW_ZOOM_DEFAULT}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onReset={resetZoom}
        />
      </div>

      {showRename && (
        <RenameDialog
          currentName={previewFile.name}
          onConfirm={handleRenameConfirm}
          onCancel={() => setShowRename(false)}
        />
      )}

      {showDelete && (
        <DeleteConfirm
          count={1}
          deleting={deleting}
          onConfirm={handleDeleteConfirm}
          onCancel={() => setShowDelete(false)}
        />
      )}
    </div>
  );
};

export { PreviewPanel };
