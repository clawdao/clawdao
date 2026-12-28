/**
 * components/FileManager/PreviewZoomToolbar.tsx —— 预览区**缩放浮层**（图1 同款）
 *
 * ## 形态
 *
 * 用户 2026-11-14 图1 截图里的那枚浮层：`-` `NN%` `+` `重置`，悬停在正文上方。
 * ⇒ 本组件就是它的实现：**半透明胶囊**、贴预览区**底部居中**、
 *   指针移出预览区时淡出（倍率 ≠ 100% 时**常驻**，否则用户没法「重置」）。
 *
 * ## 为什么浮层不是常驻的
 *
 * 预览区上方已经有「预览 / 编辑 / 对照模式 / Web 端 / 移动端 …」一整排工具条（`RichEditor` 的），
 * 再塞一组常驻按钮会把工具条挤爆 ⇒ 做成**浮层**，按需出现。
 *
 * @module components/FileManager/PreviewZoomToolbar
 */
import React from 'react';

export interface PreviewZoomToolbarProps {
  /** 当前百分比文案（`110%`）。 */
  percent: string;
  /** 是否显示（悬停预览区，或倍率 ≠ 100%）。 */
  visible: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}

export function PreviewZoomToolbar({
  percent,
  visible,
  onZoomIn,
  onZoomOut,
  onReset,
}: PreviewZoomToolbarProps) {
  return (
    <div
      data-testid="preview-zoom-toolbar"
      data-visible={visible ? 'true' : 'false'}
      aria-hidden={visible ? undefined : true}
      className={[
        'absolute bottom-4 left-1/2 -translate-x-1/2 z-20',
        'flex items-center gap-1 rounded-full border border-claude-border',
        'bg-claude-surface/95 shadow-lg backdrop-blur px-2 py-1',
        'transition-opacity duration-150',
        visible ? 'opacity-100' : 'opacity-0 pointer-events-none',
      ].join(' ')}
    >
      <button
        type="button"
        onClick={onZoomOut}
        aria-label="缩小预览"
        title="缩小（Ctrl/⌘ + -）"
        data-testid="preview-zoom-out"
        className="w-6 h-6 rounded-full text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
      >
        −
      </button>
      <span
        data-testid="preview-zoom-percent"
        className="min-w-[44px] text-center text-[11.5px] font-medium text-claude-text tabular-nums"
      >
        {percent}
      </span>
      <button
        type="button"
        onClick={onZoomIn}
        aria-label="放大预览"
        title="放大（Ctrl/⌘ + +）"
        data-testid="preview-zoom-in"
        className="w-6 h-6 rounded-full text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
      >
        +
      </button>
      <button
        type="button"
        onClick={onReset}
        title="重置为 100%（Ctrl/⌘ + 0）"
        data-testid="preview-zoom-reset"
        className="ml-0.5 rounded-full px-2 py-0.5 text-[11px] text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
      >
        重置
      </button>
    </div>
  );
}

export default PreviewZoomToolbar;
