/**
 * 导出链路守卫（fix-49）——「用户的源文件里不能有编辑器产物」。
 *
 * ⭐⭐ **实测出来的真 bug**：slide-editor 工具条上的「导出」按钮走的是
 *   **它自己的** `ed.export()`，根本不经过我们的 `exportDeckHtml()`
 *   ⇒ 我们的覆盖层 / 操作条 / 样式被**序列化进了导出结果**
 *   ⇒ 用户的源文件里留下一堆编辑器垃圾。
 *
 * ⇒ 修法：包装 `ed.export` ⇒ 任何导出路径都先摘掉我们的 UI。
 *   这里钉住「导出结果里没有 `data-clawdao-ui` / `clawdao-editing`」，
 *   同时钉住「**用户的改动必须在**」（拖拽的位移、图片链接）。
 */

import { describe, it, expect, afterEach } from 'vitest';

import { bootCanvas, setBox, pointer, type CanvasHandle } from './canvasHarness';

const DECK = `
  <section class="slide">
    <div class="card">
      <img class="photo" src="a.jpg">
      <h1 class="title"><span class="x">标题</span></h1>
    </div>
  </section>`;

let h: CanvasHandle | null = null;

function el<T extends Element>(sel: string): T {
  return document.querySelector(sel) as T;
}

afterEach(() => {
  h?.destroy();
  h = null;
});

describe('⭐⭐⭐ 导出结果必须是「干净的用户的文件」', () => {
  it('⭐⭐⭐ 导出结果里没有我们的 UI（覆盖层 / 操作条 / 样式）', async () => {
    h = await bootCanvas(DECK);
    setBox(el('.slide'), 0, 0, 1000, 800);
    setBox(el('.card'), 100, 100, 600, 400);
    setBox(el('.photo'), 120, 120, 200, 200);
    setBox(el('.title'), 350, 120, 300, 60);
    setBox(el('.x'), 350, 120, 300, 60);

    // 选中一个元素 ⇒ 覆盖层与操作条都会出现。
    el('.x').dispatchEvent(pointer('pointerdown', 400, 140));
    expect(document.querySelector('#clawdao-canvas-overlay')).toBeTruthy();
    expect(document.querySelector('#clawdao-canvas-panel')).toBeTruthy();

    const html = h.editor.export();
    expect(html).not.toContain('data-clawdao-ui');
    expect(html).not.toContain('clawdao-canvas-overlay');
    expect(html).not.toContain('clawdao-canvas-panel');
    expect(html).not.toContain('clawdao-editing');
  });

  it('⭐⭐⭐ 但**用户的改动必须在**（拖拽的位移 + 图片链接）', async () => {
    h = await bootCanvas(DECK);
    setBox(el('.slide'), 0, 0, 1000, 800);
    setBox(el('.card'), 100, 100, 600, 400);
    setBox(el('.photo'), 120, 120, 200, 200);
    setBox(el('.title'), 350, 120, 300, 60);
    setBox(el('.x'), 350, 120, 300, 60);

    // 拖标题。
    el('.x').dispatchEvent(pointer('pointerdown', 400, 140));
    window.dispatchEvent(pointer('pointermove', 480, 200));
    window.dispatchEvent(pointer('pointerup', 480, 200));

    // 换图片链接。
    el('.photo').dispatchEvent(pointer('pointerdown', 200, 200));
    h.layer.applyLink('课程简介-v2-assets/team.jpg');

    const html = h.editor.export();
    expect(html).toContain('position: relative');
    expect(html).toContain('left: 80px');
    expect(html).toContain('课程简介-v2-assets/team.jpg');
  });

  it('⭐⭐ 导出**不会打断正在编辑的状态**（摘掉的 UI 要装回去）', async () => {
    h = await bootCanvas(DECK);
    setBox(el('.slide'), 0, 0, 1000, 800);
    setBox(el('.card'), 100, 100, 600, 400);
    setBox(el('.photo'), 120, 120, 200, 200);
    setBox(el('.title'), 350, 120, 300, 60);
    setBox(el('.x'), 350, 120, 300, 60);

    el('.x').dispatchEvent(pointer('pointerdown', 400, 140));
    h.editor.export();

    // ⭐ 导出之后，覆盖层与操作条必须**还在**（否则用户没法继续编辑）。
    expect(document.querySelector('#clawdao-canvas-overlay')).toBeTruthy();
    expect(document.querySelector('#clawdao-canvas-panel')).toBeTruthy();
    expect(h.layer.getSelected()).toBe(el('.title'));
  });

  it('⭐⭐ 正在改字时导出 ⇒ 导出结果里没有 contenteditable / clawdao-editing', async () => {
    h = await bootCanvas(DECK);
    setBox(el('.slide'), 0, 0, 1000, 800);
    setBox(el('.card'), 100, 100, 600, 400);
    setBox(el('.photo'), 120, 120, 200, 200);
    setBox(el('.title'), 350, 120, 300, 60);
    setBox(el('.x'), 350, 120, 300, 60);

    el('.x').dispatchEvent(new MouseEvent('dblclick', { clientX: 400, clientY: 140, bubbles: true, cancelable: true }));
    expect(el('.title').getAttribute('contenteditable')).toBe('true');

    const html = h.editor.export();
    expect(html).not.toContain('contenteditable');
    expect(html).not.toContain('clawdao-editing');
    // ⭐ 但**页面上**仍然是编辑态（导出是快照，不该打断编辑）。
    expect(el('.title').getAttribute('contenteditable')).toBe('true');
  });
});
