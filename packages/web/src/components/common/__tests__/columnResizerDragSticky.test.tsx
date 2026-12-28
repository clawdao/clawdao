// @vitest-environment jsdom
/**
 * 2026-11-09 —— 文件面板「目录区」分隔条**粘滞到鼠标上**的回归守卫。
 *
 * ## 用户诉求（截图 + 批注）
 *
 * 「『拖动调整目录区宽度』出现鼠标粘滞现象，有时候会粘滞到鼠标上，
 *   拖不了、甩不掉，请检查处理」
 *
 * ## 根因（详见 `../columnResizeDrag.ts` 头注）
 *
 * ① 分隔条紧贴右侧预览区，而预览区是 `<iframe>` ⇒ 往右拖时指针落进
 *    iframe ⇒ 父文档收不到 `pointermove`（拖不了）、松手收不到
 *    `pointerup`（甩不掉）。
 * ② `pointerup` 可能丢在窗口外 / 系统手势 / 卸载里 ⇒ 监听与 `col-resize`
 *    光标永远不清理。
 *
 * ## 守卫钉住 6 件事
 *
 * G1 松手事件丢了 ⇒ 下一次移动必须**立刻收尾**，且**不再按位移改宽度**；
 * G2 拖动期间必须有**全屏 shield**（fixed / inset 0 / z-index 拉满 /
 *    是 body 最后一个子节点 ⇒ 压过 iframe 与弹窗），结束后必须摘掉；
 * G3 `window` blur / 页面被隐藏 ⇒ 收尾；
 * G4 `Escape` ⇒ 收尾；
 * G5 拖动途中卸载组件 ⇒ 收尾（shield / body 样式 / 监听都不许留）；
 * G6 body 的 `cursor` / `userSelect` **逐字恢复**（不动用户既有内联值）。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React from 'react';

import {
  ResizableTreePanel,
  TREE_PANEL_DEFAULT_WIDTH,
} from '../../FileManager/ResizableTreePanel';
import {
  DRAG_SHIELD_TEST_ID,
  DRAG_SHIELD_Z_INDEX,
  beginColumnResizeDrag,
  isColumnResizeDragActive,
  isPointerReleasedForDrag,
} from '../columnResizeDrag';

const STORAGE_KEY = 'clawdao:fileManager:treeWidth:space';

function panel(): HTMLElement {
  return screen.getByTestId('file-tree-panel');
}
function resizer(): HTMLElement {
  return screen.getByTestId('file-tree-resizer');
}
function currentWidth(): number {
  return Number(panel().getAttribute('data-width'));
}
function shield(): HTMLElement | null {
  return document.querySelector(`[data-testid="${DRAG_SHIELD_TEST_ID}"]`);
}

/** 真实鼠标的 pointer init（`pointerType` 必须是 `mouse`，否则丢键判定不生效）。 */
const pointerInit = (over: Record<string, unknown> = {}) => ({
  pointerId: 7,
  pointerType: 'mouse',
  buttons: 1,
  button: 0,
  ...over,
});

function press(x = 300) {
  fireEvent.pointerDown(resizer(), pointerInit({ clientX: x }));
}
function moveTo(x: number, over: Record<string, unknown> = {}) {
  fireEvent.pointerMove(window, pointerInit({ clientX: x, ...over }));
}
function release(x = 300) {
  fireEvent.pointerUp(window, pointerInit({ clientX: x, buttons: 0 }));
}

function renderPanel() {
  return render(
    <ResizableTreePanel storageKey={STORAGE_KEY}>
      {(s) => <div>{s.showTitle ? '目录' : null}</div>}
    </ResizableTreePanel>,
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
  // 兜底：任何遗留的 shield 都不许跨用例存活（否则后面的断言会假绿）。
  document.querySelectorAll(`[data-testid="${DRAG_SHIELD_TEST_ID}"]`).forEach((el) => el.remove());
});

