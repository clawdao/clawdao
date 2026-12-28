import React, { useState, useCallback, useEffect } from 'react';
import { invoke } from '../../services/tauri';
import type { ScreenshotResult } from '../../hooks/useNativeBridge';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ScreenshotOverlayProps {
  onCapture: (result: ScreenshotResult) => void;
  onCancel: () => void;
}

/**
 * 截图区域选择遮罩 — v0.7.0
 *
 * 全屏半透明遮罩，支持鼠标拖拽选择截图区域。
 * ESC 取消，Enter 确认，松开鼠标自动确认。
 */
const ScreenshotOverlay: React.FC<ScreenshotOverlayProps> = ({ onCapture, onCancel }) => {
  const [isDragging, setIsDragging] = useState(false);
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);

  const [rect, setRect] = useState<Rect | null>(null);

  const getClientPos = (e: React.MouseEvent | MouseEvent) => ({
    x: e.clientX,
    y: e.clientY,
  });

  const calculateRect = (start: { x: number; y: number }, end: { x: number; y: number }): Rect => {
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);
    return { x, y, width, height };
  };

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const pos = getClientPos(e);
    setIsDragging(true);
    setStartPos(pos);

    setRect(null);
  }, []);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isDragging || !startPos) return;
      const pos = getClientPos(e);
      setRect(calculateRect(startPos, pos));
    },
    [isDragging, startPos]
  );

  const doCapture = useCallback(
    async (captureRect: Rect) => {
      if (captureRect.width < 10 || captureRect.height < 10) {
        onCancel();
        return;
      }

      try {
        const result = await invoke<ScreenshotResult>('capture_area', {
          req: {
            x: Math.round(captureRect.x),
            y: Math.round(captureRect.y),
            width: Math.round(captureRect.width),
            height: Math.round(captureRect.height),
            screenIndex: 0,
          },
        });
        onCapture(result);
      } catch (e) {
        console.error('[ScreenshotOverlay] capture_area failed:', e);
        onCancel();
      }
    },
    [onCapture, onCancel]
  );

  const handleMouseUp = useCallback(() => {
    if (!isDragging || !rect) {
      setIsDragging(false);
      return;
    }
    setIsDragging(false);
    doCapture(rect);
  }, [isDragging, rect, doCapture]);

  // ESC 取消 / Enter 确认
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      } else if (e.key === 'Enter' && rect && !isDragging) {
        doCapture(rect);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, rect, isDragging, doCapture]);

  return (
    <div
      className="fixed inset-0 z-[100] cursor-crosshair"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* 半透明遮罩 */}
      <div className="absolute inset-0 bg-black/40" />

      {/* 选择区域高亮 */}
      {rect && (
        <>
          <div
            className="absolute border-2 border-claude-accent bg-claude-accent/10 pointer-events-none"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
          />
          {/* 尺寸标签 */}
          <div
            className="absolute px-2 py-1 rounded bg-claude-accent text-white text-xs font-mono pointer-events-none"
            style={{
              left: rect.x,
              top: rect.y - 24,
            }}
          >
            {rect.width} × {rect.height}
          </div>
        </>
      )}

      {/* 提示文字 */}
      <div className="absolute bottom-8 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg bg-black/60 text-white text-sm pointer-events-none select-none">
        拖拽选择截图区域 · 松开确认 · ESC 取消
      </div>
    </div>
  );
};

export default ScreenshotOverlay;
