/**
 * ProjectsPage — 项目 Tab 主页面
 *
 * 包含三个子视图：
 * - 我的项目：展示本地项目列表
 * - 发现：从远程 Registry 搜索和安装项目
 * - 模板：从模板创建项目
 *
 * 替代原来的 AppsPage（AgentHub）
 */

import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  FolderOpenIcon,
  GlobeAltIcon,
  PlusIcon,
  ArchiveBoxIcon,
  ArrowPathIcon,
  ArrowDownTrayIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/solid';
import type { AppDispatch } from '../../../store';
import { EndpointMonitor } from '../../../features/endpoints';
import {
  createProject,
  archiveProject,
  unarchiveProject,
  togglePin,
  selectActiveProjects,
  selectArchivedProjects,
} from '../../../store/slices/project.slice';
import type { Project, CreateProjectInput } from '../types';
import { loadSummaries } from '../services/projectStore';
import { performProjectDelete } from '../services/performProjectDelete';
import { ProjectList } from './ProjectList';
import { ProjectDeleteGate } from './ProjectDeleteGate';
import { ProjectWorkspace } from './ProjectWorkspace';
import { useProjectSync } from './useProjectSync';
import { ProjectCreateModal } from './ProjectCreateModal';
import { useProjectSettings } from './ProjectSettingsHost';
import { AppRunnerModal } from '../../../components/Apps/AppRunnerModal';
import { getDefaultProjectsDir } from '../services/projectDiscovery';
import { pathBasename } from '../../../utils/pathBasename';
import { pickDirectory } from '../../../services/fs/directoryPicker';
import InstallConfirmDialog from '../../../components/Marketplace/InstallConfirmDialog';
import {
  dispatchCeoInstallTask,
  joinInstallPath,
  pickInstallParentDir,
  sanitizeDirName,
} from '../../../services/appInstallTask';
import { approveInstall } from '../../../services/marketplace/installApproval';
import { loadInstallSourceInfo } from '../../../services/marketplace/installSource';
import GuideHelpButton from '../../../components/onboarding/GuideHelpButton';
import { showAppToast } from '../../../services/toast';
import { accountBridgeService } from '../../../services/accountBridge';
import { mcpRegistry } from '../../../services/mcp';
import { loadEmployeeOptions, type EmployeeOption } from '../../../features/feedback/employeeOptions';
import { readProjectBinding, writeProjectBinding } from '../services/projectBinding';
import {
  createRemoteProject,
  errorMessage,
  fetchProjectWorkspace,
  onlineInfoFromWorkspace,
  readProjectUuid,
  updateExecutionConfig,
  type ProjectOnlineInfo,
} from '../services/projectWorkspaceApi';

type SubTab = 'my-projects';

export const ProjectsPage: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const activeProjects = useSelector(selectActiveProjects);
  const archivedProjects = useSelector(selectArchivedProjects);

  // 子 Tab 切换
  const [activeTab, setActiveTab] = useState<SubTab>('my-projects');

  // 创建/设置弹窗
  const [showCreateModal, setShowCreateModal] = useState(false);
  // v1.0.32 — 「设置」弹窗是 App 全局唯一实例（host 在 App 顶层）。
  // 本页只触发，不再持有 project / open 本地状态。
  const settings = useProjectSettings();

  // Plan 33 v1.0.26 — single 「打开」/「运行」模态。ProjectDetail 的旧
  // 会话/关联会话逻辑被砍（用户反馈：详情只保留名称、路径、描述、
  // readme、运行）。所有 ProjectCard 入口走 AppRunnerModal。
  const [openTarget, setOpenTarget] = useState<{ path: string; name: string } | null>(null);

  // 运行状态跟踪 (用于卡片显示运行/停止按钮)