describe('丢键判定（纯函数）', () => {
  it('鼠标：buttons===0 ⇒ 判定为「键已松开」', () => {
    expect(
      isPointerReleasedForDrag({ buttons: 0, pointerType: 'mouse' }, false),
    ).toBe(true);
    expect(
      isPointerReleasedForDrag({ buttons: 1, pointerType: 'mouse' }, true),
    ).toBe(false);
  });

  it('pointerType 缺失（老 WebKit / 合成事件）：只有「见过按下态」才敢判松开', () => {
    expect(isPointerReleasedForDrag({ buttons: 0, pointerType: '' }, false)).toBe(false);
    expect(isPointerReleasedForDrag({ buttons: 0, pointerType: '' }, true)).toBe(true);
    // 触摸 / 笔：只要还按着（buttons>0）就绝不收尾。
    expect(
      isPointerReleasedForDrag({ buttons: 1, pointerType: 'touch' }, true),
    ).toBe(false);
  });
});

describe('G1 —— pointerup 丢了也不许粘滞（甩不掉）', () => {
  it('松手事件丢失后，下一次 pointermove 立刻收尾，且不按该次位移改宽度', () => {
    renderPanel();
    press(300);
    moveTo(372);
    expect(currentWidth()).toBe(360);

    // ⛔ 不派发 pointerup —— 复现「在 iframe / 窗口外松手」。
    // 指针重新回到父文档后的第一帧：buttons===0 ⇒ 键其实早已松开。
    moveTo(700, { buttons: 0 });

    // ① 不许再跟随（否则就是用户说的「粘滞到鼠标上」）。
    expect(currentWidth()).toBe(360);
    // ② 拖动会话必须已经收尾：shield 摘掉、光标恢复。
    expect(shield()).toBeNull();
    expect(document.body.style.cursor).toBe('');
    expect(panel().getAttribute('data-width')).toBe('360');

    // ③ 监听器必须真的摘掉了：后续移动（即使假装按着键）也不许改宽度。
    moveTo(999, { buttons: 1 });
    expect(currentWidth()).toBe(360);
  });

  it('同一个手柄第二次按下时，上一个僵尸会话会被强制收尾（不会叠加两个 shield）', () => {
    renderPanel();
    press(300);
    moveTo(372);
    expect(shield()).not.toBeNull();

    // 旧会话没收到 pointerup（僵尸）⇒ 再按一次手柄。
    press(360);
    expect(document.querySelectorAll(`[data-testid="${DRAG_SHIELD_TEST_ID}"]`).length).toBe(1);

    // 新会话照常工作。
    moveTo(420);
    expect(currentWidth()).toBe(420);
    release(420);
    expect(shield()).toBeNull();
  });
});

describe('G7 —— 全局只允许一个活动拖拽会话（模块级兜底）', () => {
  it('直接连开两个会话 ⇒ 旧会话被强制收尾，页面上只剩一个 shield', () => {
    const opts = { startX: 100, startWidth: 288, sign: 1 as const, min: 44, max: 720 };
    const first = beginColumnResizeDrag({ ...opts, onResize: () => {} });
    expect(isColumnResizeDragActive()).toBe(true);
    expect(shield()).not.toBeNull();

    const second = beginColumnResizeDrag({ ...opts, onResize: () => {} });
    // ⭐ 旧会话必须先收尾：否则两个 shield / 两套监听同时存在（僵尸会话叠加）。
    expect(first.active).toBe(false);
    expect(document.querySelectorAll(`[data-testid="${DRAG_SHIELD_TEST_ID}"]`).length).toBe(1);

    second.finish();
    expect(second.active).toBe(false);
    expect(isColumnResizeDragActive()).toBe(false);
    expect(shield()).toBeNull();
  });
});

describe('G2 —— 拖动期间有全屏 shield（挡 iframe）', () => {
  it('shield 固定全屏 / z-index 拉满 / 是 body 最后一个子节点（压过预览 iframe）', () => {
    // 模拟真实布局：预览区的 iframe 早就挂在 body 上（应用里是 HtmlBrowseView）。
    const fakePreview = document.createElement('iframe');
    fakePreview.setAttribute('data-testid', 'fake-preview-iframe');
    document.body.appendChild(fakePreview);

    renderPanel();
    press(300);
    moveTo(348);

    const el = shield();
    expect(el).not.toBeNull();
    expect(el!.style.position).toBe('fixed');
    expect(el!.style.top).toBe('0px');
    expect(el!.style.right).toBe('0px');
    expect(el!.style.bottom).toBe('0px');
    expect(el!.style.left).toBe('0px');
    expect(el!.style.zIndex).toBe(String(DRAG_SHIELD_Z_INDEX));
    // ⭐ 顺序决定层级：shield 必须晚于 iframe / 弹窗挂到 body 上。
    expect(document.body.lastElementChild).toBe(el);

    release(348);
    expect(shield()).toBeNull();
    fakePreview.remove();
  });
});

