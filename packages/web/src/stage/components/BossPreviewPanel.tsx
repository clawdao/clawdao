/**
 * BossPreviewPanel — 老板页右上角「浏览器 / 文件夹」面板（2026-09-10）
 *
 * 用户 2026-09-10 反馈（图 2/3 批注）：CEO 会话绑定了文件夹时，在老板页
 * 右上角（OrgSwitcher 右侧）给两个入口，右栏按模式切换内容，实现
 * 「左侧下达指令、右侧预览结果」：
 *
 *   - mode='browser'：浏览/操作运行中的应用（多 tab + URL bar + refresh
 *     + iframe，从 AppBrowserTabs 复用核心交互）。若当前会话绑定了 project
 *     且它的应用还没打开，顶部给一条「运行状态条」：▶ 启动 / ■ 停止 /
 *     打开主页 —— 复用 Rust project_runtime（ProjectCard 同一套），全程
 *     不离开老板对话。
 *   - mode='folder'：浏览/编辑当前应用文件夹里的文件 —— 直接内嵌 空间
 *     的 <FileManager embedded>（同一份 file.slice 状态，两边实时同步）。
 *     进入 folder 模式自动把面板加宽到 ≥640（双栏文件树 + 编辑器才排得下）。
 *
 * appTabs 状态仍在 App.tsx 顶层（全页 AppBrowserTabs 与这里共用一份）；
 * previewMode 只是右栏显示什么内容的开关，关掉 panel 不丢 tab。
 */

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  XMarkIcon,
  ArrowPathIcon,
  GlobeAltIcon,
  PuzzlePieceIcon,
  FolderIcon,
  PlayIcon,
  StopIcon,
} from '@heroicons/react/24/solid';
import { useProjectRuntime } from '../../services/project/useProjectRuntime';

export interface AppTab {
  id: string;
  url: string;
  name: string;
}

/** 右栏当前显示的模式；null 表示整个 panel 折叠 */
export type PreviewMode = 'browser' | 'folder';

export interface BoundProject {
  name: string;
  path: string;
}

interface BossPreviewPanelProps {
  mode: PreviewMode;
  /** 当前 CEO 会话绑定的项目（没绑 = null：文件夹入口不显示、无启动条） */
  project: BoundProject | null;
  tabs: AppTab[];
  activeTabId: string | null;
  onSwitchTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  /** 面板内新开 app tab（不切走当前老板页视图） */
  onOpenAppTab: (url: string, name: string) => void;
  /** 空态（没绑项目也没 tab）跳到「应用」视图 */
  onOpenAppsView: () => void;
  /** 关闭整个 panel */
  onClose: () => void;
}

// ponytail: 2026-09-09 — 加可拖动宽度（参考 RightPanel 的 280~520px 模式）。
const PANEL_DEFAULT_WIDTH = 460;
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 720;
/** folder 模式排下「文件树 + 编辑器」双栏的最低宽度 */
const FOLDER_MIN_WIDTH = 640;

