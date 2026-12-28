/**
 * CeoSessionRow.tsx — CEO 会话列表的**单行**（v1.0.33 / fix-36 抽出）。
 *
 * ⭐ 为什么要抽出来：`right-panel.tsx` 有 1200+ 行、依赖十来个 slice
 *   （渲染测试的 mock 成本高于被测对象 —— 见 `__tests__/jsxNesting.test.ts`
 *   开头那段说明）。而「重命名点了没反应」这类 bug **必须**有一个能点、
 *   能打字、能断言的**行为级**量具 ⇒ 把行抽成**纯展示**组件
 *   （不碰 store、不碰 dispatch、不发请求），守卫就能直接渲染它。
 *
 * ⭐⭐ 为什么输入框不能待在 `<button>` 里（fix-36 一并修掉的问题）：
 *   HTML 规定 `<button>` 的内容模型是「phrasing content，**但不含交互元素**」
 *   —— `<input>` 属于交互元素 ⇒ 嵌套进去是**非法 HTML**。
 *   ⇒ 重命名态下整行换成普通 `<div>`，输入框是它的**兄弟**而非子孙，
 *     与员工侧 `SessionPanel/SessionSidebar.tsx` 的做法一致。
 *
 * ⭐⭐⭐ UI 改版（批注 2026-12-13 二次）—— 行**简化**，比照员工页：
 *   用户批注「会话列表项过于复杂，建议比照员工页面的会话列表项处理，
 *   更加简洁清爽」⇒ 与员工侧 `SessionSidebar.SessionRow` 同一套语言：
 *   · 标题行（#序号 + 徽章）+ 一行元信息（N 条消息 · 时间）；
 *   · **不再**渲染底部常驻操作条（置顶 / 重命名 / 删除三个按钮）；
 *   · **不再**渲染绑定应用 chip（应用归属由分组头表达，chip 冗余）；
 *   · 操作收进**右侧悬停 ⋯ 菜单**（取消置顶 / 重命名 / 删除）——
 *     与员工页完全一致。
 *
 * ⭐ 批注（2026-12-13 三次）—— 行首的**会话图标整个删除**：
 *   运行 / 等待回报等状态已由徽章 + 行底色表达，行首图标是纯装饰 ⇒ 去掉，
 *   与员工页（行首只有置顶图钉）同一套语言。
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  MapPinIcon,
  PencilSquareIcon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import {
  ArchiveBoxIcon,
  ArrowUturnLeftIcon,
  ClockIcon as ClockOutlineIcon,
  EllipsisHorizontalIcon,
} from '@heroicons/react/24/outline';
import type { CeoChatSession } from '../../store/slices/ceoChat.slice';
import { displayMessageCount } from '../../components/SessionPanel/derive';
import {
  WAITING_DISPATCH_BADGE_LABEL,
  waitingDispatchTooltip,
  type WaitingDispatchInfo,
} from './ceoSessionWaiting';

export interface CeoSessionRowProps {
  session: CeoChatSession;
  /** 已经算好的展示名（由 `deriveCeoTitle` 产出，组件自己不派生）。 */
  displayTitle: string;
  isActive: boolean;
  isRunning: boolean;
  /**
   * ⭐ v1.0.38 —— 「**已派工、等员工回报**」的在途派工（由父组件算好）。
   *
   * ⭐ 与 `isRunning` **是两个不同的状态**：
   *   · `isRunning` = CEO 这个会话**本轮正在跑**（蓝色徽章 + 蓝色 spinner）；
   *   · `waitingDispatches` = CEO **已经派了工**、正在等员工回报（琥珀徽章）。
   * 两者可以同时成立（CEO 边跑边等），但**视觉必须可分**。
   *
   * ⚠️ 空数组 = 没有在途派工 ⇒ 不渲染琥珀徽章、也不加琥珀底色。
   */
  waitingDispatches?: readonly WaitingDispatchInfo[];
  isPinned: boolean;
  /**
   * 批注（2026-12-13）—— 「会话前面加上 #序号」。
   * 由父组件算好（新会话用创建时写死的 `session.ordinal`，旧会话退回展示顺序），
   * 传入 1 起始的序号；不传 / undefined = 不渲染。
   */
  ordinal?: number;
  /** 是否处于行内重命名态（**同一时刻只允许一行**处于重命名态）。 */
  isRenaming: boolean;
  /**
   * 这一行的删除请求正在飞（v1.0.34）。
   *
   * ⭐ 为什么必须**立刻**给行内反馈：桌面端是 WKWebView，失败时旧实现只有
   *   `alert`（no-op）⇒ 用户感知是「点了没反应」。删除中状态让菜单项**立刻**
   *   变成「删除中…」并禁用（防重复 DELETE）。
   */
  isDeleting?: boolean;
  /** 重命名输入框的当前草稿。 */
  renameDraft: string;
  onRenameDraftChange: (value: string) => void;
  /** 点「重命名」菜单项 —— 父组件负责把草稿预填成展示名并进入重命名态。 */
  onStartRename: () => void;
  /** Esc 取消重命名。 */
  onCancelRename: () => void;
  /** Enter / blur 提交重命名（父组件负责 trim + 落库 + 持久化）。 */
  onCommitRename: (title: string) => void;
  onSelect: () => void;
  onTogglePin: () => void;
  /**
   * 批注（2026-12-13 五次）——「归档任务」改成「归档会话」并**从应用菜单
   * 挪到会话菜单**：归档的是**这条会话**（磁盘上仍在、可恢复），不再是整个应用。
   */
  onArchive?: () => void;
  /** 已归档的行：把会话放回主分组（「已归档」区里才有）。 */
  onRestore?: () => void;
  /**
   * 该行是否处于「已归档」区。归档行不显示 置顶 / 重命名 / 归档，
   * 只留 恢复 + 删除（归档态置顶没有意义，重命名也只影响已归档行）。
   */
  archived?: boolean;
  onDelete: () => void;
}

