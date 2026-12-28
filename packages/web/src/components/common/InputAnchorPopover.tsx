/**
 * InputAnchorPopover — 弹窗家族的定位底座（v1.0.32，用户图1 要求）。
 *
 * ask_user_question / 安全审批 / 其他「LLM 停下来问用户」的浮层，不再全屏
 * 居中，而是**悬浮在聊天输入框上方、底部贴输入框上边框**。CEO 聊与员工
 * 会话共用 ChatInput（components/common/ChatShell.tsx），它的 textarea
 * 恒带 aria-label="message"，这里只认这一个 anchor — 同一时刻只会有一个
 * 可见聊天输入区，querySelector 拿到的就是当前聊天列的输入框。
 *
 * 行为：
 *   - 找不到 anchor（单元测试 / 非聊天页）→ 退化为全屏居中，逻辑不变；
 *   - Esc / 点遮罩 → onDismiss（**由 `dismissPolicy` 决定**，见下）；
 *   - resize / 内层滚动会重测（capture 阶段 scroll 监听 + rAF 合帧）；
 *   - 面板自身渲染 pop-panel（半透明浅灰 + 毛玻璃），children 只放内容。
 *
 * ⭐⭐⭐ v1.0.35 / plan 131 —— **关闭策略**（用户 2026-11-18）：
 *   「权限确认弹窗 ask_your_questions 等弹窗，当鼠标点击空白处的时候就会关闭，
 *     这个设计很不友好，很容易误操作，应该添加一个明确的关闭按钮，
 *     没有明确操作不能消失」
 *
 *   ⇒ 新增 `dismissPolicy`：
 *   | 策略 | 点空白 | Esc | 谁在用 |
 *   |---|---|---|---|
 *   | `'dismiss'`（默认，老行为） | 关 | 关 | 计划条 / 目标条（**信息类**浮层） |
 *   | `'explicit'`（新） | **不关** | **不关** | 安全审批 / ask_user_question（**决策类**） |
 *
 *   ⭐ 为什么决策类要这样：
 *   「点空白 = 拒绝授权 / 跳过问题」是**误操作**的高发路径（手一抖就点了）；
 *   而且安全审批里 Esc 的语义是「**拒绝**」⇒ 误按 Esc = 误拒。
 *   ⇒ 决策类弹窗**只能**由显式按钮（拒绝 / 允许 / 跳过 / 右上角 ×）结束。
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
// ⭐ v1.0.34 / plan 085 W1 —— z-index 从**段位表**取（唯一真相源）。
import { DIALOG_LAYERS, type DialogLayerName } from './dialog-layers';

/**
 * ⭐ 关闭策略。
 *
 * - `'dismiss'`：点遮罩 / Esc 都会关（**信息类**浮层的老行为，保持不变）。
 * - `'explicit'`：**只有显式按钮能关**（决策类弹窗；误操作零成本）。
 */
export type PopoverDismissPolicy = 'dismiss' | 'explicit';

export interface InputAnchorPopoverProps {
  open: boolean;
  /** Esc 或点击遮罩。调用方决定语义（取消 / 拒绝）。 */
  onDismiss: () => void;
  children: React.ReactNode;
  /** a11y：role=dialog 的 aria-label。 */
  ariaLabel: string;
  /** 面板最大宽度（默认 560）。宽度跟随输入框，min(输入框宽, maxWidth)。 */
  maxWidth?: number;
  /**
   * v1.0.32 — 自定义锚点（缺省回落到 COMPOSER_SELECTOR）。
   * PlanStrip 弹出用 pill 按钮自身。
   */
  anchor?: HTMLElement | null;
  /** 固定面板宽度（px）。缺省：跟随 anchor 宽度（钳到 [280, maxWidth]）。 */
  width?: number | null;
  /** 面板最大高度上限（px）。缺省：可用空间（anchor 顶部到视口顶）。 */
  heightCap?: number | null;
  /**
   * z-index 段位（plan 085 W1）。默认 `approval`（决策点底座的最小档）。
   * ⚠️ 缺省值来自 {@link DIALOG_LAYERS}，**不许**再写裸数字。
   */
  layer?: DialogLayerName;
  /**
   * ⭐ v1.0.35 —— 关闭策略（默认 `'dismiss'` = 老行为）。
   * ⚠️ **决策类弹窗必须传 `'explicit'`** ⇒ 点空白 / Esc 都不关。
   */
  dismissPolicy?: PopoverDismissPolicy;
  /** ⭐ v1.0.35 —— 是否渲染右上角的**显式关闭按钮**（默认 false）。 */
  showCloseButton?: boolean;
  /** ⭐ v1.0.35 —— 关闭按钮的无障碍标签。 */
  closeLabel?: string;
}

/** textarea[aria-label="message"] — ChatInput 的固定 aria（ChatShell.tsx）。 */
export const COMPOSER_SELECTOR = 'textarea[aria-label="message"]';

interface Box {
  left: number;
  bottom: number;
  width: number;
  maxHeight: number;
}