export const BossPreviewPanel: React.FC<BossPreviewPanelProps> = ({
  mode,
  project,
  tabs,
  activeTabId,
  onSwitchTab,
  onCloseTab,
  onOpenAppTab,
  onOpenAppsView,
  onClose,
}) => {
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // ponytail: 切到 folder 模式时若面板太窄（460 默认宽只够 iframe），
  // 自动加宽到至少 640 —— FileManager 双栏（树 + RichEditor）排不下更窄。
  // 切回 browser 不缩回：用户自己拖过就记住自己舒服的宽度。
  useEffect(() => {
    if (mode === 'folder' && width < FOLDER_MIN_WIDTH) {
      setWidth(FOLDER_MIN_WIDTH);
    }
  }, [mode, width]);

  // 拖手柄在 panel 左侧：向左拖 = 加宽（panel 向左扩展），
  // 向右拖 = 收窄。模式与 RightPanel 一致。
  const onHandleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startWidth: width };
      const onMove = (ev: MouseEvent) => {
        if (!dragRef.current) return;
        // ponytail: 与 RightPanel 相反方向 — 因为这是「左侧」手柄，鼠标
        // 向左移 = panel 加宽。
        const delta = dragRef.current.startX - ev.clientX;
        const raw = dragRef.current.startWidth + delta;
        setWidth(Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, raw)));
      };
      const onUp = () => {
        dragRef.current = null;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      document.body.style.cursor = 'ew-resize';
      document.body.style.userSelect = 'none';
    },
    [width]
  );

  const isFolder = mode === 'folder';
  const headerLabel = isFolder ? '文件夹' : '浏览器';

  return (
    <div
      className="relative flex flex-col border-l border-claude-border bg-white dark:bg-claude-surface h-full shrink-0"
      style={{ width: `${width}px` }}
      data-testid="boss-preview-panel"
    >
      {/* 拖手柄 — 左侧 4px hover 区，点击拖动改宽度 */}
      <div
        onMouseDown={onHandleMouseDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整预览面板宽度（280~720px）"
        title="拖动调整宽度（280~720px）"
        data-testid="boss-preview-resizer"
        className="absolute top-0 left-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-claude-accent/30 active:bg-claude-accent/50 transition-colors z-10"
      />
      {/* 标题栏 — 紧贴顶部，含关闭按钮 */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-border bg-claude-bg/90 dark:bg-claude-surfaceInset/90 shrink-0">
        {isFolder ? (
          <FolderIcon className="w-3.5 h-3.5 text-claude-accent" />
        ) : (
          <GlobeAltIcon className="w-3.5 h-3.5 text-claude-accent" />
        )}
        <span className="text-xs font-semibold text-claude-text">{headerLabel}</span>
        {!isFolder && tabs.length > 0 && (
          <span className="text-[10px] text-claude-textTertiary">
            · {tabs.length} 个标签
          </span>
        )}
        {isFolder && project && (
          <span className="text-[10px] text-claude-textTertiary truncate max-w-[160px]" title={project.path}>
            · {project.name}
          </span>
        )}
        <button
          onClick={onClose}
          className="ml-auto p-1 rounded text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
          title="关闭"
          data-testid="boss-preview-close"
        >
          <XMarkIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      {isFolder ? (
        <FolderBody />
      ) : (
        <BrowserBody
          project={project}
          tabs={tabs}
          activeTabId={activeTabId}
          onSwitchTab={onSwitchTab}
          onCloseTab={onCloseTab}
          onOpenAppTab={onOpenAppTab}
          onOpenAppsView={onOpenAppsView}
        />
      )}
    </div>
  );
};

/* ============================== 浏览器模式 ============================== */

/** 会话绑定了项目时的运行状态条（启动/停止/打开主页），runtime 状态唯一持有者 */
const BoundAppLauncher: React.FC<{
  project: BoundProject;
  tabs: AppTab[];
  onOpenAppTab: (url: string, name: string) => void;
}> = ({ project, tabs, onOpenAppTab }) => {
  const runtime = useProjectRuntime(project.path);
  const { runState, entryUrl, error } = runtime;
  // ponytail: 「启动」成功后等探测出 entryUrl（running 状态异步到达），
  // 探测到就自动把应用主页打开成 tab —— 「启动 + 浏览」一气呵成。
  const [launching, setLaunching] = useState(false);
  const boundTabOpen = !!entryUrl && tabs.some((t) => t.url === entryUrl);

  useEffect(() => {
    if (!launching) return;
    if (runState === 'running' && entryUrl && !boundTabOpen) {
      setLaunching(false);
      onOpenAppTab(entryUrl, project.name);
    } else if (runState === 'error' || runState === 'stopped') {
      setLaunching(false);
    }
  }, [launching, runState, entryUrl, boundTabOpen, onOpenAppTab, project.name]);

  const handleStart = useCallback(async () => {
    setLaunching(true);
    // ⭐ 失败原因统一由 `useProjectRuntime` 写进 `error`（下面直接展示）；
    //   它不再 reject，所以这里不会漏成 unhandledrejection。
    const ok = await runtime.start();
    if (!ok) setLaunching(false);
  }, [runtime]);

  const handleStop = useCallback(async () => {
    await runtime.stop();
  }, [runtime]);

  const running = runState === 'running';

  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-borderLight bg-claude-bg/50 dark:bg-claude-surfaceInset/30 shrink-0"
      data-testid="boss-launch-strip"
    >
      {runState === 'stopped' || runState === 'error' ? (
        <>
          <button
            onClick={handleStart}
            disabled={launching}
            data-testid="boss-launch-start"
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-claude-accent text-white text-[11px] font-medium hover:bg-claude-accent/90 transition-colors disabled:opacity-50"
            title={`启动项目 ${project.path}`}
          >
            {launching ? (
              <>
                <ArrowPathIcon className="w-3 h-3 animate-spin" /> 启动中…
              </>
            ) : (
              <>
                <PlayIcon className="w-3 h-3" /> 启动 {project.name}
              </>
            )}
          </button>
          {error && (
            <span className="text-[10px] text-red-500 truncate" title={error}>
              {error}
            </span>
          )}
          <span className="text-[10px] text-claude-textTertiary ml-auto shrink-0">
            未运行 · 启动后自动打开浏览
          </span>
        </>
      ) : runState === 'starting' || launching ? (
        <>
          <ArrowPathIcon className="w-3 h-3 animate-spin text-claude-accent" />
          <span className="text-[11px] text-claude-textSecondary">启动中…</span>
        </>
      ) : running ? (
        <>
          {boundTabOpen ? (
            <>
              <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
              <span className="text-[11px] text-claude-text truncate max-w-[220px]" title={entryUrl ?? ''}>
                运行中 · {entryUrl}
              </span>
            </>
          ) : entryUrl ? (
            <button
              onClick={() => onOpenAppTab(entryUrl, project.name)}
              data-testid="boss-launch-open"
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-claude-accent text-white text-[11px] font-medium hover:bg-claude-accent/90 transition-colors"
              title={entryUrl}
            >
              <GlobeAltIcon className="w-3 h-3" /> 打开 {project.name}
            </button>
          ) : (
            <>
              <ArrowPathIcon className="w-3 h-3 animate-spin text-claude-accent" />
              <span className="text-[11px] text-claude-textSecondary">
                运行中…正在探测入口地址
              </span>
            </>
          )}
          <button
            onClick={handleStop}
            data-testid="boss-launch-stop"
            className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-red-500 hover:bg-red-500/10 transition-colors shrink-0"
            title={`停止项目 ${project.path}（不关页面）`}
          >
            <StopIcon className="w-3 h-3" /> 停止
          </button>
        </>
      ) : (
        // 空态兜底（无 tabs 时下面也渲染了启动卡，这里只占位）
        null
      )}
    </div>
  );
};

