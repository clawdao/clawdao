/**
 * MarkdownField —— 可复用的「Markdown 内容」输入区。
 *
 * ⭐ v1.0.35 / plan 124 —— 为什么是它：
 *   1. **复用系统里已有的 Markdown 编辑器**（`components/RichEditor`），
 *      而不是再造一个「textarea + 预览」⇒ 渲染管线（marked / 本地图片解析 /
 *      主题）只有**一份**，不可能和右侧栏那份漂移。
 *   2. **三态**：编辑（源码）/ 预览（渲染结果）/ 对照（上下并排）——
 *      写 Markdown 的同时能看见渲染成什么样。
 *   3. **右下角拖拽放大**：长内容不用挤在小框里（高度由本组件自己管，
 *      宽度变化通过 `onResize` 报给宿主，让宿主把自己的容器一起放宽）。
 *
 * ⚠️ 为什么 `RichEditor` 是**懒加载**的：
 *   它带着 CodeMirror + antd + jspdf + html2canvas，体积不小；
 *   本组件会被**常驻**在任务弹窗里（弹窗是静态 import 的）⇒
 *   静态引入会把这些全拖进首屏 chunk ⇒ 改成 `React.lazy`，
 *   只有真的打开弹窗才下载。加载期间降级成普通 textarea（**还能打字**）。
 */
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { EditorMode } from '../RichEditor';

// 懒加载：见文件头注释（首屏 chunk 不背 CodeMirror / jspdf 的重量）。
const RichEditor = React.lazy(() => import('../RichEditor'));

export interface MarkdownFieldResizeDelta {
  /** 相对拖拽起点的横向位移（px）—— 宿主据此放宽自己的宽度。 */
  deltaX: number;
  /** 相对拖拽起点的纵向位移（px）—— 本组件据此改高度。 */
  deltaY: number;
}

export interface MarkdownFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** 初始高度（px）。 */
  defaultHeight?: number;
  /** 拖拽时的最小高度（px）。 */
  minHeight?: number;
  /** 拖拽时的最大高度（px）；实际还会被「视口 72%」再夹一道。 */
  maxHeight?: number;
  /** 拖拽开始（宿主可在此记下自己的起始宽度）。 */
  onResizeStart?: () => void;
  /** 拖拽中（宿主可据此改自己的宽度）。 */
  onResize?: (delta: MarkdownFieldResizeDelta) => void;
  /** 拖拽结束。 */
  onResizeEnd?: () => void;
  /** 无障碍名（读屏会念出来）。 */
  ariaLabel?: string;
}

