/**
 * columnResizeDrag —— 列宽拖拽的「一次拖动会话」（单一实现）。
 *
 * ## 用户诉求（2026-11-09 截图反馈）
 *
 * 「拖动调整目录区宽度」这个分隔条**有时候会粘滞到鼠标上，拖不了、甩不掉**。
 *
 * ## 根因（两条，都是「拖动脱离了用户控制」）
 *
 * ① **指针一旦进入 iframe，父文档收不到事件。**
 *    文件面板（`FileManager` reader 模式）的分隔条**紧贴**右侧预览区的左边界，
 *    而预览区是 `<iframe>`（`HtmlBrowseView`）⇒ 用户往右拖、想把目录区拖宽时，
 *    指针**几乎立刻**就落进 iframe 的文档里 ⇒ 父文档的 `window` 收不到
 *    `pointermove`（面板不跟手 = 「拖不了」），松手时指针仍在 iframe 里 ⇒
 *    收不到 `pointerup`（拖动会话永不结束 = 「粘滞 / 甩不掉」）。
 *    ⇒ 修法：拖动期间在 `document.body` 上铺一层**全屏 shield**
 *    （`position:fixed; inset:0; z-index` 拉满）盖住 iframe 与所有可交互元素
 *    ⇒ 所有 pointer 事件都落在父文档（这是决定性的、可验证的一条）。
 *
 * ② **`pointerup` 有可能根本没送达。**
 *    鼠标在应用窗口外松开、`Cmd+Tab` 切走、系统接管手势、
 *    元素在拖动中被卸载…… 都会让 `pointerup` / `pointercancel` 丢失
 *    ⇒ 监听器永远不摘、`body` 光标永远停在 `col-resize`、面板跟着鼠标跑。
 *    ⇒ 修法（四条自愈）：
 *      a. 能捕获时 `setPointerCapture`（WebKit 上可能抛 ⇒ 已吞掉）。
 *      b. `pointermove` 里发现「鼠标键其实已经松开」（`buttons === 0`）⇒
 *         立即收尾，**不再跟随**；
 *      c. `window` 的 `blur` / `document` 的 `visibilitychange(hidden)` /
 *         `Escape` / `lostpointercapture` 也收尾；
 *      d. 所有结束路径都走**同一个幂等 `finish()`**：摘监听、摘 shield、
 *         恢复 `body` 样式、回调 `onEnd` —— 只会执行一次。
 *
 * ③ **全局只允许一个活动拖拽会话**：新的 `pointerdown` 会先 `finish()` 掉
 *    旧会话 ⇒ 上一个会话哪怕因为 ② 卡住，下一次拿起手柄也一定干净。
 *
 * ## 为什么不直接写在 `ColumnResizer` 里
 *
 * 这段生命周期有 6 个结束入口 + 一份 DOM 副作用，全部塞进组件会让
 * 「组件渲染」和「命令式拖动」缠在一起；抽成纯命令式会话后
 * 守卫可以在 jsdom 里**逐条复现用户症状**（粘滞 / 甩不掉 / 样式残留）。
 */

/** 拖动期间盖住全屏的 shield 的 `data-testid`（守卫用）。 */
export const DRAG_SHIELD_TEST_ID = 'column-resize-shield';

/** shield 的层级：压过应用里所有弹窗 / iframe（CSS z-index 上限）。 */
export const DRAG_SHIELD_Z_INDEX = 2147483647;

