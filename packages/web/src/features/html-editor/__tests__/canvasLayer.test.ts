/**
 * `canvasLayer` —— 画布交互层的**行为级**守卫（fix-49 / fix-50）。
 *
 * ⭐ 这组用例钉的是用户原话对应的每一条：
 *   - 「元素的拖拽，要能够任意放置」      ⇒ 拖拽任意元素，相对定位，位移 1:1；
 *   - 「文字、图片、图标等元素的编辑和缩放」⇒ 双击改字 + 手柄改盒子尺寸；
 *   - 「图片和视频的链接」                 ⇒ IMG / VIDEO 的 src 可改；
 *   - 「拖拽将同级别的元素重合」           ⇒ 用 relative 而非 absolute；
 *   - 「点不住选不中」                     ⇒ 点谁选谁（媒体 / 整块 / 父块）。
 *
 * ⭐⭐⭐ fix-50 追加的两条（用户原话）：
 *   - 「希望从底部拖拽到红色边框的位置，图片和文字不改变，只要外框缩小就好」
 *     ⇒ 拖**底部**手柄 ⇒ **只有 height 变**，width 一个字都不动；
 *   - 「光标只能删除、不能移动」
 *     ⇒ 编辑态的方向键**只拦冒泡**、**不** `preventDefault()`。
 *
 * ⭐ 装置与真实注入**同序同码**（见 `canvasHarness.ts`）⇒ 这里跑的就是浏览器里那串代码。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { bootCanvas, setBox, pointer, type CanvasHandle } from './canvasHarness';

const DECK = `
  <section class="slide">
    <div class="card">
      <img class="photo" src="a.jpg">
      <h1 class="title"><span class="x">标题</span></h1>
      <p class="sub">副标题</p>
    </div>
  </section>`;

let h: CanvasHandle;

function el<T extends Element>(sel: string): T {
  return document.querySelector(sel) as T;
}

/** 给这套 deck 装上固定盒子（jsdom 没有布局）。 */
function layout(): void {
  setBox(el('.slide'), 0, 0, 1000, 800);
  setBox(el('.card'), 100, 100, 600, 400);
  setBox(el('.photo'), 120, 120, 200, 200);
  setBox(el('.title'), 350, 120, 300, 60);
  setBox(el('.x'), 350, 120, 300, 60);
  setBox(el('.sub'), 350, 200, 300, 40);
}

/** 在某个元素上按下（模拟真实鼠标）。 */
function press(target: Element, x: number, y: number, init: MouseEventInit = {}): void {
  target.dispatchEvent(pointer('pointerdown', x, y, init));
}

/** 拖到某个位置（按下 → 移动 → 松开）。 */
function dragTo(target: Element, fromX: number, fromY: number, toX: number, toY: number): void {
  press(target, fromX, fromY);
  window.dispatchEvent(pointer('pointermove', toX, toY));
  window.dispatchEvent(pointer('pointerup', toX, toY));
}

/** 按住某个手柄拖到某个位置。 */
function dragHandle(handle: string, fromX: number, fromY: number, toX: number, toY: number): void {
  const hEl = el(`.clawdao-handle[data-handle="${handle}"]`);
  hEl.dispatchEvent(pointer('pointerdown', fromX, fromY));
  window.dispatchEvent(pointer('pointermove', toX, toY));
  window.dispatchEvent(pointer('pointerup', toX, toY));
}

beforeEach(async () => {
  h = await bootCanvas(DECK);
  layout();
});

afterEach(() => {
  h.destroy();
});

describe('⭐⭐ 选中（点谁选谁）', () => {
  it('⭐⭐ 点标题里的字 ⇒ 选中整条标题（不是里面的 span）', () => {
    press(el('.x'), 400, 140);
    expect(h.layer.getSelected()).toBe(el('.title'));
  });

  it('⭐⭐ 点照片 ⇒ 选中照片本身', () => {
    press(el('.photo'), 200, 200);
    expect(h.layer.getSelected()).toBe(el('.photo'));
  });

  it('⭐⭐⭐ Alt+点击 ⇒ 选上一级（整张卡片）', () => {
    press(el('.photo'), 200, 200, { altKey: true });
    expect(h.layer.getSelected()).toBe(el('.card'));
  });
});

