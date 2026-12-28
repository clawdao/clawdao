/**
 * components/FileManager/previewZoom.ts —— **预览区缩放档位**（纯函数 · 零 DOM）
 *
 * ## 为什么是「视口缩放」而不是「像素放大」
 *
 * 用户 2026-11-14 批注：「按住 ctrl + 滚轮 可以**放大页面文字浏览**」⇒ 要的是
 * **文字重新换行**（版心变窄 ⇒ 行数变多），不是把字拉成马赛克。
 * ⇒ 用 CSS `zoom`（**会改变布局**）而不是 `transform: scale()`（**不改布局** ⇒
 *   放大后滚动容器的 `scrollHeight` 仍是未缩放高度 ⇒ **放大的内容滚不到底**）。
 *
 * ## 为什么这一层是纯函数
 *
 * 缩放要接三个地方（md / 图片 / html），还有 wheel 增量换算。
 * 写成纯函数 ⇒ ① 单测不必起 DOM；② 三类预览**共用同一套档位语义**，
 * 不会出现「图片 110% = md 105%」这种漂移。
 *
 * @module services/preview/previewZoom
 */

/** 最小倍率（50%）。再小基本看不清了。 */
export const PREVIEW_ZOOM_MIN = 0.5;

/** 最大倍率（300%）。再大一行字就撑破面板了。 */
export const PREVIEW_ZOOM_MAX = 3;

/** 图片大图查看器的最大倍率（500%）。看流程图/架构图细节时需要更高的倍率。 */
export const PREVIEW_LIGHTBOX_ZOOM_MAX = 5;

/** 一档的步长（10%）。 */
export const PREVIEW_ZOOM_STEP = 0.1;

/** 默认倍率。 */
export const PREVIEW_ZOOM_DEFAULT = 1;

/**
 * ⭐ 滚轮「一格」对应的像素阈值。
 *
 * 鼠标滚轮一格 ≈ 100px；触控板一格 ≈ 3~15px。
 * ⇒ **累计** deltaY，每满 100px 才走一档：
 *   - 鼠标滚轮：滚一格 = 走一档 ✓（不跳格）
 *   - 触控板：连续滑动 = 平滑递进 ✓（不会一滑就 300%）
 */
export const PREVIEW_ZOOM_WHEEL_UNIT = 100;

