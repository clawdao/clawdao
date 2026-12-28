/**
 * `canvasPanel` —— 浮动操作条的接线守卫（fix-49 / fix-50 / fix-51）。
 *
 * ⭐ 操作条是「跟着选中元素走」的（不占固定位置、不遮画布）——
 *    slide-editor 自带的属性面板固定在右侧，**盖住画布约三分之一**，
 *    那一块根本点不到（用户「点不住」的一部分原因）。
 *
 * ⇒ 这里钉住：**每个按钮真的接到了画布层的方法上**，
 *    以及「文字元素不显示链接框 / 媒体元素显示链接框」。
 *
 * ⭐⭐⭐ fix-51 追加（用户原话：「拖动与数字要实时同步」）：
 *   - 尺寸读数从**只读文本**改成**两个可编辑的数字框** ⇒ 用户能手填；
 *   - `input` 事件 ⇒ **实时**套用（不是等 blur）；
 *   - 文字块的高度框**禁用**（高度是 auto）；
 *   - 刷新读数时**不抢**用户正在输入的框。
 */

import { describe, it, expect, beforeEach } from 'vitest';

import targetsSource from '../canvasTargets.js?raw';
import transformSource from '../canvasTransform.js?raw';
import panelSource from '../canvasPanel.js?raw';
import { setBox } from './canvasHarness';

// eslint-disable-next-line no-new-func
new Function(targetsSource)();
// eslint-disable-next-line no-new-func
new Function(transformSource)();
// eslint-disable-next-line no-new-func
new Function(panelSource)();

const NS = (window as unknown as { __clawdaoCanvas: any }).__clawdaoCanvas;

/** 记录画布层被调用了哪些方法。 */
function makeFakeLayer(info: Record<string, unknown> | null, selected: HTMLElement | null) {
  const calls: string[] = [];
  const layer = {
    calls,
    describe: () => info,
    getSelected: () => selected,
    adjustSize: (f: number) => { calls.push(`size:${f}`); return true; },
    setSize: (w: string | number, h: string | number) => { calls.push(`setSize:${w},${h}`); return true; },
    adjustFontSize: (f: number) => { calls.push(`font:${f}`); return true; },
    setZOrder: (k: string) => { calls.push(`z:${k}`); return true; },
    resetSelected: () => { calls.push('reset'); return true; },
    deleteSelected: () => { calls.push('delete'); return true; },
    applyLink: (u: string) => { calls.push(`link:${u}`); return true; },
  };
  return layer;
}

function buttonByTitle(title: string): HTMLButtonElement {
  const btn = document.querySelector(`[data-clawdao-ui="button"][title="${title}"]`);
  if (!btn) throw new Error('找不到按钮：' + title);
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  document.body.innerHTML = '<section class="slide"><img class="photo" src="a.jpg"><h1 class="t">标题</h1></section>';
  setBox(document.querySelector('.slide') as Element, 0, 0, 1000, 800);
  setBox(document.querySelector('.photo') as Element, 100, 100, 200, 200);
  setBox(document.querySelector('.t') as Element, 400, 100, 300, 60);
});