const MODE_OPTIONS: ReadonlyArray<{ key: EditorMode; label: string; hint: string }> = [
  { key: 'source', label: '编辑', hint: '写 Markdown 源码' },
  { key: 'preview', label: '预览', hint: '只看渲染结果' },
  { key: 'split', label: '对照', hint: '上下对照：源码 + 渲染结果' },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export const MarkdownField: React.FC<MarkdownFieldProps> = ({
  value,
  onChange,
  placeholder = '支持 Markdown…',
  defaultHeight = 260,
  minHeight = 140,
  maxHeight = 640,
  onResizeStart,
  onResize,
  onResizeEnd,
  ariaLabel = 'Markdown 内容',
}) => {
  const [mode, setMode] = useState<EditorMode>('split');
  const [height, setHeight] = useState(defaultHeight);
  // 拖拽起点：高度用「起点高度 + 位移」算（不能用 prev，否则会累积）。
  const dragRef = useRef<{ x: number; y: number; startHeight: number } | null>(null);
  // 拖拽中途要读到的最新值（回调 / 上下限）⇒ 走 ref，避免重建监听器。
  const heightRef = useRef(height);
  heightRef.current = height;
  const propsRef = useRef({ minHeight, maxHeight, onResizeStart, onResize, onResizeEnd });
  propsRef.current = { minHeight, maxHeight, onResizeStart, onResize, onResizeEnd };
  // 卸载时的清理句柄（拖拽途中组件被卸载 ⇒ window 上不留幽灵监听）。
  const cleanupDragRef = useRef<(() => void) | null>(null);

  // 组件卸载 ⇒ 摘掉 window 上的拖拽监听（仓库既有纪律：监听不许留）。
  useEffect(() => () => {
    cleanupDragRef.current?.();
    cleanupDragRef.current = null;
  }, []);

  /**
   * ⭐ 拖拽会话 —— **window 级监听**，不靠 `setPointerCapture`。
   *
   * 实测（浏览器真拖，2026-11-17）：`setPointerCapture` **没有生效** ——
   * 探针显示 `pointermove` 的 target 从把手一路变成了下面的 DIV
   * ⇒ 事件根本没回到把手上 ⇒ 高度不变。
   * ⇒ 改用仓库既有的稳妥做法（`components/common/columnResizeDrag.ts` 同款）：
   *   按下时在 `window` 上挂 `pointermove / pointerup / pointercancel`，
   *   松手（或组件卸载）时摘掉 ⇒
   *   ① 指针移出把手、甚至移出窗口，也照样跟手；
   *   ② 不依赖任何浏览器的 capture 实现差异。
   */
  const handleGripDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragRef.current = { x: e.clientX, y: e.clientY, startHeight: heightRef.current };
    propsRef.current.onResizeStart?.();

    const onMove = (ev: PointerEvent) => {
      const start = dragRef.current;
      if (!start) return;
      const deltaX = ev.clientX - start.x;
      const deltaY = ev.clientY - start.y;
      const { minHeight: min, maxHeight: max, onResize } = propsRef.current;
      // 高度上限再夹一道视口（72%）⇒ 拖到底也不会顶出屏幕。
      const cap = Math.max(min, Math.min(max, Math.round(window.innerHeight * 0.72)));
      setHeight(clamp(start.startHeight + deltaY, min, cap));
      onResize?.({ deltaX, deltaY });
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (cleanupDragRef.current) cleanupDragRef.current = null;
      dragRef.current = null;
      propsRef.current.onResizeEnd?.();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    // 组件在拖拽途中被卸载 ⇒ 也得摘监听（否则 window 上留着手柄的幽灵）。
    cleanupDragRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, []);

  return (
    <div
      className="border border-claude-border rounded-lg overflow-hidden bg-white"
      data-testid="markdown-field"
    >
      {/* 顶部：模式切换（本组件自带，不复用 RichEditor 那条 antd 工具栏 ——
          那条带「复制到公众号 / 导出 / 主题」，在任务弹窗里没有意义） */}
      <div className="flex items-center gap-1 px-2 py-1 bg-claude-surfaceInset border-b border-claude-border">
        {MODE_OPTIONS.map(({ key, label, hint }) => (
          <button
            key={key}
            type="button"
            title={hint}
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
            className={`px-2 py-0.5 rounded text-xs transition-colors ${
              mode === key
                ? 'bg-claude-blue text-white'
                : 'text-claude-textSecondary hover:bg-claude-surfaceHover hover:text-claude-text'
            }`}
          >
            {label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-claude-textTertiary select-none">
          支持 Markdown · 右下角可拖拽放大
        </span>
      </div>

      {/* 编辑区 */}
      <div
        className="relative"
        style={{ height }}
        data-testid="markdown-field-editor"
        data-height={height}
      >
        <Suspense
          fallback={
            <textarea
              value={value}
              onChange={(e) => onChange(e.target.value)}
              placeholder={placeholder}
              aria-label={ariaLabel}
              className="w-full h-full px-3 py-2 border-0 text-sm resize-none focus:outline-none"
            />
          }
        >
          <RichEditor
            value={value}
            onChange={onChange}
            mode={mode}
            onModeChange={setMode}
            language="markdown"
            // 弹窗是窄列 ⇒ 上下对照比左右对照挤得开。
            splitDirection="column"
            showToolbar={false}
            height={height}
            minHeight={height}
            // 外层已经有边框 ⇒ 里面的 Card 边框/圆角去掉（避免双层边框）。
            className="!border-0 !rounded-none"
          />
        </Suspense>

        {/* 右下角拖拽把手（拖拽会话在 window 上，理由见 handleGripDown 注释） */}
        <div
          role="separator"
          aria-label="拖拽调整编辑器大小"
          title="拖拽调整大小"
          data-testid="markdown-field-resize-grip"
          onPointerDown={handleGripDown}
          className="absolute right-0 bottom-0 z-10 w-4 h-4 flex items-end justify-end p-0.5
                     cursor-nwse-resize text-claude-textTertiary hover:text-claude-text select-none"
          style={{ touchAction: 'none' }}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M8.5 4.5 L4.5 8.5 M8.5 7.5 L7.5 8.5 M8.5 1.5 L1.5 8.5"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </div>
      </div>
    </div>
  );
};

export default MarkdownField;
