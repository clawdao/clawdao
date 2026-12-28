/**
 * components/common/ImageLightbox.tsx —— 图片大图查看器（缩放 + 拖动平移）
 *
 * 点击图片缩略图的全屏预览。Antd Modal 包 black/85 遮罩，图片等比适配视口。
 * Esc / 点遮罩 / 点关闭按钮都能关。
 *
 * 查看大图（流程图 / 架构图）时支持：
 *   · 浮层 pill：`−` `NN%` `+` `重置`（复用 `PreviewZoomToolbar`）
 *   · 滚轮缩放（无需 Ctrl/⌘，向上放大 / 向下缩小；按 Ctrl/⌘ 同样生效）
 *   · 放大后按住拖动平移（双击切换 100% ↔ 200%）
 *   · 键盘 `+` / `-` / `0`（输入框内不抢键）
 *
 * 支持 `src`（data/blob/http URL）与 `filePath`（本地绝对路径 ⇒ blob URL，
 * 绕过 Tauri asset 协议在 macOS 上的 403）两种来源。
 *
 * 用法:
 *   <ImageLightbox src={lightbox.src} alt={lightbox.alt} onClose={() => setLightbox(null)} />
 *   <ImageLightbox filePath={fullPath} alt={fileName} onClose={() => setLightboxOpen(false)} />
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import { XMarkIcon } from '@heroicons/react/24/outline';

import { useLocalFileUrl } from '../../hooks/useLocalFileUrl';
import { PreviewZoomToolbar } from '../FileManager/PreviewZoomToolbar';
import {
  accumulateZoomDelta,
  clampLightboxOffset,
  clampPreviewZoom,
  formatPreviewZoom,
  isEditableTarget,
  PREVIEW_LIGHTBOX_ZOOM_MAX,
  PREVIEW_ZOOM_DEFAULT,
  previewZoomKeyAction,
  stepPreviewZoom,
  type LightboxOffset,
} from '../../services/preview/previewZoom';

export interface ImageLightboxProps {
  /** 图片 URL（data URL / blob URL / http(s) URL）。与 filePath 二选一。 */
  src?: string;
  /** 本地文件绝对路径；内部经 `useLocalFileUrl` 转成 blob URL。 */
  filePath?: string;
  alt?: string;
  open?: boolean;
  onClose: () => void;
  /** 缩放上限，默认 500%（`PREVIEW_LIGHTBOX_ZOOM_MAX`）。 */
  maxZoom?: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  src,
  filePath,
  alt,
  open = true,
  onClose,
  maxZoom = PREVIEW_LIGHTBOX_ZOOM_MAX,
}) => {
  const { url: localUrl, loading, error } = useLocalFileUrl(filePath);
  const resolvedSrc = filePath ? localUrl : src;

  const [zoom, setZoom] = useState<number>(PREVIEW_ZOOM_DEFAULT);
  const [offset, setOffset] = useState<LightboxOffset>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wheelAccRef = useRef(0);
  const dragRef = useRef<DragState | null>(null);

  // 换图 / 重开 ⇒ 回到 100% 居中视角（与预览区缩放同一语义）。
  useEffect(() => {
    wheelAccRef.current = 0;
    dragRef.current = null;
    setDragging(false);
    setZoom(PREVIEW_ZOOM_DEFAULT);
    setOffset({ x: 0, y: 0 });
  }, [open, src, filePath]);

  const applyZoom = useCallback((value: number) => {
    setZoom(clampPreviewZoom(value, maxZoom));
  }, [maxZoom]);

  const stepZoom = useCallback((direction: number) => {
    setZoom((current) => stepPreviewZoom(current, direction, maxZoom));
  }, [maxZoom]);

  const zoomIn = useCallback(() => stepZoom(1), [stepZoom]);
  const zoomOut = useCallback(() => stepZoom(-1), [stepZoom]);

  const reset = useCallback(() => {
    wheelAccRef.current = 0;
    setZoom(PREVIEW_ZOOM_DEFAULT);
    setOffset({ x: 0, y: 0 });
  }, []);

  // 回到 ≤100% 时平移归零（没有溢出可拖）。
  useEffect(() => {
    if (zoom <= PREVIEW_ZOOM_DEFAULT) setOffset({ x: 0, y: 0 });
  }, [zoom]);

  // 缩小时把已有的拖动偏移收回到合法范围（否则缩小后图片会偏离中心）。
  useEffect(() => {
    const stage = stageElRef.current;
    const img = imgRef.current;
    if (!stage || !img || zoom <= PREVIEW_ZOOM_DEFAULT) return;
    setOffset((prev) => clampLightboxOffset(
      prev,
      zoom,
      { width: stage.clientWidth, height: stage.clientHeight },
      { width: img.offsetWidth, height: img.offsetHeight },
    ));
  }, [zoom]);

  /**
   * ⭐ 原生非 passive wheel 监听：React 19 的 onWheel 是被动的，
   *   `preventDefault()` 无效 ⇒ 必须由原生监听接管滚轮缩放，避免浏览器整页缩放。
   * ⚠️ 用 **ref callback** 而不是 effect 挂监听：antd Modal 的 Portal 在自身
   *   effect 里才挂载子节点 ⇒ 组件 effect 执行时 stageRef 可能还是 null。
   */
  const wheelCleanupRef = useRef<(() => void) | null>(null);
  const attachStage = useCallback((node: HTMLDivElement | null) => {
    wheelCleanupRef.current?.();
    wheelCleanupRef.current = null;
    stageElRef.current = node;
    if (!node) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { acc, steps } = accumulateZoomDelta(wheelAccRef.current, event.deltaY);
      wheelAccRef.current = acc;
      if (!steps) return;
      // 向上滚（deltaY < 0）= 放大。
      stepZoom(-steps);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    wheelCleanupRef.current = () => node.removeEventListener('wheel', onWheel);
  }, [stepZoom]);

  useEffect(() => () => wheelCleanupRef.current?.(), []);

  // 键盘 `+` / `-` / `0`：不抢输入框的键，Esc 交给 antd Modal 关闭。
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || isEditableTarget(event.target)) return;
      const action = previewZoomKeyAction(event.key);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'in') zoomIn();
      else if (action === 'out') zoomOut();
      else reset();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, zoomIn, zoomOut, reset]);

  const getOffsetBounds = useCallback(() => ({
    viewport: stageElRef.current
      ? { width: stageElRef.current.clientWidth, height: stageElRef.current.clientHeight }
      : { width: 0, height: 0 },
    image: imgRef.current
      ? { width: imgRef.current.offsetWidth, height: imgRef.current.offsetHeight }
      : { width: 0, height: 0 },
  }), []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (zoom <= PREVIEW_ZOOM_DEFAULT || event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const { viewport, image } = getOffsetBounds();
    setOffset(clampLightboxOffset(
      {
        x: drag.baseX + (event.clientX - drag.startX),
        y: drag.baseY + (event.clientY - drag.startY),
      },
      zoom,
      viewport,
      image,
    ));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (zoom > PREVIEW_ZOOM_DEFAULT) reset();
    else applyZoom(2);
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width="90vw"
      centered
      destroyOnClose
      closable={false}
      maskClosable={!dragging}
      styles={{
        body: { padding: 0 },
        wrapper: { background: 'transparent', boxShadow: 'none' },
      }}
      maskStyle={{ background: 'rgba(0, 0, 0, 0.85)' }}
    >
      <div
        ref={attachStage}
        data-testid="image-lightbox-stage"
        data-zoom={zoom}
        className="relative flex items-center justify-center overflow-hidden select-none mx-auto"
        style={{
          width: '88vw',
          height: '88vh',
          cursor: dragging ? 'grabbing' : zoom > PREVIEW_ZOOM_DEFAULT ? 'grab' : 'zoom-in',
          touchAction: 'none',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
      >
        {filePath && error ? (
          <div className="text-sm text-red-400 bg-red-500/10 rounded px-3 py-2">图片加载失败</div>
        ) : filePath && loading ? (
          <div className="text-sm text-white/80 bg-black/40 rounded px-3 py-2">图片加载中...</div>
        ) : (
          <img
            ref={imgRef}
            src={resolvedSrc}
            alt={alt ?? ''}
            data-testid="image-lightbox-img"
            className="max-w-full max-h-full object-contain rounded shadow-2xl select-none"
            draggable={false}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
          />
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭预览"
          className="absolute top-2 right-2 w-9 h-9 rounded-full bg-black/50 hover:bg-black/70 text-white flex items-center justify-center transition-colors"
        >
          <XMarkIcon className="w-5 h-5" />
        </button>
        {alt && (
          <div className="absolute bottom-14 left-1/2 -translate-x-1/2 px-3 py-1 rounded bg-black/50 text-white text-xs max-w-[80vw] truncate">
            {alt}
          </div>
        )}
        <PreviewZoomToolbar
          percent={formatPreviewZoom(zoom, maxZoom)}
          visible
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onReset={reset}
        />
      </div>
    </Modal>
  );
};

export default ImageLightbox;