describe('⭐⭐ 拖拽（任意放置 + 不重排兄弟）', () => {
  it('⭐⭐ 拖拽 ⇒ 相对定位 + left/top，位移与指针 1:1', () => {
    dragTo(el('.title'), 400, 140, 480, 200);
    const title = el<HTMLElement>('.title');
    expect(title.style.position).toBe('relative');
    expect(title.style.left).toBe('80px');
    expect(title.style.top).toBe('60px');
  });

  it('⭐⭐⭐ 拖拽**不改变**同级的样式（relative 保留占位 ⇒ 兄弟不重排）', () => {
    const sub = el<HTMLElement>('.sub');
    const photo = el<HTMLElement>('.photo');
    const before = { sub: sub.getAttribute('style'), photo: photo.getAttribute('style') };
    dragTo(el('.title'), 400, 140, 480, 200);
    expect(el<HTMLElement>('.title').style.position).toBe('relative');
    expect(el<HTMLElement>('.title').style.position).not.toBe('absolute');
    expect(sub.getAttribute('style')).toBe(before.sub);
    expect(photo.getAttribute('style')).toBe(before.photo);
  });

  it('⭐⭐ 拖到页面任何位置都行（不受原盒子限制）', () => {
    dragTo(el('.title'), 400, 140, 900, 700);
    expect(el<HTMLElement>('.title').style.left).toBe('500px');
    expect(el<HTMLElement>('.title').style.top).toBe('560px');
  });
});