/** 把宽度夹到 `[min, max]`（并取整）。 */
export function clampWidth(raw: number, min: number, max: number): number {
  if (!Number.isFinite(raw)) return min;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

/**
 * 拖动中的 `pointermove` 是否暴露出「鼠标键已经松开」。
 *
 * - 真实鼠标：`buttons === 0` 就是「键已松开」⇒ 立刻收尾；
 * - 其它环境（老 WebKit 的 `pointerType` 缺失、测试里的合成事件）：
 *   只有**确实见过按下态**（`sawPressedButton`）才敢判松开 ——
 *   否则会把正常拖动误杀。
 */
export function isPointerReleasedForDrag(
  ev: Pick<PointerEvent, 'buttons' | 'pointerType'>,
  sawPressedButton: boolean,
): boolean {
  const buttons = typeof ev.buttons === 'number' ? ev.buttons : 0;
  if (buttons !== 0) return false;
  if (ev.pointerType === 'mouse') return true;
  return sawPressedButton;
}

export interface ColumnResizeDrag {
  /** 是否仍在拖动中。 */
  readonly active: boolean;
  /** 当前（最后一次已应用的）宽度。 */
  currentWidth(): number;
  /**
   * 结束拖动（幂等）：摘监听、摘 shield、恢复 `body` 样式、回调 `onEnd`。
   */
  finish(): void;
}

export interface ColumnResizeDragOptions {
  /** 按下时的指针 X（`clientX`）。 */
  startX: number;
  /** 按下时的宽度（px）。 */
  startWidth: number;
  /** `edge="right"` 时 = +1（往右拖变宽），`edge="left"` 时 = -1。 */
  sign: 1 | -1;
  min: number;
  max: number;
  /** pointer capture 的指针 id（拿不到就不捕获，走 shield + window 兜底）。 */
  pointerId?: number;
  /** 期望捕获指针的元素（手柄本身）。 */
  captureTarget?: Element | null;
  /** 拖动过程中的实时回调（宽度已 clamp）。 */
  onResize: (width: number) => void;
  /** 拖动结束回调（用于持久化）—— 只会调用一次。 */
  onEnd?: (width: number) => void;
}

/** 全局唯一的活动拖拽会话。 */
let activeDrag: ColumnResizeDrag | null = null;

/** 当前是否有列宽拖拽在活动（诊断 / 守卫用）。 */
export function isColumnResizeDragActive(): boolean {
  return activeDrag !== null;
}

function createShield(): HTMLDivElement {
  const shield = document.createElement('div');
  shield.setAttribute('data-testid', DRAG_SHIELD_TEST_ID);
  shield.setAttribute('data-clawdao-column-resize-shield', 'true');
  shield.setAttribute('aria-hidden', 'true');
  shield.style.cssText = [
    'position:fixed',
    // ⚠️ 用四边 0，不用 `inset:0` —— 桌面端最低支持 macOS 10.15（Safari 13），
    // 而 `inset` 简写要 Safari 14.1+，老系统上 shield 会变成 0×0（等于没铺）。
    'top:0',
    'right:0',
    'bottom:0',
    'left:0',
    `z-index:${DRAG_SHIELD_Z_INDEX}`,
    'cursor:col-resize',
    'user-select:none',
    '-webkit-user-select:none',
    'touch-action:none',
    'background:transparent',
  ].join(';');
  return shield;
}

/**
 * 开始一次列宽拖拽。返回的句柄在结束时**必须** `finish()`；
 * 组件卸载 / 新的 pointerdown 也会兜底收尾。
 */
export function beginColumnResizeDrag(options: ColumnResizeDragOptions): ColumnResizeDrag {
  // 同一时刻只允许一个会话：旧会话（可能是没收到 pointerup 的僵尸）先收尾。
  const previous = activeDrag;
  if (previous) previous.finish();

  const { startX, startWidth, sign, min, max } = options;
  let last = startWidth;
  let sawPressedButton = false;
  let finished = false;

  const drag: ColumnResizeDrag = {
    get active() {
      return !finished;
    },
    currentWidth: () => last,
    finish: () => finish(),
  };

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    // 非浏览器环境（理论上不该发生）⇒ 立刻收尾，不挂任何监听。
    finished = true;
    options.onEnd?.(last);
    return drag;
  }

  const body = document.body;
  const previousBodyCursor = body.style.cursor;
  const previousBodyUserSelect = body.style.userSelect;

  // ── ① 全屏 shield：拖动期间所有 pointer 事件都落在父文档（iframe 吃不到）──
  const shield = createShield();
  body.appendChild(shield);

  // 拖动期间锁住光标与文本选择（用 body 内联样式，结束时**逐字恢复**）。
  body.style.cursor = 'col-resize';
  body.style.userSelect = 'none';

  // ── ② 指针捕获（能拿到就捕获；WebKit/Tauri 上可能抛 ⇒ 用 shield 兜底）──
  let capturedElement: Element | null = null;
  let capturedPointerId: number | undefined;
  if (
    options.captureTarget &&
    typeof options.pointerId === 'number' &&
    typeof (options.captureTarget as Element & {
      setPointerCapture?: (pointerId: number) => void;
    }).setPointerCapture === 'function'
  ) {
    try {
      options.captureTarget.setPointerCapture(options.pointerId);
      capturedElement = options.captureTarget;
      capturedPointerId = options.pointerId;
    } catch {
      // InvalidStateError / NotFoundError 等：指针已释放或环境不支持
      // ⇒ 不依赖捕获，下面的 window 监听 + shield 仍然兜得住。
      capturedElement = null;
      capturedPointerId = undefined;
    }
  }

  const releaseCapture = () => {
    if (!capturedElement || capturedPointerId === undefined) return;
    const element = capturedElement;
    const pointerId = capturedPointerId;
    capturedElement = null;
    capturedPointerId = undefined;
    try {
      (element as Element & {
        releasePointerCapture?: (id: number) => void;
      }).releasePointerCapture?.(pointerId);
    } catch {
      /* 已经释放 / 元素已卸载 ⇒ 忽略 */
    }
  };

  // ── ③ 结束路径（全部收敛到这一个幂等函数）──
  function finish() {
    if (finished) return;
    finished = true;

    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (capturedElement) {
      capturedElement.removeEventListener('lostpointercapture', onLostPointerCapture);
    }

    releaseCapture();
    shield.remove();
    body.style.cursor = previousBodyCursor;
    body.style.userSelect = previousBodyUserSelect;

    if (activeDrag === drag) activeDrag = null;
    options.onEnd?.(last);
  }

  const onPointerMove = (ev: PointerEvent) => {
    if (finished) return;
    // pointerup 丢了（窗口外 / iframe 里松手 / 系统接管）⇒ 键已松开 ⇒ 立刻收尾，
    // **不要再按本次移动的位移改宽度**（否则就是用户说的「粘滞到鼠标上」）。
    if (isPointerReleasedForDrag(ev, sawPressedButton)) {
      finish();
      return;
    }
    if (ev.buttons > 0) sawPressedButton = true;
    const delta = (ev.clientX - startX) * sign;
    last = clampWidth(startWidth + delta, min, max);
    options.onResize(last);
  };
  const onPointerUp = () => finish();
  const onWindowBlur = () => finish();
  const onLostPointerCapture = () => finish();
  const onKeyDown = (ev: KeyboardEvent) => {
    // Escape = 用户放弃这次拖动（保留已拖到的宽度，符合「所见即所得」）。
    if (ev.key === 'Escape') finish();
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') finish();
  };

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (capturedElement) {
    capturedElement.addEventListener('lostpointercapture', onLostPointerCapture);
  }

  activeDrag = drag;
  return drag;
}
