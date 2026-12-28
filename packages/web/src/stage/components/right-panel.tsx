// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { spotlightSet } from '../../store/slices/stage.slice';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一来源。
import { toCeoSessionKey } from '../../services/session/sessionIdentity';
import { selectTaskQueue, clearCompletedTasks } from '../../store/slices/taskQueue.slice';
import { ensureSessionLoaded, switchActiveSession } from '../../store/sessionSlice';
// ⭐ v1.0.33 / fix-52 —— 派工列表（任务 Tab）
import { clearFinishedDispatches, countRunningDispatches, isRunningDispatch, type DispatchItem } from '../../store/slices/dispatch.slice';
import {
  selectCeoChatSessions,
  selectCeoChatPinnedIds,
  selectActiveCeoSessionId,
  setActiveSession as setCeoActiveSession,
  createSession as createCeoSession,
  deleteSession as deleteCeoSession,
  renameSession as renameCeoSession,
  toggleCeoPin,
  persistCeoPinnedIds,
  setCeoSessionProject,
  // 批注（2026-12-13 五次）——「归档任务」⇒「归档会话」（会话级，可恢复）
  archiveCeoSession,
  restoreCeoSession,
  persistCeoArchivedIds,
  selectCeoChatArchivedIds,
} from '../../store/slices/ceoChat.slice';
import {
  deleteSessionOnDisk,
  renameSession as renameSessionOnDisk,
  setSessionProject,
} from '../../services/http/gatewayService';
// ⭐ 批注（2026-12-13 三次）—— 会话列 UI 与员工页高度重复 ⇒ 抽共享模块：
//   列头部（新建会话 + 搜索）/ 分区标签 / 应用分组头（含「+ 为应用建会话」）。
import { SessionListHeader } from '../../components/SessionListShell/SessionListHeader';
import { SessionSectionHeader } from '../../components/SessionListShell/SessionSectionHeader';
import { SessionSectionIndex } from '../../components/SessionListShell/SessionSectionIndex';
import { NewProjectMenu } from '../../components/SessionPanel/NewProjectMenu';
// ⭐ 批注（2026-12-13 四次）—— 应用分组头补员工页同款 ⋯ 菜单；派工卡片抽成
//   纯展示组件（背景按状态区分，可渲染测试）。
import { BossProjectGroupHeader } from './BossProjectGroupHeader';
import { partitionGroupsByPin, resolveGroupProject } from './bossProjectGroup';
import { DispatchItemCard } from './DispatchItemCard';
import { selectAllEmployees, deleteEmployee, updateEmployee, fetchEmployees } from '../../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations, setCurrentOrg } from '../../store/slices/org.slice';
import { selectActiveScene } from '../../store/slices/scene.slice';
import { updateSettings } from '../../store/settingsSlice';
import { useStageVoice } from '../context/StageVoiceContext';
import { invoke } from '../../services/tauri';
import { emitTo } from '@/services/tauri';
// ⭐ v1.0.39 —— 「切到员工页」的**唯一机制**（窗口事件；注册点 `app/windowNavigation.ts`）。
import { requestNavigateToSessions } from '../../services/space/spaceAiDispatch';
// ⭐ v1.0.39 —— 派工跳转动作（纯逻辑，可单测；面板只负责接线）。
import { openDispatchTaskSession, viewTaskSession } from './dispatchTaskActions';
// ponytail: v1.0.32 — RightPanel needs to know which CEO
// sessions are mid-turn so it can render a running-state
// animation. Subscribe to the global registry events instead
// of mounting `useChatTaskStatus` per row (cheaper, and works
// for sessions that aren't currently mounted).
import { chatTaskRegistry, CEO_MODULE_KEY } from '../../services/chat/chatTaskRegistry';
// ⭐ v1.0.33 / fix-36 —— CEO 会话展示名 + 会话行都抽成独立模块：
//   · `ceoSessionTitle` 是**纯函数**（展示名的唯一真相源，可单测）；
//   · `CeoSessionRow` 是**纯展示**组件（不碰 store/dispatch，可渲染测试）。
//   ⇒ 「重命名点了没反应」这类 bug 终于有了能点、能打字、能断言的量具。
import { deriveCeoTitle } from './ceoSessionTitle';
import { CeoSessionRow } from './CeoSessionRow';
// ⭐ v1.0.38 —— 「已派工、等员工回报」的 CEO 会话行标记（琥珀徽章 + 琥珀底色）。
//   在途判据 / 会话 key 构造**只有一处**（见 `ceoSessionWaiting.ts` 的注释）。
import { buildWaitingDispatchMap } from './ceoSessionWaiting';
import type { CeoChatSession } from '../../store/slices/ceoChat.slice';
// ⭐ v1.0.34 —— 删除失败必须有**可见**出口。桌面端 WKWebView 不实现
//   `alert` panel（wry 0.55）⇒ 旧实现失败时完全静默（用户感知「点了没反应」）。
import { showAppToast } from '../../services/toast';
import { deleteCeoSessionWithFeedback } from './ceoSessionDelete';


import {
  WindowIcon,
  Cog6ToothIcon,
  PencilIcon,
  TrashIcon,
  UsersIcon,
  ClipboardDocumentListIcon,
  ChatBubbleLeftRightIcon,
  PlusIcon,
  SignalIcon,
  ChevronRightIcon,
  BoltIcon,
} from '@heroicons/react/24/solid';
// import { CharacterSettingsModal } from './CharacterSettingsModal';

import { CharacterSettingsModal } from './CharacterSettingsModal';
import { EmployeeTemplateLibraryModal } from './EmployeeTemplateLibraryModal';
import { OrgOrchestrationModal } from './OrgOrchestrationModal';
import { IM_PLATFORM_CONFIGS } from './ImSettingsTab';
import type { IMChannel } from '@clawdao/shared-types';
import type { RootState } from '../../store';

type TabType = 'sessions' | 'members' | 'tasks' | 'channels';

/**
 * UI 改版 v4 —— 同一组件的三种渲染形态。
 * 所有 state / handler / selector 完全复用，仅改变"渲染哪一块 + 用什么外壳"，
 * 不新增任何业务逻辑（对应 demo：会话列表移到主区左侧、成员进直播组织弹窗、频道隐藏）。
 *  - 'dock'         原右侧四 tab 面板（保留以兼容其它调用点 / 旧行为）
 *  - 'session-list' 主区左侧会话列（会话 + 派工，常驻展开、无 tab 栏）
 *  - 'members'      直播组织弹窗里的员工列表（原「成员」tab 整块）
 */
export type RightPanelVariant = 'dock' | 'session-list' | 'members';

// v1.0.29+ round 6 — 折叠态竖排 tab 图标（成员/任务/频道）
// v1.0.30+ — 加 会话 tab（CEO 会话列表），顺序：会话 / 成员 / 任务 / 频道。
const RailTabIcon: React.FC<{
  id: TabType;
  active: TabType;
  onClick: (id: TabType) => void;
  label: string;
  /** ⭐ fix-52 —— 进行中数量（红色数字角标；0/undefined = 不显示）。 */
  badge?: number;
}> = ({ id, active, onClick, label, badge }) => {
  const ICONS: Record<TabType, React.ReactNode> = {
    sessions: <ChatBubbleLeftRightIcon className="w-4 h-4" />,
    members: <UsersIcon className="w-4 h-4" />,
    tasks: <ClipboardDocumentListIcon className="w-4 h-4" />,
    channels: <SignalIcon className="w-4 h-4" />,
  };
  return (
    <button
      type="button"
      onClick={() => onClick(id)}
      title={label}
      aria-label={label}
      className={`relative w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
        active === id
          ? 'bg-claude-accent/15 text-claude-accent'
          : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
      }`}
    >
      {ICONS[id]}
      {(badge ?? 0) > 0 && (
        <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg">
          {(badge ?? 0) > 9 ? '9+' : badge}
        </span>
      )}
    </button>
  );
};

const STATUS_CONFIG: Record<string, { icon: string; color: string; label: string }> = {
  pending:  { icon: '◌', color: 'text-yellow-500',     label: '等待中' },
  running:  { icon: '●', color: 'text-blue-500',       label: '执行中' },
  done:     { icon: '✓', color: 'text-green-500',       label: '已完成' },
  failed:   { icon: '✗', color: 'text-red-500',         label: '失败' },
};

/**
 * ⭐ v1.0.33 / fix-36 —— 把 CEO 会话的新名字**写回 sidecar**。
 *
 * sidecar 的 `POST /api/sessions/:key/name` 会往 .jsonl 里追加一条 SDK 的
 * `session_info` 条目 —— 那是 SDK 认的「人类可读名字」的**唯一**持久化位置
 * （`listAllSessionsFromDisk` 的 `name` 字段就是从它读出来的）。
 *
 * ⚠️ **404 不是失败**：会话刚新建、还没发第一条消息时磁盘上**还没有文件**
 *   ⇒ 改名只能先留在内存里（等第一条消息落盘后，名字自然就没了）。
 *   ⇒ 这时**不弹错误框** —— 否则「新建会话后立刻改名」每次都弹一个红框。
 * ⭐ 其余错误 ⇒ 明确告诉用户「名字没存住」，而不是让用户以为改成功了。
 */
async function persistCeoSessionName(sessionId: string, name: string): Promise<void> {
  try {
    await renameSessionOnDisk(toCeoSessionKey(sessionId), name);
  } catch (err: any) {
    if (err?.status === 404) return;
    console.warn('[ceo] 会话改名未持久化:', err);
    alert('改名未能保存到磁盘（仅本次运行有效）');
  }
}