describe('G3/G4 —— 其它「静默丢事件」的入口也会收尾', () => {
  it('window blur（Cmd+Tab 切走）⇒ 收尾', () => {
    renderPanel();
    press(300);
    moveTo(372);

    fireEvent.blur(window);
    expect(shield()).toBeNull();
    expect(document.body.style.cursor).toBe('');
    expect(currentWidth()).toBe(360);

    moveTo(999, { buttons: 1 });
    expect(currentWidth()).toBe(360);
  });

  it('页面被隐藏（visibilitychange=hidden）⇒ 收尾', () => {
    renderPanel();
    press(300);
    moveTo(372);

    const original = document.visibilityState;
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: original,
      });
    }

    expect(shield()).toBeNull();
    expect(currentWidth()).toBe(360);
    moveTo(999, { buttons: 1 });
    expect(currentWidth()).toBe(360);
  });

  it('Escape ⇒ 收尾', () => {
    renderPanel();
    press(300);
    moveTo(372);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(shield()).toBeNull();
    expect(document.body.style.cursor).toBe('');
    moveTo(999, { buttons: 1 });
    expect(currentWidth()).toBe(360);
  });

  it('pointercancel（系统接管手势）⇒ 收尾', () => {
    renderPanel();
    press(300);
    moveTo(372);
    fireEvent.pointerCancel(window, pointerInit({ clientX: 372 }));

    expect(shield()).toBeNull();
    moveTo(999, { buttons: 1 });
    expect(currentWidth()).toBe(360);
  });
});

describe('G5 —— 拖动途中卸载组件也不许留残留', () => {
  it('unmount ⇒ shield 摘掉 / body 样式恢复 / 监听摘掉', () => {
    const { unmount } = renderPanel();
    press(300);
    moveTo(372);
    expect(shield()).not.toBeNull();

    unmount();

    expect(shield()).toBeNull();
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');

    // 卸载后再移动 ⇒ 监听已摘，不许有任何后续动作（也不许抛错）。
    expect(() => moveTo(999, { buttons: 1 })).not.toThrow();
  });
});

describe('G6 —— body 样式逐字恢复（不动用户既有内联值）', () => {
  it('拖动前 body 上已有的 cursor/userSelect 被原样恢复', () => {
    document.body.style.cursor = 'wait';
    document.body.style.userSelect = 'text';

    renderPanel();
    press(300);
    moveTo(372);
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');

    release(372);
    expect(document.body.style.cursor).toBe('wait');
    expect(document.body.style.userSelect).toBe('text');
  });
});

describe('既有行为不许回退', () => {
  it('正常拖动实时跟手 + 结束时只落盘一次 + 右键不启动拖动', () => {
    renderPanel();

    // 右键不启动。
    fireEvent.pointerDown(resizer(), pointerInit({ clientX: 300, button: 2, buttons: 2 }));
    moveTo(400);
    expect(currentWidth()).toBe(TREE_PANEL_DEFAULT_WIDTH);
    expect(shield()).toBeNull();
    release(400);

    const setItem = vi.spyOn(Storage.prototype, 'setItem');

    press(300);
    moveTo(336);
    expect(currentWidth()).toBe(324);
    release(336);
    expect(currentWidth()).toBe(324);

    const keyWrites = setItem.mock.calls.filter(([key]) => key === STORAGE_KEY);
    expect(keyWrites.length).toBe(1);
    expect(keyWrites[0][1]).toBe('324');
    // 再补一发 pointerup ⇒ 幂等，不许重复落盘 / 重复回调。
    release(336);
    expect(
      setItem.mock.calls.filter(([key]) => key === STORAGE_KEY).length,
    ).toBe(1);
    setItem.mockRestore();
  });
});