const BrowserBody: React.FC<{
  project: BoundProject | null;
  tabs: AppTab[];
  activeTabId: string | null;
  onSwitchTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onOpenAppTab: (url: string, name: string) => void;
  onOpenAppsView: () => void;
}> = ({ project, tabs, activeTabId, onSwitchTab, onCloseTab, onOpenAppTab, onOpenAppsView }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({});
  const activeTab = tabs.find((t) => t.id === activeTabId);

  const handleRefresh = useCallback(() => {
    const tab = tabs.find((t) => t.id === activeTabId);
    if (tab && iframeRefs.current[tab.id]) {
      setLoading(true);
      setError(null);
      iframeRefs.current[tab.id]!.src = tab.url;
    }
  }, [tabs, activeTabId]);

  const handleIframeLoad = useCallback(() => {
    setLoading(false);
  }, []);

  const handleIframeError = useCallback(() => {
    setLoading(false);
    setError('页面加载失败，请确认应用是否正在运行');
  }, []);

  // ponytail: tab 切换时清掉旧 error/loading 状态，否则切到还没加载完的
  // tab 会显示上一次的红色错误文案。
  useEffect(() => {
    setError(null);
    setLoading(true);
  }, [activeTabId]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* 绑定了项目 → 顶部运行状态条（启动/停止/打开主页） */}
      {project && (
        <BoundAppLauncher project={project} tabs={tabs} onOpenAppTab={onOpenAppTab} />
      )}

      {/* Tab 栏（精简版：仅 tab + 关闭，没有拖拽） */}
      {tabs.length > 0 && (
        <div className="flex items-stretch gap-0 border-b border-claude-border bg-claude-bg/50 dark:bg-claude-surfaceInset/30 shrink-0 overflow-x-auto">
          {tabs.map((tab) => (
            <div
              key={tab.id}
              className={`flex items-center gap-1 px-2.5 py-1.5 text-[11px] cursor-pointer border-r border-claude-borderLight shrink-0 max-w-[140px] transition-colors ${
                tab.id === activeTabId
                  ? 'bg-white dark:bg-claude-surface text-claude-text'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset/50'
              }`}
              onClick={() => onSwitchTab(tab.id)}
              title={tab.url}
            >
              <GlobeAltIcon className="w-3 h-3 shrink-0" />
              <span className="truncate">{tab.name}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                className="p-0.5 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text ml-auto shrink-0"
                title="关闭标签"
              >
                <XMarkIcon className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* URL 栏 + refresh */}
      {activeTab && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-claude-borderLight shrink-0">
          <div className="w-5 h-5 rounded bg-claude-accent/10 flex items-center justify-center text-claude-accent shrink-0">
            <GlobeAltIcon className="w-3 h-3" />
          </div>
          <span className="text-[11px] font-semibold text-claude-text truncate max-w-[100px]">
            {activeTab.name}
          </span>
          <div className="flex-1 px-2 py-0.5 rounded bg-claude-surfaceInset border border-claude-borderLight text-[10px] font-mono text-claude-textSecondary truncate">
            {error ? <span className="text-red-500">{error}</span> : activeTab.url}
          </div>
          <button
            onClick={handleRefresh}
            disabled={loading}
            className="p-1 rounded text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors disabled:opacity-40"
            title="刷新"
          >
            <ArrowPathIcon className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      )}

      {/* iframe 区 / 空态 */}
      <div className="flex-1 relative overflow-hidden bg-white dark:bg-claude-bg">
        {tabs.length === 0 ? (
          <div className="h-full flex items-center justify-center text-claude-textSecondary p-6">
            {project ? (
              <div className="text-center">
                <GlobeAltIcon className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm">还没有打开应用页面</p>
                <p className="text-[11px] mt-1.5 leading-relaxed">
                  当前会话关联「{project.name}」
                  <br />
                  点上方「▶ 启动」运行后会自动打开浏览；
                  <br />
                  已运行的其他应用也可点「去应用页」打开
                </p>
                <button
                  onClick={onOpenAppsView}
                  className="mt-3 px-3 py-1.5 text-xs font-medium text-claude-textSecondary border border-claude-borderLight rounded-lg hover:bg-claude-surfaceInset transition-colors"
                >
                  去「应用」页
                </button>
              </div>
            ) : (
              <div className="text-center">
                <PuzzlePieceIcon className="w-10 h-10 mx-auto mb-3 opacity-30" />
                <p className="text-sm">暂无打开的应用</p>
                <p className="text-[11px] mt-1.5 leading-relaxed">
                  在「应用」里点「主页」打开一个应用，
                  <br />
                  这里的预览就会立刻可用。
                </p>
                <button
                  onClick={onOpenAppsView}
                  className="mt-3 px-3 py-1.5 text-xs font-medium text-white bg-claude-accent rounded-lg hover:bg-claude-accent/90 transition-colors"
                >
                  前往「应用」
                </button>
              </div>
            )}
          </div>
        ) : (
          tabs.map((tab) => (
            <iframe
              key={tab.id}
              ref={(el) => {
                iframeRefs.current[tab.id] = el;
              }}
              // 仅活跃标签加载 src，其他保持不加载以节省资源
              src={tab.id === activeTabId ? tab.url : undefined}
              className={`absolute inset-0 w-full h-full border-0 transition-opacity ${
                tab.id === activeTabId ? 'z-10 opacity-100' : 'z-0 opacity-0 pointer-events-none'
              }`}
              onLoad={handleIframeLoad}
              onError={handleIframeError}
              title={tab.name}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
            />
          ))
        )}
      </div>
    </div>
  );
};

/* ============================== 文件夹模式 ============================== */

// 空间 的 FileManager 按需加载（与 App.tsx 的懒加载同一 chunk）；
// embedded 模式由 FileManager 内部根据 prop 收起工具栏/侧栏。
const FileManagerLazy = React.lazy(() => import('../../components/FileManager'));

const FolderBody: React.FC = () => {
  return (
    <div className="flex-1 overflow-hidden bg-claude-bg">
      <Suspense
        fallback={
          <div className="h-full flex items-center justify-center text-[11px] text-claude-textSecondary">
            加载文件管理器…
          </div>
        }
      >
        <FileManagerLazy embedded />
      </Suspense>
    </div>
  );
};

export default BossPreviewPanel;
