/**
 * ProjectCard — 项目卡片组件
 *
 * 展示项目的基本信息，包括名称、描述、标签、统计等。
 * 支持打开、设置、归档、置顶等操作。
 *
 * Plan 24 — 视觉对齐 DiscoverTab 的卡片布局：
 *   - description / tags / author / version / minClawdaoVersion 行
 *   - kind 单字母 chip
 *   - 元数据不可用时右下角 ⚠ 占位
 */

import React from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@/services/tauri';
import {
  FolderOpenIcon,
  EllipsisVerticalIcon,
  ArchiveBoxIcon,
  ArrowUturnLeftIcon,
  TrashIcon,
  GlobeAltIcon,
  CodeBracketIcon,
  PlayIcon,
  StopIcon,
  HeartIcon,
  ArrowDownTrayIcon,
  ShareIcon,
} from '@heroicons/react/24/solid';
import type { Project, ProjectSummary } from '../types';
import { KIND_CHIP } from '../types';
import { useProjectMeta } from '../hooks/useProjectMeta';
import { useProjectRuntime } from '../../../services/project/useProjectRuntime';
import { canOpenHomepage, canStartApp } from '../../../services/project/projectInspector';
import { useProjectCapabilities } from '../../../services/project/useProjectCapabilities';
import { getAppVersionOnce } from '../../../services/appVersion';
import { revealProjectInFinder } from '../../../services/project/revealProjectInFinder';
import { openPath } from '@tauri-apps/plugin-opener';
// v1.0.29 (fix-01 / ADR-039 / W4) — ProjectCard's homepage
// button now routes through the same pipeline as the R15
// ProductLink (plan §13.6): both flow through
// `openProductTarget`, both dedupe by URL, and the
// result lands in the right dock "浏览器" tab instead of
// switching the active view.
import { openProductTarget } from '../../../services/appDock/dockOpener';
import { useAppDispatch } from '../../../store/hooks';
import type { ProjectOnlineInfo } from '../services/projectWorkspaceApi';

export interface ProjectCardProps {
  project: Project;
  summary?: ProjectSummary;
  onOpen: (project: Project) => void;

  onSettings?: (project: Project) => void;
  onArchive?: (project: Project) => void;
  onUnarchive?: (project: Project) => void;
  onDelete?: (project: Project) => void;
  onTogglePin?: (project: Project) => void;
  /** plan 200 W1：从卡片「详情」进入完整的项目工作区页；未提供时回退 `onOpen`。 */
  onOpenWorkspace?: (project: Project) => void;
  /** plan 200 W5：远端项目的在线状态（未绑定平台的项目不传 ⇒ 不显示在线徽章）。 */
  onlineInfo?: ProjectOnlineInfo;
  /** plan 200 W5：卡片「同步状态」按钮。 */
  onSyncStatus?: (project: Project) => void;
}

/**
 * 「需 ClawDao ≥ x」那一行。
 *
 * ⭐ `currentVer` 必须是**当前应用真实版本**（`getAppVersionOnce()`），
 *   不许写死 —— 写死过 `'1.0.30'` ⇒ 应用版本早过 1.0.30 之后，
 *   要求 ≥1.0.31 的应用仍然显示成「不满足」（黄字），是**假警报**。
 *
 * @param currentVer 当前应用版本；`null` = 读不到 ⇒ 保守（不宣称已满足）。
 */
