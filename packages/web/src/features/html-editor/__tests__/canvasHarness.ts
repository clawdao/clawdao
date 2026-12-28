/**
 * 画布交互层的测试装置（fix-49）。
 *
 * ⭐ **拼装顺序与真实注入完全一致**（见 `editorScript.ts`）：
 *   `canvasTargets` → `canvasTransform` → `canvasResize` → `canvasOverlay`
 *   → `canvasLayer` → `canvasPanel` → `editorGlue`
 * ⇒ 测试跑的就是浏览器里跑的那一串代码（不是「另写一份实现」）——
 *    这是本仓「同一族逻辑只能有一份实现」纪律在测试侧的落地。
 *
 * ## 为什么需要 jsdom 补丁
 *
 * jsdom 的 `getBoundingClientRect()` 恒返回 0、`elementsFromPoint()` 未实现
 * ⇒ 命中测试与拖拽数学全部失真 ⇒ 这里给元素装**固定盒子**，
 * 并按盒子实现一个**与浏览器同序**的命中测试（顶层在前）。
 */

import targetsSource from '../canvasTargets.js?raw';
import transformSource from '../canvasTransform.js?raw';
import resizeSource from '../canvasResize.js?raw';
import overlaySource from '../canvasOverlay.js?raw';
import layerSource from '../canvasLayer.js?raw';
import panelSource from '../canvasPanel.js?raw';
import glueSource from '../editorGlue.js?raw';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const boxes = new WeakMap<Element, Box>();

/** 给元素装一个固定的盒子（jsdom 的 `getBoundingClientRect` 恒为 0）。 */
export function setBox(el: Element, x: number, y: number, w: number, h: number): void {
  boxes.set(el, { x, y, w, h });
  const rect = {
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
    width: w,
    height: h,
    x,
    y,
    toJSON() {
      return this;
    },
  } as DOMRect;
  (el as HTMLElement).getBoundingClientRect = () => rect;
  // ⭐⭐ `offsetWidth/offsetHeight` 必须**跟着内联样式走** ——
  //   浏览器里 `offsetWidth` 就是「当前渲染出来的宽度」⇒ 改了 `style.width`
  //   它就变。jsdom 恒为 0 ⇒ 这里自己模拟。
  //
  //   ⭐ 为什么这条很重要（fix-51）：面板的尺寸读数就是 `offsetWidth`
  //   ⇒ 如果它恒定，**「拖动 ⇒ 数字实时变」这条用户诉求在测试里根本测不出来**
  //   （守卫会永远绿，而线上可能是红的）。
  Object.defineProperty(el, 'offsetWidth', {
    configurable: true,
    get() {
      const inline = parseFloat((el as HTMLElement).style.width);
      return isNaN(inline) ? w : inline;
    },
  });
  Object.defineProperty(el, 'offsetHeight', {
    configurable: true,
    get() {
      const inline = parseFloat((el as HTMLElement).style.height);
      return isNaN(inline) ? h : inline;
    },
  });
}

/** 读回元素当前的盒子。 */
export function boxOf(el: Element): Box | undefined {
  return boxes.get(el);
}

/**
 * 按盒子实现 `elementsFromPoint`（顶层在前 —— 与浏览器一致）。
 *
 * ⭐ 排序规则：**面积小的在前**（更内层的元素）⇒ 与浏览器的命中顺序一致。
 */
export function installHitTest(root: ParentNode = document): void {
  (document as unknown as { elementsFromPoint: unknown }).elementsFromPoint = (
    x: number,
    y: number,
  ): Element[] => {
    const hits: Element[] = [];
    root.querySelectorAll('*').forEach((el) => {
      const b = boxes.get(el);
      if (!b) return;
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) hits.push(el);
    });
    hits.sort((a, b) => {
      const ba = boxes.get(a)!;
      const bb = boxes.get(b)!;
      return ba.w * ba.h - bb.w * bb.h;
    });
    return hits;
  };
}

