/**
 * `features/task-center/TaskCenterPanel.tsx` —— 「任务中心」页（plan 122 W6 重构）
 *
 * ## 这一页只放**执行任务**，不放**派工**（v1.0.33 / fix-53 §8 + fix-39 口径）
 *
 * 用户 2026-10-31 提问：「任务中心的任务（循环、定时或非输入框任务，比如安装等），
 * 与派工的任务，是不是不一样？派工的任务是临时的、中间形态，可以不显示在任务中心里？」
 * ⇒ **是，两者是不同东西，派工不属于任务中心**。判据：
 *
 * | 维度 | 任务中心（本页） | 派工（`dispatch.slice`） |
 * |---|---|---|
 * | 是什么 | 一个**可执行作业** | CEO 会话里的一次**委派调用** |
 * | 谁创建 | 应用安装 / 定时到点 / 组织聊天 / IM / 手动建 / **托管承接单** | CEO 回合中调 `dispatch_to_employee` |
 * | 队列语义 | pending/queued/running/done/failed、dependsOn、重试、取消 | **无**（立刻开始，回合结束即结算） |
 * | 生命周期 | 独立、可管理 | 依附 CEO 回合（展示窗 10 分钟 / 落盘 24h 供排查） |
 * | 结果去处 | `sessionId` 指向执行会话 | 回报进 **CEO 会话** + bus 事件 |
 *
 * ⇒ 把派工塞进任务中心会让「完成/失败」的统计与「重试/删除」的语义失真。
 * ⇒ **派工在哪看**：① 老板页右侧「任务」Tab；② 员工 Tab 的任务会话；③ 会话内执行摘要；
 *   ④ `~/.clawdao/dispatches.jsonl`（审计/排查用）。
 * ⚠️ fix-39 已定：CEO 派工只留 sidecar 一条链路 ⇒ **本轮不从任何入口把派工塞回本页**。
 *
 * ## 本页的四个视图（plan 122 W6 / 设计底稿 §10.9）
 *
 * | 视图 | 内容 | 唯一数据源 |
 * |---|---|---|
 * | 列表 | 定时 + 运行时 + **托管承接单** | `selectUnifiedTasksWithManaged` |
 * | 日历 | 按日期语义落点（`onceAt` / `nextRun` / `notBefore`） | 同上 |
 * | 统计 | 统一统计 + **编排面板** | `selectTaskStats` / 编排层 |
 * | 承接任务 | 编排视图（**同一批数据的另一种切面**，不是另一份列表） | 同上（按 `sourceRef` 取子集） |
 *
 * ⚠️ **统计只有一个出口**（`selectTaskStats`）—— 页面里任何数字都不许现算
 *   （React #185 红线：selector 内 `.filter()/.map()` 现算数组 ⇒ 无限重渲染）。
 *
 * @module features/task-center/TaskCenterPanel
 */

// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { ArrowPathIcon } from '@heroicons/react/24/outline';

import GuideHelpButton from '../../components/onboarding/GuideHelpButton';
import { useAppDispatch } from '../../store/hooks';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../contextMenu/usePageContextMenu';
import { writeClipboard } from '../contextMenu/editOps';
import { CalendarView } from './CalendarView';
import { CreateTaskModal } from './CreateTaskModal';
import { OrchestrationPanel } from './components/OrchestrationPanel';
import { StatCards, type StatCard } from './components/StatCards';
import { UnifiedTaskList } from './components/UnifiedTaskList';
import {
  computeManagedFunnel,
  computeOrchestratorPool,
  computeQueuePool,
  computeUrgentSlots,
  computeWaitingManaged,
  type CapacityPool,
} from './orchestration';
import {
  CANONICAL_STATUS_LABEL,
  QUEUE_REASON_LABEL,
  selectExecutionsSafe,
  selectQueueItemsSafe,
  selectScheduledTasksSafe,
  selectUnifiedTasksWithManaged,
  STATUS_ORDER,
  type UnifiedTask,
} from './unifiedTask';
import { quantizeNow, selectTaskStats } from './taskStats';
import { deleteScheduledTask, loadScheduledTasks, toggleScheduledTask, triggerTask, updateScheduledTask } from './taskCenter.thunks';
import type { ScheduledTask } from './taskCenter.thunks';
import { useManagedIssues } from './useManagedIssues';
// ⭐ 2026-12-11 —— 行内「指定员工」/「按名称绑定项目」的数据源。
import { selectActiveProjects } from '../../store/slices/project.slice';