export const InputAnchorPopover: React.FC<InputAnchorPopoverProps> = ({
  open,
  onDismiss,
  children,
  ariaLabel,
  maxWidth = 560,
  anchor,
  width: widthProp,
  heightCap,
  layer = 'approval',
  dismissPolicy = 'dismiss',
  showCloseButton = false,
  closeLabel = '关闭',
}) => {
  const zIndex = DIALOG_LAYERS[layer];
  // ⭐ v1.0.35 —— 决策类弹窗（'explicit'）只有**显式按钮**能关它。
  const explicitOnly = dismissPolicy === 'explicit';
  const [box, setBox] = useState<Box | null>(null);
  // v1.0.32 (hotfix) — Esc keydown 监听稳定持有 onDismiss 引用。
  // 消费方传的 onDismiss 通常是裸函数（`() => setX(false)`），每次 render
  // 都是新引用；直接放 effect deps 会重连监听。把最新 onDismiss 存 ref，
  // effect 只在 [open] 切换时注册一次，Esc 触发时拿 ref 调最新版本。
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const measure = useCallback(() => {
    const el = anchor ?? document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    if (r.width === 0 && r.height === 0) return null; // 输入区不可见（tab 切换）
    const width =
      widthProp !== undefined && widthProp !== null
        ? Math.min(widthProp, vw - 16)
        : Math.min(Math.max(r.width, 280), maxWidth);
    const left = Math.min(Math.max(r.left + (r.width - width) / 2, 8), vw - width - 8);
    // 底部贴输入框上边框上方 10px（向上弹出）
    const bottom = vh - r.top + 10;
    const available = Math.max(120, r.top - 18);
    const maxHeight =
      heightCap !== undefined && heightCap !== null
        ? Math.min(available, Math.max(80, heightCap))
        : available;
    return { left, bottom, width, maxHeight };
  }, [anchor, widthProp, heightCap, maxWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    setBox(measure());
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setBox(measure()));
    };
    window.addEventListener('resize', update);
    // capture: 聊天消息区是内层滚动容器，普通 window scroll 收不到
    window.addEventListener('scroll', update, true);
    // Esc 关闭：底座契约（plan 047 §7 + v1.0.32 视觉改版）—— 注释里写了
    // 「Esc / 点遮罩 → onDismiss」，但之前没真正注册 keydown 监听，弹窗
    // 只剩 60s auto-dismiss + 点遮罩 两条路。document-level + capture，
    // textarea / button 内的 Esc 也能被收上来（textarea 自身对 Esc 没有
    // 默认行为，不会和我们的 onDismiss 抢）。preventDefault 是为了避免
    // 触发 Tauri WebView 自带的「按 Esc 关全屏」之类的副作用。
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // ⭐ v1.0.35 —— 'explicit' 策略下 Esc **不关**（决策类弹窗：
        //   Esc 在安全审批里语义是「拒绝」⇒ 误按 = 误拒 ⇒ 不再绑定）。
        if (explicitOnly) return;
        e.preventDefault();
        e.stopPropagation();
        onDismissRef.current();
      }
    };
    document.addEventListener('keydown', onKey, true);
    const el = anchor ?? document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
    const ro =
      typeof ResizeObserver !== 'undefined' && el
        ? new ResizeObserver(update)
        : null;
    ro?.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('keydown', onKey, true);
      ro?.disconnect();
    };
  }, [open, measure, anchor, explicitOnly]);

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  const veil = (
    <div
      aria-hidden="true"
      className="pop-veil"
      // ⭐ v1.0.35 —— 'explicit' 策略下点空白**不关**（只挡点击，防止误触背后的界面）。
      onClick={explicitOnly ? undefined : onDismiss}
      style={{ position: 'fixed', inset: 0, zIndex }}
    />
  );

  const panelStyle: React.CSSProperties =
    box === null
      ? // 找不到 anchor（测试 / 非聊天页）：全屏居中退化
        {
          position: 'relative',
          width: 520,
          maxWidth: '92vw',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
        }
      : {
          position: 'fixed',
          left: box.left,
          bottom: box.bottom,
          width: box.width,
          maxHeight: box.maxHeight,
          display: 'flex',
          flexDirection: 'column',
        };

  return createPortal(
    <>
      {veil}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        className="pop-panel overflow-hidden"
        style={{ ...panelStyle, zIndex: zIndex + 1 }}
      >
        {/*
          ⭐ v1.0.35 —— **显式关闭按钮**（`showCloseButton`）。
          决策类弹窗（`dismissPolicy="explicit"`）靠它给出「明确的关闭操作」。
          ⚠️ 绝对定位在面板右上角 ⇒ 调用方要给内容**留出右上角空间**
          （`pr-7` 之类），否则会压到自己的标题。
        */}
        {showCloseButton && (
          <button
            type="button"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onDismiss}
            data-testid="popover-close-button"
            className="absolute right-1.5 top-1.5 z-10 rounded p-1 text-claude-textTertiary transition-colors hover:bg-claude-surfaceInset hover:text-claude-text"
          >
            <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden="true">
              <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
            </svg>
          </button>
        )}
        <div className="overflow-y-auto overscroll-contain" style={{ minHeight: 0 }}>
          {children}
        </div>
      </div>
    </>,
    document.body,
  );
};

export default InputAnchorPopover;