/** 两位小数的量化：把 `0.1 + 0.1` 这类浮点尾巴（0.30000000000000004）收干净。 */
function quantize(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 把任意倍率夹到合法区间。
 *
 * @param value 原始倍率（非数字 ⇒ 默认值）
 * @param max 倍率上限（默认 `PREVIEW_ZOOM_MAX`；大图查看器可传更高值）
 */
export function clampPreviewZoom(value: number, max: number = PREVIEW_ZOOM_MAX): number {
  if (!Number.isFinite(value)) return PREVIEW_ZOOM_DEFAULT;
  return quantize(Math.min(max, Math.max(PREVIEW_ZOOM_MIN, value)));
}

/**
 * 步进。
 *
 * @param current 当前倍率
 * @param direction 档数：`> 0` 放大 / `< 0` 缩小 / `= 0` 不动（每 1 档 = `PREVIEW_ZOOM_STEP`）
 * @param max 倍率上限（默认 `PREVIEW_ZOOM_MAX`）
 */
export function stepPreviewZoom(current: number, direction: number, max: number = PREVIEW_ZOOM_MAX): number {
  if (!direction) return clampPreviewZoom(current, max);
  const next = clampPreviewZoom(current, max) + direction * PREVIEW_ZOOM_STEP;
  return clampPreviewZoom(next, max);
}

/**
 * 百分比文案：`1` ⇒ `100%`；`1.1` ⇒ `110%`。
 */
export function formatPreviewZoom(value: number, max: number = PREVIEW_ZOOM_MAX): string {
  const percent = Math.round(clampPreviewZoom(value, max) * 100);
  return `${percent}%`;
}

/**
 * CSS 值。**必须是字符串** —— React 的 `style` 传数字会补 `px`
 * （`zoom: 1.1` ⇒ `zoom: 1.1px` ⇒ 无效）。
 */
export function previewZoomCssValue(value: number, max: number = PREVIEW_ZOOM_MAX): string {
  return String(clampPreviewZoom(value, max));
}

/**
 * 滚轮增量累计 ⇒ 走几档。
 *
 * ⚠️ 累计值**留在外面**（调用方存 ref）：一次性消费会让触控板「停一下就归零」，
 * 攒够一格再滚才动 ⇒ 手感是「一格一格跳」。
 *
 * @param acc 累计的 deltaY（正 = 向下滚 = 缩小方向）
 * @param deltaY 本次滚轮增量
 * @return `{ acc, steps }` —— `steps` 的符号即方向（正 = 缩小，负 = 放大）
 */
export function accumulateZoomDelta(acc: number, deltaY: number): { acc: number; steps: number } {
  if (!Number.isFinite(deltaY) || deltaY === 0) return { acc, steps: 0 };
  const total = acc + deltaY;
  const steps = Math.trunc(total / PREVIEW_ZOOM_WHEEL_UNIT);
  if (steps === 0) return { acc: total, steps: 0 };
  // 只消费整格的部分，余数留到下一格。
  return { acc: total - steps * PREVIEW_ZOOM_WHEEL_UNIT, steps };
}

/**
 * 快捷键命中判定：Ctrl/⌘ + `+` / `-` / `0`。
 *
 * @param key `event.key`
 * @returns `'in' | 'out' | 'reset' | null`
 */
export function previewZoomKeyAction(key: string): 'in' | 'out' | 'reset' | null {
  if (key === '0') return 'reset';
  // `=` 是未按 Shift 的 `+`；`+` 是按了 Shift 的 `=`（不同布局）。
  if (key === '+' || key === '=') return 'in';
  if (key === '-' || key === '_') return 'out';
  return null;
}

/** 平移坐标 / 尺寸（纯数值，零 DOM）。 */
export interface LightboxOffset {
  x: number;
  y: number;
}

export interface LightboxSize {
  width: number;
  height: number;
}

/**
 * 把大图查看器的拖动偏移夹在「放大后图片仍能覆盖视口」的范围内。
 *
 * 图片以中心为原点缩放：放大 `zoom` 倍后，图片相对视口每边最多多出
 * `(image * zoom - viewport) / 2`，拖动超过这个距离就会露出黑边。
 * 尺寸为 0（尚未布局 / jsdom）时不做夹取，避免误把偏移清零。
 */
export function clampLightboxOffset(
  offset: LightboxOffset,
  zoom: number,
  viewport: LightboxSize,
  image: LightboxSize,
): LightboxOffset {
  if (zoom <= PREVIEW_ZOOM_DEFAULT) return { x: 0, y: 0 };
  if (viewport.width <= 0 || viewport.height <= 0 || image.width <= 0 || image.height <= 0) {
    return offset;
  }
  const maxX = Math.max(0, (image.width * zoom - viewport.width) / 2);
  const maxY = Math.max(0, (image.height * zoom - viewport.height) / 2);
  return {
    x: Math.round(Math.min(maxX, Math.max(-maxX, offset.x))),
    y: Math.round(Math.min(maxY, Math.max(-maxY, offset.y))),
  };
}

/**
 * 事件目标是不是「可编辑区」（输入框 / textarea / contenteditable / CodeMirror）。
 *
 * ⭐ 缩放快捷键**不能抢**输入框的键（否则打字时 `Ctrl+-` 会把预览缩掉）。
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  // CodeMirror 把自己的 contenteditable 放在内部节点上 ⇒ 往上找一层。
  return Boolean(target.closest('.cm-editor, .cm-content'));
}
