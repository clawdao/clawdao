/**
 * apps/project/components/DiscoverSidePanel.tsx —— 「发现」页的**右侧栏**（v1.0.34 · plan 117）
 *
 * ⭐ 用户批注（2026-11-13）：
 *   「Tab 页老板、员工 已经有右侧文件浏览栏了，在 发现 Tab 页面右侧页加上吧」
 *   ⇒ 发现页也常驻一列右侧栏，形态与老板页一致：**可拖宽 + 可收起**。
 *
 * ⭐ 右栏顶部两个页签（用户拍板）：
 *   - **文件** ⇒ `FileManager`（scope='space'，与「空间」共享同一份状态）；
 *   - **内容** ⇒ 点列表行打开的那条内容（创意详情 / issue 详情 + 评论）。
 *
 * ⚠️ **只读为主**：认领 / 处理仍在主区列表里 —— 一个动作只留在一个地方。
 *
 * @module apps/project/components/DiscoverSidePanel
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { SelectionPanel, type IdeaDetailAction } from '../../../features/feedback/components/SelectionPanel';
import type { DiscoverSelection, FeedbackIdea } from '../../../features/feedback/types';

/** ⭐ FileManager 走 lazy：它是**重组件**（目录树 + 预览），不该拖慢发现页首屏。 */
const FileManager = React.lazy(() => import('../../../components/FileManager'));

/** 右栏宽度（本地状态；老板页的 dock 宽度在 redux 里，这里是发现页专属 ⇒ 不共用一份）。 */
const MIN_WIDTH = 280;
const MAX_WIDTH = 720;
const DEFAULT_WIDTH = 380;

export interface DiscoverSidePanelProps {
  /** 当前选中的内容（null = 还没选）。 */
  selection: DiscoverSelection | null;
  /** 收起右栏。 */
  onClose: () => void;
  /** ⭐ plan 199 —— 创意详情「行动区」动作（委托创意列表执行真实动作）。 */
  onIdeaAction?: (action: IdeaDetailAction, idea: FeedbackIdea) => void;
}

type PanelTab = 'files' | 'content';

export function DiscoverSidePanel({ selection, onClose, onIdeaAction }: DiscoverSidePanelProps) {
  // ⭐ 初始宽度随窗口走：窄窗口（浏览器形态 / 小屏）下 380px 会把主区挤扁
  //   ⇒ 取 `min(380, 窗口宽的 32%)`，但不低于下限。
  const [width, setWidth] = useState(() => {
    if (typeof window === 'undefined') return DEFAULT_WIDTH;
    const byViewport = Math.round(window.innerWidth * 0.32);
    return Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, byViewport));
  });
  const [tab, setTab] = useState<PanelTab>(selection ? 'content' : 'files');
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);

  // ⭐ 选中内容 ⇒ 自动切到「内容」页签（用户点标题就是想看内容）；
  //   取消选中（换段 / 清空）⇒ 回到「文件」页签（别把上一段的东西留在右栏）。
  useEffect(() => {
    setTab(selection ? 'content' : 'files');
  }, [selection]);

  const onDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 某些 WebKit 版本在 pointer 已释放时会抛 InvalidStateError ⇒ 吞掉，走 window 兜底。
      }
      dragRef.current = { startX: e.clientX, startW: width };
      setDragging(true);
      const onMove = (ev: PointerEvent) => {
        const start = dragRef.current;
        if (!start) return;
        const delta = ev.clientX - start.startX;
        setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, start.startW + delta)));
      };
      const onUp = () => {
        dragRef.current = null;
        setDragging(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [width],
  );

  return (
    <aside
      className="flex flex-col border-l-2 border-claude-border bg-claude-surface h-full min-h-0 relative shrink-0"
      style={{ width }}
      data-testid="discover-side-panel"
    >
      {/* 拖拽把手（左边缘）—— 与老板页右栏同一套手感。 */}
      <div
        onPointerDown={onDragStart}
        draggable={false}
        onDragStart={e => e.preventDefault()}
        className={`group absolute left-0 top-0 bottom-0 w-2 -ml-1 cursor-col-resize z-10 select-none touch-none ${
          dragging ? 'cursor-col-resize' : ''
        }`}
        data-testid="discover-side-panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整右侧栏宽度"
        title="拖拽调整宽度"
      >
        <div
          className={`absolute inset-y-0 left-1 w-0.5 transition-colors duration-150 ${
            dragging ? 'bg-claude-accent' : 'bg-claude-textTertiary/60 group-hover:bg-claude-accent/70'
          }`}
        />
        <div
          className={`absolute top-1/2 left-1/2 -translate-y-1/2 rounded-full transition-all duration-150 ${
            dragging
              ? 'h-8 w-1 bg-claude-accent opacity-100'
              : 'h-6 w-1 bg-claude-textTertiary opacity-70 group-hover:h-8 group-hover:bg-claude-accent group-hover:opacity-100'
          }`}
        />
      </div>

      {/* 页签条 */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-claude-border shrink-0">
        <button
          type="button"
          onClick={() => setTab('files')}
          aria-selected={tab === 'files'}
          data-testid="discover-panel-tab-files"
          className={`px-2 py-1 rounded text-[11.5px] transition-colors ${
            tab === 'files'
              ? 'bg-claude-surfaceInset text-claude-text font-medium'
              : 'text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          文件
        </button>
        <button
          type="button"
          onClick={() => setTab('content')}
          aria-selected={tab === 'content'}
          data-testid="discover-panel-tab-content"
          className={`px-2 py-1 rounded text-[11.5px] transition-colors ${
            tab === 'content'
              ? 'bg-claude-surfaceInset text-claude-text font-medium'
              : 'text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          内容
        </button>
        <div className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          data-testid="discover-panel-close"
          className="px-1.5 py-1 rounded text-[11.5px] text-claude-textSecondary hover:text-claude-text transition-colors"
          title="收起右侧栏"
          aria-label="收起右侧栏"
        >
          ✕
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {tab === 'files' ? (
          <React.Suspense fallback={<div className="p-3 text-[12px] text-claude-textTertiary">加载文件浏览…</div>}>
            <FileManager embedded scope="space" />
          </React.Suspense>
        ) : (
          <div className="h-full overflow-y-auto">
            <SelectionPanel selection={selection} onIdeaAction={onIdeaAction} />
          </div>
        )}
      </div>
    </aside>
  );
}

export default DiscoverSidePanel;
