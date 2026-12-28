/**
 * deckDetect —— 「这份 HTML 是不是幻灯片 deck」的守卫。
 *
 * 钉住 3 件事：
 *   ① ⭐ 真实 v3 deck（`<section class="slide bg-deep active">`）⇒ 判为 deck；
 *   ② ⭐ **词边界**：类名 `slides` / `slide-title` / `my-slide` 都**不算**
 *      （否则一个普通页面里有个 `.slides` 容器就会被误判成 deck，
 *        进到画布编辑器里却什么也编辑不了）；
 *   ③ ⭐ CSS 里写了 `.slide{…}` 但**没有对应元素** ⇒ 不算 deck
 *      （判定只看元素上的 class 属性）。
 */

import { describe, it, expect } from 'vitest';

import { isDeckHtml } from '../deckDetect';

/** 真实 v3 deck 的骨架（节选）。 */
const V3_DECK = `<!DOCTYPE html>
<html lang="zh-CN"><head><style>.slide{opacity:0}.slide.active{opacity:1}</style></head>
<body>
<div id="deck">
  <section class="slide bg-deep active" id="slide-1"><h1>直播首页</h1></section>
  <section class="slide bg-mint" id="slide-2"><h1>课程亮点数据</h1></section>
  <section class="slide bg-cream" id="slide-3"><h1>实操课安排</h1></section>
</div>
</body></html>`;

describe('isDeckHtml', () => {
  it('⭐ 真实 v3 deck ⇒ 是 deck', () => {
    expect(isDeckHtml(V3_DECK)).toBe(true);
  });

  it('⭐ 单引号 / 类名在中间 ⇒ 也算', () => {
    expect(isDeckHtml("<div class='slide'></div>")).toBe(true);
    expect(isDeckHtml('<div class="bg-deep slide active"></div>')).toBe(true);
  });

  it('⭐⭐ 词边界：slides / slide-title / my-slide 都不算', () => {
    expect(isDeckHtml('<div class="slides"></div>')).toBe(false);
    expect(isDeckHtml('<div class="slide-title"></div>')).toBe(false);
    expect(isDeckHtml('<div class="my-slide"></div>')).toBe(false);
    expect(isDeckHtml('<div class="slide_wrapper"></div>')).toBe(false);
  });

  it('⭐⭐ 只有 CSS 里有 .slide、没有元素 ⇒ 不算 deck', () => {
    expect(
      isDeckHtml('<html><head><style>.slide{opacity:0}</style></head><body><p>x</p></body></html>'),
    ).toBe(false);
  });

  it('⭐ 普通 HTML ⇒ 不算 deck', () => {
    expect(isDeckHtml('<html><body><h1>落地页</h1><img src="a.png"></body></html>')).toBe(false);
  });

  it('⭐ 空 / 非字符串 ⇒ 不算 deck', () => {
    expect(isDeckHtml('')).toBe(false);
    expect(isDeckHtml(undefined as unknown as string)).toBe(false);
  });
});
