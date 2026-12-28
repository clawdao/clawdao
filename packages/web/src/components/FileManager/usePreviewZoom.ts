/**
 * components/FileManager/usePreviewZoom.ts —— **预览区缩放**的状态与输入（hook）
 *
 * ## 三个输入通道
 *
 * | 通道 | 落点 | 备注 |
 * |---|---|---|
 * | **Ctrl/⌘ + 滚轮** | 预览内容容器上的**原生** wheel 监听 | ⚠️ 必须 `{ passive: false }` —— React 19 的 `onWheel` 是被动根监听 ⇒ `preventDefault()` 无效 ⇒ ctrl+滚轮会被当成页面缩放吞掉 |
 * | **浮层 pill**（`-` `NN%` `+` `重置`） | `PreviewZoomToolbar` | 用户 2026-11-14 图1 指定 |
 * | **Ctrl/⌘ + `+` / `-` / `0`** | `window` keydown | 只在**指针悬停预览区**或**焦点在预览区**时生效 ⇒ 不抢全局快捷键 |
 *
 * ## 为什么滚轮要「累计」
 *
 * 鼠标滚轮一格 ≈ 100px，触控板一格 ≈ 3~15px。
 * ⇒ 累计 deltaY、每满 100px 走一档：鼠标滚一格 = 走一档；触控板 = 平滑递进。
 *
 * @module components/FileManager/usePreviewZoom
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { isPreviewZoomMessage } from '@clawdao/clawdao/shared/preview-zoom';

import {
  accumulateZoomDelta,
  clampPreviewZoom,
  formatPreviewZoom,
  isEditableTarget,
  PREVIEW_ZOOM_DEFAULT,
  previewZoomKeyAction,
  stepPreviewZoom,
} from '../../services/preview/previewZoom';

export interface UsePreviewZoomResult {
  /** 当前倍率（1 = 100%）。 */
  zoom: number;
  /** 百分比文案（`110%`）。 */
  percent: string;
  /** 放大一档。 */
  zoomIn: () => void;
  /** 缩小一档。 */
  zoomOut: () => void;
  /** 回到 100%。 */
  resetZoom: () => void;
  /** 挂到**预览内容容器**上（wheel 监听 + 命中判定都靠它）。 */
  containerRef: React.RefObject<HTMLDivElement>;
  /** 指针是否悬停在预览区（键盘快捷键的生效条件之一）。 */
  hovered: boolean;
  /** 悬停状态 setter（容器 onMouseEnter / onMouseLeave）。 */
  setHovered: (value: boolean) => void;
}

export function usePreviewZoom(resetKey?: string | null): UsePreviewZoomResult {
  const [zoom, setZoom] = useState<number>(PREVIEW_ZOOM_DEFAULT);
  const [hovered, setHovered] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  /** 滚轮累计量（跨事件保留）。 */
  const wheelAccRef = useRef(0);
  /** 悬停状态给键盘监听读（避免把 hover 放进依赖导致监听反复重挂）。 */
  const hoveredRef = useRef(false);
  hoveredRef.current = hovered;

  /**
   * ⭐ 换文件 ⇒ 回到 100%。
   *
   * 理由：倍率是**看这份文件时的视角**，不是全局偏好 —— 上一份文档放大到 300%，
   * 切到另一份还是 300% 会让人「怎么突然看不清了」。
   */
  useEffect(() => {
    wheelAccRef.current = 0;
    setZoom(PREVIEW_ZOOM_DEFAULT);
  }, [resetKey]);

  const zoomIn = useCallback(() => {
    setZoom(current => stepPreviewZoom(current, 1));
  }, []);

  const zoomOut = useCallback(() => {
    setZoom(current => stepPreviewZoom(current, -1));
  }, []);

  const resetZoom = useCallback(() => {
    wheelAccRef.current = 0;
    setZoom(PREVIEW_ZOOM_DEFAULT);
  }, []);

  /**
   * ⭐ **原生** wheel 监听（非 passive）—— ctrl/⌘ + 滚轮缩放。
   *
   * ⚠️ 为什么不能用 React 的 `onWheel`：React 19 给 wheel 挂的是**被动**根监听
   *   ⇒ 事件里 `preventDefault()` 不生效 ⇒ 浏览器的「页面缩放」会先一步把画面缩掉。
   */
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      // 阻止浏览器/WebView 的整页缩放 —— 我们自己接管这一步。
      event.preventDefault();
      const { acc, steps } = accumulateZoomDelta(wheelAccRef.current, event.deltaY);
      wheelAccRef.current = acc;
      if (!steps) return;
      // `steps > 0` = 向下滚 = 缩小。
      setZoom(current => stepPreviewZoom(current, -steps));
    };

    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  /**
   * ⭐ HTML 预览的 ctrl+滚轮**中继**。
   *
   * 预览 iframe 是**跨源文档** ⇒ 它内部的 wheel 事件**不会冒泡到父页**
   * ⇒ 上面那个原生监听收不到 ⇒ 由 sidecar 注入的 relay 脚本
   *   `window.parent.postMessage(...)` 代为上报（`shared/preview-zoom.ts`）。
   */
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isPreviewZoomMessage(event.data)) return;
      const { acc, steps } = accumulateZoomDelta(wheelAccRef.current, event.data.deltaY);
      wheelAccRef.current = acc;
      if (!steps) return;
      setZoom(current => stepPreviewZoom(current, -steps));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  /**
   * 键盘：`Ctrl/⌘ + +` / `-` / `0`。
   *
   * ⭐ 生效条件：**指针悬停在预览区** 或 **焦点在预览区内** ⇒
   *   在聊天输入框里按 `Ctrl+-` 不会误伤（在输入框里本就被 `isEditableTarget` 挡住）。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      if (event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const element = containerRef.current;
      const active = document.activeElement;
      const inside = Boolean(element && active && element.contains(active));
      if (!hoveredRef.current && !inside) return;

      const action = previewZoomKeyAction(event.key);
      if (!action) return;
      event.preventDefault();
      if (action === 'in') zoomIn();
      else if (action === 'out') zoomOut();
      else resetZoom();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomIn, zoomOut, resetZoom]);

  const percent = useMemo(() => formatPreviewZoom(zoom), [zoom]);

  return { zoom, percent, zoomIn, zoomOut, resetZoom, containerRef, hovered, setHovered };
}

/** 供外部把任意值夹到合法档位（复用同一套语义）。 */
export { clampPreviewZoom };