// 是否显示已归档
  const [showArchived, setShowArchived] = useState(false);

  // 删除确认弹窗（活跃/归档共用同一组件，allowArchive 决定是否显示「仅归档」）
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);

  // plan 200 W1 — 项目工作区页（AppsPage 内部路由态，不改侧栏导航）
  const [workspaceTarget, setWorkspaceTarget] = useState<Project | null>(null);

  // plan 200 W5 — 远端项目的在线状态（按本地 project.id 索引）
  const [onlineByProject, setOnlineByProject] = useState<Record<string, ProjectOnlineInfo>>({});

  // plan 200 W3 — 新建弹窗的员工选项（本机/组织员工）
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);

  // plan 200 W3 — 连接器选项（已启用的 MCP 服务标识）
  const connectorOptions = React.useMemo(() => {
    try {
      return mcpRegistry
        .getEnabledServers()
        .map((server) => String(server?.id ?? ''))
        .filter(Boolean);
    } catch {
      return [];
    }
  }, []);

  // 导入菜单
  const importMenuRef = useRef<HTMLDivElement>(null);
  const [showImportMenu, setShowImportMenu] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [showImportUrlDialog, setShowImportUrlDialog] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  // 从 URL 导入的确认弹窗状态（与发现页「安装」共用 InstallConfirmDialog）
  const [importConfirm, setImportConfirm] = useState<{
    name: string;
    url: string;
    targetDir: string;
    /** 可手动下载的源码包直链（Rust 推导；拿不到就是空数组） */
    downloadUrls: string[];
  } | null>(null);
  const [importDispatching, setImportDispatching] = useState(false);

  // Click-away 关闭导入菜单
  useEffect(() => {
    if (!showImportMenu) return;
    const handler = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setShowImportMenu(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showImportMenu]);

  // 统计摘要
  const [summaries, setSummaries] = useState<Record<string, any>>({});

  // 启动时从 Tauri Store 同步已有项目到 projectSlice
  useProjectSync(dispatch);

  // 加载摘要
  React.useEffect(() => {
    setSummaries(loadSummaries());
  }, [activeProjects.length]);

  // 打开项目（弹简化详情 / runtime 弹窗）
  const handleOpen = useCallback((project: Project) => {
    setOpenTarget({ path: project.path, name: project.name });
  }, []);

  // 创建设置弹窗 — 走 host（v1.0.32：App 顶层全局唯一实例）
  const handleSettings = useCallback(
    (project: Project) => {
      settings.openForProject(project);
    },
    [settings],
  );

  // 注意：原本的 `handleSaveSettings`（dispatch updateProject）已迁移
  // 到 App 顶层 ProjectSettingsHostProvider 的 `onSave` props 里。
  // ProjectsPage 不再需要它。

  // 归档
  const handleArchive = useCallback(
    (project: Project) => {
      dispatch(archiveProject(project.id));
    },
    [dispatch],
  );

  // 恢复已归档项目
  const handleUnarchive = useCallback(
    (project: Project) => {
      dispatch(unarchiveProject(project.id));
    },
    [dispatch],
  );

  // 删除 → 打开删除权限门（本地应用走三选项确认弹窗；远端项目按平台状态分级）
  const handleDelete = useCallback((project: Project) => {
    setDeleteTarget(project);
  }, []);

  // 进入项目工作区页
  const handleOpenWorkspace = useCallback((project: Project) => {
    setWorkspaceTarget(project);
  }, []);

  // plan 200 W5 — 同步单个远端项目的在线状态
  const handleSyncStatus = useCallback((project: Project) => {
    void (async () => {
      const binding = await readProjectBinding(project.path);
      if (!binding.remoteProjectUuid) return;
      try {
        const ws = await fetchProjectWorkspace(binding.remoteProjectUuid);
        setOnlineByProject((cur) => ({
          ...cur,
          [project.id]: onlineInfoFromWorkspace(ws),
        }));
      } catch (err) {
        showAppToast(`同步状态失败：${errorMessage(err, '无法连接平台')}`, 'error');
      }
    })();
  }, []);

  // plan 200 W5 — 应用列表加载后，为已绑定平台的项目拉取在线状态
  React.useEffect(() => {
    let cancelled = false;
    for (const project of activeProjects) {
      void (async () => {
        const binding = await readProjectBinding(project.path);
        if (cancelled || !binding.remoteProjectUuid) return;
        try {
          const ws = await fetchProjectWorkspace(binding.remoteProjectUuid);
          if (cancelled) return;
          setOnlineByProject((cur) => ({
            ...cur,
            [project.id]: onlineInfoFromWorkspace(ws),
          }));
        } catch {
          if (cancelled) return;
          setOnlineByProject((cur) =>
            cur[project.id] ? cur : { ...cur, [project.id]: { online: false } },
          );
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [activeProjects]);

  // plan 200 W3 — 打开新建弹窗时加载员工选项（失败 ⇒ 空列表，不阻断创建）
  React.useEffect(() => {
    if (!showCreateModal) return;
    let cancelled = false;
    void (async () => {
      try {
        const session = await accountBridgeService.getSession();
        const result = await loadEmployeeOptions(session?.daoId);
        if (!cancelled) setEmployeeOptions(result.options);
      } catch {
        if (!cancelled) setEmployeeOptions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showCreateModal]);

  // 导入 — 使用现有文件夹
  // 置顶切换
  const handleTogglePin = useCallback(
    (project: Project) => {
      dispatch(togglePin(project.id));
    },
    [dispatch],
  );

  // 创建项目（plan 200 W3：本地立即创建；已登录时同步创建平台项目并写入执行配置）
  const handleCreate = useCallback(
    (input: CreateProjectInput) => {
      const {
        slug,
        instruction,
        connectors,
        employees,
        ...baseInput
      } = input;
      dispatch(createProject(baseInput));
      setShowCreateModal(false);

      const trimmedName = baseInput.name.trim();
      if (trimmedName.length < 2) {
        showAppToast('应用已在本地创建（平台项目名称至少 2 个字，未同步到平台）', 'info');
        return;
      }
      void (async () => {
        try {
          const created = await createRemoteProject({
            name: trimmedName,
            description: baseInput.description?.trim() || undefined,
            ...(slug ? { code: slug } : {}),
          });
          const uuid = readProjectUuid(created);
          if (!uuid) throw new Error('平台未返回项目编号');
          await updateExecutionConfig(uuid, {
            instruction: instruction ?? '',
            connectors: connectors ?? [],
            employees: employees ?? [],
          });
          await writeProjectBinding(baseInput.path, uuid);
          showAppToast('已创建应用（项目）并保存执行配置', 'info');
        } catch (err) {
          showAppToast(
            `应用已在本地创建，但平台项目同步失败：${errorMessage(err)}`,
            'error',
          );
        }
      })();
    },
    [dispatch],
  );

  // 从发现安装
  const handleDiscoverInstall = useCallback(
    (projectData: {
      name: string;
      description: string;
      path: string;
      sourceType: 'git' | 'downloaded';
      sourceUrl: string;
      tags: string[];
      author?: string;
      version: string;
    }) => {
      dispatch(
        createProject({
          name: projectData.name,
          description: projectData.description,
          path: projectData.path,
          sourceType: projectData.sourceType,
          sourceUrl: projectData.sourceUrl,
          tags: projectData.tags,
          author: projectData.author,
          version: projectData.version,
        }),
      );
      // ponytail: PR-D — 「发现」已迁到侧边栏一级 Tab；本页只剩「我的项目」，无需切 tab
    },
    [dispatch],
  );

  // ponytail: 模板 Tab 已并入「发现」（DDN-Hub Marketplace），此处保留注释以便未来回溯
  const handleImportFolder = useCallback(async () => {
    // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
    //   浏览器形态没有原生 dialog ⇒ 以前这里必然抛错且被静默 catch
    //   ⇒ 「使用现有文件夹」点了没反应。
    const selected = await pickDirectory({ title: '选择应用目录' });
    if (selected) {
      // v1.0.30 — `split('/').pop()` returned the full path on Windows.
      // Use the cross-platform helper.
      const name = pathBasename(selected) || 'project';
      handleDiscoverInstall({
        name,
        description: '',
        path: selected,
        sourceType: 'downloaded',
        sourceUrl: '',
        tags: [],
        author: '',
        version: '1.0.0',
      });
    }
    setShowImportMenu(false);
  }, [handleDiscoverInstall]);

  // 导入 — 从 URL
  // 2026-08-22 — 改为 CEO 委派安装任务（与发现页「安装」同一链路）：
  // URL 校验 → 共享「确认安装」弹窗（路径可改 + token 提示）→
  // dispatchCeoInstallTask → 任务中心可视 → 成功后自动注册到本页。
  // 不再在 UI 线程同步执行 git clone（旧版弹「确认导入仓库」原生对话框 +
  // 「导入中…」卡死弹窗），也不再手动建审计会话（taskQueue 自建执行会话）。
  const handleImportConfirmUrl = useCallback(async () => {
    const cleanUrl = importUrl.trim();
    if (!cleanUrl) return;
    try {
      new URL(cleanUrl);
    } catch {
      setImportError('URL 格式不正确，请输入合法的 http(s) 链接');
      return;
    }
    const rawName = cleanUrl.split('/').pop()?.replace(/\.git$/, '').replace(/\.zip$/, '') || 'project';
    const name = sanitizeDirName(rawName, 'project');
    try {
      const dir = await getDefaultProjectsDir();
      // ⚠️ 用 joinInstallPath（跨平台分隔符）：Windows 上应是 `\` 而不是 `/`
      const targetDir = await joinInstallPath(dir, name);
      setImportConfirm({ name, url: cleanUrl, targetDir, downloadUrls: [] });
      // ⚠️ 先弹窗、再补下载链接：查直链要问托管方 API（最多 3s），不能干等
      void loadInstallSourceInfo(cleanUrl).then((info) => {
        setImportConfirm((cur) =>
          cur && cur.url === cleanUrl ? { ...cur, downloadUrls: info.downloadUrls } : cur,
        );
      });
      setShowImportUrlDialog(false);
      setImportUrl('');
      setImportError(null);
      setImportDispatching(false);
    } catch (err: any) {
      console.error('Failed to prepare URL import:', err);
      setImportError(err?.message || String(err));
    }
  }, [importUrl]);

  // 确认弹窗「更改…」
  const handleImportChangeDir = useCallback(async () => {
    if (!importConfirm) return;
    const next = await pickInstallParentDir(importConfirm.name, 'project');
    if (next) setImportConfirm({ ...importConfirm, targetDir: next });
  }, [importConfirm]);

  // 确认弹窗「确认安装」→ 派发 CEO 安装任务
  const handleImportConfirmInstall = useCallback(async () => {
    if (!importConfirm || importDispatching) return;
    setImportDispatching(true);
    try {
      // 登记「用户批准过的这次安装」，AI 员工调 install_app 时会据此校验
      approveInstall(importConfirm.url, importConfirm.targetDir);
      await dispatchCeoInstallTask(dispatch, {
        name: importConfirm.name,
        url: importConfirm.url,
        targetDir: importConfirm.targetDir,
        origin: 'url-import',
      });
    } finally {
      setImportDispatching(false);
      setImportConfirm(null);
    }
  }, [importConfirm, importDispatching, dispatch]);


  // plan 200 W1 — 进入项目工作区页（AppsPage 内部路由态，不改侧栏导航）
  if (workspaceTarget) {
    return (
      <ProjectWorkspace
        project={workspaceTarget}
        onBack={() => setWorkspaceTarget(null)}
        onOpen={handleOpen}
        onSettings={handleSettings}
        onDelete={handleDelete}
        connectorOptions={connectorOptions}
        employeeOptions={employeeOptions}
      />
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-claude-bg">
      {/* 顶栏：子 Tab */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border bg-claude-surface">
        <div className="flex items-center gap-1">
          {[
            { key: 'my-projects' as SubTab, label: t('app.tabMyApps'), icon: FolderOpenIcon },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm transition-colors ${
                  isActive
                    ? 'bg-claude-accent/10 text-claude-accent font-medium'
                    : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
        </div>
        {activeTab === 'my-projects' && (
          <div className="flex items-center gap-2">
            {/* 导入按钮 + 下拉菜单 */}
            <div ref={importMenuRef} data-guide-id="apps.import" className="relative">
              <button
                onClick={() => setShowImportMenu((o) => !o)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset border border-claude-borderLight transition-colors"
              >
                <ArrowDownTrayIcon className="w-4 h-4" />
                导入
                <ChevronDownIcon className="w-3 h-3" />
              </button>
              {showImportMenu && (
                <div className="absolute right-0 top-full mt-1 w-56 bg-claude-surface border border-claude-border rounded-lg shadow-xl z-50 p-2">
                  <button
                    onClick={handleImportFolder}
                    className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
                  >
                    <FolderOpenIcon className="w-3.5 h-3.5 shrink-0" />
                    使用现有文件夹
                  </button>
                  <button
                    onClick={() => { setShowImportUrlDialog(true); setShowImportMenu(false); }}
                    className="w-full text-left px-2 py-1.5 text-xs rounded hover:bg-claude-surfaceInset flex items-center gap-2"
                  >
                    <GlobeAltIcon className="w-3.5 h-3.5 shrink-0" />
                    从 URL 下载/克隆
                  </button>
                </div>
              )}
            </div>
            <button
              data-guide-id="apps.create"
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm bg-claude-accent text-white hover:opacity-90 transition-opacity"
            >
              <PlusIcon className="w-4 h-4" />
              创建
            </button>
            {/* v1.0.32 — 页签引导入口。走 window bus → OnboardingGuideHost。 */}
            <GuideHelpButton featureKey="apps" />
          </div>
        )}
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto p-4">
        {/* 连接状态：agent-server / 子应用 / 模型的端口与归属 */}
        <EndpointMonitor />

        {activeTab === 'my-projects' && (
          <div data-guide-id="apps.cards">
            {/* 活跃项目 */}
            <ProjectList
              projects={activeProjects}
              summaries={summaries}
              onOpen={handleOpen}
              onSettings={handleSettings}
              onArchive={handleArchive}
              onDelete={handleDelete}
              onTogglePin={handleTogglePin}
              onOpenWorkspace={handleOpenWorkspace}
              onlineByProject={onlineByProject}
              onSyncStatus={handleSyncStatus}
            />

            {/* 归档项目 */}
            {archivedProjects.length > 0 && (
              <div className="mt-8">
                <button
                  onClick={() => setShowArchived(!showArchived)}
                  className="flex items-center gap-2 text-sm text-claude-textSecondary hover:text-claude-text mb-3"
                >
                  <ArchiveBoxIcon className="w-4 h-4" />
                  已归档 ({archivedProjects.length})
                  <ArrowPathIcon
                    className={`w-3 h-3 transition-transform ${
                      showArchived ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {showArchived && (
                  <ProjectList
                    projects={archivedProjects}
                    summaries={summaries}
                    onOpen={handleOpen}
                    onSettings={handleSettings}
                    onUnarchive={handleUnarchive}
                    onDelete={handleDelete}
                    onOpenWorkspace={handleOpenWorkspace}
                    onlineByProject={onlineByProject}
                    onSyncStatus={handleSyncStatus}
                    showArchived
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 从 URL 导入弹窗（输入 URL；提交后弹「确认安装」再派发 CEO 安装任务） */}
      {showImportUrlDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onMouseDown={() => (setShowImportUrlDialog(false), setImportError(null))}>
          <div className="w-96 bg-claude-surface border border-claude-border rounded-xl shadow-xl p-5" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-claude-text mb-1">从 URL 导入</h3>
            <p className="text-xs text-claude-textSecondary mb-3">支持 Git 仓库 URL 或 ZIP 下载链接</p>
            <input
              type="text"
              value={importUrl}
              onChange={(e) => { setImportUrl(e.target.value); setImportError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') handleImportConfirmUrl(); }}
              placeholder="https://github.com/clawdao/clawdao-video-factory.git"
              autoFocus
              className="w-full px-3 py-2 text-sm bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text placeholder-claude-textSecondary font-mono focus:outline-none focus:ring-1 focus:ring-claude-accent"
            />
            {importError && (
              <p className="mt-2 text-xs text-red-400 break-words">
                {importError}
              </p>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => { setShowImportUrlDialog(false); setImportUrl(''); setImportError(null); }}
                className="px-3 py-1.5 text-xs rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text"
              >
                取消
              </button>
              <button
                onClick={handleImportConfirmUrl}
                disabled={!importUrl.trim()}
                className="px-4 py-1.5 text-xs rounded bg-claude-accent text-white disabled:opacity-50 flex items-center gap-1.5"
              >
                导入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 从 URL 导入 — 确认安装弹窗（与发现页「安装」共用组件 + 共用 CEO 委派任务链路） */}
      {importConfirm && (
        <InstallConfirmDialog
          title="确认从 URL 导入"
          name={importConfirm.name}
          sourceUrl={importConfirm.url}
          targetDir={importConfirm.targetDir}
          downloadUrls={importConfirm.downloadUrls}
          dispatching={importDispatching}
          onChangeDir={handleImportChangeDir}
          onConfirm={handleImportConfirmInstall}
          onCancel={() => setImportConfirm(null)}
        />
      )}

      {/* 创建项目弹窗 */}
      <ProjectCreateModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onCreate={handleCreate}
        employeeOptions={employeeOptions}
        connectorOptions={connectorOptions}
      />

      {/* 项目设置弹窗由 App 顶层 host 渲染（v1.0.32），此处不挂实例。 */}

      {/* Plan 33 v1.0.26 — 单弹窗：点击 ProjectCard 上的「打开」或「运行」都触发。 */}
      {openTarget && (
        <AppRunnerModal
          projectPath={openTarget.path}
          fallbackName={openTarget.name}
          onClose={() => setOpenTarget(null)}
        />
      )}

      {/* 删除权限门（本地应用走三选项确认弹窗；远端项目按平台状态分级） */}
      {deleteTarget && (
        <ProjectDeleteGate
          project={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onProceedLocal={(choice) => {
            const target = deleteTarget;
            setDeleteTarget(null);
            setWorkspaceTarget(null);
            if (target) void performProjectDelete(dispatch, target, choice);
          }}
        />
      )}
    </div>
  );
};