export function formatMinVersionLine(
  minVer: string,
  currentVer: string | null,
): {
  text: string;
  ok: boolean;
} {
  const text = `需 ClawDao ≥ ${minVer}`;
  // string-wise comparison is intentional (matches DiscoverTab); semver
  // not used per plan 23 decision.
  // ⭐ 读不到当前版本 ⇒ 一律判「未满足」（黄字提示），**不**假装已满足。
  const ok = currentVer
    ? currentVer.localeCompare(minVer, undefined, { numeric: true }) >= 0
    : false;
  return { text, ok };
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  summary,
  onOpen,
  onSettings,
  onArchive,
  onUnarchive,
  onDelete,
  onTogglePin,
  onOpenWorkspace,
  onlineInfo,
  onSyncStatus,

}) => {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const { state, refresh } = useProjectMeta(project.path);
  const { t } = useTranslation();
  const [actionErr, setActionErr] = React.useState<string | null>(null);
  const storeDispatch = useAppDispatch();
  const meta = state.status === 'ok' ? state.meta : null;

  // ⭐ 当前应用版本 —— 「需 ClawDao ≥ x」要和**真实版本**比，不许写死
  //   （写死过 '1.0.30' ⇒ 应用版本早过 1.0.30 之后仍然是假警报）。
  //   走 services/appVersion 的唯一读法（原生 IPC 优先，失败退 gateway）。
  const [currentAppVersion, setCurrentAppVersion] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    void getAppVersionOnce().then((v) => {
      if (!cancelled) setCurrentAppVersion(v);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 运行状态：Rust project_runtime 为唯一真值源（真实 pid / 端口探测 /
  // 重挂载状态恢复），卡片不再持有本地假状态
  const runtime = useProjectRuntime(project.path);
  const { runState, pid: runPid, entryUrl } = runtime;

  // 运行能力画像：projectInspector 是全代码库唯一探测实现（§10）。
  // `meta` 传进去当刷新键 —— 用户改过端口 / 运行模式后画像要跟着变。
  const caps = useProjectCapabilities(project.path, meta);

  const canStart = canStartApp(caps);
  const canHomepage = canOpenHomepage(caps, entryUrl);
  // 主页 URL：运行中以 Rust 探测的 entryUrl 为准；未运行时用 manifest 声明端口预览
  const declaredUrl = caps?.http ? `http://localhost:${caps.http.port}/` : null;
  const homepageUrl = entryUrl ?? declaredUrl;

  const sourceIcon = {
    local: <FolderOpenIcon className="w-3.5 h-3.5" />,
    git: <CodeBracketIcon className="w-3.5 h-3.5" />,
    downloaded: <GlobeAltIcon className="w-3.5 h-3.5" />,
    template: <FolderOpenIcon className="w-3.5 h-3.5" />,
  };

  const sourceLabel = {
    local: '本地',
    git: 'Git',
    downloaded: '已下载',
    template: '模板',
  };

  const displayDescription = meta?.description ?? project.description;
  const displayTags = meta?.tags?.length ? meta.tags : project.tags;
  const displayAuthor = meta?.author ?? project.author;
  const displayVersion = meta?.version ?? project.version;
  const kindChip = meta?.kind ? KIND_CHIP[meta.kind] : null;
  const minVerLine = meta?.minClawdaoVersion
    ? formatMinVersionLine(meta.minClawdaoVersion, currentAppVersion)
    : null;

  const handleRun = React.useCallback(async () => {
    if (runState !== 'stopped' && runState !== 'error') return;
    setActionErr(null);
    // ⭐ 失败原因由 `useProjectRuntime` 统一写进 `runtime.error`
    //   （runState==='error' 时本卡片已经展示），这里不再自带一份文案 / catch。
    await runtime.start();
  }, [runState, runtime]);

  const handleStop = React.useCallback(async () => {
    await runtime.stop();
  }, [runtime]);

  const handleOpenHomepage = React.useCallback(() => {
    if (runState !== 'running') {
      setActionErr('应用尚未运行，请先点击「运行」');
      return;
    }
    if (homepageUrl) {
      // v1.0.29 (fix-01 / ADR-039 / W4) — ProjectCard 主页
      // 按钮改走 dockOpener，复用消息里 R15 链接的同一条
      // 管道（plan §13.6）。结果：浏览器 tab 出现在右侧
      // Dock 而不是切到 appBrowser 视图；同样的 URL 复用
      // 已有 tab。
      void openProductTarget(homepageUrl, {
        currentAppPath: project.path,
        spaceRootPath: null,
        dispatch: (a) => storeDispatch(a as never),
      });
      // 2026-09-10 (hotfix) — 用户从「应用」卡片点 主页 时，
      // dockOpener 已经把浏览器 tab + URL 写进 dock 状态，
      // 但 dock 只在 stage / sessions 视图挂载，「应用」视图
      // 是看不到的。这里派 clawdao-open-browser 事件让
      // App.tsx 切到 stage 视图，用户立刻能看见右侧 Dock
      // 里的浏览器标签页已加载该 URL。
      //
      // 用 window 事件而不是把 setActiveView 当 callback
      // 传下来：跟项目里 clawdao-navigate-apps / clawdao-open-app
      // 保持同一种「跨组件触发视图切换」的模式，ProjectCard
      // 不用知道 activeView 的 setter 在哪、也不破坏
      // ProjectsPage 的 props 形状。
      window.dispatchEvent(new CustomEvent('clawdao-open-browser'));
    }
  }, [homepageUrl, project.path, runState, storeDispatch]);

  const handleOpenTerminal = React.useCallback(async () => {
    try {
      await invoke('project_open_terminal', { projectPath: project.path });
    } catch (err) {
      console.warn('[ProjectCard] open terminal failed:', err);
      await openPath(project.path).catch(() => {});
      setActionErr('打开终端失败，已打开项目目录');
    }
  }, [project]);

  const handleOpenDir = React.useCallback(async () => {
    try {
      // v1.0.27-pi bug fix（打开目录无响应）— 主路径改用
      // `revealProjectInFinder`（revealItemInDir，在 Finder/Explorer 中
      // 定位并高亮目录）。这是 ProjectActionsMenu「在 Finder 中显示」
      // 同款已验证实现，权限已含在 `opener:default` 里；直接 `openPath`
      // 打开目录在部分 macOS 环境下会静默失败（错误被旧代码 catch 吞掉）。
      // 失败时 fallback 到 `openPath`，并把错误显示到卡片上，不再静默。
      await revealProjectInFinder(project.path);
    } catch (err) {
      console.warn('openDir error:', err);
      try {
        await openPath(project.path);
      } catch (err2: any) {
        setActionErr('打开目录失败: ' + (err2?.message ?? String(err2)));
      }
    }
  }, [project]);

  return (
    <div className="bg-white dark:bg-claude-surface rounded-xl border border-claude-border overflow-hidden hover:shadow-lg hover:border-claude-accent/30 transition-all duration-200 relative group flex flex-col">
      {/* Pin 标识 */}
      {project.pinned && (
        <div className="absolute top-2 right-2 text-amber-500">
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
        </div>
      )}

      {/* 菜单按钮 */}
      <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <div className="relative">
          <button
            onClick={() => setMenuOpen(!menuOpen)}
            className="w-7 h-7 rounded-lg hover:bg-claude-bg flex items-center justify-center text-claude-textSecondary"
          >
            <EllipsisVerticalIcon className="w-4 h-4" />
          </button>
          {menuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setMenuOpen(false)}
              />
              <div className="absolute right-0 top-8 z-20 bg-white dark:bg-claude-surface border border-claude-border rounded-xl shadow-lg py-1 w-36">
                {onTogglePin && (
                  <button
                    onClick={() => {
                      onTogglePin(project);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-sm text-claude-text hover:bg-claude-bg flex items-center gap-2"
                  >
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>
                    {project.pinned ? '取消置顶' : '置顶'}
                  </button>
                )}
                {onSettings && (
                  <button
                    onClick={() => {
                      onSettings(project);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-sm text-claude-text hover:bg-claude-bg flex items-center gap-2"
                  >
                    <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                      <path d="M10 13a3 3 0 100-6 3 3 0 000 6z" />
                      <path fillRule="evenodd" d="M9.99 0C10.55 0 11.05.22 11.41.59L12.83 2h3.34c.83 0 1.5.67 1.5 1.5v3.34l1.41 1.41c.37.36.59.86.59 1.41s-.22 1.05-.59 1.41L17.67 12.5v3.34c0 .83-.67 1.5-1.5 1.5h-3.34l-1.41 1.41c-.36.37-.86.59-1.41.59s-1.05-.22-1.41-.59L7.17 17.34H3.83c-.83 0-1.5-.67-1.5-1.5v-3.34L.92 10.91C.55 10.55.33 10.05.33 9.5s.22-1.05.59-1.41L2.33 6.68V3.34c0-.83.67-1.5 1.5-1.5h3.34L8.58.59C8.94.22 9.44 0 9.99 0z" />
                    </svg>
                    设置
                  </button>
                )}
                <button
                  onClick={() => {
                    handleOpenDir();
                    setMenuOpen(false);
                  }}
                  className="w-full px-3 py-2 text-sm text-claude-text hover:bg-claude-bg flex items-center gap-2"
                >
                  <FolderOpenIcon className="w-4 h-4" />
                  打开目录
                </button>
                {onArchive && project.status === 'active' && (
                  <button
                    onClick={() => {
                      onArchive(project);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-sm text-claude-text hover:bg-claude-bg flex items-center gap-2"
                  >
                    <ArchiveBoxIcon className="w-4 h-4" />
                    归档
                  </button>
                )}
                {onUnarchive && project.status === 'archived' && (
                  <button
                    onClick={() => {
                      onUnarchive(project);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-sm text-claude-text hover:bg-claude-bg flex items-center gap-2"
                  >
                    <ArrowUturnLeftIcon className="w-4 h-4" />
                    恢复
                  </button>
                )}
                {onDelete && (
                  <button
                    onClick={() => {
                      onDelete(project);
                      setMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-sm text-red-500 hover:bg-red-50 flex items-center gap-2"
                  >
                    <TrashIcon className="w-4 h-4" />
                    删除
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 卡片主体（对齐 DiscoverTab 的 header 区域） */}
      <div className="p-4 pb-3 flex-1">
        {/* 名称 + kind chip（小图标 + 名称 + 彩色 pill，对齐 DiscoverTab） */}
        <div className="flex items-center gap-2.5 mb-2 pr-6">
          <div className="w-9 h-9 rounded-lg bg-claude-accent/10 flex items-center justify-center shrink-0 text-lg">
            {'📦'}
          </div>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <h3
              className="text-sm font-semibold text-claude-text truncate cursor-pointer hover:text-claude-accent"
              onClick={() => onOpen(project)}
            >
              {project.name}
            </h3>
            {kindChip && (
              <span
                title={t('project.card.typeTooltip')}
                className="text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0 bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400"
              >
                {kindChip}
              </span>
            )}
          </div>
        </div>

        {/* 描述 */}
        <p className="text-xs text-claude-textSecondary mb-3 line-clamp-2 leading-relaxed min-h-[2rem]">
          {displayDescription || <span className="text-claude-textTertiary">暂无描述</span>}
        </p>

        {/* 路径 — 显示真实注册路径（不再写死 ~/ClawDao/projects/ 前缀） */}
        <div className="text-[11px] font-mono text-claude-textSecondary mb-3 truncate flex items-center gap-1" title={project.path}>
          <FolderOpenIcon className="w-3 h-3 shrink-0" />
          {project.path}
        </div>

        {/* 标签 */}
        {displayTags.length > 0 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {displayTags.map((tag) => (
              <span
                key={tag}
                className="text-xs px-2 py-0.5 bg-claude-bg dark:bg-claude-surfaceInset rounded-md text-claude-textSecondary border border-claude-borderLight"
              >
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* 协议能力标签 */}
        {meta?.protocol?.actions && Object.keys(meta.protocol.actions).length > 0 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {Object.entries(meta.protocol.actions).sort().map(([id, action]) => (
              <span
                key={id}
                className="text-xs px-2 py-0.5 bg-blue-50 dark:bg-blue-900/20 rounded-md text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800"
                title={action.description || action.name}
              >
                {action.name || id}
              </span>
            ))}
          </div>
        )}

        {/* meta 行（两端对齐的紧凑行，对齐 DiscoverTab）：
            row1 来源 / 版本；row2 点赞·下载·转发 / 作者；row3 需 ClawDao ≥ */}
        <div className="space-y-1.5 text-xs text-claude-textSecondary">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1">
              {sourceIcon[project.sourceType]}
              {sourceLabel[project.sourceType]}
            </span>
            {displayVersion && <span className="font-mono">v{displayVersion}</span>}
          </div>
          {onlineInfo && (
            <div className="flex items-center justify-between gap-2" data-testid="project-online-row">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  data-testid="project-online-badge"
                  data-online={onlineInfo.online ? 'true' : 'false'}
                  className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${
                    onlineInfo.online
                      ? 'bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-400'
                      : 'bg-claude-surfaceInset text-claude-textSecondary'
                  }`}
                >
                  {onlineInfo.online ? '已上线' : '未上线'}
                </span>
                {onlineInfo.url && (
                  <span data-testid="project-online-url" className="truncate font-mono text-[10px]">
                    {onlineInfo.url}
                  </span>
                )}
              </div>
              {onSyncStatus && (
                <button
                  type="button"
                  data-testid="project-sync-status"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSyncStatus(project);
                  }}
                  className="text-[10px] text-claude-accent hover:underline shrink-0"
                >
                  同步状态
                </button>
              )}
            </div>
          )}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <HeartIcon className="w-3.5 h-3.5" />
                {summary?.likes ?? 0}
              </span>
              <span className="flex items-center gap-1">
                <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                {summary?.downloads ?? 0}
              </span>
              <span className="flex items-center gap-1">
                <ShareIcon className="w-3.5 h-3.5" />
                {summary?.shares ?? 0}
              </span>
            </div>
            {displayAuthor && <span className="truncate max-w-[45%]">作者: {displayAuthor}</span>}
          </div>
          {minVerLine && (
            <div className={minVerLine.ok ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400'}>
              {minVerLine.text}
            </div>
          )}
          {state.status === 'absent' && (
            <button
              type="button"
              onClick={refresh}
              className="text-[10px] text-claude-textTertiary hover:text-claude-textSecondary"
            >
              ⚠ 元数据不可用，点击重试
            </button>
          )}
          {state.status === 'incompatible' && (
            <span className="text-[10px] text-claude-textTertiary">
              ⚠ 元数据 schema 不兼容
            </span>
          )}
        </div>
      </div>

      {runState === 'running' && (
        <div className="px-4 py-1.5 bg-green-50/80 dark:bg-green-900/10 text-[11px] text-green-600 dark:text-green-400 flex items-center gap-1 border-t border-claude-borderLight">
          <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
          {entryUrl ? (
            <span>运行中 → {entryUrl}</span>
          ) : (
            <span>运行中 — pid: {runPid}</span>
          )}
        </div>
      )}
      {runState === 'error' && (
        <div className="px-4 py-1.5 bg-red-50/80 dark:bg-red-900/10 text-[11px] text-red-600 dark:text-red-400 flex items-center gap-1 border-t border-claude-borderLight">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
          <span>运行失败{runtime.error ? `：${runtime.error}` : ''}</span>
        </div>
      )}
      {actionErr && runState !== 'running' && (
        <div className="px-4 py-1.5 text-[11px] text-amber-600 dark:text-amber-400 border-t border-claude-borderLight">
          {actionErr}
        </div>
      )}

      {/* 操作按钮 — 页脚（能力矩阵驱动，§10：能力判定唯一来源是 projectInspector） */}
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-claude-borderLight bg-claude-bg/50 dark:bg-claude-surfaceInset/50">
        <div className="flex items-center gap-2">
          {canStart ? (
            runState === 'running' || runState === 'starting' ? (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleStop();
                }}
                title="停止正在运行的项目"
                className="flex items-center justify-center gap-1 bg-red-500 text-white rounded-lg px-4 py-1.5 text-xs font-medium hover:bg-red-600 transition-colors"
              >
                <StopIcon className="w-3.5 h-3.5" />
                停止
              </button>
            ) : (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleRun();
                }}
                title="运行项目"
                className="flex items-center justify-center gap-1 bg-green-500 text-white rounded-lg px-4 py-1.5 text-xs font-medium hover:bg-green-600 transition-colors"
              >
                <PlayIcon className="w-3.5 h-3.5" />
                运行
              </button>
            )
          ) : (
            <div className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-claude-textSecondary bg-claude-surfaceInset/50 rounded-lg">
              <GlobeAltIcon className="w-3.5 h-3.5 opacity-50" />
              <span>请在会话中调用</span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {/* 主页：声明了 HTTP 能力即显示（不依赖运行态）；未运行时点击提示先运行 */}
          {canHomepage && homepageUrl && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleOpenHomepage();
              }}
              className={`flex items-center justify-center gap-1 rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
                runState === 'running'
                  ? 'bg-blue-500 text-white hover:bg-blue-600'
                  : 'bg-blue-500/40 text-white/80 cursor-pointer'
              }`}
              title={runState === 'running' ? `打开应用主页 ${homepageUrl}` : `主页 ${homepageUrl}（需先运行）`}
            >
              <GlobeAltIcon className="w-3.5 h-3.5" />
              主页
            </button>
          )}
          {/* 终端：始终可用（打开项目目录终端，跨平台 Rust 实现） */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleOpenTerminal();
            }}
            className="flex items-center justify-center gap-1 bg-gray-600 text-white rounded-lg px-4 py-1.5 text-xs font-medium hover:bg-gray-700 transition-colors"
            title="在项目目录打开终端"
          >
            <CodeBracketIcon className="w-3.5 h-3.5" />
            终端
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              (onOpenWorkspace ?? onOpen)(project);
            }}
            data-testid="project-open-workspace"
            title="项目详情"
            className="bg-claude-accent text-white rounded-lg px-4 py-1.5 text-xs font-medium hover:opacity-90 transition-opacity"
          >
            详情
          </button>
        </div>
      </div>
    </div>
  );
};
