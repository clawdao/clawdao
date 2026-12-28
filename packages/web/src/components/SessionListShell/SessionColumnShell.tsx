/**
 * SessionColumnShell —— 会话列**外壳**（老板页 / 员工页共享，单一实现）。
 *
 * ## 为什么要有这个共享组件
 *
 * 老板页（main-stage 的 boss-session-list-column）与员工页
 * （SessionPanel 的左侧列）此前各自实现列宽拖拽 / 固定宽度，
 * 且**都没有**「折叠进左侧边沿」的能力（批注 2026-12-13 三次：
 * 「这个会话列表栏可以折叠进左侧边沿（老板页也要能折叠进左侧边沿）」）。
 * ⇒ 抽成这一个外壳：拖宽 + 折叠 + 持久化只写一份，两页共用。
 *
 * ## 交互契约
 *
 * - **展开态**：左侧竖列（宽度可拖，复用共享 `ColumnResizer`，edge="right"）；
 *   右边分割线中点挂一个 ‹ 折叠小把手。
 * - **折叠态**：收成一条 24px 的窄轨贴在左侧边沿，点 › 展开回去。
 * - **持久化**：`${storageKey}:width` / `${storageKey}:collapsed`，
 *   重启后恢复。
 *
 * 外壳只管「壳」——列表内容（新建会话 / 搜索 / 分组 / 行）由调用方
 * 通过 `children` 提供，数据与行为完全留在各自页面。
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronDoubleLeftIcon,
  ChevronDoubleRightIcon,
} from '@heroicons/react/24/outline';
import { ColumnResizer } from '../common/ColumnResizer';

const COLLAPSED_RAIL_WIDTH = 24;

export interface SessionColumnShellProps {
  /** localStorage 命名空间（宽度 / 折叠状态都挂在它下面）。 */
  storageKey: string;
  /** 列内容（列表头 + 滚动列表 + 底栏等，由调用方拼装）。 */
  children: React.ReactNode;
  /** 无持久化记录时的初始宽度。 */
  defaultWidth?: number;
  min?: number;
  max?: number;
  /** 双击分割线复位到的宽度。 */
  resetTo?: number;
  /** 展开态外层 testid。 */
  testId?: string;
  /** 折叠态窄轨 testid（默认 `${testId}-collapsed`）。 */
  collapsedTestId?: string;
  /** 分割线拖动手柄 testid。 */
  resizerTestId?: string;
  /** 拖动手柄的无障碍标签 / 提示。 */
  resizerLabel?: string;
  /** 展开态的引导锚点（员工页 `data-guide-id="sessions.list"`）。 */
  guideId?: string;
  /** 折叠轨上的竖排文字（默认「会话」）。 */
  collapsedLabel?: string;
}

const readNum = (raw: string | null, fallback: number, min: number, max: number) => {
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
};

export const SessionColumnShell: React.FC<SessionColumnShellProps> = ({
  storageKey,
  children,
  defaultWidth = 256,
  min = 220,
  max = 560,
  resetTo,
  testId,
  collapsedTestId,
  resizerTestId,
  resizerLabel = '拖动调整会话列表宽度',
  guideId,
  collapsedLabel = '会话',
}) => {
  const widthKey = `${storageKey}:width`;
  const collapsedKey = `${storageKey}:collapsed`;

  const [width, setWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return defaultWidth;
    return readNum(window.localStorage.getItem(widthKey), defaultWidth, min, max);
  });
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(collapsedKey) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(widthKey, String(width));
    } catch {
      // 配额 / 隐私模式 ⇒ 退化为本次会话内有效
    }
  }, [widthKey, width]);

  const persistCollapsed = useCallback(
    (next: boolean) => {
      setCollapsed(next);
      try {
        window.localStorage.setItem(collapsedKey, next ? '1' : '0');
      } catch {
        // ignore — 折叠退化为本次会话内有效
      }
    },
    [collapsedKey],
  );

  if (collapsed) {
    return (
      <div
        data-testid={collapsedTestId ?? (testId ? `${testId}-collapsed` : undefined)}
        className="shrink-0 flex flex-col items-center gap-2 py-2 bg-claude-surface border-r border-claude-border"
        style={{ width: COLLAPSED_RAIL_WIDTH }}
      >
        <button
          type="button"
          onClick={() => persistCollapsed(false)}
          title="展开会话列表"
          aria-label="展开会话列表"
          data-testid={testId ? `${testId}-expand` : undefined}
          className="p-0.5 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          <ChevronDoubleRightIcon className="w-4 h-4" />
        </button>
        <span
          className="text-[10px] text-claude-textTertiary select-none"
          style={{ writingMode: 'vertical-rl' }}
        >
          {collapsedLabel}
        </span>
      </div>
    );
  }

  return (
    <div
      {...(guideId ? { 'data-guide-id': guideId } : {})}
      data-testid={testId}
      className="relative shrink-0 border-r border-claude-border flex flex-col min-w-0 bg-claude-surface"
      style={{ width }}
    >
      {children}
      {/* 批注3（2026-12-13 三次）—— 分割线可左右拖拽（老板页已有，
          员工页这次补齐；同一份实现 = 共享 ColumnResizer）。 */}
      <ColumnResizer
        width={width}
        edge="right"
        min={min}
        max={max}
        resetTo={resetTo}
        ariaLabel={resizerLabel}
        title={resizerLabel}
        testId={resizerTestId}
        onResize={setWidth}
      />
      {/* 批注4（2026-12-13 三次）—— 折叠进左侧边沿的把手：
          挂在分割线中点，不占列内布局空间。 */}
      <button
        type="button"
        onClick={() => persistCollapsed(true)}
        title="折叠会话列表"
        aria-label="折叠会话列表"
        data-testid={testId ? `${testId}-collapse` : undefined}
        className="absolute right-0 top-1/2 -translate-y-1/2 z-20 w-4 h-10 rounded-l border border-r-0 border-claude-border bg-claude-surface flex items-center justify-center text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
      >
        <ChevronDoubleLeftIcon className="w-3 h-3" />
      </button>
    </div>
  );
};

export default SessionColumnShell;
