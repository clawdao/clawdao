import React, { useMemo, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import {
  FolderIcon,
  EllipsisHorizontalIcon,
  ChevronRightIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import type { RootState } from '../../store';
import { store } from '../../store';
import type { Session } from '../../store/sessionSlice';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { sessionKeyIdOf } from '../../services/session/sessionIdentity';
import { setDraftProjectId, setActiveSession } from '../../store/sessionSlice';
import { selectActiveProjects } from '../../store/slices/project.slice';
import { resolveDisplayName, resolveProjectSubtitle } from './derive';
// v1.0.29-pi plan 23 visual review 2026-07-19 — sidebar header `+`
// uses `<NewProjectMenu />` (two actions only). ChatInput still wires
// `<CreateProjectMenu />` directly via `<ProjectDirSelector />`.
import { NewProjectMenu } from './NewProjectMenu';
import { ProjectActionsMenu } from './ProjectActionsMenu';
// ⭐ 批注（2026-12-13 三次）—— 分区标签 / 应用分组头换成**共享**组件
//   （老板页同一份实现）；数据与行为（store.dispatch / 菜单）留在本文件。
import { SessionSectionHeader } from '../SessionListShell/SessionSectionHeader';
import { SessionGroupHeader } from '../SessionListShell/SessionGroupHeader';
// ⭐ v1.0.39 / plan 195 —— SessionRow 抽到独立文件（800 行硬阻断；
//   先例：v1.0.28 bug 026 的 ArchivedSessionRow）。行为不变。
import { SessionRow } from './SessionRow';
// v1.0.32 round 2 — SessionRow also subscribes to the registry so
// the row-level background tint flips on every state change. The
// badge subscribes independently; the row mirrors the same flag
// into its own React state to drive the outer `<div>` class.
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';
// ⭐ v1.0.33 / fix-52 —— 派工执行中的会话（sidecar 投影；不进 registry）
import { type DispatchItem } from '../../store/slices/dispatch.slice';
// ⭐ v1.0.39 / plan 195 —— 批注 2/3：运行中任务徽标（分组汇总 + 会话行动效）。
import { RunningTasksBadge } from '../common/RunningTasksBadge';
import { indexRunningByProjectPath } from './runningIndex';
// ⭐ v1.0.37 / plan 147 —— 「有问题需要回答」的第三级提示（应用分组 + 会话标题）。
import { PendingQuestionBadge } from '../common/PendingQuestionBadge';
import {
  indexPendingQuestions,
  type PendingQuestion,
  type RootStateLike,
} from '../../store/slices/askQuestion.slice';
import { fetchAllGoals } from '../../store/slices/goalSlice';
import { useAppDispatch } from '../../store/hooks';
import { pathBasename } from '../../utils/pathBasename';

interface Props {
  sessions: Session[];
  activeSessionId: string | null;
  pins: string[];
  projectPins: Set<string>;
  projects: Record<string, string>;
  onSelect: (id: string) => void;
  onDelete: (session: Session) => void;
  onRename: (id: string, title: string) => void;
  togglePin: (id: string) => void;
  onAssignProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  /**
   * v1.0.28 bug 026 — 把 archived 会话从归档区里放回主分组。
   * 父组件通常 dispatch `setSessionArchived({ archived: false })`。
   */
  onRestoreArchived: (id: string) => void;
  /**
   * 批注（2026-12-13 五次）——「归档任务」改名「归档会话」并挪到**会话**菜单：
   * 父组件 dispatch `setSessionArchived({ archived: true })`，行随即落进
   * 下面的「已归档」区（可恢复），与老板页同一套语义。
   */
  onArchive: (id: string) => void;
  /**
   * 批注（2026-12-13 九次）—— 把「当前有哪些分区 + 各自条数」上报给父组件，
   * 供列底的分区索引条（`SessionSectionIndex`，在滚动容器**外面**）使用。
   * 分区计算仍只在本组件里做一次（单一机制），父组件只负责显示。
   */
  onSectionsChange?: (sections: { key: string; label: string; count: number }[]) => void;
}

/** Folder basename — `/a/b/新项目234` → `新项目234`, and
 *  Windows backslash paths like `C:\a\b\新项目234` → `新项目234`.
 *  Delegated to the shared helper. */
const baseName = (p: string) => pathBasename(p) || p;
const byRecent = (a: Session, b: Session) =>
  (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt);

/** ⭐ v1.0.37 / plan 147 —— 稳定空数组（`?? []` 每次新建引用 ⇒ `useSelector` 永远认为变了）。 */
const EMPTY_PENDING: PendingQuestion[] = [];

/** localStorage key for collapsed project rows (§1.6 — persistent fold state). */
const COLLAPSE_LS_KEY = 'clawdao.sessionPanel.collapsedProjects';

/**
 * Codex-style session sidebar: three fixed sections —
 * 置顶 (pinned) / 项目 (per-session projectCwd, collapsible) /
 * 任务 (loose, no project). Pin/rename/delete reused via a per-row ⋯ menu.
 *
 * Display-name pipeline (§2 + §3) lives in `./derive.ts` — this file
 * is purely layout + interaction.
 */
const SessionSidebar: React.FC<Props> = ({
  sessions, activeSessionId, pins, projectPins, projects, onSelect, onDelete, onRename, togglePin,
  onAssignProject, onRemoveProject, onRestoreArchived, onArchive, onSectionsChange,
}) => {
  const { t } = useTranslation();
  const pinSet = useMemo(() => new Set(pins), [pins]);
  // v1.0.26 — Goal System：挂载时全量同步 goal 镜像，驱动行内 GoalIndicator
  const appDispatch = useAppDispatch();
  useEffect(() => {
    void appDispatch(fetchAllGoals());
  }, [appDispatch]);

  // v1.0.29-pi plan 23 stage 3 — full Project objects keyed by path,
  // used by ProjectActionsMenu + the `+` new-session button on each
  // project row. The earlier `allProjectsByPath` only carried id+path,
  // which is not enough for the rename / archive / delete actions.
  const projectsList = useSelector((state: RootState) => selectActiveProjects(state));
  const projectsByPath = useMemo(() => {
    const map = new Map<string, (typeof projectsList)[number]>();
    for (const p of projectsList) map.set(p.path, p);
    return map;
  }, [projectsList]);

  // localStorage-backed fold state so it survives reloads.
  // 项目路径→项目对象映射（供项目置顶按钮查找 projectId）
  const allProjectsByPath = useMemo(() => {
    const map = new Map<string, { id: string; path: string }>();
    if (typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem('clawdao.projects.v1');
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) {
            list.forEach((p: any) => { if (p && p.id && p.path) map.set(p.path, p); });
          }
        }
      } catch { /* ignore */ }
    }
    return map;
  }, []);

  // ⭐⭐ v1.0.37 / plan 147 —— 「有问题需要回答」的**待答清单**（徽标真值）。
  //
  // 同一份清单投影到**两级**：
  //   · 应用分组（分组键 = **路径**，不是 projectId）；
  //   · 会话标题（会话自己的 key，归一后比较）。
  const pending = useSelector((state: RootStateLike) => state.askQuestion?.pending ?? EMPTY_PENDING);
  /** projectId → path（`projectId` 只作兜底：清单可能只带 id）。 */
  const projectIdToPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projectsList) map.set(p.id, p.path);
    for (const [path, p] of allProjectsByPath) map.set(p.id, path);
    return map;
  }, [projectsList, allProjectsByPath]);
  const pendingIndex = useMemo(
    () => indexPendingQuestions(pending, { projectIdToPath }),
    [pending, projectIdToPath],
  );

  // ⭐ v1.0.39 / plan 195 —— 批注 2：应用分组头汇总「运行中任务数」。
  // 数据源与会话行完全同源：registry（在飞回合）+ dispatch.slice（在途派工），
  // 聚合口径在 `./runningIndex.ts`（纯函数，单测覆盖）。
  // registry 是进程级单例、不是 Redux ⇒ subscribeAll + tick 驱动重算。
  const dispatchItems = useSelector((state: RootState) => state.dispatch?.items as DispatchItem[] | undefined);
  const [registryTick, forceRegistryTick] = React.useReducer((x: number) => x + 1, 0);
  useEffect(() => chatTaskRegistry.subscribeAll(forceRegistryTick), []);
  const runningByCwd = useMemo(
    () => indexRunningByProjectPath({
      sessions,
      projectCwdBySessionId: projects,
      dispatchItems,
      isSessionRunning: (id) => chatTaskRegistry.isProcessing(id),
    }),
    [sessions, projects, dispatchItems, registryTick],
  );

  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set();
    try {
      const raw = window.localStorage.getItem(COLLAPSE_LS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(COLLAPSE_LS_KEY, JSON.stringify([...collapsed]));
    } catch {
      /* best-effort */
    }
  }, [collapsed]);

  // v1.0.28 bug 026 — 孤儿 + 归档分流：
  //   1) 孤儿（projectId 指向已不存在的 project）由 useSessionMeta 触发的
  //      `archiveOrphanSessions` thunk 自动打 `archived: true` 标记。
  //   2) 侧栏只把"未归档且 projectId 解析得到" 的会话放进主分组；
  //      archived session 单独到一个折叠区（默认折叠），让用户能看见、
  //      主动「恢复」或「删除」。这样：
  //        - 主分组的 useMemo 只算"真活的" session，避免大量孤儿拖慢重渲
  //        - 历史脏数据不会让 UI 卡顿
  //        - 保留 projectId 不动，恢复时直接 archived=false 即可回原项目
  //   3) 兜底：万一某个 archived=true 的 session 仍能解析到 project
  //      （项目后来又建回来了），也照样进归档区 —— 主动恢复才回主分组。
  const { archivedIds, archivedList } = useMemo(() => {
    const ids = new Set<string>();
    const list: Session[] = [];
    for (const s of sessions) {
      if (s.archived) {
        ids.add(s.id);
        list.push(s);
      }
    }
    list.sort(byRecent);
    return { archivedIds: ids, archivedList: list };
  }, [sessions]);

  const { pinned, projectGroups, pinnedProjectGroups, loose } = useMemo(() => {
    const pinnedList = pins
      .map((id) => sessions.find((s) => s.id === id))
      .filter((s): s is Session => Boolean(s) && !archivedIds.has((s as Session).id));
    const rest = sessions.filter((s) => !pinSet.has(s.id) && !archivedIds.has(s.id));
    const groups = new Map<string, Session[]>();
    const pinnedGroups = new Map<string, Session[]>();
    const looseList: Session[] = [];
    for (const s of rest) {
      const cwd = projects[s.id];
      if (!cwd) { looseList.push(s); continue; }
      if (projectPins.has(cwd)) {
        (pinnedGroups.get(cwd) ?? pinnedGroups.set(cwd, []).get(cwd)!).push(s);
      } else {
        (groups.get(cwd) ?? groups.set(cwd, []).get(cwd)!).push(s);
      }
    }
    groups.forEach((list) => list.sort(byRecent));
    pinnedGroups.forEach((list) => list.sort(byRecent));
    return {
      pinned: pinnedList,
      projectGroups: [...groups.entries()],
      pinnedProjectGroups: [...pinnedGroups.entries()],
      loose: looseList.sort(byRecent),
    };
  }, [sessions, pins, pinSet, projects, projectPins, archivedIds]);

  // §3 — derive per-project subtitle once per render (cheap, sync).
  const subtitleByCwd = useMemo(() => {
    const map = new Map<string, string>();
    for (const [cwd, list] of [...projectGroups, ...pinnedProjectGroups]) {
      map.set(cwd, resolveProjectSubtitle(list));
    }
    return map;
  }, [projectGroups, pinnedProjectGroups]);

  // §2.1 step 4 — assign each visible session a stable 1-based ordinal
  // so empty / brand-new sessions render as `未命名会话 #N` rather than
  // a blank row.  Order: pinned first, then everything else by recency.
  const ordinalById = useMemo(() => {
    const order = [...pinned, ...pinnedProjectGroups.flatMap(([, list]) => list), ...projectGroups.flatMap(([, list]) => list), ...loose];
    const map = new Map<string, number>();
    order.forEach((s, i) => map.set(s.id, i + 1));
    return map;
  }, [pinned, pinnedProjectGroups, projectGroups, loose]);

  const renderRow = (session: Session, opts?: { indent?: boolean }) => {
    // ⭐ v1.0.37 / plan 147 —— 这一行有没有待答问题。
    // 判据 = **会话自己的 key**（`session.id`）与待答清单的 `sessionKey` 归一后相等
    // ⇒ 必须走 `sessionKeyIdOf`（见 `sessionIdentity`）：任务会话的 key 是
    //    `clawdao:employee:<emp>:<sid>`，而 `topicForSession()` 给的是
    //    **员工级** topic `clawdao:employee:<emp>`（同一员工的**所有**任务会话
    //    都撞同一个 key）⇒ 用它既认不出是哪一单，也会误伤同员工的其它会话。
    const sid = sessionKeyIdOf(session.id);
    const pendingCount = sid ? (pendingIndex.bySessionId.get(sid) ?? 0) : 0;
    return (
      <SessionRow
        key={session.id}
        session={session}
        active={activeSessionId === session.id}
        pinned={pinSet.has(session.id)}
        indent={opts?.indent}
        displayName={resolveDisplayName(session, ordinalById.get(session.id) ?? 0)}
        projectName={!opts?.indent && projects[session.id] ? baseName(projects[session.id]) : null}
        hasProject={!!projects[session.id]}
        pendingCount={pendingCount}
        onSelect={onSelect}
        onDelete={onDelete}
        onRename={onRename}
        togglePin={togglePin}
        onAssignProject={onAssignProject}
        onRemoveProject={onRemoveProject}
        onArchive={onArchive}
      />
    );
  };

  // v1.0.28 bug 026 — archived 行用单独的渲染函数：和普通 SessionRow
  // 视觉上保持一致（同样的字号 / 缩进），但 ⋯ 菜单只有「恢复 / 永久
  // 删除」两个动作 —— 归档的 session 不再属于任何应用，置顶 / 移入应
  // 用等操作无意义。
  const renderArchiveRow = (session: Session) => (
    <ArchivedSessionRow
      key={session.id}
      session={session}
      active={activeSessionId === session.id}
      displayName={resolveDisplayName(session, ordinalById.get(session.id) ?? 0)}
      onSelect={onSelect}
      onDelete={onDelete}
      onRestore={onRestoreArchived}
    />
  );

  // 渲染单个项目分组（已提取为函数，置顶项目和普通项目共用）
  const renderProjectGroup = (
    cwd: string,
    list: Session[],
    subtitleByCwd: Map<string, string>,
    collapsed: Set<string>,
    setCollapsed: React.Dispatch<React.SetStateAction<Set<string>>>,
    renderRow: (session: Session, opts?: { indent?: boolean }) => React.ReactNode,
    baseName: (p: string) => string,
  ) => {
    const isCollapsed = collapsed.has(cwd);
    const subtitle = subtitleByCwd.get(cwd) ?? '';

    // v1.0.29-pi plan 23 stage 3 — look up the full Project by path so
    // ProjectActionsMenu + the `+` 新增会话 button can pass a complete
    // object (id / path / pinned / status) to the helpers.
    const projectForRow = projectsByPath.get(cwd) ?? {
      id: Object.entries(allProjectsByPath).find(([, p]) => p.path === cwd)?.[1]?.id ?? '',
      name: baseName(cwd),
      description: '',
      path: cwd,
      sourceType: 'local' as const,
      tags: [],
      version: '1.0.0',
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      pinned: false,
      status: 'active' as const,
    };

    // v1.0.29-pi visual review 2026-07-19 — `+` button on each project
    // row enters DRAFT mode (no session record yet). The session is
    // materialized lazily in handleSendMessage when the user actually
    // sends a message, with the title derived from the first message.
    // This avoids the "公众号自动发布 · 新会话" empty row appearing
    // before the user types anything.
    const handleNewSession = () => {
      if (!projectForRow.id) return;
      store.dispatch(setDraftProjectId(projectForRow.id));
      store.dispatch(setActiveSession(null));
    };

    return (
      // v1.0.29-pi visual review 2026-07-19 — `group/project` was on
      // the OUTER div but the buttons live on the INNER flex row.
      // Putting `group/project` on the inner flex row keeps the
      // hover scope tight (only the row, not the session list
      // below) AND aligns the Tailwind group with the buttons so
      // `group-hover/project:` resolves without DOM-distance
      // surprises through `<ProjectActionsMenu />`'s `<div
      // className="contents">` wrapper.
      // 批注（2026-12-13 三次）—— 分组头换**共享** SessionGroupHeader
      // （老板页同一份骨架）；本行特有的 ⋯ 菜单 / 待答徽章 / 副标题
      // 通过 actions / badgeSlot / subtitle 槽传入，行为不变。
      <div key={cwd}>
        <SessionGroupHeader
          name={baseName(cwd)}
          nameTitle={cwd}
          subtitle={subtitle}
          collapsed={isCollapsed}
          running={(runningByCwd.get(cwd) ?? 0) > 0}
          onToggle={() =>
            setCollapsed((prev) => {
              const next = new Set(prev);
              next.has(cwd) ? next.delete(cwd) : next.add(cwd);
              return next;
            })
          }
          onCreateSession={handleNewSession}
          createSessionTestId={`sidebar-project-new-session-${cwd}`}
          actions={
            <ProjectActionsMenu
              project={projectForRow}
              popoverAlign="right"
              trigger={
                // v1.0.29-pi plan 23 stage 5 fix — `<ProjectActionsMenu />`
                // wraps this trigger in `<div role="button" onClick>`
                // that owns the popover open. Putting `onClick={(e) =>
                // e.stopPropagation()}` here would silently swallow the
                // click and the menu would never open. Trust the wrapper.
                <button
                  type="button"
                  className="opacity-0 group-hover/project:opacity-60 hover:opacity-100 p-1 rounded transition-opacity"
                  title={t('session.project.actions', '应用操作')}
                  data-testid={`sidebar-project-actions-${cwd}`}
                >
                  <EllipsisHorizontalIcon className="w-3.5 h-3.5" />
                </button>
              }
            />
          }
          badgeSlot={
            <>
              {/* ⭐ v1.0.39 / plan 195 —— 批注 2：该应用下运行中的任务数
                  （折叠态也可见 ⇒ 不用展开就知道哪个应用在跑活）。 */}
              <RunningTasksBadge
                count={runningByCwd.get(cwd) ?? 0}
                testId={`sidebar-project-running-badge-${cwd}`}
              />
              {/* ⭐ v1.0.37 / plan 147 —— 「有问题需要回答」（第二级：应用分组）。
                  分组键是**路径** ⇒ 判据 = `pending.projectPath === cwd`
                  （`projectId` 只作兜底，见 `pendingProjectPathOf`）。 */}
              <PendingQuestionBadge
                count={pendingIndex.byProjectPath.get(cwd) ?? 0}
                compact
                testId={`sidebar-project-pending-badge-${cwd}`}
              />
            </>
          }
        />
        {!isCollapsed && list.map((s) => renderRow(s, { indent: true }))}
      </div>
    );
  };

  // v1.0.29-pi plan 23 stage 1 — 置顶 仅在有 pinned session OR pinned
  // project group 时渲染；默认只显示 项目 + 任务 两个 section。
  const showPinned = pinned.length > 0 || pinnedProjectGroups.length > 0;

  // ⭐ 批注（2026-12-13 九次）—— 列底分区索引条的数据源：四个分区按**内容顺序**
  //   （已归档最后 ⇒ 在索引条最底那一行），只报**当前真实存在**的分区。
  //   ⚠️ 这段必须放在 `sessions.length === 0` 的早退**之前**：它含有 hook。
  const sectionIndexItems = [
    showPinned
      ? { key: 'pinned', label: t('session.section.pinned', '置顶'), count: pinned.length + pinnedProjectGroups.length }
      : null,
    projectGroups.length > 0
      ? { key: 'apps', label: t('session.project.sectionTitle', '应用'), count: projectGroups.length }
      : null,
    loose.length > 0
      ? { key: 'tasks', label: t('session.section.tasks', '任务'), count: loose.length }
      : null,
    archivedList.length > 0
      ? { key: 'archived', label: t('session.section.archived', '归档'), count: archivedList.length }
      : null,
  ].filter((x): x is { key: string; label: string; count: number } => Boolean(x));
  // 数组每次渲染都是新引用 ⇒ 用签名做依赖，避免父组件 setState → 子组件再上报的死循环。
  const sectionIndexSignature = JSON.stringify(sectionIndexItems);
  useEffect(() => {
    onSectionsChange?.(sectionIndexItems);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSectionsChange, sectionIndexSignature]);

  if (sessions.length === 0) {
    return <div className="p-4 text-center text-sm text-claude-textSecondary">{t('session.empty', '暂无会话')}</div>;
  }

  return (
    <div className="py-1">
      {showPinned && (
        <div data-section-key="pinned">
          <SessionSectionHeader label={t('session.section.pinned', '置顶')} />
          {pinned.map((s) => renderRow(s))}
          {pinnedProjectGroups.map(([cwd, list]) => renderProjectGroup(cwd, list, subtitleByCwd, collapsed, setCollapsed, renderRow, baseName))}
        </div>
      )}

      {projectGroups.length > 0 && (
        <div data-section-key="apps">
          <SessionSectionHeader
            label={t('session.project.sectionTitle', '应用')}
            rightSlot={
              // v1.0.29-pi visual review 2026-07-19 — `+` button now
              // opens `<NewProjectMenu />` (two actions, opens to the
              // right of the trigger). Don't reuse `<CreateProjectMenu />`
              // here — its search + list UI is bound to ChatInput's chip.
              <NewProjectMenu
                trigger={
                  <button
                    type="button"
                    className="opacity-0 group-hover:opacity-60 hover:!opacity-100 p-1 rounded transition-opacity"
                    title={t('session.project.newApp', '新建应用')}
                    data-testid="sidebar-project-add"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                  </button>
                }
              />
            }
          />
          {/* v1.0.29-pi visual review 2026-07-19 — non-pinned
              project groups were rendering inline JSX without the
              pin / `+` 新会话 / `⋯` buttons. Reuse `renderProjectGroup`
              so both pinned and non-pinned rows have the full set. */}
          {projectGroups.map(([cwd, list]) => renderProjectGroup(cwd, list, subtitleByCwd, collapsed, setCollapsed, renderRow, baseName))}
        </div>
      )}

      {loose.length > 0 && (
        <div data-section-key="tasks">
          {/* v1.0.29-pi plan 23 stage 1 — 「任务」= loose session（无 projectId），
              与截图一致。原有 i18n key 保留兼容，新增 `tasks` 优先。 */}
          <SessionSectionHeader label={t('session.section.tasks', '任务')} />
          {loose.map((s) => renderRow(s))}
        </div>
      )}

      {/* v1.0.28 bug 026 — 「已归档」折叠区。默认折叠避免视觉噪音，
          只在用户主动展开时列出 archived session。SectionHeader 风格
          与上面的 置顶 / 应用 / 任务 对齐，但有独立的折叠状态
          `archiveOpen`（不复用 `collapsed` 那个 cwd 集合）。 */}
      {/* ⭐ 批注（2026-12-13 十一次）——「归档」和「应用」一样是**分组名**：
          用共享的 `SessionSectionHeader`（不是折叠按钮），行始终列出；
          命名统一为「归档」（不再叫「已归档」）。恢复入口在每一行的 ⋯ 菜单里。 */}
      {archivedList.length > 0 && (
        <div data-section-key="archived" data-testid="sidebar-archived-section">
          <SessionSectionHeader label={t('session.section.archived', '归档')} />
          {archivedList.map(renderArchiveRow)}
        </div>
      )}

      {/* v1.0.27 — 当前组织成员折叠区已移到侧栏固定底栏
          （见 `SessionPanel/index.tsx`，与滚动列表互为兄弟节点）。
          以前它在本组件尾部 ⇒ 随会话列表一起滚走，用户必须先滚回
          底部才能看到 / 展开。 */}
    </div>
  );
};

// v1.0.29-pi plan 23 stage 2 — 本地 SectionHeader 已抽成共享
// `SessionListShell/SessionSectionHeader`（老板页同一份）。

// v1.0.28 bug 026 — 归档行单独抽出到 ArchivedSessionRow.tsx。文件
// 长度控制 + 组件职责单一化考虑。
import { ArchivedSessionRow } from './ArchivedSessionRow';

export default SessionSidebar;
