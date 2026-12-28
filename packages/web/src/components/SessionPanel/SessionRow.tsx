/**
 * `components/SessionPanel/SessionRow.tsx` —— 员工页侧栏的**会话行**。
 *
 * ⭐ v1.0.39 / plan 195 —— 从 `SessionSidebar.tsx` 原样搬出（批注 2/3 的
 *   新增把侧栏推过 800 行 CI 硬阻断）。先例：v1.0.28 bug 026 把
 *   `ArchivedSessionRow` 单独抽文件（文件长度控制 + 组件单一职责）。
 *   **行为不变**：三层背景 / 重命名 / 菜单 / 待答与派工徽标都在此。
 */
import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import {
  FolderIcon,
  EllipsisHorizontalIcon,
  PencilSquareIcon,
  TrashIcon,
  ArchiveBoxIcon,
} from '@heroicons/react/24/outline';
import { MapPinIcon } from '@heroicons/react/24/solid';
import type { RootState } from '../../store';
import type { Session } from '../../store/sessionSlice';
import { legacyEmployeeTopic } from '../../services/session/sessionIdentity';
import {
  resolveSessionSource,
  resolveScheduledSessionTitle,
  SESSION_SOURCE_LABEL,
} from '../../services/session/sessionSource';
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';
import { selectRunningDispatchCountForSession, selectRunningDispatchForSession } from '../../store/slices/dispatch.slice';
import { PendingQuestionBadge } from '../common/PendingQuestionBadge';
import { RunningTasksBadge } from '../common/RunningTasksBadge';
import { GoalIndicator } from '../GoalPanel';
import { SessionStatusBadge } from './SessionStatusBadge';
import { displayMessageCount } from './derive';

/**
 * v1.0.29 (plan 045) Day 4 P1 — derive the agent-server bus
 * topic for a session. The same convention is enforced in
 * `services/adapters/agent-server.ts` (`createAgentServerSession`
 * uses `clawdao:employee:<id>` for employees and
 * `clawdao:employee:ceo` for the CEO chat). If a session is
 * `employeeId`-less (e.g. a brand-new draft) the topic is
 * `undefined` and the badge's `thinking` branch falls back to
 * "not thinking" (just running / completed / failed).
 */
function topicForSession(session: Session): string | undefined {
  const id = session.employeeId ?? session.agentIds?.[0];
  if (!id) return undefined;
  // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一构造入口）。
  return legacyEmployeeTopic(id);
}

interface RowProps {
  session: Session;
  active: boolean;
  pinned: boolean;
  indent?: boolean;
  displayName: string;
  projectName: string | null;
  hasProject: boolean;
  /** ⭐ v1.0.37 / plan 147 —— 这一行有多少条待答问题（0 = 没有）。 */
  pendingCount?: number;
  onSelect: (id: string) => void;
  onDelete: (session: Session) => void;
  onRename: (id: string, title: string) => void;
  togglePin: (id: string) => void;
  onAssignProject: (id: string) => void;
  onRemoveProject: (id: string) => void;
  /** 批注（2026-12-13 五次）—— 归档这条会话（落进「已归档」区，可恢复）。 */
  onArchive: (id: string) => void;
}

