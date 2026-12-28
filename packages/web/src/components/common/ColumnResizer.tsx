/**
 * ColumnResizer —— **可拖拽的列宽手柄**（单一实现）。
 *
 * ## 为什么要有这个共享组件
 *
 * 仓库里此前有 **4 份几乎逐字相同**的手柄实现
 * （`main-stage` / `SessionSidePanel` / `BossPreviewPanel` / `right-panel`），
 * 外加 `AppRightDock` 的一个变体 ⇒ 同一件事五份实现 ⇒ 改一处忘其余
 * （coding-standards §10「同一族逻辑只能有一份」）。
 *
 * ⭐ plan 108（2026-11-10）：`SessionSidePanel` 整条删除（它那份手柄就是第五份抄写）
 * ⇒ 存量 5 份降到 4 份（`main-stage` / `BossPreviewPanel` / `right-panel`
 * + `AppRightDock` 的变体）。
 *
 * ⇒ 新增的可拖拽列（文件浏览的「目录」区）**不再抄第五份**，
 *   而是用这一个共享组件。
 *
 * ## 交互契约
 *
 * - **拖动**：按住手柄左右拖 ⇒ 宽度实时变化（已 clamp 到 `[min, max]`）。
 * - **方向**：`edge="right"` = 手柄在面板**右边**（面板在左）⇒ 往右拖变宽；
 *   `edge="left"` = 手柄在面板左边（面板在右）⇒ 往左拖变宽。
 * - **双击**：命中 `resetTo` 时复位到该宽度（不是「双击归零」）。
 * - **键盘**：手柄可聚焦，`←` / `→` 每次调 16px（`Shift` 调 64px），
 *   ⇒ 无障碍可用，不强依赖鼠标。
 *
 * ## 拖动生命周期（2026-11-09 修「粘滞到鼠标上」）
 *
 * 用户截图反馈：拖动分隔条**有时候会粘滞到鼠标上，拖不了、甩不掉**。
 * 根因与修法全部收敛到 `columnResizeDrag.ts`（这里只做接线）：
 * 拖动期间铺全屏 shield 挡 iframe + pointer capture + 丢 `pointerup` 自愈。
 * ⭐ 本组件**不自己**挂 pointer 监听 / 改 body 样式 —— 那正是上一版
 * 会残留 `col-resize` 光标、监听器永远不摘的原因。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  beginColumnResizeDrag,
  clampWidth,
  type ColumnResizeDrag,
} from './columnResizeDrag';

// `clampWidth` 从这里继续可 import（历史调用点：`ResizableTreePanel`），
// 但真实实现只有 `columnResizeDrag.ts` 一份。
export { clampWidth } from './columnResizeDrag';

export interface ColumnResizerProps {
  /** 当前宽度（px）。拖动起点与键盘调整都以它为基准。 */
  width: number;
  /** 手柄贴在面板的哪一侧。`right` = 面板在左（往右拖变宽）。 */
  edge?: 'left' | 'right';
  min: number;
  max: number;
  /** 双击复位到的宽度（不给 ⇒ 双击无动作）。 */
  resetTo?: number;
  /** 无障碍标签（会被读屏念出来）。 */
  ariaLabel?: string;
  /** 提示气泡文案。 */
  title?: string;
  /** 测试锚点。 */
  testId?: string;
  className?: string;
  /** 拖动过程中的回调（实时）。 */
  onResize: (width: number) => void;
  /** 拖动结束时的回调（用于持久化）。 */
  onResizeEnd?: (width: number) => void;
}

export const ColumnResizer: React.FC<ColumnResizerProps> = ({
  width,
  edge = 'right',
  min,
  max,
  resetTo,
  ariaLabel = '拖动调整宽度',
  title,
  testId,
  className = '',
  onResize,
  onResizeEnd,
}) => {
  const sign = edge === 'right' ? 1 : -1;
  const dragRef = useRef<ColumnResizeDrag | null>(null);
  const [dragging, setDragging] = useState(false);

  // 组件在拖动途中被卸载（切视图 / 关面板）⇒ 必须收尾：
  // 否则 shield / body 的光标 / window 监听会全部留在页面上（「甩不掉」）。
  useEffect(
    () => () => {
      dragRef.current?.finish();
      dragRef.current = null;
    },
    [],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      // 只认主键（左键 / 触摸）；右键、中键不启动拖动。
      if (e.button !== 0) return;
      // 防止拖动时选中文字 / 触发浏览器原生拖拽。
      e.preventDefault();
      e.stopPropagation();

      // 上一会话可能因为 pointerup 丢了而卡在「拖动中」⇒ 拿起手柄时先收尾，
      // 保证一定从干净状态开始（这就是「甩不掉」的兜底之一）。
      dragRef.current?.finish();
      dragRef.current = null;
      setDragging(true);

      // `drag` 先声明再赋值：`onEnd` 理论上可能被同步调用（非 DOM 环境的兜底路径），
      // 不能在这里用 TDZ 的 `const`。
      let drag: ColumnResizeDrag | null = null;
      drag = beginColumnResizeDrag({
        startX: e.clientX,
        startWidth: width,
        sign,
        min,
        max,
        pointerId: e.pointerId,
        captureTarget: e.currentTarget,
        onResize,
        onEnd: (lastWidth) => {
          setDragging(false);
          if (dragRef.current === drag) dragRef.current = null;
          onResizeEnd?.(lastWidth);
        },
      });
      dragRef.current = drag;
    },
    [max, min, onResize, onResizeEnd, sign, width],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 64 : 16;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onResize(clampWidth(width - step * sign, min, max));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onResize(clampWidth(width + step * sign, min, max));
      }
    },
    [min, max, onResize, sign, width],
  );

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={width}
      tabIndex={0}
      title={title ?? ariaLabel}
      data-testid={testId}
      data-dragging={dragging ? 'true' : 'false'}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => {
        if (typeof resetTo !== 'number') return;
        const next = clampWidth(resetTo, min, max);
        onResize(next);
        onResizeEnd?.(next);
      }}
      className={`absolute top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-claude-accent/30 active:bg-claude-accent/50 transition-colors z-10 touch-none select-none ${className}`}
      style={edge === 'right' ? { right: 0 } : { left: 0 }}
    />
  );
};

export default ColumnResizer;
