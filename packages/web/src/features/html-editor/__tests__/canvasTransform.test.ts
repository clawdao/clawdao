/**
 * `canvasTransform` —— 变换落地到 DOM 的守卫（fix-49 / fix-50）。
 *
 * ⭐ 这组用例钉的是**实测出来的两个真 bug**：
 *
 * ① **拖拽改成 `position:absolute`** ⇒ 元素脱离文档流 ⇒ 同级兄弟全部重排、
 *    互相重叠（用户原话：「有时候还会因为拖拽将同级别的元素重合」）。
 *    ⇒ 我们用 `position:relative` + `left/top`（保留占位 ⇒ 兄弟不动）。
 * ② ⭐⭐ **撤销「缩放」会连带撤销「移动」** —— 因为撤销时把 `left/top` 写回了
 *    「布局原点」，而不是「缩放之前那一版」的位移。
 *    ⇒ 撤销必须**整份还原**状态快照（`snapshot` / `restore`）。
 *
 * ⭐⭐⭐ fix-50 新增：缩放从「`transform: scale()` 渲染缩放」改成
 *    **显式 `width` / `height` 盒模型** ⇒
 *    - 改盒子 ⇒ 内容按自身规则响应（文字换行、图片尺寸不变）；
 *    - ⭐ 不再写 `transform: scale(...)`（那正是用户抱怨的「整块等比缩放」）。
 */

import { describe, it, expect, beforeEach } from 'vitest';

import transformSource from '../canvasTransform.js?raw';
import { setBox } from './canvasHarness';

// eslint-disable-next-line no-new-func
new Function(transformSource)();

const transform = (window as unknown as { __clawdaoCanvas: any }).__clawdaoCanvas.transform;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('内联位移的解析', () => {
  it('⭐ 只吸收**纯位移**的 transform', () => {
    expect(transform.parseTranslate('translate(10px, 20px)', 100, 100)).toEqual({ x: 10, y: 20 });
    expect(transform.parseTranslate('translateX(30px)', 100, 100)).toEqual({ x: 30, y: 0 });
    expect(transform.parseTranslate('translateY(-5px)', 100, 100)).toEqual({ x: 0, y: -5 });
    expect(transform.parseTranslate('none', 100, 100)).toEqual({ x: 0, y: 0 });
  });

  it('⭐⭐ 百分比位移按元素尺寸换算', () => {
    expect(transform.parseTranslate('translate(50%, 25%)', 200, 400)).toEqual({ x: 100, y: 100 });
  });

  it('⭐⭐ 带旋转/缩放的 transform **不吸收**（吸收了会让元素跳一下）', () => {
    expect(transform.parseTranslate('scale(2)', 100, 100)).toBe(null);
    expect(transform.parseTranslate('rotate(45deg)', 100, 100)).toBe(null);
    expect(transform.parseTranslate('translate(10px) scale(2)', 100, 100)).toBe(null);
  });
});

describe('⭐⭐ 状态写回 DOM（拖拽不重排兄弟）', () => {
  it('⭐⭐ 拖拽用 **relative + left/top** ⇒ 元素保留占位', () => {
    document.body.innerHTML = '<div class="card"><h1 class="t">标题</h1></div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 100, 100, 200, 60);

    const st = transform.stateOf(el);
    st.dx = 40;
    st.dy = 15;
    transform.applyState(el, st);

    expect(el.style.position).toBe('relative');
    expect(el.style.left).toBe('40px');
    expect(el.style.top).toBe('15px');
    // ⭐ 没有 absolute ⇒ 兄弟元素不会重排。
    expect(el.style.position).not.toBe('absolute');
  });
});

describe('⭐⭐⭐ 缩放 = 改盒子（fix-50 的核心）', () => {
  it('⭐⭐⭐ 改 height ⇒ **只写 height**，宽度一个字都不动', () => {
    document.body.innerHTML = '<figure class="cert"><img class="pic" src="a.jpg"></figure>';
    const el = document.querySelector('.cert') as HTMLElement;
    setBox(el, 100, 100, 482, 1113);

    const st = transform.stateOf(el);
    st.height = 670;
    transform.applyState(el, st);

    // ⭐ 用户图1：只缩外框 ⇒ 宽度保持原样（图片 width:100% ⇒ 尺寸不变）。
    expect(el.style.height).toBe('670px');
    expect(el.style.width).toBe('');
  });

  it('⭐⭐⭐ 改 width ⇒ **只写 width**，高度交给内容（⇒ 文字自动换行）', () => {
    document.body.innerHTML = '<figcaption class="cap"><span class="x">一段很长的文字</span></figcaption>';
    const el = document.querySelector('.cap') as HTMLElement;
    setBox(el, 100, 100, 448, 127);

    const st = transform.stateOf(el);
    st.width = 300;
    transform.applyState(el, st);

    expect(el.style.width).toBe('300px');
    // ⭐ 高度**不设** ⇒ 保持 auto ⇒ 浏览器自己重新排版（自动换行）。
    expect(el.style.height).toBe('');
  });

  it('⭐⭐⭐ 绝不写 `transform: scale(...)`（那正是用户抱怨的整块等比缩放）', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 100, 100);

    const st = transform.stateOf(el);
    st.width = 200;
    st.height = 50;
    transform.applyState(el, st);

    expect(el.style.transform).not.toMatch(/scale\(/);
  });

  it('⭐⭐ 作者原本的 `width:100%` 在**没改尺寸时**原样保留', () => {
    document.body.innerHTML = '<div class="t" style="width:100%">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 100, 100);

    const st = transform.stateOf(el);
    transform.applyState(el, st);
    expect(el.style.width).toBe('100%');
  });

  it('⭐⭐ 作者的 `rotate` transform 仍然原样保留', () => {
    document.body.innerHTML = '<div class="t" style="transform:rotate(45deg)">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 100, 100);

    const st = transform.stateOf(el);
    transform.applyState(el, st);
    expect(el.style.transform).toBe('rotate(45deg)');
  });
});