export const CeoSessionRow: React.FC<CeoSessionRowProps> = ({
  session,
  displayTitle,
  isActive,
  isRunning,
  waitingDispatches = [],
  isPinned,
  ordinal,
  isRenaming,
  isDeleting = false,
  renameDraft,
  onRenameDraftChange,
  onStartRename,
  onCancelRename,
  onCommitRename,
  onSelect,
  onTogglePin,
  onArchive,
  onRestore,
  archived = false,
  onDelete,
}) => {
  // ⭐ 防「同一次改名提交两遍」：Enter 提交后父组件会把这一行切回正常态
  //   ⇒ 输入框被卸载 ⇒ 某些浏览器在卸载时会补一次 blur ⇒ onBlur 再提交一次
  //   ⇒ 落盘会多写一条 session_info。committedRef 让提交只发生一次。
  const committedRef = useRef(false);
  useEffect(() => {
    if (isRenaming) committedRef.current = false;
  }, [isRenaming]);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommitRename(renameDraft);
  };

  // ⋯ 菜单（与员工侧 SessionRow 同款）：点 ⋯ 开合，点外面收起。
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  // ⭐ v1.0.38 —— 「在等员工回报」的徽章（琥珀）。
  //   ⭐⭐ 刻意**不**是蓝色：蓝色已被「运行中」占用 ⇒ 两态必须一眼可分。
  //   ⭐ 也不做 pulse 动画：「运行中」是**此刻在动**，「等待回报」是**静止地等**
  //     ⇒ 动画留给真正在跑的那个。
  const hasWaitingDispatch = waitingDispatches.length > 0;
  const waitingTooltip = waitingDispatchTooltip(waitingDispatches);

  const metaLine = (
    <div className="text-xs text-claude-textSecondary truncate">
      {/* ⭐ v1.0.36 / plan 140 —— 正文按需水合 ⇒ 恢复出来的 CEO 会话 `messages` 是空的
          ⇒ 消息数必须走**元数据** `messageCount`（否则 CEO 列表全显示「0 条消息」）。
          ⭐ 口径统一走 `displayMessageCount`（单一机制）。 */}
      {displayMessageCount(session)} 条消息 · {new Date(session.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
    </div>
  );

  const menu = (
    <div className="absolute right-1 top-8 z-50 w-32 bg-claude-surface border border-claude-border rounded-md shadow-lg py-1 text-sm">
      {!archived && (
        <>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onTogglePin();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid="ceo-session-pin"
          >
            <MapPinIcon className="w-3.5 h-3.5" />
            {isPinned ? '取消置顶' : '置顶'}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onStartRename();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid="ceo-session-rename"
          >
            <PencilSquareIcon className="w-3.5 h-3.5" />
            重命名
          </button>
        </>
      )}
      {archived ? (
        onRestore && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onRestore();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid="ceo-session-restore"
          >
            <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
            恢复
          </button>
        )
      ) : (
        onArchive && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onArchive();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-claude-surfaceInset flex items-center gap-2"
            data-testid="ceo-session-archive"
          >
            <ArchiveBoxIcon className="w-3.5 h-3.5" />
            归档会话
          </button>
        )
      )}
      <button
        onClick={(e) => {
          e.stopPropagation();
          // 双保险：除了 disabled 之外再挡一次（合成事件 / 键盘激活）。
          // ⭐ 删除中**不**收起菜单 —— 菜单项的「删除中…」就是行内可见反馈
          //   （替代旧版底部操作条的 spinner）。
          if (isDeleting) return;
          onDelete();
        }}
        disabled={isDeleting}
        aria-busy={isDeleting || undefined}
        className={`w-full text-left px-3 py-1.5 flex items-center gap-2 ${
          isDeleting
            ? 'text-red-400 cursor-wait'
            : 'hover:bg-claude-surfaceInset text-red-500'
        }`}
        title={isDeleting ? '删除中…' : '删除'}
        data-testid="ceo-session-delete"
      >
        {isDeleting ? (
          <span
            aria-hidden="true"
            className="w-3.5 h-3.5 rounded-full border-2 border-red-400 border-t-transparent animate-spin shrink-0"
          />
        ) : (
          <TrashIcon className="w-3.5 h-3.5 shrink-0" />
        )}
        {isDeleting ? '删除中…' : '删除'}
      </button>
    </div>
  );

  return (
    <div
      className={`group relative flex items-center rounded-lg transition-colors overflow-visible ${
        isActive
          ? 'bg-claude-accent/10 ring-1 ring-claude-accent/30'
          : isRunning
            ? 'bg-blue-500/[0.10] ring-1 ring-blue-500/30'
            : hasWaitingDispatch
              ? 'bg-amber-500/[0.08] ring-1 ring-amber-500/25'
              : 'hover:bg-claude-surfaceInset'
      }`}
      data-testid="ceo-session-row"
      data-session-id={session.id}
    >
      {/* ponytail: v1.0.32 round 2 — boosted the running overlay from 4%
          to 10% blue tint so the mid-turn row actually reads as "active"
          instead of a faded row. */}
      {isRunning && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-lg bg-blue-500/[0.10] animate-pulse"
        />
      )}

      {/* ── 主体 ────────────────────────────────────────────────────────
          ⭐ 重命名态用普通 <div>（输入框是它的兄弟，不是 <button> 的子孙）
             ⇒ 不再违反「button 内不得有交互元素」的 HTML 约束。
          ⭐ 非重命名态 = 标题按钮（flex-1）+ 兄弟的 ⋯ 按钮（员工页同款结构，
             避免 button 套 button 的非法嵌套）。 */}
      {isRenaming ? (
        <div className="relative flex-1 min-w-0 flex items-center gap-2 px-3 py-2 text-left">
          <div className="flex-1 min-w-0">
            <input
              autoFocus
              value={renameDraft}
              onChange={(e) => onRenameDraftChange(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  committedRef.current = true;
                  onCancelRename();
                }
              }}
              className="w-full px-1.5 py-0.5 text-sm bg-claude-surface border border-claude-accent rounded focus:outline-none text-claude-text"
              data-ceo-rename
              aria-label="重命名会话"
            />
            {metaLine}
          </div>
        </div>
      ) : (
        <button
          onClick={onSelect}
          className="relative flex-1 min-w-0 flex items-center gap-2 px-3 py-2 text-left"
        >
          <div className="flex-1 min-w-0">
            <div className={`text-sm font-medium truncate flex items-center gap-1.5 ${
              isActive ? 'text-claude-accent' : 'text-claude-text'
            }`}>
              {/* 批注（2026-12-13）—— 会话行前缀「#序号」。
                  新会话用创建时写死的序号；旧会话退回展示顺序（允许随机）。
                  灰色小号等宽字，不抢标题的视觉焦点；不传 ordinal 时不占位。 */}
              {typeof ordinal === 'number' && (
                <span
                  className="shrink-0 text-[11px] font-mono text-claude-textTertiary tabular-nums"
                  title={`会话序号 #${ordinal}`}
                  data-testid="ceo-session-ordinal"
                >
                  #{ordinal}
                </span>
              )}
              <span className="truncate" title={displayTitle}>{displayTitle}</span>
              {isRunning && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-600 ring-1 ring-blue-500/30 shrink-0 animate-pulse"
                  title="该会话正在运行中"
                >
                  运行中
                </span>
              )}
              {/* ⭐ v1.0.38 —— 「已派工、等员工回报」（琥珀；与蓝色「运行中」区分）。 */}
              {hasWaitingDispatch && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500/30 shrink-0 inline-flex items-center gap-0.5"
                  title={waitingTooltip}
                  data-testid="ceo-session-waiting-dispatch"
                >
                  <ClockOutlineIcon className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                  {WAITING_DISPATCH_BADGE_LABEL}
                </span>
              )}
            </div>
            {metaLine}
          </div>
        </button>
      )}

      {/* ── ⋯ 操作菜单（员工页同款；重命名态隐藏，避免误删）────────── */}
      {!isRenaming && (
        <div ref={menuRef} className="relative shrink-0 pr-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
            }}
            className={`p-1 rounded text-claude-textSecondary hover:bg-claude-border hover:text-claude-text transition-all ${
              menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
            title="会话操作"
            aria-label="会话操作"
            data-testid="ceo-session-menu"
          >
            <EllipsisHorizontalIcon className="w-4 h-4" />
          </button>
          {menuOpen && menu}
        </div>
      )}
    </div>
  );
};

export default CeoSessionRow;
