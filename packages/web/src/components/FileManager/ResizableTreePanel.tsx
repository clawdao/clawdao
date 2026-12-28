/**
 * ResizableTreePanel —— 文件浏览的「目录」区：**可拖拽调宽 + 可折叠**。
 *
 * ## 用户诉求（2026-10-30）
 *
 * 「希望这个目录区域左右可以拖动放大」+「标题显示不出来就可以拖拽显示出来」
 * ⇒ 两件事：
 *   1. 目录区宽度**可拖拽**（拖分隔条）；
 *   2. 拖窄之后**「目录」标题会显示不出来**（这是正常的），
 *      **再拖宽一点标题就回来了** —— 也就是说标题的显隐要跟宽度联动。
 *
 * ## 状态机（宽度 → 形态）
 *
 * ```
 *   44px ────────── 150px ────────────────── 288px ─────────── 720px
 *    │                 │                       │                 │
 *  折叠（竖排「目录」   标题藏起来             默认宽度          上限
 *   + 展开按钮）        （树还在，只是标题挤没了）
 * ```
 *
 * - 折叠态**保留分隔条** ⇒ 往右一拖就展开（不需要先找到按钮）。
 * - 宽度写进 `localStorage` ⇒ 下次进来还是用户自己调的那个宽度。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { ColumnResizer, clampWidth } from '../common/ColumnResizer';

/** 默认宽度（= 原 `w-72`）。 */
export const TREE_PANEL_DEFAULT_WIDTH = 288;
/** 最小宽度 —— 等于折叠态宽度（再窄就没意义了，直接折叠）。 */
export const TREE_PANEL_MIN_WIDTH = 44;
/** 最大宽度。 */
export const TREE_PANEL_MAX_WIDTH = 720;
/** 窄到这个宽度以下就**藏起「目录」标题**（标题挤不下了）。 */
export const TREE_PANEL_TITLE_HIDE_WIDTH = 150;

export interface TreePanelState {
  /** 当前宽度（px）。 */
  width: number;
  /** 是否折叠成竖排窄条。 */
  collapsed: boolean;
  /** 「目录」标题是否显示（宽度不够就藏起来）。 */
  showTitle: boolean;
}

export interface ResizableTreePanelProps {
  /** `localStorage` 键（按 scope 区分，避免两个实例互相覆盖）。 */
  storageKey: string;
  /** 内容渲染函数（拿到当前形态状态）。 */
  children: (state: TreePanelState) => React.ReactNode;
}

function readStoredWidth(storageKey: string): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    if (!Number.isFinite(parsed)) return null;
    return clampWidth(parsed, TREE_PANEL_MIN_WIDTH, TREE_PANEL_MAX_WIDTH);
  } catch {
    // localStorage 可能被禁用（隐私模式）⇒ 用默认值。
    return null;
  }
}

export const ResizableTreePanel: React.FC<ResizableTreePanelProps> = ({
  storageKey,
  children,
}) => {
  const [width, setWidth] = useState<number>(
    () => readStoredWidth(storageKey) ?? TREE_PANEL_DEFAULT_WIDTH,
  );
  // 拖动过程中不写盘（只在结束时写一次）—— 与仓库既有的 dock 宽度做法一致。
  const widthRef = useRef(width);
  widthRef.current = width;

  useEffect(() => {
    // storageKey 变了（scope 切换）⇒ 重新读一次。
    const stored = readStoredWidth(storageKey);
    setWidth(stored ?? TREE_PANEL_DEFAULT_WIDTH);
  }, [storageKey]);

  const persist = useCallback(
    (next: number) => {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.setItem(storageKey, String(next));
      } catch {
        /* swallow —— 存不了不影响使用 */
      }
    },
    [storageKey],
  );

  const handleResize = useCallback((next: number) => {
    setWidth(clampWidth(next, TREE_PANEL_MIN_WIDTH, TREE_PANEL_MAX_WIDTH));
  }, []);

  const handleResizeEnd = useCallback(
    (next: number) => {
      persist(clampWidth(next, TREE_PANEL_MIN_WIDTH, TREE_PANEL_MAX_WIDTH));
    },
    [persist],
  );

  const expand = useCallback(() => {
    const next = TREE_PANEL_DEFAULT_WIDTH;
    setWidth(next);
    persist(next);
  }, [persist]);

  const state = useMemo<TreePanelState>(() => {
    const collapsed = width <= TREE_PANEL_MIN_WIDTH;
    return {
      width,
      collapsed,
      showTitle: !collapsed && width >= TREE_PANEL_TITLE_HIDE_WIDTH,
    };
  }, [width]);

  return (
    <div
      className="relative shrink-0 border-r border-claude-border overflow-hidden bg-claude-bg"
      style={{ width: `${width}px` }}
      data-testid="file-tree-panel"
      data-collapsed={state.collapsed ? 'true' : 'false'}
      data-width={width}
    >
      {state.collapsed ? (
        /* 折叠态：竖排「目录」+ 展开按钮。分隔条仍在（往右一拖就展开）。 */
        <div className="h-full flex flex-col items-center gap-2 pt-2 overflow-hidden">
          <button
            type="button"
            onClick={expand}
            title="展开目录"
            aria-label="展开目录"
            data-testid="file-tree-expand"
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            <ChevronRightIcon className="w-4 h-4" />
          </button>
          <span
            className="text-[11px] tracking-widest text-claude-textSecondary select-none"
            style={{ writingMode: 'vertical-rl' }}
          >
            目录
          </span>
        </div>
      ) : (
        /* ⭐ 2026-12-06 批注：搜索框 + 操作按钮固定显示，不随目录滚动。
           面板本身不再整体滚动；由 DirectoryTree 内部让「只有树列表」滚动。 */
        <div className="h-full flex flex-col">{children(state)}</div>
      )}

      <ColumnResizer
        width={width}
        edge="right"
        min={TREE_PANEL_MIN_WIDTH}
        max={TREE_PANEL_MAX_WIDTH}
        resetTo={TREE_PANEL_DEFAULT_WIDTH}
        onResize={handleResize}
        onResizeEnd={handleResizeEnd}
        ariaLabel="拖动调整目录区宽度"
        title="拖动调整目录区宽度（双击复位）"
        testId="file-tree-resizer"
      />
    </div>
  );
};

export default ResizableTreePanel;