describe('⭐⭐⭐ 撤销快照（实测 bug 的回归守卫）', () => {
  it('⭐⭐⭐ 撤销「改尺寸」**不能**连带撤销「移动」', () => {
    document.body.innerHTML = '<div class="card"><h1 class="t">标题</h1></div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 100, 100, 200, 60);

    const st = transform.stateOf(el);
    // ① 先拖到 (100, 60)。
    st.dx = 100;
    st.dy = 60;
    transform.applyState(el, st);
    // ② 再改尺寸。
    const beforeResize = transform.snapshot(st);
    st.width = 300;
    st.height = 30;
    transform.applyState(el, st);
    expect(el.style.width).toBe('300px');

    // ③ 撤销尺寸 ⇒ 必须回到「改尺寸前」那一版（**位移保留**）。
    transform.restore(el, st, beforeResize);
    expect(st.width).toBe(null);
    expect(st.height).toBe(null);
    expect(st.dx).toBe(100);
    expect(st.dy).toBe(60);
    expect(el.style.left).toBe('100px');
    expect(el.style.top).toBe('60px');
    expect(el.style.width).toBe('');
  });

  it('⭐⭐ 快照/恢复是「整份」的（dx/dy/width/height 一起）', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 50, 50);
    const st = transform.stateOf(el);
    st.dx = 7;
    st.dy = 9;
    st.width = 120;
    st.height = 40;
    const snap = transform.snapshot(st);
    st.dx = 0;
    st.dy = 0;
    st.width = null;
    st.height = null;
    transform.restore(el, st, snap);
    expect(st.dx).toBe(7);
    expect(st.dy).toBe(9);
    expect(st.width).toBe(120);
    expect(st.height).toBe(40);
  });
});

describe('⭐⭐ 复位', () => {
  it('⭐⭐ 复位把位置 / 尺寸 / 字号 / 层级全部还原', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 50, 50);

    const st = transform.stateOf(el);
    st.dx = 30;
    st.dy = 40;
    st.width = 200;
    st.height = 80;
    transform.applyState(el, st);
    el.style.fontSize = '40px';
    el.style.zIndex = '1001';
    expect(transform.isTouched(el)).toBe(true);

    transform.resetElement(el);
    expect(el.style.position).toBe('');
    expect(el.style.left).toBe('');
    expect(el.style.top).toBe('');
    expect(el.style.width).toBe('');
    expect(el.style.height).toBe('');
    expect(el.style.transform).toBe('');
    expect(el.style.fontSize).toBe('');
    expect(el.style.zIndex).toBe('');
    expect(transform.isTouched(el)).toBe(false);
  });

  it('⭐⭐⭐ 复位**保留状态** ⇒ 之后还能再复位 / 撤销复位', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 50, 50);

    const st = transform.stateOf(el);
    st.dx = 30;
    transform.applyState(el, st);
    transform.resetElement(el);

    // 状态还在 ⇒ 再改一次再复位，仍然回到原点。
    const st2 = transform.stateOf(el);
    expect(st2).toBe(st);
    st2.dx = 55;
    transform.applyState(el, st2);
    expect(el.style.left).toBe('55px');
    transform.resetElement(el);
    expect(el.style.left).toBe('');
  });

  it('⭐⭐ 完整快照带上字号与层级（复位要一并还原）', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 50, 50);
    const st = transform.stateOf(el);
    el.style.fontSize = '30px';
    el.style.zIndex = '7';
    const snap = transform.snapshotAll(el, st);
    el.style.fontSize = '10px';
    el.style.zIndex = '1';
    transform.restoreAll(el, st, snap);
    expect(el.style.fontSize).toBe('30px');
    expect(el.style.zIndex).toBe('7');
  });
});

describe('⭐ 尺寸读数', () => {
  it('⭐ sizeOf 给的是**实际渲染尺寸**（面板的 W×H 读数）', () => {
    document.body.innerHTML = '<div class="t">x</div>';
    const el = document.querySelector('.t') as HTMLElement;
    setBox(el, 0, 0, 123, 45);
    expect(transform.sizeOf(el)).toEqual({ width: 123, height: 45 });
  });
});
