/**
 * `canvasResize` —— **「尺寸怎么算」**的守卫（fix-50）。
 *
 * ⭐ 这组用例钉的是用户原话对应的**每一条**：
 *
 * > 「希望从底部拖拽到红色边框的位置，图片和文字不改变，只要外框缩小就好。
 * > 但是，目前，是整个长方形会缩放，空白一直保留着」
 * > 「文字框，拖拽只能是缩放，期望自动换行，让文字自适应」
 *
 * ⇒ ① 容器（box）拖**底部**手柄 ⇒ **只有高度变**，宽度不变
 *   （⇒ 里面的图片 `width:100%` 与文字**尺寸完全不变**）。
 * ⇒ ② 文字（text）**只调宽度**、高度保持 auto（⇒ 浏览器天然重新排版 = 自动换行）。
 * ⇒ ③ 媒体（media）**等比**（⇒ 图片不会被拉变形）。
 *
 * ⭐ `plan()` 是**纯函数** ⇒ 这里能精确断言「哪个手柄让哪个维度变了」。
 */

import { describe, it, expect, beforeEach } from 'vitest';

import targetsSource from '../canvasTargets.js?raw';
import transformSource from '../canvasTransform.js?raw';
import resizeSource from '../canvasResize.js?raw';

// eslint-disable-next-line no-new-func
new Function(targetsSource)();
// eslint-disable-next-line no-new-func
new Function(transformSource)();
// eslint-disable-next-line no-new-func
new Function(resizeSource)();

const NS = (window as unknown as { __clawdaoCanvas: any }).__clawdaoCanvas;
const resize = NS.resize;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('⭐ 缩放模式判定', () => {
  it('⭐ 图片 ⇒ media；标题/段落 ⇒ text；div ⇒ box', () => {
    document.body.innerHTML =
      '<img id="m" src="a.jpg"><h1 id="t">标题</h1><div id="b"><p>段落</p></div>';
    expect(resize.modeOf(document.getElementById('m'))).toBe('media');
    expect(resize.modeOf(document.getElementById('t'))).toBe('text');
    expect(resize.modeOf(document.getElementById('b'))).toBe('box');
  });
});

describe('⭐⭐⭐ 容器（box）：拖底部手柄 ⇒ 只有外框变，内容不变', () => {
  it('⭐⭐⭐ 拖 s 手柄 ⇒ **宽度不变**，只有高度按位移变', () => {
    const p = resize.plan({ handle: 's', mode: 'box', startW: 482, startH: 1113, dx: 0, dy: -400 });
    // ⭐ 宽度**原封不动** ⇒ 里面的图（width:100%）与文字尺寸不变。
    expect(p.width).toBe(null);
    expect(p.height).toBe(713);
    // 底边往下 ⇒ 上边不动。
    expect(p.shiftX).toBe(0);
    expect(p.shiftY).toBe(0);
  });

  it('⭐⭐ 拖 se 手柄 ⇒ 宽高都变，且**左上角不动**（锚点在左上）', () => {
    const p = resize.plan({ handle: 'se', mode: 'box', startW: 482, startH: 1113, dx: 50, dy: -100 });
    expect(p.width).toBe(532);
    expect(p.height).toBe(1013);
    expect(p.shiftX).toBe(0);
    expect(p.shiftY).toBe(0);
  });

  it('⭐⭐⭐ 拖 nw 手柄 ⇒ 对角（右下）钉住 ⇒ left/top 补上位移', () => {
    const p = resize.plan({ handle: 'nw', mode: 'box', startW: 482, startH: 1113, dx: -40, dy: -60 });
    expect(p.width).toBe(522);
    expect(p.height).toBe(1173);
    // ⭐ 左边跟着动 ⇒ 补 left；上边跟着动 ⇒ 补 top。
    expect(p.shiftX).toBe(-40);
    expect(p.shiftY).toBe(-60);
  });

  it('⭐ 尺寸有下限（再小也点不中）', () => {
    const p = resize.plan({ handle: 'se', mode: 'box', startW: 100, startH: 100, dx: -9999, dy: -9999 });
    expect(p.width).toBe(resize.MIN_SIZE);
    expect(p.height).toBe(resize.MIN_SIZE);
  });
});