describe('⭐⭐⭐ 改尺寸（fix-50：改盒子，不是缩放渲染）', () => {
  it('⭐⭐⭐⭐ 拖**底部**手柄 ⇒ 只有 height 变，**width 一个字都不动**（用户图1）', () => {
    press(el('.card'), 400, 300);
    expect(h.layer.getSelected()).toBe(el('.card'));

    // 卡片 600×400；底边从 y=500 拖到 y=300 ⇒ 高度变 200。
    dragHandle('s', 400, 500, 400, 300);

    const card = el<HTMLElement>('.card');
    expect(card.style.height).toBe('200px');
    // ⭐ 宽度没动 ⇒ 里面的图（width:100%）与文字**尺寸完全不变**。
    expect(card.style.width).toBe('');
    // ⭐ 也不再是「整块等比缩放」。
    expect(card.style.transform).not.toMatch(/scale\(/);
  });

  it('⭐⭐⭐ 拖角手柄 ⇒ 宽高都变（自由变形，不是等比）', () => {
    press(el('.card'), 400, 300);
    dragHandle('se', 700, 500, 800, 300);

    const card = el<HTMLElement>('.card');
    expect(card.style.width).toBe('700px');
    expect(card.style.height).toBe('200px');
  });

  it('⭐⭐⭐ 图片 ⇒ 等比（不会被拉变形）', () => {
    press(el('.photo'), 200, 200);
    dragHandle('se', 320, 320, 520, 320);

    const photo = el<HTMLElement>('.photo');
    // 200×200 ⇒ 放大到 400×400（等比）。
    expect(photo.style.width).toBe('400px');
    expect(photo.style.height).toBe('400px');
  });

  it('⭐⭐⭐ 文字块 ⇒ 拖 e 手柄只改**宽度**，高度保持 auto（⇒ 自动换行）（用户图2）', () => {
    press(el('.title'), 400, 140);
    dragHandle('e', 650, 140, 500, 140);

    const title = el<HTMLElement>('.title');
    expect(title.style.width).toBe('150px');
    // ⭐ 高度**不设** ⇒ 内容自己决定高度 ⇒ 浏览器天然重新排版（自动换行）。
    expect(title.style.height).toBe('');
  });

  it('⭐⭐⭐ 文字块 ⇒ 上下/角手柄**不显示**（拖了也没反应 ⇒ 不给）', () => {
    press(el('.title'), 400, 140);
    expect(el('.clawdao-handle[data-handle="e"]').style.display).toBe('block');
    expect(el('.clawdao-handle[data-handle="w"]').style.display).toBe('block');
    expect(el('.clawdao-handle[data-handle="n"]').style.display).toBe('none');
    expect(el('.clawdao-handle[data-handle="s"]').style.display).toBe('none');
    expect(el('.clawdao-handle[data-handle="se"]').style.display).toBe('none');
  });

  it('⭐⭐⭐⭐ 撤销「改尺寸」**不能**连带撤销「移动」（实测 bug 的回归守卫）', () => {
    // ① 拖卡片到 (100, 100)。
    dragTo(el('.card'), 400, 300, 500, 400);
    expect(el<HTMLElement>('.card').style.left).toBe('100px');
    expect(el<HTMLElement>('.card').style.top).toBe('100px');

    // ② 改尺寸（卡片是容器 ⇒ 宽高自由）。
    press(el('.card'), 400, 300);
    dragHandle('se', 700, 500, 800, 300);
    expect(el<HTMLElement>('.card').style.width).not.toBe('');

    // ③ 撤销一次 ⇒ **只**退掉尺寸，移动保留。
    expect(h.layer.undo()).toBe(true);
    expect(el<HTMLElement>('.card').style.width).toBe('');
    expect(el<HTMLElement>('.card').style.height).toBe('');
    expect(el<HTMLElement>('.card').style.left).toBe('100px');
    expect(el<HTMLElement>('.card').style.top).toBe('100px');

    // ④ 再撤销一次 ⇒ 退掉移动。
    expect(h.layer.undo()).toBe(true);
    expect(el<HTMLElement>('.card').style.left).toBe('0px');
    expect(el<HTMLElement>('.card').style.top).toBe('0px');
  });

  it('⭐⭐ 重做 ⇒ 回到撤销前的状态', () => {
    dragTo(el('.title'), 400, 140, 500, 200);
    const moved = el<HTMLElement>('.title').style.left;
    h.layer.undo();
    expect(el<HTMLElement>('.title').style.left).toBe('0px');
    h.layer.redo();
    expect(el<HTMLElement>('.title').style.left).toBe(moved);
  });

  it('⭐⭐ 面板的 ± ⇒ 改盒子尺寸（不是缩放渲染）', () => {
    press(el('.card'), 400, 300);
    expect(h.layer.adjustSize(0.5)).toBe(true);
    const card = el<HTMLElement>('.card');
    expect(card.style.width).toBe('300px');
    expect(card.style.height).toBe('200px');
    expect(card.style.transform).not.toMatch(/scale\(/);
  });
});

describe('⭐⭐⭐ 数字与拖动实时同步（fix-51：用户原话「拖动与数字要实时同步」）', () => {
  it('⭐⭐⭐⭐ 拖**角手柄** ⇒ 面板上的宽度数字**每帧**跟着变', () => {
    press(el('.card'), 400, 300);
    expect(h.layer.getSelected()).toBe(el('.card'));

    // 拖动过程中（还没松手）读面板数字。
    const handle = el('.clawdao-handle[data-handle="se"]');
    handle.dispatchEvent(pointer('pointerdown', 700, 500));
    window.dispatchEvent(pointer('pointermove', 800, 300));

    const w = document.querySelector('#clawdao-canvas-panel [data-clawdao-ui="size-input"]') as HTMLInputElement;
    // ⭐ 卡片 600 宽 ⇒ 拖到 x=800（+100）⇒ 数字必须**已经**是 700，
    //   不能等松手才更新（这正是用户报的现象）。
    expect(w.value).toBe('700');

    window.dispatchEvent(pointer('pointerup', 800, 300));
  });

  it('⭐⭐⭐⭐ 手填数字 ⇒ 元素**立刻**变（不是等 blur）', () => {
    press(el('.card'), 400, 300);
    const w = document.querySelector('#clawdao-canvas-panel [data-clawdao-ui="size-input"]') as HTMLInputElement;

    w.value = '480';
    w.dispatchEvent(new Event('input', { bubbles: true }));

    // ⭐ 元素宽度立刻变成 480。
    expect(el<HTMLElement>('.card').style.width).toBe('480px');
  });

  it('⭐⭐⭐⭐ 数字与拖动**共用一条规则**（都是左上锚定 ⇒ 拖完再填数不会跳位）', () => {
    press(el('.card'), 400, 300);
    // 先拖到别处（left/top 变成 100/100）。
    dragTo(el('.card'), 400, 300, 500, 400);
    expect(el<HTMLElement>('.card').style.left).toBe('100px');
    expect(el<HTMLElement>('.card').style.top).toBe('100px');

    // 再手填数字 ⇒ 位置**不许**跟着跳（只改尺寸）。
    const w = document.querySelector('#clawdao-canvas-panel [data-clawdao-ui="size-input"]') as HTMLInputElement;
    w.value = '700';
    w.dispatchEvent(new Event('input', { bubbles: true }));

    expect(el<HTMLElement>('.card').style.width).toBe('700px');
    // ⭐ 关键：left/top 一点没动（数字与手柄**同一条规则**）。
    expect(el<HTMLElement>('.card').style.left).toBe('100px');
    expect(el<HTMLElement>('.card').style.top).toBe('100px');
  });

  it('⭐⭐⭐ 连续填数字 ⇒ 合并成**一次**撤销（不是逐字符回退）', () => {
    press(el('.card'), 400, 300);
    const w = document.querySelector('#clawdao-canvas-panel [data-clawdao-ui="size-input"]') as HTMLInputElement;

    w.value = '500';
    w.dispatchEvent(new Event('input', { bubbles: true }));
    w.value = '600';
    w.dispatchEvent(new Event('input', { bubbles: true }));
    expect(el<HTMLElement>('.card').style.width).toBe('600px');

    // ⭐ 撤销**一次** ⇒ 直接回到「一个字符都没填」的状态。
    expect(h.layer.undo()).toBe(true);
    expect(el<HTMLElement>('.card').style.width).toBe('');
    // ⭐ 不该再有第二条历史可撤销。
    expect(h.layer.canUndo()).toBe(false);
  });

  it('⭐⭐⭐ 文字块 ⇒ 高度框禁用（高度是 auto，填了就破坏自动换行）', () => {
    press(el('.title'), 400, 140);
    const inputs = document.querySelectorAll('#clawdao-canvas-panel [data-clawdao-ui="size-input"]');
    expect((inputs[1] as HTMLInputElement).disabled).toBe(true);
    expect((inputs[0] as HTMLInputElement).disabled).toBe(false);
  });
});

describe('⭐⭐⭐⭐ 添加文字（fix-51：用户原话「放在光标位置 / 置于最顶层 / 颜色明显区分画布」）', () => {
  it('⭐⭐⭐⭐ 落在**最后点击的位置**（不是固定 100,100）', () => {
    // 先点一下画布（300,250）⇒ 记住光标位置。
    press(el('.photo'), 300, 250);
    expect(h.layer.addText()).toBe(true);

    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    expect(text).toBeTruthy();
    // ⭐ 位置由**点击点**决定 ⇒ 与 slide-editor 写死的 100,100 不同。
    const left = parseFloat(text.style.left);
    const top = parseFloat(text.style.top);
    expect(left).not.toBe(100);
    expect(top).not.toBe(100);
    // ⭐ 以点击点为中心（照片盒子 120..320 / 120..320 ⇒ 中心 220,220）。
    expect(left).toBeGreaterThan(100);
    expect(left).toBeLessThan(320);
    expect(top).toBeGreaterThan(100);
    expect(top).toBeLessThan(320);
  });

  it('⭐⭐⭐⭐ 没有点击过 ⇒ 落在**视口中间**', () => {
    expect(h.layer.addText()).toBe(true);
    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    const left = parseFloat(text.style.left);
    const top = parseFloat(text.style.top);
    // ⭐ 视口中心（jsdom 默认 1024×768）。
    expect(Math.abs(left - 512)).toBeLessThan(2);
    expect(Math.abs(top - 384)).toBeLessThan(2);
  });

  it('⭐⭐⭐⭐ 置于**最顶层**（z-index 高于画布上其它元素）', () => {
    press(el('.photo'), 300, 250);
    h.layer.addText();
    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    const z = Number(text.style.zIndex);
    expect(z).toBeGreaterThan(0);
    // ⭐ 高于页面里**其它**元素的 z-index（把自己排除掉）。
    const others = Array.from(document.querySelectorAll('.slide *'))
      .filter((n) => n !== text)
      .map((n) => Number((n as HTMLElement).style.zIndex) || 0);
    expect(z).toBeGreaterThan(Math.max(...others));
  });

  it('⭐⭐⭐⭐ 颜色与画布**明显区分**（白底 + 深色字 + 有描边）', () => {
    h.layer.addText();
    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    const cs = getComputedStyle(text);
    // ⭐ 背景**不透明**（否则深色 slide 上还是看不见）。
    const bg = cs.backgroundColor;
    expect(bg).not.toBe('transparent');
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
    // ⭐ 文字是**深色**（浅底 ⇒ 可读）⇒ 取 rgb 的第一个分量。
    const fgLum = parseFloat(cs.color.match(/\d+/)?.[0] ?? '255') / 255;
    expect(fgLum).toBeLessThan(0.5);
    // ⭐ 有描边 ⇒ 在任何底色上都能看出边界。
    expect(cs.borderTopWidth).not.toBe('0px');
  });

  it('⭐⭐⭐⭐ 立刻进入编辑态 ⇒ 直接打字就替换占位符', () => {
    press(el('.photo'), 300, 250);
    h.layer.addText();
    expect(h.layer.isEditing()).toBe(true);
    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    expect(text.getAttribute('contenteditable')).toBe('true');
    expect(text.textContent).toContain('在此输入文字');
    // ⭐⭐ 占位文字必须**全选** ⇒ 用户直接打字就是替换（不用先删掉旧字）。
    const sel = window.getSelection();
    expect(sel ? sel.toString() : '').toContain('在此输入文字');
  });

  it('⭐⭐⭐⭐ 工具条的「添加文字」真的接到**我们的**实现上（ed.addText）', () => {
    press(el('.photo'), 300, 250);
    // ⭐ 走 slide-editor 工具条那条路（胶水把 ed.addText 接管成 layer.addText）。
    const ok = h.editor.addText();
    expect(ok).toBe(true);
    const text = document.querySelector('.clawdao-new-text') as HTMLElement;
    expect(text).toBeTruthy();
    // ⭐ 落点由**点击位置**决定（不是 slide-editor 写死的 100,100）。
    expect(parseFloat(text.style.left)).not.toBe(100);
  });

  it('⭐⭐⭐ 添加文字**可撤销**（元素真的没了）', () => {
    press(el('.photo'), 300, 250);
    h.layer.addText();
    expect(document.querySelector('.clawdao-new-text')).toBeTruthy();
    expect(h.layer.undo()).toBe(true);
    expect(document.querySelector('.clawdao-new-text')).toBe(null);
  });
});

describe('⭐⭐ 层级', () => {
  it('⭐⭐ 置顶 / 置底 ⇒ 改 z-index 且不动位置', () => {
    press(el('.title'), 400, 140);
    const title = el<HTMLElement>('.title');
    const rectBefore = title.getBoundingClientRect().left;

    expect(h.layer.setZOrder('front')).toBe(true);
    expect(Number(title.style.zIndex)).toBeGreaterThan(0);
    expect(title.getBoundingClientRect().left).toBe(rectBefore);

    const front = Number(title.style.zIndex);
    expect(h.layer.setZOrder('back')).toBe(true);
    expect(Number(title.style.zIndex)).toBeLessThan(front);
  });
});

describe('⭐⭐ 图片 / 视频链接', () => {
  it('⭐⭐ 图片 ⇒ 改 src', () => {
    press(el('.photo'), 200, 200);
    expect(h.layer.applyLink('课程简介-v2-assets/team.jpg')).toBe(true);
    expect(el('.photo').getAttribute('src')).toBe('课程简介-v2-assets/team.jpg');
  });

  it('⭐⭐ 视频 ⇒ 改 src', () => {
    const video = document.createElement('video');
    video.id = 'pv';
    el('.card').appendChild(video);
    setBox(video, 700, 300, 200, 120);
    press(video, 750, 350);
    expect(h.layer.getSelected()).toBe(video);
    expect(h.layer.applyLink('https://example.com/a.mp4')).toBe(true);
    expect(video.getAttribute('src')).toBe('https://example.com/a.mp4');
  });

  it('⭐⭐ 链接可撤销', () => {
    press(el('.photo'), 200, 200);
    h.layer.applyLink('x.jpg');
    expect(el('.photo').getAttribute('src')).toBe('x.jpg');
    h.layer.undo();
    expect(el('.photo').getAttribute('src')).toBe('a.jpg');
  });
});

describe('⭐⭐ 删除 / 复位', () => {
  it('⭐⭐ 删除 ⇒ 元素真的没了；撤销 ⇒ 回到原位', () => {
    press(el('.title'), 400, 140);
    const title = el('.title');
    expect(h.layer.deleteSelected()).toBe(true);
    expect(document.querySelector('.title')).toBe(null);
    expect(h.layer.undo()).toBe(true);
    expect(document.querySelector('.title')).toBe(title);
  });

  it('⭐⭐ 复位 ⇒ 位置 / 尺寸 / 字号 / 层级全部还原', () => {
    press(el('.title'), 400, 140);
    const title = el<HTMLElement>('.title');
    dragTo(el('.title'), 400, 140, 500, 200);
    h.layer.setZOrder('front');
    title.style.fontSize = '40px';

    expect(h.layer.resetSelected()).toBe(true);
    expect(title.style.left).toBe('');
    expect(title.style.top).toBe('');
    expect(title.style.width).toBe('');
    expect(title.style.height).toBe('');
    expect(title.style.transform).toBe('');
    expect(title.style.fontSize).toBe('');
    expect(title.style.zIndex).toBe('');
  });

  it('⭐⭐⭐ 复位本身**可撤销**', () => {
    press(el('.title'), 400, 140);
    dragTo(el('.title'), 400, 140, 500, 200);
    h.layer.resetSelected();
    expect(el<HTMLElement>('.title').style.left).toBe('');
    expect(h.layer.undo()).toBe(true);
    expect(el<HTMLElement>('.title').style.left).toBe('100px');
  });
});

describe('⭐⭐ 行内改字', () => {
  it('⭐⭐ 双击 ⇒ 进入可编辑态（contenteditable + 标记 class）', () => {
    el('.x').dispatchEvent(new MouseEvent('dblclick', { clientX: 400, clientY: 140, bubbles: true, cancelable: true }));
    expect(h.layer.isEditing()).toBe(true);
    expect(el('.title').getAttribute('contenteditable')).toBe('true');
    expect(el('.title').classList.contains('clawdao-editing')).toBe(true);
  });

  it('⭐⭐ 改完失焦 ⇒ 内容保留（并且能撤销）', () => {
    const title = el<HTMLElement>('.title');
    el('.x').dispatchEvent(new MouseEvent('dblclick', { clientX: 400, clientY: 140, bubbles: true, cancelable: true }));
    const span = el<HTMLElement>('.x');
    span.textContent = '新标题';
    title.dispatchEvent(new FocusEvent('blur'));
    expect(h.layer.isEditing()).toBe(false);
    expect(title.getAttribute('contenteditable')).toBe(null);
    expect(title.classList.contains('clawdao-editing')).toBe(false);
    expect(title.textContent).toContain('新标题');
    expect(h.layer.undo()).toBe(true);
    expect(title.textContent).not.toContain('新标题');
  });
});

describe('⭐⭐⭐ 编辑态的键盘（用户图2：光标能移动）', () => {
  function enterEditing(): void {
    el('.x').dispatchEvent(new MouseEvent('dblclick', { clientX: 400, clientY: 140, bubbles: true, cancelable: true }));
    expect(h.layer.isEditing()).toBe(true);
  }

  it('⭐⭐⭐⭐ 方向键**不被** preventDefault（⇒ 浏览器的「移动光标」默认行为仍然发生）', () => {
    enterEditing();
    const ev = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    el('.title').dispatchEvent(ev);
    // ⭐ `preventDefault()` 会取消「移动光标」⇒ 这里必须是 false。
    expect(ev.defaultPrevented).toBe(false);
  });

  it('⭐⭐⭐ 方向键**不冒泡到 document**（⇒ deck 不会翻页）', () => {
    enterEditing();
    let deckSaw = 0;
    const onDeckKey = () => { deckSaw += 1; };
    document.addEventListener('keydown', onDeckKey);
    el('.title').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', onDeckKey);
    expect(deckSaw).toBe(0);
  });

  it('⭐⭐⭐ 空格 / Home / End 也不翻页（但仍能打进去）', () => {
    enterEditing();
    for (const key of [' ', 'Home', 'End', 'PageDown']) {
      let deckSaw = 0;
      const onDeckKey = () => { deckSaw += 1; };
      document.addEventListener('keydown', onDeckKey);
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      el('.title').dispatchEvent(ev);
      document.removeEventListener('keydown', onDeckKey);
      expect(deckSaw, key).toBe(0);
      expect(ev.defaultPrevented, key).toBe(false);
    }
  });

  it('⭐⭐ Esc 仍然能退出编辑（改字仍可取消）', () => {
    enterEditing();
    el('.title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(h.layer.isEditing()).toBe(false);
  });
});