export const RightPanel: React.FC<{ variant?: RightPanelVariant }> = ({ variant = 'dock' }) => {
  const [activeTab, setActiveTab] = useState<TabType>('members');
  // v1.0.33 / plan 052 D-6 —— 成员 Tab 的两个弹窗入口
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [orgModalOpen, setOrgModalOpen] = useState(false);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  // v1.0.29+ visual review 2026-08-19 round 6 — 折叠态：
  //   collapsed = true：44px 宽只显示 3 个 tab 图标竖排（成员/任务/频道）
  //   collapsed = false：完整 panel（默认 280px 宽，可拖动 resize 320~520px）
  // 默认折叠：让 CEO chat / SpotlightArea 区域占满中央，right panel 只露图标条。
  const [collapsed, setCollapsed] = useState(true);
  // 展开态宽度可拖动（260~520px，默认 280px）
  const PANEL_MIN_WIDTH = 260;
  const PANEL_MAX_WIDTH = 520;
  const PANEL_DEFAULT_WIDTH = 280;
  const PANEL_COLLAPSED_WIDTH = 44;
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onHandleMouseDown = useCallback((e: React.MouseEvent) => {
    dragRef.current = { startX: e.clientX, startWidth: width };
    const onMove = (ev: MouseEvent) => {
      if (!dragRef.current) return;
      // 拖手柄在左侧：向左拖 = 加宽，向右拖 = 收窄
      const delta = dragRef.current.startX - ev.clientX;
      const next = Math.max(
        PANEL_MIN_WIDTH,
        Math.min(PANEL_MAX_WIDTH, dragRef.current.startWidth + delta),
      );
      setWidth(next);
      if (next < 240) {
        setCollapsed(true);
        dragRef.current = null;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }
    };
    const onUp = () => {
      dragRef.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [width]);
  const dispatch = useAppDispatch();
  const employees = useAppSelector(selectAllEmployees);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const voice = useStageVoice();
  const taskQueue = useAppSelector(selectTaskQueue);
  // ⭐ fix-52 —— 派工条目（sidecar 事件投影；fix-39 后派工不再进 taskQueue）
  const dispatchItems = useAppSelector((s: RootState) => s.dispatch?.items ?? []);
  // ⭐ fix-52 —— 「进行中」的统一计数（派工 + 本地任务）。
  //   派工走 sidecar（fix-39 后不进 taskQueue）⇒ 旧角标只看 taskQueue 永远不亮。
  // ⭐ v1.0.38 —— 派工那半边改走 `countRunningDispatches`（**在途判据的唯一口径**，
  //   与本文件新增的「等待回报」徽章、员工 Tab 角标共用同一个实现）
  //   ⇒ 不再在本文件里就地写一遍 `status === 'running' || status === 'queued'`。
  const runningDispatchCount = countRunningDispatches(dispatchItems);
  const runningTaskQueueCount = taskQueue.filter((t) => t.status === 'running').length;
  const runningTotalCount = runningDispatchCount + runningTaskQueueCount;
  const activeScene = useAppSelector(selectActiveScene);
  const settings = useAppSelector((s) => s.settings.settings);
  // v1.0.30+ — CEO 会话列表从右栏「会话」tab 切换
  // （dropdown 已从 chat header 迁到这里；FE session id = BE clawdao:ceo:<id> .jsonl 文件）。
  const ceoSessions = useAppSelector(selectCeoChatSessions);
  const activeCeoSessionId = useAppSelector(selectActiveCeoSessionId);
  // 2026-09-08 — pinned ("置顶") sessions render in their own collapsible
  // group at the top; the rest stay in the plain list. Both preserves the
  // underlying newest-first order (filter is stable).
  const ceoPinnedIds = useAppSelector(selectCeoChatPinnedIds);
  const pinnedIdSet = useMemo(() => new Set(ceoPinnedIds), [ceoPinnedIds]);
  // 批注（2026-12-13 五次）—— 已归档的会话不进置顶 / 应用 / 任务三段，
  //   统一收进列表末尾的「已归档」区（默认折叠，可一键恢复）。
  const ceoArchivedIds = useAppSelector(selectCeoChatArchivedIds);
  const archivedIdSet = useMemo(() => new Set(ceoArchivedIds), [ceoArchivedIds]);
  // ⭐ v1.0.38 —— 「已派工、等员工回报」的 CEO 会话（琥珀徽章）。
  //   数据源 = `dispatch.items`（sidecar 事件投影）⇒ 回报到达后自动收敛
  //   ⇒ 切走再切回来仍然显示正确（不依赖任何组件内存状态）。
  const waitingDispatchByCeoKey = useMemo(
    () => buildWaitingDispatchMap(ceoSessions.map((s) => s.id), dispatchItems),
    [ceoSessions, dispatchItems],
  );
  // UI 改版 v5（2026-12-12 批注）—— 派工任务**跟随各自所属的 CEO 会话**显示，
  // 而不是全部集中成一块。`DispatchRow.sessionKey` 就是 CEO 会话 key
  // （`clawdao:ceo:<id>`）⇒ 可直接按行归属，不需要新的数据源。
  const dispatchesByCeoKey = useMemo(() => {
    const map = new Map<string, DispatchItem[]>();
    for (const it of dispatchItems) {
      const k = it.sessionKey;
      if (!k) continue;
      const bucket = map.get(k);
      if (bucket) bucket.push(it);
      else map.set(k, [it]);
    }
    return map;
  }, [dispatchItems]);
  // 应用 ↔ 会话 1 对 1：会话行要标出绑定的是哪个应用，用户一眼能认出
  // 「这是哪个应用的会话」。行是 map 里渲的，不能逐行调 selector hook ——
  // 一次性取列表再查表。
  const projects = useAppSelector((s: RootState) => s.project.projects);
  const projectNameById = useMemo(
    // 显式给 Map 泛型：`new Map(arr.map((p) => [p.id, p.name]))` 的元组
    // 推断会退化成 Map<unknown, unknown>，取出来渲染就报 not assignable。
    () => new Map<string, string>(projects.map((p) => [p.id, p.name])),
    [projects],
  );
  // v1.0.35+：path 是磁盘上的真身（localStorage 项目列表被清空后仍能用），
  // 用 path 反查项目名。找不到再 fallback 到 UUID。
  const projectByPath = useMemo(
    () => new Map<string, { id: string; name: string }>(
      projects.map((p) => [p.path, { id: p.id, name: p.name }]),
    ),
    [projects],
  );
  // 批注（2026-12-13）—— 「加一个会话搜索框吧，可以快速定位历史会话的位置」。
  // 纯前端过滤：按**展示名 + 绑定应用名**做不区分大小写的子串匹配；
  // 空查询 = 全量（与旧行为完全一致）。搜索只影响列表渲染，
  // registry 运行态监听仍走全量 `ceoSessions`，不受影响。
  const [sessionSearch, setSessionSearch] = useState('');
  const trimmedSearch = sessionSearch.trim().toLowerCase();
  // 批注（2026-12-13 五次）—— 归档会话**不参与**主列表的三段分组：
  //   先按 archivedIdSet 剔除，再套搜索词；归档区自己按同一套搜索词过滤
  //   （搜到已归档的会话也要能命中，否则用户以为「搜不到 = 丢了」）。
  const matchSearch = useMemo(() => {
    return (s: CeoChatSession) => {
      if (!trimmedSearch) return true;
      const projectNameOf = (x: CeoChatSession) =>
        x.projectPath
          ? projectByPath.get(x.projectPath)?.name ?? ''
          : x.projectId
            ? projectNameById.get(x.projectId) ?? ''
            : '';
      return (
        deriveCeoTitle(s).toLowerCase().includes(trimmedSearch) ||
        projectNameOf(s).toLowerCase().includes(trimmedSearch)
      );
    };
  }, [trimmedSearch, projectNameById, projectByPath]);
  const filteredCeoSessions = useMemo(
    () =>
      ceoSessions.filter((s) => !archivedIdSet.has(s.id) && matchSearch(s)),
    [ceoSessions, archivedIdSet, matchSearch],
  );
  const ceoArchivedSessions = useMemo(
    () => ceoSessions.filter((s) => archivedIdSet.has(s.id) && matchSearch(s)),
    [ceoSessions, archivedIdSet, matchSearch],
  );
  // 会话列的滚动容器（列底分区索引条要用它算「当前分区」+ 跳转）。
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedSessions = filteredCeoSessions.filter((s) => pinnedIdSet.has(s.id));
  const unpinnedSessions = filteredCeoSessions.filter((s) => !pinnedIdSet.has(s.id));
  // 批注（2026-12-13 二次）——「序号在新建会话的时候写死到会话里」：
  // 新建会话在 `ceoChat.slice` 的 `createSession` prepare 里就分好序号并落盘
  // （localStorage `clawdao.ceoChat.ordinals.v1`，键 = 会话 id）⇒ 不随列表
  // 顺序漂移；旧会话 / 磁盘恢复的行没有写死序号 ⇒ 退回按当前展示顺序编号
  // （批注明确允许「旧的会话，可以随机，也可以留空」）。
  const ceoOrdinalById = new Map<string, number>();
  [...pinnedSessions, ...unpinnedSessions].forEach((s, i) =>
    ceoOrdinalById.set(s.id, s.ordinal ?? i + 1));
  // 批注（2026-12-13 二次）——「除了置顶会话（改成 置顶 吧），下面添加分组，
  //   类似「员工」页面有 任务 等分类，方便区分查看」。
  //   ⇒ 未置顶会话按**绑定应用**分组（`projectPath` / `projectId` 是既有字段，
  //     与「应用 ↔ 会话 1 对 1」同源），没绑应用的落「任务」区 ——
  //     与员工页 置顶 / 应用 / 任务 同一套语言。
  // 批注（2026-12-13 三次）—— 分组带上 projectId / projectPath：
  //   分组头上的「+」要按这个应用建一条**绑定该应用**的 CEO 会话。
  type CeoProjectGroup = {
    key: string;
    name: string;
    projectId: string | null;
    projectPath: string | null;
    sessions: CeoChatSession[];
  };
  const ceoProjectGroups = (() => {
    const groups = new Map<string, CeoProjectGroup>();
    const loose: CeoChatSession[] = [];
    for (const s of unpinnedSessions) {
      const name = s.projectPath
        ? projectByPath.get(s.projectPath)?.name ?? null
        : s.projectId
          ? projectNameById.get(s.projectId) ?? null
          : null;
      const key = s.projectPath ?? s.projectId ?? null;
      if (!name || !key) {
        loose.push(s);
        continue;
      }
      // 绑定用：优先按 path 反查注册表里的项目 id（真身），否则退回会话
      // 自带的 projectId（UUID 兜底，老 row 可能失效但不阻塞创建）。
      const projectId =
        s.projectPath
          ? projectByPath.get(s.projectPath)?.id ?? s.projectId ?? null
          : s.projectId ?? null;
      const bucket = groups.get(key);
      if (bucket) bucket.sessions.push(s);
      else
        groups.set(key, {
          key,
          name,
          projectId,
          projectPath: s.projectPath ?? null,
          sessions: [s],
        });
    }
    return { groups: [...groups.values()], loose };
  })();
  // ⭐ 批注（2026-12-13 七次）——「置顶应用」在老板页过去同样「点了没响应」：
  //   它 dispatch 的是 `project.pinned`，而老板页分组只看会话绑定、不看 pinned。
  //   ⇒ 按员工页同一口径分桶：置顶应用的分组进「置顶」区（排在置顶会话之后），
  //     其余留在「应用」区；两桶各自保持原有顺序（不重排，只分桶）。
  const { pinned: ceoPinnedProjectGroups, unpinned: ceoUnpinnedProjectGroups } =
    partitionGroupsByPin(ceoProjectGroups.groups, projects);
  // ⭐ 批注（2026-12-13 九次）—— 列底分区索引条的清单：按**内容顺序**
  //   （置顶 → 应用 → 任务 → 已归档）⇒ 已归档自然落在最底那一行。
  //   只登记**当前真实存在**的分区（空分区不占位，避免「点了没东西」）。
  const bossSectionIndex = [
    pinnedSessions.length + ceoPinnedProjectGroups.length > 0
      ? { key: 'pinned', label: '置顶', count: pinnedSessions.length + ceoPinnedProjectGroups.length }
      : null,
    ceoUnpinnedProjectGroups.length > 0
      ? { key: 'apps', label: '应用', count: ceoUnpinnedProjectGroups.length }
      : null,
    ceoProjectGroups.loose.length > 0
      ? { key: 'tasks', label: '任务', count: ceoProjectGroups.loose.length }
      : null,
    ceoArchivedSessions.length > 0
      ? { key: 'archived', label: '归档', count: ceoArchivedSessions.length }
      : null,
  ].filter((x): x is { key: string; label: string; count: number } => Boolean(x));

  // 批注（2026-12-13 三次）——「为 <应用> 创建新会话」（应用分组头上的 +）。
  //   与 ceo-chat 的 bindSessionProject 同一条链路：Redux 绑定 + sidecar
  //   `sessions/ceo/session-projects.json` 落盘（失败只 warn，不阻塞 UI）。
  //   createSession 的 prepare 里生成 id（action.payload.id）并自动激活。
  const createCeoSessionForProject = useCallback(
    (group: { projectId: string | null; projectPath: string | null }) => {
      const action = dispatch(createCeoSession(undefined));
      const newId = (action.payload as { id: string }).id;
      const { projectId, projectPath } = group;
      if (projectId || projectPath) {
        dispatch(setCeoSessionProject({ sessionId: newId, projectId, projectPath }));
        void setSessionProject(
          toCeoSessionKey(newId),
          projectId ?? '',
          projectPath ?? undefined,
        ).catch((err: unknown) =>
          console.warn('[right-panel] persist session project failed:', err),
        );
      }
    },
    [dispatch],
  );
  // 应用分组的折叠状态（与员工页 SessionSidebar 的项目折叠同一语义），
  // localStorage 持久化 ⇒ 重启后仍记住折叠了哪些应用分组。
  const CEO_GROUP_COLLAPSE_KEY = 'clawdao.ceoChat.projectGroupsCollapsed.v1';
  const [collapsedCeoGroupKeys, setCollapsedCeoGroupKeys] = useState<Set<string>>(
    () => {
      try {
        const raw = localStorage.getItem(CEO_GROUP_COLLAPSE_KEY);
        const arr = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(
          Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [],
        );
      } catch {
        return new Set();
      }
    },
  );
  const toggleCeoGroupCollapsed = useCallback((key: string) => {
    setCollapsedCeoGroupKeys((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(CEO_GROUP_COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // ignore — 折叠退化为本次会话内有效
      }
      return next;
    });
  }, []);
  // 批注（2026-12-12 二次）——「让派工任务可折叠吧」。
  //   折叠粒度 = **单条 CEO 会话的派工块**（不是全列一起收），所以用 id 集合；
  //   与置顶分组同样持久化，避免每次重开都要重新收一遍。
  const DISPATCH_COLLAPSE_KEY = 'clawdao.ceoChat.dispatchCollapsed.v1';
  const [collapsedDispatchSessionIds, setCollapsedDispatchSessionIds] = useState<Set<string>>(
    () => {
      try {
        const raw = localStorage.getItem(DISPATCH_COLLAPSE_KEY);
        const arr = raw ? (JSON.parse(raw) as unknown) : [];
        return new Set(
          Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [],
        );
      } catch {
        return new Set();
      }
    },
  );
  const toggleDispatchCollapsed = useCallback((sessionId: string) => {
    setCollapsedDispatchSessionIds((cur) => {
      const next = new Set(cur);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      try {
        localStorage.setItem(DISPATCH_COLLAPSE_KEY, JSON.stringify([...next]));
      } catch {
        // ignore — 折叠退化为本次会话内有效
      }
      return next;
    });
  }, []);
  // ponytail: v1.0.32 — which CEO sessions are mid-turn.
  // RightPanel needs this so each row can pulse + show a running
  // badge (用户报告：会话在运行中但列表项没动效，看不出哪个
  // 还在激活)。`useState` keeps the rendered list in sync;
  // `useEffect` wires the registry's global subscribe to a
  // re-render. Cross-filtered against the CEO session ids from
  // `ceoChat.slice` so SessionPanel-only tasks can't leak into
  // the CEO session row badge (figure 1 in the 2026-09-07 review).
  const refreshProcessingIds = useCallback((): Set<string> => {
    // ⭐⭐ v1.0.33 / fix-40 —— 判据从 `listActiveSessions()`
    // （读 `entry.isProcessing`）换成「**这个会话有没有活着的 CEO 占位**」。
    //
    // ⚠️⚠️ 为什么必须换（用户 2026-10-28 19:34 截图实锤）：
    //   `entry.isProcessing` **只能**被 `finish()` 置 false，而 `finish()`
    //   有多条调用路径 ⇒ 一旦哪条漏了 ⇒ 状态**永久**停在 true
    //   ⇒ 右栏「运行中」永不消失、停止按钮空转（用户原话「无法停止」）。
    //   「有没有活着的占位」是**回合本身的直接证据** —— 回合结束必然清占位。
    //
    // ⭐ 而且它与 CEO 面板（`useCeoChat`）**同源** ——
    //   fix-38 的教训：「同一份真相源被漏掉一处」⇒ 两处显示不一致
    //   ⇒ 用户看到「一边说在跑、一边说没在跑」⇒ 以为卡死。
    const next = new Set<string>();
    for (const s of ceoSessions) {
      if (chatTaskRegistry.hasLivePlaceholder(s.id, CEO_MODULE_KEY)) next.add(s.id);
    }
    return next;
  }, [ceoSessions]);
  const [processingSessionIds, setProcessingSessionIds] = useState<Set<string>>(
    refreshProcessingIds,
  );
  useEffect(() => {
    setProcessingSessionIds(refreshProcessingIds());
    return chatTaskRegistry.subscribeAll(() => {
      setProcessingSessionIds(refreshProcessingIds());
    });
  }, [refreshProcessingIds]);
  // 会话重命名 inline 编辑态——单行（只允许改一个会话），Enter/blur 提交，Esc 取消。
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  // ⭐ v1.0.34 — 正在删除的会话 id（行内 spinner + 禁用按钮 + 防重复点击）。
  //   ⚠️ 用户点下去**立刻**置位：这是「点了没反应」最直接的解药 —— 即使后面
  //   请求挂住，行内也已经看得见状态（失败则由 toast + console.error 兜住）。
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);

  // ⭐ v1.0.33 / fix-36 —— 重命名的**唯一**提交口。
  //   两件事，缺一不可：
  //   ① 更新内存（Redux）⇒ 列表**立刻**显示新名字；
  //   ② 写回 sidecar（SDK 的 `session_info` 条目）⇒ **重启后名字还在**。
  //      此前**只有 ①** ⇒ 改完名一重启就丢（`ceoChat` 早已不写 localStorage，
  //      内存里那份是唯一副本 ⇒ 等于改名功能只有「本次运行有效」）。
  const commitRename = useCallback((sessionId: string, title: string) => {
    const next = title.trim();
    setRenamingSessionId(null);
    setRenameDraft('');
    if (!next) return;
    dispatch(renameCeoSession({ id: sessionId, title: next }));
    void persistCeoSessionName(sessionId, next);
  }, [dispatch]);

  const cancelRename = useCallback(() => {
    setRenamingSessionId(null);
    setRenameDraft('');
  }, []);

  // ⭐⭐ v1.0.34 / plan 092 W2 —— 「成员」列表的数据是**后端真相**，
  //   但 redux 里那份是**快照** ⇒ 必须会刷新，否则「建成功了却看不见」。
  //
  //   ① 选中组织（老行为）
  useEffect(() => {
    if (!currentOrg && organizations.length > 0) {
      dispatch(setCurrentOrg(organizations[0]));
    }
  }, [dispatch, currentOrg, organizations]);

  //   ② 「成员」Tab **每次切进来都重拉一次**。
  //
  // ⚠️ 为什么（真机 2026-11-05）：CEO 在对话里建的员工走的是**裸 invoke**
  //   （`createEmployeeBridge` 绕过了 redux thunk）⇒ redux 里没有它
  //   ⇒ 右侧「成员」列表**永远看不到**（真机：库里明明有那一行）。
  //   ⇒ 建员工成功后已主动刷新一次（`createEmployeeBridge`），这里是**兜底**：
  //      任何别的路径建的员工，切一下 tab 也能看到。
  //
  // ⚠️ 依赖里**不许**放 `employees.length` —— 否则 fetch → items 变 → 依赖变
  //   → 再 fetch ⇒ 无限循环。
  useEffect(() => {
    // UI 改版 v4：members 变体（直播组织弹窗）挂载时同样要拉员工列表；
    // session-list 变体不需要成员数据，跳过。dock 保持原 tab 触发逻辑。
    if (variant === 'session-list') return;
    if (variant === 'dock' && activeTab !== 'members') return;
    const org = currentOrg ?? organizations[0];
    if (!org) return;
    void dispatch(fetchEmployees(org.id));
  }, [dispatch, activeTab, currentOrg?.id, organizations, variant]);

  // Inline rename state
  const [editingNameId, setEditingNameId] = useState<string | null>(null);
  const [editingNameValue, setEditingNameValue] = useState('');
  // Stage settings modal state
  const [editingSettingsId, setEditingSettingsId] = useState<string | null>(null);

  // Track overlay visibility per employee
  const [overlayVisible, setOverlayVisible] = useState<Set<string>>(new Set());
  // Employee creation modal
  const [creatingEmployee, setCreatingEmployee] = useState(false);

  const handleMemberClick = useCallback(
    (id: string) => {
      dispatch(spotlightSet(id));
      voice.setVoiceTarget(id);

      // Audio beep simulation
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = ctx.createOscillator();
      osc.frequency.value = 800;
      osc.connect(ctx.destination);
      osc.start();
      setTimeout(() => {
        osc.stop();
        ctx.close();
      }, 100);
    },
    [dispatch, voice]
  );

  // Director (CEO) click: clear spotlight, set voice target to CEO
  const handleDirectorClick = useCallback(
    (_id: string) => {
      dispatch(spotlightSet(null));
      voice.setVoiceTarget(null);

      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = ctx.createOscillator();
      osc.frequency.value = 600;
      osc.connect(ctx.destination);
      osc.start();
      setTimeout(() => {
        osc.stop();
        ctx.close();
      }, 100);
    },
    [dispatch, voice]
  );

  // ── Character panel replica actions ──────────────────────────────────

  // v1.0.33 / plan 052 D-6：成员 Tab 的主入口改为「员工模板 / 组织编排」
  // 两个弹窗（见 renderMembers）。这里保留的 handleAddCharacter 是
  // 「不想从模板建、直接手搓空白员工」的逃生口，由 EmployeeTemplateLibraryModal
  // 头部的「从空白创建」按钮调用 —— 不再挂在主按钮位上。
  const handleAddCharacter = useCallback(() => {
    setCreatingEmployee(true);
  }, []);

  const handleToggleOverlay = useCallback(async (empId: string) => {
    try {
      const visible = await invoke<boolean>('toggle_character_overlay', { charId: empId });
      if (visible) {
        const emp = employees.find((e) => e.id === empId);
        if (!emp) return;
        const type = emp.avatarType || 'none';
        const modelUrl = emp.avatarModelFilePath || emp.avatarModelUrl || '';
        const bgUrl = activeScene?.background || '';

        await invoke('show_character_overlay', { charId: empId });
        await invoke('set_character_avatar_state', {
          charId: empId,
          avatarType: type,
          modelUrl,
          backgroundUrl: bgUrl,
        });
        await emitTo({ kind: 'WebviewWindow', label: `overlay-${empId}` }, 'avatar:state', {
          avatarType: type,
          modelUrl,
          backgroundUrl: bgUrl,
          avatarParams: emp.avatarParams,
          charId: empId,
        });
        setOverlayVisible((prev) => new Set(prev).add(empId));
      } else {
        setOverlayVisible((prev) => {
          const next = new Set(prev);
          next.delete(empId);
          return next;
        });
      }
    } catch (err) {
      console.error('[RightPanel] Toggle overlay failed:', err);
    }
  }, [employees]);

  const handleOpenSettings = useCallback((empId: string) => {
    setEditingSettingsId(empId);
  }, []);

  const handleStartEditName = useCallback((empId: string, name: string) => {
    setEditingNameId(empId);
    setEditingNameValue(name);
  }, []);

  const handleSaveName = useCallback(() => {
    if (editingNameId && editingNameValue.trim()) {
      dispatch(updateEmployee({ id: editingNameId, name: editingNameValue.trim() }));
    }
    setEditingNameId(null);
    setEditingNameValue('');
  }, [editingNameId, editingNameValue, dispatch]);

  const handleDelete = useCallback(async (empId: string) => {
    const confirmed = await safeConfirm('确定要删除该员工吗？', { title: '删除确认', kind: 'danger' });
    if (confirmed) {
      // Find employee before deletion so we can clean up settings.characters by name
      const emp = employees.find((e) => e.id === empId);
      try {
        await dispatch(deleteEmployee(empId)).unwrap();
        // Also remove matching character from settings.characters to prevent
        // re-creation on next reload (App.tsx migration code).
        if (emp && settings?.characters?.length) {
          const filtered = settings.characters.filter((c) => c.name !== emp.name);
          if (filtered.length !== settings.characters.length) {
            // ⭐ v1.0.37 / plan 150：改 redux（UI 立刻反映）**并**触发自动落盘。
            //   旧写法 `persistSettings({...settings, characters: filtered})` 是
            //   拿 render 期的**旧快照**整份写回磁盘 ⇒ 会把用户在别处改过的
            //   所有设置一起回滚（见 plan 150 §6 单列项）。
            dispatch(updateSettings({ characters: filtered }));
          }
        }
      } catch (err: any) {
        alert('删除失败: ' + (err?.message || String(err)));
      }
    }
  }, [dispatch, employees, settings]);

  const renderMembers = () => (
    <div className="space-y-1">
      {/* 新员工入口（v1.0.33 / plan 052 D-6）
       *
       * ⚠️ 2026-10-11 第四轮：原为单个「新建员工」按钮直接弹
       * CharacterSettingsModal 的创建模式。改为两个并排按钮：
       *   · 员工模板  → 模板库弹窗（选模板建人，默认路径）
       *   · 组织编排  → 组织画布弹窗
       * 左侧导航一个 tab 都不加 —— 这两个弹窗是纯增量的第二入口。 */}
      <div className="flex gap-1.5 mb-2">
        <button
          onClick={() => setTemplateModalOpen(true)}
          className="flex-1 flex items-center justify-center gap-1.5 px-2 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity"
        >
          <ClipboardDocumentListIcon className="w-4 h-4" />
          员工模板
        </button>
        <button
          onClick={() => setOrgModalOpen(true)}
          className="flex-1 flex items-center justify-center gap-1.5 px-2 py-2 bg-claude-surfaceInset border border-claude-border text-claude-text rounded-lg text-sm font-medium hover:bg-claude-surfaceMuted transition-colors"
          title="组织编排"
        >
          <UsersIcon className="w-4 h-4" />
          组织编排
        </button>
      </div>

      {/* Employee list (includes CEO director if exists) */}
      {employees.length === 0 ? (
        <div className="text-center py-8 text-claude-textSecondary text-sm">
          暂无员工，请先新建员工
        </div>
      ) : (
        employees.map((emp) => {
          const isVoiceTarget = voice.voiceTarget === emp.id;
          const isDirector = emp.role === 'director' || emp.title?.toLowerCase() === 'ceo';
          const pendingTaskCount = taskQueue.filter(
            (t) => t.assigneeId === emp.id && (t.status === 'pending' || t.status === 'running')
          ).length;
          // ⭐ fix-52 —— 派工不再进 taskQueue ⇒ 成员行必须单独数它。
          // ⭐ v1.0.38 —— 在途判据走 `isRunningDispatch`（唯一口径）
          //   ⇒ 与员工 Tab 角标 / 任务 Tab 计数 / 会话行「等待回报」徽章一致。
          const runningDispatchForEmp = dispatchItems.filter(
            (d) => d.employeeId === emp.id && isRunningDispatch(d),
          ).length;
          const runningBadgeCount = pendingTaskCount + runningDispatchForEmp;
          return (
            <div
              key={emp.id}
              className={`rounded-lg transition-colors ${
                isVoiceTarget ? 'bg-claude-accent/5 ring-1 ring-claude-accent/30' : ''
              }`}
            >
              {/* Main row — click to spotlight (CEO clears spotlight) */}
              <button
                onClick={() => isDirector ? handleDirectorClick(emp.id) : handleMemberClick(emp.id)}
                className="w-full flex items-center gap-3 px-3 py-2 text-left"
              >
                <div className="relative">
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold ${
                    isDirector
                      ? 'bg-claude-accent/20 text-claude-accent'
                      : 'bg-claude-accent/10 text-claude-accent'
                  }`}>
                    {emp.name.charAt(0).toUpperCase()}
                  </div>
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-claude-surface ${
                      emp.status === 'working' || emp.status === 'ready'
                        ? 'bg-green-500'
                        : emp.status === 'idle'
                          ? 'bg-yellow-500'
                          : 'bg-gray-500'
                    }`}
                  />
                </div>
                <div className="flex-1 min-w-0">
                  {editingNameId === emp.id ? (
                    <input
                      type="text"
                      value={editingNameValue}
                      onChange={(e) => setEditingNameValue(e.target.value)}
                      onBlur={handleSaveName}
                      onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                      className="w-full bg-claude-bg border border-claude-border rounded px-1 py-0.5 text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <div className="text-sm font-medium text-claude-text truncate">
                      {emp.name}
                    </div>
                  )}
                  <div className="text-xs text-claude-textSecondary truncate">
                    {isDirector ? 'CEO' : (emp.title || emp.role)}
                  </div>
                </div>
                {runningBadgeCount > 0 && (
                  <span
                    className="text-[10px] text-white px-1.5 py-0.5 bg-red-500 rounded-full min-w-[18px] text-center"
                    title={`${runningDispatchForEmp} 个派工 + ${pendingTaskCount} 个本地任务进行中`}
                  >
                    {runningBadgeCount}
                  </span>
                )}
                {isVoiceTarget && (
                  <span className="text-[10px] text-claude-accent px-1.5 py-0.5 bg-claude-accent/10 rounded">
                    语音目标
                  </span>
                )}
                {isDirector && (
                  <span className="text-[10px] text-claude-accent px-1.5 py-0.5 bg-claude-accent/10 rounded">
                    CEO
                  </span>
                )}
              </button>

              {/* Icon buttons — director cannot be deleted */}
              <div className="flex items-center gap-0.5 px-3 pb-1.5">
                <button
                  onClick={(e) => { e.stopPropagation(); handleToggleOverlay(emp.id); }}
                  className={`w-6 h-6 rounded flex items-center justify-center transition-colors ${
                    overlayVisible.has(emp.id)
                      ? 'bg-claude-accent/20 text-claude-accent'
                      : 'text-claude-textSecondary hover:text-claude-accent hover:bg-claude-accent/10'
                  }`}
                  title={overlayVisible.has(emp.id) ? '浮层中' : '浮层显示'}
                >
                  <WindowIcon className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleOpenSettings(emp.id); }}
                  className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:text-claude-accent hover:bg-claude-accent/10 transition-colors"
                  title="设置"
                >
                  <Cog6ToothIcon className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleStartEditName(emp.id, emp.name); }}
                  className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:text-claude-accent hover:bg-claude-accent/10 transition-colors"
                  title="编辑"
                >
                  <PencilIcon className="w-3.5 h-3.5" />
                </button>
                {!isDirector && (
                  <button
                    onClick={(e) => { e.stopPropagation(); handleDelete(emp.id); }}
                    className="w-6 h-6 rounded flex items-center justify-center text-claude-textSecondary hover:text-red-400 hover:bg-red-400/10 transition-colors"
                    title="删除"
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  const getAssigneeName = useCallback((assigneeId: string) => {
    const emp = employees.find((e: any) => e.id === assigneeId);
    return emp?.name || assigneeId.slice(0, 8);
  }, [employees]);

  const getPriorityColor = (p: string) => {
    switch (p) {
      case 'high':   return 'text-red-500 border-red-500/30';
      case 'normal': return 'text-claude-textSecondary border-claude-border';
      case 'low':    return 'text-green-500 border-green-500/30';
      default:       return 'text-claude-textSecondary border-claude-border';
    }
  };

  const getPriorityLabel = (p: string) => {
    switch (p) {
      case 'high':   return '高';
      case 'normal': return '中';
      case 'low':    return '低';
      default:       return p;
    }
  };

  // ⭐⭐⭐ v1.0.39 —— 「切到员工页」的**唯一机制**（窗口事件；注册点 `app/windowNavigation.ts`）。
  //
  // 真机 2026-12-11（用户批注 1「点击无响应」）：旧实现只发 `session:activated`
  // 给主窗口；那个事件丢了 / 目标窗口不对 ⇒ **视图不切、用户看不到任何变化**
  // ⇒ 「点了没反应」。（同类问题 v1.0.38 已在「整理面板」上修过一次。）
  // ⇒ 现在同窗口直接走窗口导航事件，Tauri 事件只留作**跨窗口兜底**。
  const navigateToSessions = useCallback(() => requestNavigateToSessions(), []);

  /** 选中会话（本地）+ 跨窗口兜底（Tauri 事件）。 */
  const activateSession = useCallback(
    (sessionId: string) => {
      void dispatch(switchActiveSession(sessionId));
      // 跨窗口兜底（右栏不在主窗口时，也能把主窗口带过去）。
      emitTo({ kind: 'WebviewWindow', label: 'main' }, 'session:activated', { sessionId }).catch(() => {});
    },
    [dispatch],
  );

  const handleViewSession = useCallback(
    (sessionId: string) => {
      viewTaskSession(sessionId, {
        switchSession: activateSession,
        navigateToSessions,
      });
    },
    [activateSession, navigateToSessions],
  );

  /**
   * ⭐ v1.0.33 / fix-52 —— 点派工条目 → 打开**员工会话**。
   *
   * ⚠️ 必须 `ensureSessionLoaded`：员工会话可能是 sidecar 建的，
   *   前端 Redux 里还没有这条记录 ⇒ 直接 switch 会得到空白面板。
   *
   * ⭐⭐ v1.0.39（真机 2026-12-11 21:13，用户批注 1「点击无响应」）——
   *   逻辑已抽到 `dispatchTaskActions.ts`（可单测），这里只负责接线：
   *   ① **先切视图、再补数据**；
   *   ② **缺 `employeeSessionKey` 不再静默** —— 给可见提示。
   */
  const handleOpenDispatch = useCallback(
    async (item: DispatchItem) => {
      await openDispatchTaskSession(item, {
        switchSession: activateSession,
        ensureLoaded: async (arg) => {
          await dispatch(ensureSessionLoaded(arg)).unwrap();
        },
        navigateToSessions,
        notify: showAppToast,
      });
    },
    [dispatch, activateSession, navigateToSessions],
  );

  /**
   * UI 改版 v4 —— 派工条目列表（逻辑与 renderTasks 内原派工段完全一致，未改一行）。
   * 抽成函数仅为让「session-list」变体能在 CEO 会话下方整块复用同一份派工 UI。
   *
   * @param opts.hideCaption 会话列里由外层的「派工任务 (N)」标题接管，
   *   隐藏原有的「派工 · 来自 CEO」小标题，避免两层标题叠在一起。
   *   不传时行为与原来完全一致（任务 Tab 仍显示该小标题）。
   */
  const renderDispatchItems = (opts?: { hideCaption?: boolean; items?: DispatchItem[] }) => {
    // UI 改版 v5 —— 会话列按「归属会话」把派工切成若干小组，逐组复用同一份 UI；
    // 不传 `items` 时仍取全量 ⇒ 任务 Tab / dock 路径行为不变。
    const items = opts?.items ?? dispatchItems;
    return items.length > 0 && (
      <div className="space-y-1.5">
        {!opts?.hideCaption && (
          <div className="text-[10px] text-claude-textTertiary tracking-wide">派工 · 来自 CEO</div>
        )}
        {items.map((item) => (
          <DispatchItemCard
            key={item.dispatchId}
            item={item}
            onOpen={(it) => void handleOpenDispatch(it)}
          />
        ))}
      </div>
    );
  };

  const renderTasks = () => (
    <div className="space-y-2">
      {/* Header + clear button */}
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs text-claude-textSecondary">
          {(runningTotalCount > 0) && (
            <span className="text-blue-500">
              {runningTotalCount} 进行中 ·{' '}
            </span>
          )}
          共 {dispatchItems.length + taskQueue.length} 项
        </span>
        {(taskQueue.some((t) => t.status === 'done' || t.status === 'failed') ||
          dispatchItems.some((d) => d.status === 'done' || d.status === 'failed')) && (
          <button
            onClick={() => {
              dispatch(clearCompletedTasks());
              dispatch(clearFinishedDispatches());
            }}
            className="text-xs text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            清除已完成
          </button>
        )}
      </div>

      {renderDispatchItems()}

      {dispatchItems.length === 0 && taskQueue.length === 0 ? (
        <div className="text-center py-8 text-claude-textSecondary text-sm">
          暂无任务
        </div>
      ) : (
        <>
          {taskQueue.length > 0 && dispatchItems.length > 0 && (
            <div className="text-[10px] text-claude-textTertiary tracking-wide pt-2">
              本地任务 · 应用安装 / 定时任务
            </div>
          )}
          {taskQueue.map((task) => {
          const statusCfg = STATUS_CONFIG[task.status] || STATUS_CONFIG.pending;
          const isExpanded = expandedTaskId === task.id;
          const hasDetail = task.executionLogs.length > 0 || task.result || task.error || task.sessionId;

          return (
            <div key={task.id}>
              {/* Task card */}
              <button
                onClick={() => {
                  if (hasDetail) {
                    setExpandedTaskId(isExpanded ? null : task.id);
                  }
                }}
                className={`w-full bg-claude-surfaceInset rounded-lg px-3 py-2.5 border text-left transition-colors ${
                  isExpanded
                    ? 'border-claude-accent/40'
                    : 'border-claude-border hover:border-claude-accent/20'
                }`}
              >
                <div className="flex items-start gap-2">
                  {/* Status icon */}
                  <span className={`text-sm mt-0.5 ${statusCfg.color}`}>
                    {task.status === 'running' ? (
                      <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-pulse mt-1.5" />
                    ) : (
                      statusCfg.icon
                    )}
                  </span>

                  {/* Content */}
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-claude-text truncate">{task.content}</div>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-xs text-claude-textSecondary">
                        {getAssigneeName(task.assigneeId)}
                      </span>
                      <span className={`text-[10px] px-1 rounded border ${getPriorityColor(task.priority)}`}>
                        {getPriorityLabel(task.priority)}
                      </span>
                      <span className={`text-[10px] ${statusCfg.color}`}>
                        {statusCfg.label}
                      </span>
                    </div>
                  </div>

                  {/* Expand indicator */}
                  {hasDetail && (
                    <span className="text-xs text-claude-textSecondary mt-0.5">
                      {isExpanded ? '▲' : '▼'}
                    </span>
                  )}
                </div>
              </button>

              {/* Expanded detail panel */}
              {isExpanded && (
                <div className="bg-claude-bg border border-claude-border/50 rounded-b-lg px-3 py-2 -mt-1 mb-0 space-y-2 text-xs">
                  {/* Metadata */}
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-claude-textSecondary">
                    <span>ID: {task.id}</span>
                    {task.startedAt && <span>开始: {new Date(task.startedAt).toLocaleTimeString()}</span>}
                    {task.completedAt && <span>完成: {new Date(task.completedAt).toLocaleTimeString()}</span>}
                    {task.dependsOn.length > 0 && <span>依赖: {task.dependsOn.length} 项</span>}
                    {task.sessionId && (
                      <button
                        onClick={() => handleViewSession(task.sessionId!)}
                        className="text-claude-accent hover:underline text-left"
                      >
                        查看执行过程 →
                      </button>
                    )}
                  </div>

                  {/* Execution logs */}
                  {task.executionLogs.length > 0 && (
                    <div>
                      <div className="text-claude-textSecondary mb-1 font-medium">执行日志</div>
                      <div className="max-h-36 overflow-y-auto space-y-0.5 bg-claude-surfaceInset/50 rounded p-1.5">
                        {task.executionLogs.map((log, i) => (
                          <div key={i} className="flex gap-1.5 text-[11px] leading-relaxed">
                            <span className="text-claude-textSecondary shrink-0">
                              {new Date(log.timestamp).toLocaleTimeString()}
                            </span>
                            <span className={
                              log.level === 'error' ? 'text-red-500' :
                              log.level === 'warn' ? 'text-yellow-500' :
                              'text-claude-text'
                            }>
                              {log.message}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Result */}
                  {task.result && (
                    <div>
                      <span className="text-claude-textSecondary font-medium">结果: </span>
                      <span className="text-green-500">{task.result.slice(0, 200)}{task.result.length > 200 ? '...' : ''}</span>
                    </div>
                  )}

                  {/* Error */}
                  {task.error && (
                    <div>
                      <span className="text-claude-textSecondary font-medium">错误: </span>
                      <span className="text-red-500">{task.error}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
          })}
        </>
      )}
    </div>
  );

  const renderChannels = () => (
    <div className="space-y-2">
      {employees.map((emp) => (
        <div
          key={emp.id}
          className="bg-claude-surfaceInset rounded-lg p-3 border border-claude-border"
        >
          <div className="flex items-center gap-2 mb-2">
            <div className="w-7 h-7 rounded-full bg-claude-accent/10 flex items-center justify-center text-xs font-medium text-claude-accent">
              {emp.name.charAt(0).toUpperCase()}
            </div>
            <span className="text-sm font-medium text-claude-text">{emp.name}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {emp.channels && emp.channels.length > 0 ? (
              emp.channels.map((ch: IMChannel) => {
                const config = IM_PLATFORM_CONFIGS.find((c) => c.type === ch.type);
                const isConnected = ch.status === 'connected';
                return (
                  <span
                    key={ch.type}
                    className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${
                      isConnected
                        ? 'bg-green-500/10 text-green-500'
                        : ch.enabled
                        ? 'bg-yellow-500/10 text-yellow-500'
                        : 'bg-gray-500/10 text-gray-500'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-green-500' : 'bg-gray-500'}`} />
                    {config?.name || ch.type}
                  </span>
                );
              })
            ) : (
              <span className="text-xs text-claude-textSecondary">未配置 IM 频道</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );

  // 2026-09-08 — 置顶重构：行渲染抽成共享函数，置顶组与普通列表共用
  // 同一份 JSX（双份拷贝会漂移）；列表按 pinned/unpinned 分组渲染。
  // v1.0.30+ — CEO 会话列表。每条对应一个 .jsonl 文件
  // （`sessions/ceo/<id>.jsonl`，key = `clawdao:ceo:<id>`）。
  const renderSessionRow = (s: CeoChatSession) => {
    const isActive = s.id === activeCeoSessionId;
    const isRenaming = renamingSessionId === s.id;
    // ponytail: v1.0.32 — running badge. The
    // `processingSessionIds` set is rebuilt on every
    // chatTaskRegistry subscribeAll notification; a
    // session shows the pulse while the registry's
    // `isProcessing(sessionId)` is true (i.e. while
    // useCeoChat is mid-turn for that session).
    const isRunning = processingSessionIds.has(s.id);
    // ⭐ v1.0.34 — 这一行的删除请求正在飞（行内 spinner + 按钮 disabled）。
    const isDeleting = deletingSessionId === s.id;
    // ⭐ v1.0.33 / fix-36 —— 展示名的**唯一**真相源。
    //   `customTitle`（用户起的名）优先 ⇒ 用户改完名**看得见变化**。
    const displayTitle = deriveCeoTitle(s);
    // 2026-09-08 — pin state for this row (置顶 bookmark).
    const isPinned = ceoPinnedIds.includes(s.id);
    return (
      <CeoSessionRow
        key={s.id}
        session={s}
        displayTitle={displayTitle}
        isActive={isActive}
        isRunning={isRunning}
        ordinal={ceoOrdinalById.get(s.id)}
        waitingDispatches={waitingDispatchByCeoKey.get(toCeoSessionKey(s.id))}
        isPinned={isPinned}
        isRenaming={isRenaming}
        isDeleting={isDeleting}
        renameDraft={renameDraft}
        onRenameDraftChange={setRenameDraft}
        onStartRename={() => {
          // 2026-09-08 — prefill the input with the title the
          // row actually SHOWS (derived from the first user
          // message). Restored rows carry `s.title === ''`
          // (disk rows have no session_info name), which used
          // to open an empty input.
          setRenameDraft(displayTitle);
          setRenamingSessionId(s.id);
        }}
        onCancelRename={cancelRename}
        onCommitRename={(title) => commitRename(s.id, title)}
        onSelect={() => dispatch(setCeoActiveSession(s.id))}
        archived={archivedIdSet.has(s.id)}
        onArchive={() => {
          // 批注（2026-12-13 五次）—— 归档的是**这条会话**（磁盘上还在）：
          //   dispatch 管内存态，persist 管跨重启（与置顶同一套分工）。
          if (ceoArchivedIds.includes(s.id)) return;
          dispatch(archiveCeoSession(s.id));
          persistCeoArchivedIds([...ceoArchivedIds, s.id]);
        }}
        onRestore={() => {
          dispatch(restoreCeoSession(s.id));
          persistCeoArchivedIds(ceoArchivedIds.filter((x) => x !== s.id));
        }}
        onTogglePin={() => {
          const next = isPinned
            ? ceoPinnedIds.filter((x) => x !== s.id)
            : [...ceoPinnedIds, s.id];
          dispatch(toggleCeoPin(s.id));
          persistCeoPinnedIds(next);
        }}
        onDelete={() => {
          void (async () => {
            // ⭐ v1.0.34 —— 「点了删除没反应」修复点。
            //
            // 旧实现：失败只 `alert(...)`。桌面端 WKWebView（wry 0.55）
            // **没有实现 runJavaScriptAlertPanel** ⇒ alert 是静默 no-op
            // ⇒ 失败路径用户完全看不见；且 DELETE 没有超时 ⇒ 请求挂住时
            // 连失败都不会来。
            //
            // 现在：① 点下去**立刻**删中态（行内 spinner + 禁用按钮）；
            //       ② 请求 10s 硬超时（见 `ceoSessionDelete.ts`）；
            //       ③ 失败走 `showAppToast(..., 'error')` + console.error。
            //
            // 成功路径的**磁盘优先顺序不变**：先等 DELETE 落盘，再删内存行
            // （反过来做会在请求失败/立刻刷新时把会话在下次启动「复活」）。
            if (deletingSessionId === s.id) return; // 防重复点击（按钮也 disabled）
            setDeletingSessionId(s.id);
            try {
              await deleteCeoSessionWithFeedback(
                {
                  sessionId: s.id,
                  isPinned,
                  pinnedIds: ceoPinnedIds,
                },
                {
                  deleteSessionOnDisk,
                  // ⭐ v1.0.32 / plan 070 W3 —— key 构造唯一来源。
                  toCeoSessionKey,
                  dispatchDelete: (id) => dispatch(deleteCeoSession(id)),
                  persistPinnedIds: persistCeoPinnedIds,
                  showToast: showAppToast,
                },
              );
            } finally {
              // 只清自己那一行：期间用户又点了别的行时不要把它的状态抹掉。
              setDeletingSessionId((cur) => (cur === s.id ? null : cur));
            }
          })();
        }}
      />
    );
  };

  // UI 改版 —— 「新建会话」按钮抽成独立函数：
  //  · dock 变体：与列表同处滚动区（沿用原状）
  //  · session-list 变体：作为固定头部（shrink-0），滚动列表时既不滚走、也不越界
  //    （此前用 sticky 会被滚动容器的横向溢出区撑宽 ⇒ 按钮越界到聊天区）。
  const renderNewSessionButton = () => (
    <button
      onClick={() => dispatch(createCeoSession(undefined))}
      className="w-full flex items-center gap-2 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity"
    >
      <PlusIcon className="w-4 h-4" />
      <span>新建会话</span>
    </button>
  );

  // UI 改版 v5 —— 一行 = 「CEO 会话」+「这条会话派出去的任务」。
  //   批注（2026-12-12）：「CEO会话+派工任务 才对，不是把所有派工任务集中在一起」
  //   ⇒ 派工卡片缩进挂在**自己的**会话行下方，用左侧细线标出从属关系；
  //   置顶/普通分组都用同一个包裹函数，置顶折叠时连同派工一起收起（不会漂到顶部）。
  const renderSessionRowWithDispatches = (s: CeoChatSession) => {
    const own = dispatchesByCeoKey.get(toCeoSessionKey(s.id)) ?? [];
    // 批注（2026-12-12 二次）—— 标题行即折叠开关（与「置顶会话」同一套视觉语言：
    // 折叠态整行浅灰底 + 箭头朝右，展开态无底 + 箭头朝下）。
    const dispatchCollapsed = collapsedDispatchSessionIds.has(s.id);
    return (
      <div key={s.id} className="space-y-1">
        {renderSessionRow(s)}
        {own.length > 0 && (
          <div
            className="ml-3 pl-2 border-l border-claude-border space-y-1"
            data-testid="boss-dispatch-under-ceo"
          >
            <button
              type="button"
              onClick={() => toggleDispatchCollapsed(s.id)}
              aria-expanded={!dispatchCollapsed}
              title={dispatchCollapsed ? '展开派工任务' : '折叠派工任务'}
              className={`w-full flex items-center gap-1 px-1 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                dispatchCollapsed
                  ? 'bg-claude-surfaceInset text-claude-textSecondary'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset/60'
              }`}
            >
              <BoltIcon className="w-3 h-3 text-claude-accent shrink-0" />
              <span>派工任务 ({own.length})</span>
              <ChevronRightIcon
                className={`w-3 h-3 shrink-0 ml-auto transition-transform ${
                  dispatchCollapsed ? '' : 'rotate-90'
                }`}
              />
            </button>
            {!dispatchCollapsed && renderDispatchItems({ hideCaption: true, items: own })}
          </div>
        )}
      </div>
    );
  };

  // 批注（2026-12-13 二次）—— 应用分组的折叠头（与员工页 SessionSidebar
  //   的项目分组头同一套视觉：chevron + 名称 + 条数）。
  // 批注（2026-12-13 三次）—— 分组头改用**共享** SessionGroupHeader 骨架，
  //   并补上「+」：为这个应用建一条绑定该应用的 CEO 会话（老板页也要有）。
  // 批注（2026-12-13 四次）—— 分组头补**应用级 ⋯ 菜单**（员工页同款，
  //   单一实现 `<ProjectActionsMenu />`）：置顶 / 在 Finder（资源管理器 /
  //   文件管理器）中显示 / 重命名 / 移除（归档已挪到会话菜单，2026-12-13 五次）。
  //   分组只带 id/path，真身由纯函数
  //   `resolveGroupProject()` 反查注册表；查不到就不渲染菜单。
  const renderCeoGroupHeader = (g: CeoProjectGroup) => (
    <BossProjectGroupHeader
      name={g.name}
      count={g.sessions.length}
      collapsed={collapsedCeoGroupKeys.has(g.key)}
      onToggle={() => toggleCeoGroupCollapsed(g.key)}
      onCreateSession={() => createCeoSessionForProject(g)}
      createSessionTestId={`boss-project-new-session-${g.key}`}
      project={resolveGroupProject(g, projects)}
      actionsTestId={`boss-project-actions-${g.key}`}
    />
  );

  // 一个应用分组块（分组头 + 会话行）—— 置顶区 / 应用区共用同一份渲染，
  // 避免两处各写一遍（单一机制）。
  const renderCeoProjectGroupBlock = (g: CeoProjectGroup) => (
    <div key={g.key} className="mt-1">
      {renderCeoGroupHeader(g)}
      {!collapsedCeoGroupKeys.has(g.key) && (
        <div className="space-y-1">
          {g.sessions.map((s) => renderSessionRowWithDispatches(s))}
        </div>
      )}
    </div>
  );

  // 分组区头（置顶 / 应用 / 任务）—— 共享 SessionSectionHeader（员工页
  // SectionHeader 同一份）；老板页列表容器自带 px-3 ⇒ 内缩进用 px-1 保持原观感。
  // `rightSlot` 用于「应用」区头上的「+ 新建应用」（员工页同款 NewProjectMenu）。
  // ⭐ 批注（2026-12-13 十二次）—— 分区标签**不再吸顶**（吸顶会盖住上一段最后一行，
  //   就是用户说的「缝隙」）⇒ 回到普通流式排布，「跳到某类别」由列底导航条负责。
  const renderSectionLabel = (label: string, rightSlot?: React.ReactNode) => (
    <SessionSectionHeader label={label} rightSlot={rightSlot} className="px-1 pt-2 pb-1" />
  );

  // 2026-09-08 — 置顶重构后的列表结构（批注 2026-12-13 二次再改）：
  //   ① 置顶：普通分组出现（员工页 SectionHeader 同款），不再折叠板；
  //   ② 应用：未置顶会话按绑定应用分组（可折叠）；
  //   ③ 任务：没绑应用的会话（员工页同名分区）；
  //   ④ 已归档：批注（2026-12-13 五次）—— 归档会话不进 ①②③，单独收在末尾
  //      （默认折叠，菜单里「恢复」可放回原分组）。
  //   每行仍走 renderSessionRowWithDispatches ⇒ 派工继续跟随各自会话。
  const renderSessionRows = () => (
    <>
      {/* 空态只在「活跃 + 已归档」都为空时出现：全部归档 / 搜索只命中归档时，
          已归档区就是结果的落点，再说一句「未找到 / 暂无会话」会自相矛盾。 */}
      {filteredCeoSessions.length === 0 && ceoArchivedSessions.length === 0 ? (
        <div className="text-center py-8 text-claude-textSecondary text-sm">
          {trimmedSearch ? '未找到匹配的会话' : '暂无会话'}
        </div>
      ) : (
        <>
          {/* 批注（2026-12-13 七次）——「置顶」区 = 置顶会话 + **置顶应用的分组**
              （与员工页同一套语言：员工页的置顶区也同时装置顶会话与置顶项目分组）。 */}
          {(pinnedSessions.length > 0 || ceoPinnedProjectGroups.length > 0) && (
            <div data-section-key="pinned">
              {renderSectionLabel('置顶')}
              <div className="space-y-1">
                {pinnedSessions.map((s) => renderSessionRowWithDispatches(s))}
              </div>
              {ceoPinnedProjectGroups.map((g) => renderCeoProjectGroupBlock(g))}
            </div>
          )}
          {/* 应用分区 = 「应用」区头（含 + 新建应用）+ 普通分组。区头与分组包在
              同一个 `data-section-key="apps"` 容器里 ⇒ 索引条跳到「应用」时
              连区头一起滚到顶（标签吸顶后正对列顶）。 */}
          {ceoUnpinnedProjectGroups.length > 0 && (
            <div data-section-key="apps">
              {renderSectionLabel(
                '应用',
                // 批注（2026-12-13 三次）——「新建应用」按钮老板页也要有
                //（员工页「应用」区头同款 NewProjectMenu）。
                <NewProjectMenu
                  trigger={
                    <button
                      type="button"
                      className="opacity-0 group-hover:opacity-60 hover:!opacity-100 p-1 rounded transition-opacity"
                      title="新建应用"
                      data-testid="boss-sidebar-project-add"
                    >
                      <PlusIcon className="w-3.5 h-3.5" />
                    </button>
                  }
                />,
              )}
              {ceoUnpinnedProjectGroups.map((g) => renderCeoProjectGroupBlock(g))}
            </div>
          )}
          {ceoProjectGroups.loose.length > 0 && (
            <div data-section-key="tasks">
              {renderSectionLabel('任务')}
              <div className="space-y-1">
                {ceoProjectGroups.loose.map((s) => renderSessionRowWithDispatches(s))}
              </div>
            </div>
          )}
        </>
      )}
      {/* ⭐ 批注（2026-12-13 十一次）——「归档」和「应用」一样是**分组名**：
          用同一个 `SessionSectionHeader` 标签、**不是折叠按钮**，会话始终列出
          （恢复入口就在每一行的 ⋯ 菜单里，不需要先展开）。
          命名也从「已归档」改成「归档」——与 置顶 / 应用 / 任务 同一套词。 */}
      {ceoArchivedSessions.length > 0 && (
        <div data-section-key="archived" data-testid="boss-archived-sessions">
          {renderSectionLabel('归档')}
          <div className="space-y-1" data-testid="boss-archived-list">
            {ceoArchivedSessions.map((s) => renderSessionRowWithDispatches(s))}
          </div>
        </div>
      )}
    </>
  );

  // dock 变体用的完整会话区（按钮 + 列表，保持原布局不变）。
  const renderSessions = () => (
    <div className="space-y-1">
      <div className="mb-2">{renderNewSessionButton()}</div>
      {renderSessionRows()}
    </div>
  );

  // ─────────────────────────────────────────────────────────────
  // UI 改版 v4 —— 变体渲染（demo 对应：会话列移到主区左侧 / 成员进直播组织弹窗）
  // 下面的分支只复用上面既有的 render* 函数与全部 state/handler，未改任何逻辑。
  // ─────────────────────────────────────────────────────────────

  // ① 主区左侧会话列：CEO 会话列表 + 派工任务（缩进挂在会话下方）。
  //    无 tab 栏、无折叠、无拖手柄；「频道」在此变体不渲染（舞台按钮在顶栏保留）。
  //    UI 改版 —— 固定头部（「直播组织」抽屉 + 新建会话）+ 独立滚动列表：
  //    头部在滚动区之外 ⇒ 新建会话按钮不会随列表滚动，也不会被横向溢出撑宽越界。
  if (variant === 'session-list') {
    // 批注（2026-12-12）：派工任务**跟随各自会话**（见 renderSessionRowWithDispatches），
    // 这里只兜底「归属不到任何现存会话」的派工——会话已删 / 老数据缺 sessionKey。
    // 兜底块放在列表末尾且只在真有孤儿任务时出现，否则一律不渲染。
    const liveKeys = new Set(ceoSessions.map((s) => toCeoSessionKey(s.id)));
    const orphanDispatches = dispatchItems.filter(
      (it) => !it.sessionKey || !liveKeys.has(it.sessionKey),
    );
    const orphanBlock = orphanDispatches.length > 0 ? (
      <div className="mt-2 space-y-1" data-testid="boss-dispatch-orphans">
        <div className="flex items-center gap-1 px-1 py-1 text-[11px] font-semibold text-claude-textSecondary">
          <BoltIcon className="w-3 h-3 text-claude-textSecondary shrink-0" />
          <span>派工任务 ({orphanDispatches.length})</span>
        </div>
        {renderDispatchItems({ hideCaption: true, items: orphanDispatches })}
      </div>
    ) : null;

    return (
      <div
        className="h-full flex flex-col bg-claude-surface min-w-0 w-full"
        data-testid="boss-session-list"
      >
        {/* 固定头部：新建会话 + 搜索（组织抽屉由 main-stage 挂在本列顶部，
            避免 right-panel ⇄ OrgSwitcher 循环依赖）。
            批注（2026-12-13 三次）—— 头部 UI 换成**共享** SessionListHeader
            （与员工页同一份实现），行为（dispatch createCeoSession /
            sessionSearch 过滤）不变。 */}
        <SessionListHeader
          onNewSession={() => dispatch(createCeoSession(undefined))}
          search={sessionSearch}
          onSearchChange={setSessionSearch}
          searchBoxTestId="ceo-session-search-box"
          searchInputTestId="ceo-session-search"
          searchClearTestId="ceo-session-search-clear"
        />

        <div
          ref={listScrollRef}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3"
          data-testid="boss-session-scroll"
        >
          {renderSessionRows()}
          {orphanBlock}
        </div>
        {/* ⭐ 批注（2026-12-13 十一次）—— 类别导航放在**下面一行**，且只列
            「此刻被隐藏的类别」：已经在屏幕里的不需要入口；点一下把该类别第一条
            滚到可视区顶部。在滚动容器外面 ⇒ 不盖任何会话行、不随列表滚走。 */}
        <SessionSectionIndex
          sections={bossSectionIndex}
          scrollRef={listScrollRef}
          testId="boss-section-index"
        />
      </div>
    );
  }

  // ② 直播组织弹窗内容：原「成员」tab 整块（员工模板 / 组织编排 + 员工列表），
  //    连同三个弹窗一起挂载，按钮与行为完全不变。
  if (variant === 'members') {
    return (
      <div className="w-full flex flex-col" data-testid="org-members-panel">
        <div className="flex-1 overflow-y-auto">
          {renderMembers()}
        </div>
        {editingSettingsId && (
          <CharacterSettingsModal
            mode="edit"
            employeeId={editingSettingsId}
            onClose={() => setEditingSettingsId(null)}
          />
        )}
        {creatingEmployee && (
          <CharacterSettingsModal
            mode="create"
            orgId={currentOrg?.id || organizations[0]?.id}
            onClose={() => setCreatingEmployee(false)}
          />
        )}
        <EmployeeTemplateLibraryModal
          open={templateModalOpen}
          onClose={() => setTemplateModalOpen(false)}
          onCreateBlank={() => {
            setTemplateModalOpen(false);
            handleAddCharacter();
          }}
        />
        <OrgOrchestrationModal
          open={orgModalOpen}
          onClose={() => setOrgModalOpen(false)}
        />
      </div>
    );
  }

  // v1.0.29+ round 6 — 折叠态：44px 宽 tab 图标竖排（成员/任务/频道）
  // v1.0.30+ — 加 会话 tab（CEO 会话列表），顺序：会话 / 成员 / 任务 / 频道
  if (collapsed) {
    return (
      <aside
        data-testid="right-panel-collapsed"
        className="shrink-0 bg-claude-surface border-l border-claude-border flex flex-col items-center py-3 gap-1"
        style={{ width: PANEL_COLLAPSED_WIDTH }}
      >
        <RailTabIcon id="sessions" active={activeTab} onClick={(k) => { setActiveTab(k); setCollapsed(false); }} label="会话" badge={processingSessionIds.size} />
        <div className="w-6 border-t border-claude-border my-1" />
        <RailTabIcon id="members" active={activeTab} onClick={(k) => { setActiveTab(k); setCollapsed(false); }} label="成员" />
        <div className="w-6 border-t border-claude-border my-1" />
        <RailTabIcon id="tasks" active={activeTab} onClick={(k) => { setActiveTab(k); setCollapsed(false); }} label="任务" badge={runningTotalCount} />
        <RailTabIcon id="channels" active={activeTab} onClick={(k) => { setActiveTab(k); setCollapsed(false); }} label="频道" />
      </aside>
    );
  }

  return (
    <div className="h-full flex flex-col bg-claude-surface relative" style={{ width }}>
      {/* 拖手柄（左侧，v1.0.29+ round 6） */}
      <div
        onMouseDown={onHandleMouseDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整宽度"
        title="拖动调整宽度（拖到 240px 以下收起）"
        className="absolute top-0 left-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-claude-accent/30 active:bg-claude-accent/50 transition-colors z-10"
      />

      {/* Tabs */}
      <div className="flex border-b border-claude-border">
        {[
          // v1.0.30+ — 会话 tab 在最前；CEO 会话独立 .jsonl 跟普通会话一致。
          { key: 'sessions' as TabType, label: '会话' },
          { key: 'members' as TabType, label: '成员' },
          { key: 'tasks' as TabType, label: '任务' },
          { key: 'channels' as TabType, label: '频道' },
        ].map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`relative flex-1 px-3 py-2.5 text-xs font-medium transition-colors ${
              activeTab === tab.key
                ? 'text-claude-accent border-b-2 border-claude-accent'
                : 'text-claude-textSecondary hover:text-claude-text'
            }`}
          >
            {tab.label}
            {/* ⭐ v1.0.33 / fix-52 —— 「进行中」统一角标（红色数字）：
                  · 会话：CEO 回合在跑的数量
                  · 任务：派工 + 本地任务在跑的数量（用户截图要求）
                `processingSessionIds` 已由上面的 `subscribeAll` 保持最新。 */}
            {((tab.key === 'sessions' && processingSessionIds.size > 0) ||
              (tab.key === 'tasks' && runningTotalCount > 0)) && (
              <span
                className="absolute top-0.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-sm"
                title={
                  tab.key === 'tasks'
                    ? `${runningDispatchCount} 个派工 + ${runningTaskQueueCount} 个本地任务正在运行`
                    : `${processingSessionIds.size} 个 CEO 会话正在运行`
                }
                data-testid={
                  tab.key === 'tasks'
                    ? 'right-panel-tasks-running-badge'
                    : 'right-panel-sessions-running-dot'
                }
              >
                {(tab.key === 'tasks'
                  ? runningTotalCount
                  : processingSessionIds.size) > 9
                  ? '9+'
                  : tab.key === 'tasks'
                    ? runningTotalCount
                    : processingSessionIds.size}
              </span>
            )}
          </button>
        ))}
        {/* v1.0.29+ round 6 — 折叠按钮（X），将 right-panel 折叠回 44px 图标条 */}
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          title="折叠为图标条"
          aria-label="折叠右侧栏"
          className="px-2 text-claude-textSecondary hover:text-claude-text"
        >
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-3">
        {activeTab === 'sessions' && renderSessions()}
        {activeTab === 'members' && renderMembers()}
        {activeTab === 'tasks' && renderTasks()}
        {activeTab === 'channels' && renderChannels()}
      </div>

      {/* Character Settings Modal (edit) */}
      {editingSettingsId && (
        <CharacterSettingsModal
          mode="edit"
          employeeId={editingSettingsId}
          onClose={() => setEditingSettingsId(null)}
        />
      )}

      {/* Employee Creation Modal */}
      {creatingEmployee && (
        <CharacterSettingsModal
          mode="create"
          orgId={currentOrg?.id || organizations[0]?.id}
          onClose={() => setCreatingEmployee(false)}
        />
      )}

      {/* v1.0.33 / plan 052 D-6 —— 成员 Tab 的两个新弹窗入口。
       *
       * ⚠️ `creatingEmployee` 那条旧路径**故意保留**：它是「不想从模板建、
       * 直接手搓一个空白员工」的逃生口。模板路径做默认值，空白路径保底，
       * 两条入口不互相取代。 */}
      <EmployeeTemplateLibraryModal
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        onCreateBlank={() => {
          setTemplateModalOpen(false);
          handleAddCharacter();
        }}
      />
      <OrgOrchestrationModal
        open={orgModalOpen}
        onClose={() => setOrgModalOpen(false)}
      />
    </div>
  );
};