describe('⭐⭐⭐ 文字（text）：只调宽度 ⇒ 自动换行', () => {
  it('⭐⭐⭐ 高度**永远是 auto**（不设）⇒ 内容自己决定高度', () => {
    const p = resize.plan({ handle: 'e', mode: 'text', startW: 448, startH: 127, dx: -148, dy: 0 });
    expect(p.width).toBe(300);
    expect(p.height).toBe(null);
  });

  it('⭐⭐⭐ 上下/角手柄对文字**无效**（plan 返回 null ⇒ 什么都不改）', () => {
    for (const h of ['n', 's', 'ne', 'nw', 'se', 'sw']) {
      const p = resize.plan({ handle: h, mode: 'text', startW: 448, startH: 127, dx: 10, dy: 10 });
      expect(p, h).toBe(null);
    }
  });

  it('⭐⭐ 拖 w 手柄 ⇒ 宽度变，且右边钉住（补 left）', () => {
    const p = resize.plan({ handle: 'w', mode: 'text', startW: 448, startH: 127, dx: 48, dy: 0 });
    expect(p.width).toBe(400);
    expect(p.shiftX).toBe(48);
    expect(p.shiftY).toBe(0);
  });
});

describe('⭐⭐ 媒体（media）：等比（不变形）', () => {
  it('⭐⭐ 拖 se ⇒ 宽高**同一个倍率**', () => {
    const p = resize.plan({ handle: 'se', mode: 'media', startW: 400, startH: 200, dx: 200, dy: 0 });
    expect(p.width).toBeCloseTo(600, 5);
    expect(p.height).toBeCloseTo(300, 5);
    expect(p.width / 400).toBeCloseTo(p.height / 200, 5);
  });

  it('⭐⭐⭐ 拖 nw ⇒ 对边（右下）钉住 ⇒ left/top 各让位 (w0 - newW)', () => {
    // 指针向左上挪 ⇒ 盒子**变大**（左边界跟着往左走），右下角不动。
    const p = resize.plan({ handle: 'nw', mode: 'media', startW: 400, startH: 200, dx: -100, dy: -50 });
    expect(p.width).toBe(500);
    expect(p.height).toBe(250);
    // ⭐ 右边不动 ⇒ 左边让位 -100px；下边不动 ⇒ 上边让位 -50px。
    expect(p.shiftX).toBe(-100);
    expect(p.shiftY).toBe(-50);
  });

  it('⭐⭐ 拖 e ⇒ 水平不动，垂直按比例居中', () => {
    const p = resize.plan({ handle: 'e', mode: 'media', startW: 400, startH: 200, dx: 200, dy: 0 });
    expect(p.width).toBe(600);
    expect(p.height).toBe(300);
    expect(p.shiftX).toBe(0);
    expect(p.shiftY).toBe(-50);
  });
});

describe('⭐ 手柄语义', () => {
  it('⭐ 哪些手柄影响宽 / 高', () => {
    expect(resize.affectsWidth('e')).toBe(true);
    expect(resize.affectsWidth('w')).toBe(true);
    expect(resize.affectsWidth('n')).toBe(false);
    expect(resize.affectsHeight('n')).toBe(true);
    expect(resize.affectsHeight('s')).toBe(true);
    expect(resize.affectsHeight('e')).toBe(false);
    expect(resize.affectsWidth('se')).toBe(true);
    expect(resize.affectsHeight('se')).toBe(true);
  });

  it('⭐ 哪些手柄动左边 / 上边', () => {
    expect(resize.movesLeft('w')).toBe(true);
    expect(resize.movesLeft('nw')).toBe(true);
    expect(resize.movesLeft('e')).toBe(false);
    expect(resize.movesTop('n')).toBe(true);
    expect(resize.movesTop('ne')).toBe(true);
    expect(resize.movesTop('s')).toBe(false);
  });
});