/** 事件（jsdom 没有 `PointerEvent`，用 `MouseEvent` 代替 —— 监听的是事件名）。 */
export function pointer(type: string, x: number, y: number, extra: MouseEventInit = {}): MouseEvent {
  return new MouseEvent(type, {
    clientX: x,
    clientY: y,
    button: 0,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
}

/** slide-editor 的最小替身（只实现胶水与画布层用到的那几个方法）。 */
export function makeEditorStub() {
  return {
    enabled: false,
    enable(this: { enabled: boolean }) {
      this.enabled = true;
    },
    setCurrentSlide() {
      /* noop */
    },
    /**
     * ⭐ 工具条的「添加文字」（fix-51）。
     *
     * 这里只是个**占位** —— 胶水启动时会把它**接管**成我们自己的实现
     * （与 fix-49 接管 delete / undo / redo 同一模式）。
     */
    addText(): boolean {
      return false;
    },
    export() {
      return document.documentElement.outerHTML;
    },
  };
}

export interface CanvasHandle {
  layer: {
    getSelected(): HTMLElement | null;
    select(el: HTMLElement | null): void;
    undo(): boolean;
    redo(): boolean;
    canUndo(): boolean;
    canRedo(): boolean;
    deleteSelected(): boolean;
    setZOrder(kind: string): boolean;
    applyLink(url: string): boolean;
    adjustSize(factor: number): boolean;
    setSize(width: number | string, height: number | string): boolean;
    addText(): boolean;
    adjustFontSize(factor: number): boolean;
    resetSelected(): boolean;
    describe(): Record<string, unknown> | null;
    isEditing(): boolean;
    commitEditing(): void;
    destroy(): void;
  };
  panel: { refresh(): void; updateMetrics(): void; position(): void; destroy(): void };
  editor: ReturnType<typeof makeEditorStub>;
  token: string;
  posted: Array<Record<string, unknown>>;
  destroy(): void;
}

let tokenSeq = 0;

/**
 * 启动整套画布交互层（等价于宿主把 bundle + token + 胶水拼成一个脚本注入预览文档）。
 *
 * @param deck 预览文档的 body HTML（必须含 `.slide`）。
 */
export async function bootCanvas(deck: string): Promise<CanvasHandle> {
  const token = `CANVAS-TOKEN-${++tokenSeq}`;
  (window as unknown as Record<string, unknown>).__CLAWDAO_EDITOR_TOKEN = token;

  document.body.innerHTML = deck;
  installHitTest(document.body);

  const editor = makeEditorStub();
  (window as unknown as Record<string, unknown>).__openclawEditor = editor;

  const posted: Array<Record<string, unknown>> = [];
  (window as unknown as { postMessage: (msg: unknown) => void }).postMessage = (msg: unknown) => {
    posted.push(msg as Record<string, unknown>);
  };

  // ⭐ 顺序 = 真实注入顺序。
  // eslint-disable-next-line no-new-func
  new Function(targetsSource)();
  // eslint-disable-next-line no-new-func
  new Function(transformSource)();
  // eslint-disable-next-line no-new-func
  new Function(resizeSource)();
  // eslint-disable-next-line no-new-func
  new Function(overlaySource)();
  // eslint-disable-next-line no-new-func
  new Function(layerSource)();
  // eslint-disable-next-line no-new-func
  new Function(panelSource)();
  // eslint-disable-next-line no-new-func
  new Function(glueSource)();

  window.dispatchEvent(new Event('load'));
  await tick();
  await tick();

  const NS = (window as unknown as { __clawdaoCanvas?: any }).__clawdaoCanvas;
  const handle = NS?.editor;
  if (!handle) throw new Error('画布交互层没有启动（胶水报：' + JSON.stringify(posted) + '）');

  return {
    layer: handle.layer,
    panel: handle.panel,
    editor,
    token,
    posted,
    destroy() {
      handle.layer.destroy();
      handle.panel.destroy();
      delete (window as unknown as Record<string, unknown>).__openclawEditor;
      delete (window as unknown as Record<string, unknown>).__CLAWDAO_EDITOR_TOKEN;
    },
  };
}

export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
