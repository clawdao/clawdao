/**
 * `canvasTargets` —— 「什么可以被抓住」的判定守卫（fix-49）。
 *
 * ⭐ 这组用例钉的是**实测出来的三个真 bug**：
 *   ① `<button>` 被 slide-editor 标成可编辑却**永远点不中**（它的点击处理直接 return）
 *      ⇒ 主页那 4 张投票卡片整页最显眼的内容全选不到；
 *   ② 有元素子节点的裸 `<div>` 一律不可编辑 ⇒ 整块卡片选不到；
 *   ③ slide-editor 把 `.slide` 的兄弟也标成可编辑 ⇒ 「点不住 / 看不出谁在最上面 /
 *      有东西占满全屏」。
 *
 * ⇒ 我们的规则：**媒体 > 最外层文本块 > 面积 < 80% 幻灯片的容器**。
 */

import { describe, it, expect, beforeEach } from 'vitest';

import targetsSource from '../canvasTargets.js?raw';
import { setBox } from './canvasHarness';

// eslint-disable-next-line no-new-func
new Function(targetsSource)();

const targets = (window as unknown as { __clawdaoCanvas: any }).__clawdaoCanvas.targets;

/** 命中栈：数组里越靠前 = 越上层（与 `elementsFromPoint` 同序）。 */
function stackOf(...els: Element[]): (x: number, y: number) => Element[] {
  return () => els;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('基础判定', () => {
  it('⭐ 我们的 UI（data-clawdao-ui）永远不是编辑目标', () => {
    const ui = document.createElement('div');
    ui.setAttribute('data-clawdao-ui', 'overlay');
    const inner = document.createElement('span');
    ui.appendChild(inner);
    document.body.appendChild(ui);
    expect(targets.isOwnUi(ui)).toBe(true);
    expect(targets.isOwnUi(inner)).toBe(true);
    expect(targets.isOwnUi(document.createElement('div'))).toBe(false);
  });

  it('⭐ 媒体是原子单元（图片 / 视频 / 图标）', () => {
    for (const tag of ['IMG', 'VIDEO', 'SVG', 'CANVAS', 'IFRAME']) {
      expect(targets.isMedia(document.createElement(tag))).toBe(true);
    }
    expect(targets.isMedia(document.createElement('DIV'))).toBe(false);
  });

  it('⭐ 文本块 = 含文字且**元素子节点全是行内标签**', () => {
    const h1 = document.createElement('h1');
    h1.innerHTML = '<span class="x">标题</span>';
    document.body.appendChild(h1);
    expect(targets.isTextBlock(h1)).toBe(true);

    // ⭐ 有块级子节点 ⇒ 不是文本块（这正是 slide-editor 选不中卡片的原因）。
    const card = document.createElement('div');
    card.innerHTML = '<div class="body">正文</div>';
    document.body.appendChild(card);
    expect(targets.isTextBlock(card)).toBe(false);
  });

  it('⭐ 容器候选排除 body / html / .slide / .deck（它们就是「占满全屏」的那些）', () => {
    document.body.innerHTML = '<section class="slide"><div class="deck"></div></section>';
    expect(targets.isContainerCandidate(document.body)).toBe(false);
    expect(targets.isContainerCandidate(document.documentElement)).toBe(false);
    expect(targets.isContainerCandidate(document.querySelector('.slide')!)).toBe(false);
    expect(targets.isContainerCandidate(document.querySelector('.deck')!)).toBe(false);
    expect(targets.isContainerCandidate(document.createElement('div'))).toBe(true);
  });
});

describe('⭐⭐ 命中测试（点中什么就选中什么）', () => {
  let slide: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = `
      <section class="slide">
        <div class="card">
          <img class="photo" src="a.jpg">
          <h1 class="title"><span class="x">标题</span></h1>
        </div>
      </section>`;
    slide = document.querySelector('.slide') as HTMLElement;
    setBox(slide, 0, 0, 1000, 800);
    setBox(document.querySelector('.card') as Element, 100, 100, 600, 400);
    setBox(document.querySelector('.photo') as Element, 120, 120, 200, 200);
    setBox(document.querySelector('.title') as Element, 350, 120, 300, 60);
    setBox(document.querySelector('.title .x') as Element, 350, 120, 300, 60);
  });

  it('⭐⭐ 图片优先：点在照片上 ⇒ 选中照片（不是它所在的卡片）', () => {
    const hit = targets.resolveAt(200, 200, {
      hitTest: stackOf(document.querySelector('.photo')!, document.querySelector('.card')!),
    });
    expect(hit?.el).toBe(document.querySelector('.photo'));
    expect(hit?.kind).toBe('media');
  });

  it('⭐⭐⭐ 但压在图片**上面**的文字块优先（点谁就是谁）', () => {
    const hit = targets.resolveAt(200, 200, {
      hitTest: stackOf(document.querySelector('.x')!, document.querySelector('.photo')!),
    });
    expect(hit?.el).toBe(document.querySelector('.title'));
    expect(hit?.kind).toBe('text');
  });

  it('⭐⭐ 点标题里的字 ⇒ 选中**最外层**的标题（不是那个 span）', () => {
    const hit = targets.resolveAt(400, 140, {
      hitTest: stackOf(document.querySelector('.x')!, document.querySelector('.title')!, document.querySelector('.card')!),
    });
    expect(hit?.el).toBe(document.querySelector('.title'));
    expect(hit?.kind).toBe('text');
  });

  it('⭐⭐ 点卡片上的按钮 ⇒ 选中**整张卡片**（用户要的「整块拖走」）', () => {
    document.body.innerHTML = `
      <section class="slide">
        <button class="lp-item"><b>1</b><span>5 分钟写文章</span></button>
      </section>`;
    const s = document.querySelector('.slide') as HTMLElement;
    setBox(s, 0, 0, 1000, 800);
    setBox(document.querySelector('.lp-item') as Element, 100, 100, 300, 150);
    const hit = targets.resolveAt(150, 150, {
      hitTest: stackOf(document.querySelector('b')!, document.querySelector('span')!, document.querySelector('.lp-item')!),
    });
    expect(hit?.el).toBe(document.querySelector('.lp-item'));
  });

  it('⭐⭐⭐ 「占满全屏」的元素**不自动选中**（消灭「点不动」）', () => {
    const full = document.createElement('div');
    full.className = 'fullscreen';
    slide.appendChild(full);
    setBox(full, 0, 0, 1000, 800); // = 整页面积 ⇒ 100% > 80%
    const hit = targets.resolveAt(900, 700, { hitTest: stackOf(full) });
    expect(hit).toBe(null);
  });

  it('⭐⭐ 容器兜底：点到没有文字也没有媒体的区域 ⇒ 选那个容器', () => {
    const hit = targets.resolveAt(700, 400, {
      hitTest: stackOf(document.querySelector('.card')!),
    });
    expect(hit?.el).toBe(document.querySelector('.card'));
    expect(hit?.kind).toBe('container');
  });

  it('⭐⭐⭐ 点已选中元素的**内部** ⇒ 保持选择（bento 的 selectFromInside:false）', () => {
    const title = document.querySelector('.title') as HTMLElement;
    const hit = targets.resolveAt(400, 140, {
      keep: title,
      hitTest: stackOf(document.querySelector('.x')!, title),
    });
    expect(hit?.el).toBe(title);
    expect(hit?.kind).toBe('current');
  });

  it('⭐⭐⭐ 但被别的元素**盖住**时仍要选盖在上面的那个（否则「看不出谁在最上面」）', () => {
    const title = document.querySelector('.title') as HTMLElement;
    const overlay = document.createElement('div');
    overlay.className = 'cover';
    slide.appendChild(overlay);
    setBox(overlay, 300, 100, 400, 200);
    const hit = targets.resolveAt(400, 140, {
      keep: title,
      hitTest: stackOf(overlay, document.querySelector('.x')!, title),
    });
    expect(hit?.el).toBe(overlay);
  });

  it('⭐⭐⭐ Alt+点击 ⇒ 选上一级（整张卡片 / 整组）', () => {
    const hit = targets.resolveAt(200, 200, {
      alt: true,
      hitTest: stackOf(document.querySelector('.photo')!, document.querySelector('.card')!),
    });
    expect(hit?.el).toBe(document.querySelector('.card'));
    expect(hit?.kind).toBe('container');
  });

  it('⭐ 不在任何一页里的元素 ⇒ 选不中', () => {
    const orphan = document.createElement('div');
    document.body.appendChild(orphan);
    setBox(orphan, 10, 10, 50, 50);
    expect(targets.resolveAt(20, 20, { hitTest: stackOf(orphan) })).toBe(null);
  });
});

describe('父块（Alt+点击的目标）', () => {
  it('⭐ 往上找第一个可整块操作的祖先，跳过 .slide / body', () => {
    document.body.innerHTML = '<section class="slide"><div class="card"><span class="x">t</span></div></section>';
    const slide = document.querySelector('.slide') as HTMLElement;
    const card = document.querySelector('.card') as HTMLElement;
    setBox(slide, 0, 0, 1000, 800);
    setBox(card, 100, 100, 400, 300);
    setBox(document.querySelector('.x') as Element, 120, 120, 100, 30);
    const x = document.querySelector('.x') as HTMLElement;
    const parent = targets.parentUnit(x, slide);
    expect(parent).toBe(card);
  });
});