describe('⭐⭐ 操作条的接线', () => {
  it('⭐⭐ 选中 ⇒ 操作条出现，标出元素类型', () => {
    const layer = makeFakeLayer(
      { tag: 'IMG', fontSize: 16, width: 200, height: 200, linkAttr: 'src', linkValue: 'a.jpg' },
      document.querySelector('.photo'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const el = document.querySelector('#clawdao-canvas-panel') as HTMLElement;
    expect(el).toBeTruthy();
    expect(el.classList.contains('clawdao-visible')).toBe(true);
    expect(el.textContent).toContain('图片');
    panel.destroy();
  });

  it('⭐⭐ 缩放 / 字号 / 层级 / 复位 / 删除 按钮都接到画布层', () => {
    const layer = makeFakeLayer(
      { tag: 'H1', fontSize: 24, width: 300, height: 60, linkAttr: null, linkValue: '' },
      document.querySelector('.t'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();

    buttonByTitle('缩小盒子').click();
    buttonByTitle('放大盒子').click();
    buttonByTitle('字号变小').click();
    buttonByTitle('字号变大').click();
    buttonByTitle('移到最上层').click();
    buttonByTitle('上移一层').click();
    buttonByTitle('下移一层').click();
    buttonByTitle('移到最后面').click();
    buttonByTitle('撤销本元素的所有变换').click();
    buttonByTitle('删除选中元素').click();

    expect(layer.calls).toEqual([
      'size:0.9',
      'size:1.1',
      'font:0.9',
      'font:1.1',
      'z:front',
      'z:up',
      'z:down',
      'z:back',
      'reset',
      'delete',
    ]);
    panel.destroy();
  });

  it('⭐⭐ 媒体 ⇒ 显示链接输入框；文字 ⇒ 不显示', () => {
    const mediaLayer = makeFakeLayer(
      { tag: 'IMG', fontSize: 16, width: 200, height: 200, linkAttr: 'src', linkValue: 'a.jpg' },
      document.querySelector('.photo'),
    );
    const mediaPanel = NS.panel.create({ layer: mediaLayer });
    mediaPanel.refresh();
    const input = document.querySelector('[data-clawdao-ui="input"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.style.display).not.toBe('none');
    expect(input.value).toBe('a.jpg');

    // ⭐ 文字元素没有链接属性 ⇒ 链接框隐藏（不给用户看没用的控件）。
    mediaLayer.describe = () => ({ tag: 'H1', fontSize: 24, width: 300, height: 60, linkAttr: null, linkValue: '' });
    mediaPanel.refresh();
    expect(input.style.display).toBe('none');
    mediaPanel.destroy();
  });

  it('⭐⭐ 应用链接 ⇒ 把输入框的值交给画布层', () => {
    const layer = makeFakeLayer(
      { tag: 'IMG', fontSize: 16, width: 200, height: 200, linkAttr: 'src', linkValue: 'a.jpg' },
      document.querySelector('.photo'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const input = document.querySelector('[data-clawdao-ui="input"]') as HTMLInputElement;
    input.value = 'https://example.com/x.png';
    buttonByTitle('把链接写进选中元素').click();
    expect(layer.calls).toContain('link:https://example.com/x.png');
    panel.destroy();
  });

  it('⭐⭐ 没有选中 ⇒ 操作条不出现', () => {
    const layer = makeFakeLayer(null, null);
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const el = document.querySelector('#clawdao-canvas-panel') as HTMLElement | null;
    // ⭐ 没有选中时面板**根本不该出现**（出现就是一块挡住画布的 junk）。
    expect(el === null || !el.classList.contains('clawdao-visible')).toBe(true);
    panel.destroy();
  });

  it('⭐⭐⭐ 尺寸读数是**两个可编辑的数字框**（fix-51：手填数字 ⇒ 实时生效）', () => {
    const layer = makeFakeLayer(
      { tag: 'H1', fontSize: 24, width: 300, height: 60, mode: 'text', linkAttr: null, linkValue: '' },
      document.querySelector('.t'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const inputs = document.querySelectorAll('#clawdao-canvas-panel [data-clawdao-ui="size-input"]');
    // ⭐ 两个：宽 / 高。
    expect(inputs.length).toBe(2);
    const w = inputs[0] as HTMLInputElement;
    const h = inputs[1] as HTMLInputElement;
    // ⭐ 必须是**可编辑的 number 输入框**（不是只读的文本）。
    expect(w.tagName).toBe('INPUT');
    expect(w.type).toBe('number');
    expect(h.tagName).toBe('INPUT');
    expect(w.value).toBe('300');
    expect(h.value).toBe('60');
    // ⭐ 旧的「W×H 文本读数」必须已经没了（否则用户没法手填）。
    expect(document.querySelector('#clawdao-canvas-panel .clawdao-size-text')).toBe(null);
    panel.destroy();
  });

  it('⭐⭐⭐ 手填数字 ⇒ **实时**调用 layer.setSize（input 事件，不是 change）', () => {
    const layer = makeFakeLayer(
      { tag: 'H1', fontSize: 24, width: 300, height: 60, mode: 'text', linkAttr: null, linkValue: '' },
      document.querySelector('.t'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const w = document.querySelector('#clawdao-canvas-panel [data-clawdao-ui="size-input"]') as HTMLInputElement;

    w.value = '480';
    // ⭐ 用户原话：「拖动与数字要实时同步」⇒ 每敲一个字符就生效。
    w.dispatchEvent(new Event('input', { bubbles: true }));
    expect(layer.calls).toContain('setSize:480,60');

    // ⭐ 再改高度 ⇒ 也要实时。
    const h = document.querySelectorAll('#clawdao-canvas-panel [data-clawdao-ui="size-input"]')[1] as HTMLInputElement;
    h.value = '120';
    h.dispatchEvent(new Event('input', { bubbles: true }));
    expect(layer.calls).toContain('setSize:480,120');
    panel.destroy();
  });

  it('⭐⭐⭐ 文字块 ⇒ 高度框**禁用**（高度是 auto，填了就破坏自动换行）', () => {
    const layer = makeFakeLayer(
      { tag: 'H1', fontSize: 24, width: 300, height: 60, mode: 'text', linkAttr: null, linkValue: '' },
      document.querySelector('.t'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const inputs = document.querySelectorAll('#clawdao-canvas-panel [data-clawdao-ui="size-input"]');
    expect((inputs[1] as HTMLInputElement).disabled).toBe(true);
    expect((inputs[0] as HTMLInputElement).disabled).toBe(false);

    // ⭐ 容器 ⇒ 高度框可填。
    layer.describe = () => ({
      tag: 'DIV', fontSize: 16, width: 300, height: 60, mode: 'box', linkAttr: null, linkValue: '',
    });
    panel.updateMetrics();
    expect((inputs[1] as HTMLInputElement).disabled).toBe(false);
    panel.destroy();
  });

  it('⭐⭐⭐ updateMetrics 只刷数字，且**不抢**正在输入的框', () => {
    const layer = makeFakeLayer(
      { tag: 'H1', fontSize: 24, width: 300, height: 60, mode: 'text', linkAttr: null, linkValue: '' },
      document.querySelector('.t'),
    );
    const panel = NS.panel.create({ layer });
    panel.refresh();
    const inputs = document.querySelectorAll('#clawdao-canvas-panel [data-clawdao-ui="size-input"]');
    const w = inputs[0] as HTMLInputElement;

    // 用户正在宽度框里打字（框是 focused）。
    w.focus();
    w.value = '999';

    // 画布层报了新尺寸 ⇒ 拖动中每帧都会走这里。
    layer.describe = () => ({
      tag: 'H1', fontSize: 24, width: 512, height: 64, mode: 'text', linkAttr: null, linkValue: '',
    });
    panel.updateMetrics();

    // ⭐ 用户正在打的字**不能被冲掉**（否则每帧刷新会把输入变成一场灾难）。
    expect(w.value).toBe('999');
    // ⭐ 但**没聚焦**的那个框要跟着更新。
    expect((inputs[1] as HTMLInputElement).value).toBe('64');
    panel.destroy();
  });
});