/** 部分 store（裸渲染 / 测试）没有这些 slice 时的**稳定空值**（组件内 `[]` 会每次新引用）。 */
const EMPTY_ORG_NODES: Array<{ id: string; data?: { name?: string } }> = [];
const EMPTY_PROJECTS: Array<{ id: string; name: string; path: string }> = [];

type TabKey = 'list' | 'calendar' | 'stats' | 'managed';

/** Tab 定义（**顺序即 UI 顺序**）。 */
const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'list', label: '列表' },
  { key: 'calendar', label: '日历' },
  { key: 'stats', label: '统计' },
  { key: 'managed', label: '承接任务' },
];

export const TaskCenterPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const [tab, setTab] = useState<TabKey>('list');
  const [showCreate, setShowCreate] = useState(false);
  const [editingTask, setEditingTask] = useState<ScheduledTask | null>(null);
  /** 从日历点过来时高亮那一条。 */
  const [highlight, setHighlight] = useState<string | null>(null);
  /** 分钟粒度的「现在」（统计 memo 的稳定 key —— 见 `quantizeNow`）。 */
  const [nowMs, setNowMs] = useState(() => quantizeNow());
  /** 托管承接单（本机执行侧第 ③ 层）。 */
  const managed = useManagedIssues();

  // ── 唯一口径层：三个稳定输入 → 一个 memo 化列表 ────────────────────────
  const scheduledTasks = useSelector(selectScheduledTasksSafe);
  const queueItems = useSelector(selectQueueItemsSafe);
  const tasks = useSelector(
    (state: Record<string, any>) => selectUnifiedTasksWithManaged(state, managed.items),
    (a: UnifiedTask[], b: UnifiedTask[]) => a === b,
  );
  const executions = useSelector(selectExecutionsSafe);

  // ⭐ 2026-12-11 —— 行内「指定员工」用本机员工清单；「按名称绑定项目」用本机项目清单。
  //
  // ⚠️ 走**可选**读取（`state.orgEditor?.nodes`）：本面板被裸渲染 / 部分 store 的
  //    测试与宿主喂进来时，不能因为少一个 slice 就整页崩（`selectNodes` 是硬读）。
  //    ⚠️ 空数组是**模块级常量**（组件内 `[]` 每次新引用 ⇒ useSelector 永远判「变了」）。
  const orgNodes = useSelector(
    (state: Record<string, any>) =>
      (state.orgEditor?.nodes ?? EMPTY_ORG_NODES) as Array<{ id: string; data?: { name?: string } }>,
  );
  const employees = useMemo(
    () => orgNodes.map(n => ({ id: n.id, name: n.data?.name || n.id })),
    [orgNodes],
  );
  const activeProjects = useSelector((state: Record<string, any>) =>
    state.project ? selectActiveProjects(state) : EMPTY_PROJECTS,
  );
  const projects = useMemo(
    () => activeProjects.map(p => ({ id: p.id, name: p.name, path: p.path })),
    [activeProjects],
  );

  // ⭐ 统计唯一出口
  const stats = selectTaskStats(tasks, executions, nowMs);

  // 载入定义层（列表/日历/统计都依赖它）
  useEffect(() => {
    void dispatch(loadScheduledTasks({}));
  }, [dispatch]);

  // 每分钟推进一次「现在」（只有跨分钟才变 ⇒ 不会引起每帧重算）
  useEffect(() => {
    const timer = setInterval(() => {
      const next = quantizeNow();
      setNowMs(prev => (prev === next ? prev : next));
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  /**
   * ⭐ 统计卡（**唯一定义点**）。
   *
   * ⚠️ 「今日 · 本周完成」是**一张卡两个数**（用户 2026-11-15 批注：
   *   「今日完成和本周完成合并到一个里面」）—— 两个数同源同聚合（`countExecutions` 一次遍历）。
   */
  const statCards: StatCard[] = useMemo(
    () => [
      {
        key: 'running',
        label: '运行中',
        value: stats.running,
        tone: 'blue',
        hint: '实时队列 + 执行中',
      },
      {
        key: 'waiting',
        label: '排队 / 待触发',
        value: stats.waiting,
        tone: 'amber',
        hint: stats.managedCount > 0 ? `含托管承接单 ${stats.managedCount} 条` : '等待执行或到点',
      },
      {
        key: 'today-week',
        label: '今日 · 本周完成',
        // ⭐ 合并显示：一张卡里两个数
        values: [
          { label: '今日', value: stats.doneToday },
          { label: '本周', value: stats.doneWeek },
        ],
        tone: 'green',
        hint: '来自执行记录（同一次聚合）',
      },
      { key: 'runs', label: '累计执行', value: stats.runCount, tone: 'neutral', hint: '执行记录全量' },
      { key: 'failed', label: '失败', value: stats.failCount, tone: 'red', hint: '执行记录全量' },
      {
        key: 'success',
        label: '成功率',
        value: stats.successRate === null ? '—' : `${stats.successRate}%`,
        tone: 'neutral',
        hint: '完成 ÷（完成 + 失败）',
      },
      {
        key: 'avg',
        label: '平均耗时',
        value: stats.avgDuration === null ? '—' : `${stats.avgDuration.toFixed(1)}s`,
        tone: 'neutral',
        hint: '来自执行记录',
      },
    ],
    [stats],
  );

  // ── 编排层（两个容量池分开）──────────────────────────────────────────
  const pools: CapacityPool[] = useMemo(
    () => [
      computeQueuePool(queueItems),
      computeOrchestratorPool(managed.orchestrator, stats.managedCount),
    ],
    [queueItems, managed.orchestrator, stats.managedCount],
  );
  const waiting = useMemo(() => computeWaitingManaged(tasks, QUEUE_REASON_LABEL), [tasks]);
  const funnel = useMemo(() => computeManagedFunnel(tasks), [tasks]);
  const urgentSlots = useMemo(
    () => computeUrgentSlots(tasks, managed.orchestrator),
    [tasks, managed.orchestrator],
  );
  const managedTasks = useMemo(() => tasks.filter(t => t.source === 'managed'), [tasks]);

  // ── 操作 ────────────────────────────────────────────────────────────
  const refreshAll = useCallback(() => {
    void dispatch(loadScheduledTasks({}));
    managed.refresh();
  }, [dispatch, managed]);

  const handleEdit = useCallback((task: UnifiedTask) => {
    if (task.source !== 'scheduled') return;
    const raw = scheduledTasks.find(t => t.id === task.id);
    if (!raw) return;
    setEditingTask(raw);
    setShowCreate(true);
  }, [scheduledTasks]);

  const handleToggle = useCallback(
    (task: UnifiedTask) => {
      const raw = scheduledTasks.find(t => t.id === task.id);
      if (!raw) return;
      void dispatch(toggleScheduledTask({ id: raw.id, enabled: !raw.enabled }));
    },
    [dispatch, scheduledTasks],
  );

  /**
   * ⭐ 2026-12-11 —— 行内「指定员工」（用户批注：「最好也指定员工」）。
   *
   * 走**同一个** `updateScheduledTask`（DB + gateway 内存 cron 一起改），
   * 不新造第二条写入路径；改完重拉定义层。
   */
  const handleAssignEmployee = useCallback(
    (task: UnifiedTask, employeeId: string) => {
      if (task.source !== 'scheduled' || !employeeId) return;
      void dispatch(updateScheduledTask({ id: task.id, assigneeId: employeeId })).then(() => {
        void dispatch(loadScheduledTasks({}));
      });
    },
    [dispatch],
  );

  const handleTrigger = useCallback(
    async (task: UnifiedTask) => {
      const raw = scheduledTasks.find(t => t.id === task.id);
      if (!raw) return;
      if (await safeConfirm(`确定立即执行任务「${raw.name}」？`, { title: '立即执行', kind: 'warning' })) {
        void dispatch(triggerTask(raw.id));
      }
    },
    [dispatch, scheduledTasks],
  );

  const handleDelete = useCallback(
    async (task: UnifiedTask) => {
      const raw = scheduledTasks.find(t => t.id === task.id);
      if (!raw) return;
      if (
        await safeConfirm(
          `确定删除任务「${raw.name}」？\n\n删除会同时清理：① 任务定义与执行记录 ② 调度器里的定时注册 ③ 正在排队/运行的那几条`,
          { title: '删除确认', kind: 'danger' },
        )
      ) {
        void dispatch(deleteScheduledTask(raw.id));
      }
    },
    [dispatch, scheduledTasks],
  );

  const openTask = useCallback((task: UnifiedTask) => {
    setTab('list');
    // 列表里按 id 高亮 —— 只切视图 + 记一个 id，不改数据
    setHighlight(task.id);
  }, []);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'taskCenter',
    items: [
      {
        id: 'taskCenter.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  return (
    <div ref={rootRef} className="h-full overflow-auto p-6 bg-claude-surface">
      <header className="mb-2 flex items-start gap-3">
        <div className="flex-1">
          <h2 className="text-lg font-semibold text-claude-text">📋 任务中心</h2>
          {/* ⭐ v1.0.32 页签引导锚点（`tasks.stats`）—— 重构时**必须保留**：
              引导 JSON 里有一步「执行状态总览」指着它，丢了锚点引导会指到空气上
              （守卫 `onboarding/__tests__/tabTourAnchors.test.ts` 盯着）。 */}
          <p
            data-guide-id="tasks.stats"
            className="text-[11px] text-claude-textSecondary mt-1"
            data-testid="task-center-summary"
          >
            运行中 {stats.running} · 排队/待触发 {stats.waiting} · 今日完成 {stats.doneToday} · 本周完成{' '}
            {stats.doneWeek}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refreshAll}
            data-testid="task-center-refresh"
            className="inline-flex items-center gap-1 text-[12px] px-2.5 py-1 rounded-lg border border-claude-border text-claude-textSecondary hover:text-claude-text"
          >
            <ArrowPathIcon className={`w-3.5 h-3.5 ${managed.loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingTask(null);
              setShowCreate(true);
            }}
            data-testid="task-center-new"
            className="text-[12px] px-2.5 py-1 rounded-lg bg-claude-accent text-white font-medium hover:bg-claude-accentHover"
          >
            + 新建任务
          </button>
          <GuideHelpButton featureKey="task-center" />
        </div>
      </header>

      {/* ⭐ 口径说明（保留并**强化**：三类执行任务 + 派工去哪看） */}
      <p
        className="text-[11px] text-claude-textSecondary mb-4"
        data-testid="task-center-scope-note"
      >
        这里列三类<b>执行任务</b>：<b>队列作业</b>（定时/循环、应用安装等）、<b>定时任务</b>（本地调度定义）、
        <b>托管承接单</b>（勾了「交给 ClawDao 自动处理」、已由 ClawDao 接手执行的反馈条目）。
        CEO 派工是会话里的临时子任务，请到「老板」页右侧「任务」或对应的员工会话里查看。
      </p>

      {/* ⭐⭐ 统计卡区：一行不换行 + 溢出指示（两个区域各自独立，这是任务中心那个） */}
      <StatCards cards={statCards} testId="statGrid" ariaLabel="任务统计" />

      {/* Tab 壳 */}
      <div className="flex items-center gap-1 mb-3" data-testid="task-center-tabs">
        {TABS.map(entry => {
          const count =
            entry.key === 'list'
              ? tasks.length
              : entry.key === 'managed'
                ? managedTasks.length
                : undefined;
          return (
            <button
              key={entry.key}
              type="button"
              data-testid={`task-center-tab-${entry.key}`}
              aria-pressed={tab === entry.key}
              onClick={() => setTab(entry.key)}
              className={`text-[12px] px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-colors ${
                tab === entry.key
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              {entry.label}
              {count !== undefined ? (
                <span
                  className={`text-[10px] px-1.5 rounded-md ${
                    tab === entry.key ? 'bg-white/20' : 'bg-claude-surface text-claude-textTertiary'
                  }`}
                >
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {tab === 'list' ? (
        tasks.length === 0 ? (
          <div
            data-testid="task-center-empty"
            className="text-center py-16 text-sm text-claude-textSecondary"
          >
            暂无执行任务。定时/循环任务到点、安装应用、或给反馈条目开托管后会出现在这里。
          </div>
        ) : (
          <div data-guide-id="tasks.list">
          <UnifiedTaskList
            tasks={tasks}
            highlightId={highlight}
            onEdit={handleEdit}
            onToggle={handleToggle}
            onDelete={handleDelete}
            onTrigger={handleTrigger}
            onManagedChanged={managed.refresh}
            employees={employees}
            onAssignEmployee={handleAssignEmployee}
            projects={projects}
          />
          </div>
        )
      ) : null}

      {tab === 'calendar' ? (
        <CalendarView tasks={tasks} onOpenTask={openTask} />
      ) : null}

      {tab === 'stats' ? (
        <div className="space-y-4">
          <UnifiedStatsDetail
            byStatus={stats.byStatus}
            byKind={stats.byKind}
            byAssignee={stats.byAssignee}
            managedCount={stats.managedCount}
          />
          <OrchestrationPanel
            pools={pools}
            waiting={waiting}
            funnel={funnel}
            urgentSlots={urgentSlots}
          />
        </div>
      ) : null}

      {tab === 'managed' ? (
        <div className="space-y-3">
          {!managed.available ? (
            <div
              data-testid="task-center-managed-unavailable"
              className="rounded-lg border border-claude-warning/40 bg-claude-warning/5 px-3 py-2 text-[11.5px] text-claude-textSecondary"
            >
              本机执行器未上报托管承接单{managed.unavailableReason ? `：${managed.unavailableReason}` : ''}。
              托管承接单由本机常驻执行器处理，它没运行时这里看不到进度（**不代表没有托管单**）。
            </div>
          ) : null}
          {managedTasks.length === 0 ? (
            <div
              data-testid="task-center-managed-empty"
              className="text-center py-12 text-[12.5px] text-claude-textSecondary"
            >
              暂无托管承接单。在「发现 › 反馈」里给一条 issue 开「交给 ClawDao 自动处理」后，
              它会出现在这里。
            </div>
          ) : (
            <UnifiedTaskList
              tasks={managedTasks}
              highlightId={highlight}
              onEdit={handleEdit}
              onToggle={handleToggle}
              onDelete={handleDelete}
              onTrigger={handleTrigger}
              showManagedDetail
              onManagedChanged={managed.refresh}
              employees={employees}
              onAssignEmployee={handleAssignEmployee}
              projects={projects}
            />
          )}
          {/* ⭐ 承接任务 = 同一批数据的另一种切面 ⇒ 编排面板在这里也出现（不是第二份列表） */}
          <OrchestrationPanel
            pools={pools}
            waiting={waiting}
            funnel={funnel}
            urgentSlots={urgentSlots}
          />
        </div>
      ) : null}

      {showCreate ? (
        <CreateTaskModal
          mode={editingTask ? (editingTask.triggerType as 'once' | 'interval' | 'cron') : 'instant'}
          editTask={editingTask ?? undefined}
          onClose={() => {
            setShowCreate(false);
            setEditingTask(null);
            void dispatch(loadScheduledTasks({}));
          }}
        />
      ) : null}
    </div>
  );
};

/**
 * 统计详情（按状态 / 按触发方式 / 按执行人）。
 *
 * ⚠️ 这是「统计」Tab 的**细分**，与顶部统计卡**同源**（都来自 `selectTaskStats`）。
 */
function UnifiedStatsDetail({
  byStatus,
  byKind,
  byAssignee,
  managedCount,
}: {
  byStatus: Record<string, number>;
  byKind: Record<string, number>;
  byAssignee: Array<{ assigneeId: string; count: number }>;
  managedCount: number;
}) {
  const statusEntries = Object.keys(byStatus)
    .filter(key => (byStatus[key] ?? 0) > 0)
    .sort((a, b) => (STATUS_ORDER[a as keyof typeof STATUS_ORDER] ?? 99) - (STATUS_ORDER[b as keyof typeof STATUS_ORDER] ?? 99));
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3" data-testid="task-center-stats-detail">
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按状态</h4>
        {statusEntries.length === 0 ? (
          <p className="text-[11.5px] text-claude-textSecondary">暂无</p>
        ) : (
          <ul className="space-y-1">
            {statusEntries.map(key => (
              <li key={key} className="flex items-center justify-between text-[11.5px]">
                <span className="text-claude-textSecondary">
                  {CANONICAL_STATUS_LABEL[key as keyof typeof CANONICAL_STATUS_LABEL] ?? key}
                </span>
                <b className="text-claude-text tabular-nums">{byStatus[key]}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按触发方式</h4>
        <ul className="space-y-1">
          {(
            [
              ['instant', '立即执行'],
              ['once', '一次性'],
              ['interval', '间隔'],
              ['cron', '循环'],
            ] as const
          ).map(([key, label]) => (
            <li key={key} className="flex items-center justify-between text-[11.5px]">
              <span className="text-claude-textSecondary">{label}</span>
              <b className="text-claude-text tabular-nums">{byKind[key] ?? 0}</b>
            </li>
          ))}
        </ul>
        {managedCount > 0 ? (
          <p className="mt-2 text-[10.5px] text-claude-textTertiary">
            其中托管承接单 {managedCount} 条（执行器在本机常驻进程，不是定时任务）
          </p>
        ) : null}
      </div>
      <div className="rounded-lg border border-claude-border bg-claude-surface p-3">
        <h4 className="text-[12px] font-medium text-claude-text mb-2">按执行人</h4>
        {byAssignee.length === 0 ? (
          <p className="text-[11.5px] text-claude-textSecondary">暂无</p>
        ) : (
          <ul className="space-y-1">
            {byAssignee.map(entry => (
              <li key={entry.assigneeId} className="flex items-center justify-between text-[11.5px]">
                <span className="text-claude-textSecondary truncate">{entry.assigneeId}</span>
                <b className="text-claude-text tabular-nums">{entry.count}</b>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export default TaskCenterPanel;