export const SessionRow: React.FC<RowProps> = ({
  session, active, pinned, indent, displayName, projectName, hasProject, pendingCount = 0,
  onSelect, onDelete, onRename, togglePin, onAssignProject, onRemoveProject, onArchive,
}) => {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(displayName);
  const rowRef = useRef<HTMLDivElement>(null);

  // ponytail: v1.0.32 round 2 — mirror the registry's
  // `isProcessing(sessionId)` into React state so the row
  // re-renders on every register / finish. Without this hook
  // the row would only check the value on mount and miss any
  // turn that starts later. The session's badge (inner
  // `<SessionStatusBadge />`) subscribes the same way, but
  // the row itself also needs to react so the background
  // tint can flip from `accent` → `blue/[0.10]` while a turn
  // is in flight.
  const [, forceTick] = React.useReducer((x: number) => x + 1, 0);
  React.useEffect(() => {
    return chatTaskRegistry.subscribe(session.id, forceTick);
  }, [session.id]);
  const isRunning = chatTaskRegistry.isProcessing(session.id);
  // ⭐ fix-52：被 CEO 派工的会话**没有**前端 registry 条目 ⇒ 旧判据不会亮。
  const runningDispatch = useSelector((state: RootState) =>
    selectRunningDispatchForSession(state as any, session.id),
  );
  const runningDispatchCount = useSelector((state: RootState) =>
    selectRunningDispatchCountForSession(state as any, session.id),
  );
  const isRunningAny = isRunning || !!runningDispatch;
  // ⭐ 2026-12-11 —— 这一行是不是「定时任务 / 承接单自己跑出来的会话」。
  const source = resolveSessionSource(session);
  // ⭐ 2026-12-12 —— 定时任务的执行会话：标题不再用任务原文（一屏七八条长句子，
  //   分不清是哪一次跑的，也不带「定时」来源）⇒ 三段式
  //   「定时任务 · 每日科技简报 · 12-11 09:30」（真值在 sessionSource.ts）。
  const title = source?.kind === 'scheduled'
    ? resolveScheduledSessionTitle(session)
    : displayName;

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (rowRef.current && !rowRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  const commitRename = () => {
    const next = draft.trim();
    if (next && next !== session.title) onRename(session.id, next);
    setRenaming(false);
  };

  return (
    <div
      ref={rowRef}
      className={`group relative flex items-center gap-2 py-2 pr-2 border-b border-claude-border/50 transition-colors ${
        indent ? 'pl-8' : 'pl-3'
      } ${
        // ponytail: v1.0.32 round 2 — three-tier background.
        // Active (selected) wins over running (so the user's
        // current selection stays clearly highlighted). A
        // non-active but mid-turn session gets a 10% blue tint
        // + slow pulse, mirroring the CEO session row badge in
        // right-panel.tsx so the user can see which session is
        // alive without expanding it.
        active
          ? 'bg-claude-accent/10'
          : isRunningAny
            ? 'bg-blue-500/[0.10] animate-pulse'
            : 'hover:bg-claude-surfaceInset'
      }`}
    >
      {renaming ? (
        <input
          value={draft}
          autoFocus
          data-session-rename
          data-session-id={session.id}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename();
            else if (e.key === 'Escape') { setDraft(displayName); setRenaming(false); }
          }}
          className="flex-1 min-w-0 px-1.5 py-0.5 text-sm bg-claude-surface border border-claude-accent rounded focus:outline-none"
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <button onClick={() => onSelect(session.id)} className="flex-1 text-left min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            {pinned && <MapPinIcon className="w-3 h-3 shrink-0 text-claude-accent" />}
            <span className="font-medium text-sm text-claude-text truncate">{title}</span>
            {/* ⭐ 2026-12-11 —— 来源标注：这条会话是「定时任务」/「承接单」自己跑出来的，
                不是我开的对话（判据见 `services/session/sessionSource.ts`，唯一一份）。 */}
            {source ? (
              <span
                className={`shrink-0 rounded px-1 py-0.5 text-[10px] leading-none whitespace-nowrap ${
                  source.kind === 'managed'
                    ? 'bg-claude-purple/10 text-claude-purple'
                    : 'bg-claude-warning/10 text-claude-warning'
                }`}
                title={
                  source.kind === 'managed'
                    ? `承接单 ${source.publicNo} 的执行会话（每次执行一个会话）`
                    : '定时任务的执行会话（每次执行一个会话）'
                }
                data-testid={`session-row-source-${session.id}`}
                data-source-kind={source.kind}
              >
                {SESSION_SOURCE_LABEL[source.kind]}
              </span>
            ) : null}
            {/* ⭐ v1.0.37 / plan 147 —— 「有问题需要回答」（第三级：会话标题）。
                点击这一行即选中该会话 ⇒ 弹窗由全局队列自动弹出（无需再跳一次）。 */}
            <PendingQuestionBadge
              count={pendingCount}
              compact
              testId={`session-row-pending-badge-${session.id}`}
            />
            <GoalIndicator sessionId={session.id} />
            {/* v1.0.29 (plan 045) §3.2.2 — 5-state badge: idle (no
                render) / running (blue pulse) / thinking (purple
                ● ● ● 呼吸点,Day 4 P1 5 态升级) / completed (green
                check 1.5s fade) / failed (red X persistent). The
                `topic` is the agent-server bus channel; the
                thinking branch reads `agentEvents.lastByTopic[topic]`
                to detect a recent thinking chunk. */}
            <SessionStatusBadge
              sessionId={session.id}
              topic={topicForSession(session)}
            />
            {/* ⭐ fix-52 —— 派工进行中（registry 里没有这种会话）。
                ⭐ v1.0.39 / plan 195 —— 批注 3：静态红色数字徽标换成
                「运行中」动效 spinner + 计数（与 registry 路径的
                SessionStatusBadge 同款动效）；派工结束 ⇒ 整块消失。 */}
            {runningDispatch && !isRunning && (
              <RunningTasksBadge
                count={runningDispatchCount}
                title={`${runningDispatchCount} 个派工执行中：${runningDispatch.employeeName || runningDispatch.employeeId}`}
                testId="session-row-dispatch-running-dot"
              />
            )}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-claude-textSecondary mt-0.5">
            {projectName && (
              <span className="inline-flex items-center gap-0.5 text-claude-textTertiary">
                <FolderIcon className="w-3 h-3" />
                <span className="truncate max-w-[70px]">{projectName}</span>
                <span>·</span>
              </span>
            )}
            {/* 批注（2026-12-13 三次）—— 「N 个 Agent」删掉：员工会话都归属应用，
                Agent 计数恒为 0，是无信息量的噪音。 */}
            {/*
            ⭐ v1.0.36 / plan 140 —— 正文按需水合 ⇒ 列表期 `messages` 是空的
            ⇒ 消息数必须走**元数据** `messageCount`（否则全列表显示「0 条消息」）。
            ⭐ 口径统一走 `displayMessageCount`（单一机制）。
          */}
            {t('session.messageCount', { count: displayMessageCount(session) })}
          </div>
        </button>
      )}

      {!renaming && (
        <button
          onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); }}
          className={`shrink-0 p-1 rounded text-claude-textSecondary hover:bg-claude-border hover:text-claude-text transition-all ${
            menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
          title={t('session.actions', '操作')}
        >
          <EllipsisHorizontalIcon className="w-4 h-4" />
        </button>
      )}

      {menuOpen && (
        <div className="absolute right-2 top-9 z-50 w-32 bg-claude-surface border border-claude-border rounded-md shadow-lg py-1 text-sm">
          <button
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); togglePin(session.id); }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
          >
            <MapPinIcon className="w-3.5 h-3.5" />
            {pinned ? t('session.unpin', '取消置顶') : t('session.pin', '置顶')}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); setDraft(displayName); setRenaming(true); }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
          >
            <PencilSquareIcon className="w-3.5 h-3.5" />
            {t('session.rename', '重命名')}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              hasProject ? onRemoveProject(session.id) : onAssignProject(session.id);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
          >
            <FolderIcon className="w-3.5 h-3.5" />
            {hasProject ? t('session.project.removeFrom', '移出应用') : t('session.project.moveToCurrent', '归入当前应用')}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onArchive(session.id); }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid="employee-session-archive"
          >
            <ArchiveBoxIcon className="w-3.5 h-3.5" />
            {t('session.archive', '归档会话')}
          </button>
          <button
            onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onDelete(session); }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2 text-red-500"
          >
            <TrashIcon className="w-3.5 h-3.5" />
            {t('session.delete', '删除')}
          </button>
        </div>
      )}
    </div>
  );
};
