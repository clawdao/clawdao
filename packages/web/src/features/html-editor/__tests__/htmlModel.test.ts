/**
 * htmlModel —— HTML 可视化编辑模型的**纯函数**守卫。
 *
 * 钉住 6 件事：
 *   ① 解析：文本块 / 图片 / 视频分别被识别，页面设置读得到；
 *   ② ⭐ **只有叶子元素**才是文本块（含子元素的容器不能当文本改，
 *      否则会把 `<b>` 之类一起抹掉）；
 *   ③ 改文本 / 改尺寸（写 `width` 属性，不动内联 style）/ 加链接（包 `<a>`）；
 *   ④ 页面背景色 / 文字色；
 *   ⑤ ⭐ 序列化：doctype 原样保留；**片段文件不被套上 `<html><body>`**；
 *   ⑥ 缩放基准：尺寸读得到（属性优先，其次内联 px）。
 */

import { describe, it, expect } from 'vitest';

import {
  buildModel,
  parseHtml,
  resolveByPath,
  serializeHtml,
  setElementAttribute,
  setElementLink,
  setElementSize,
  setElementText,
  setPageStyle,
} from '../htmlModel';

const HTML = `<!DOCTYPE html>
<html lang="zh">
<head><meta charset="utf-8"><title>课程简介</title></head>
<body style="background-color: #102030; color: #ffffff">
  <h1>停留 5 分钟</h1>
  <p>给你 1 个工具，4 个场景今晚就能上手</p>
  <p>带 <b>加粗</b> 的段落</p>
  <img src="./assets/hero.png" alt="封面" width="600" height="400">
  <a href="https://example.com"><img src="./assets/logo.png" alt="Logo"></a>
  <video src="./assets/intro.mp4" width="800"></video>
  <script>console.log('x')</script>
</body>
</html>`;

describe('htmlModel —— 解析', () => {
  it('① 识别出文本块 / 图片 / 视频，且跳过脚本', () => {
    const { model } = parseHtml(HTML);
    const kinds = model.items.map((i) => i.kind);
    expect(kinds).toContain('text');
    expect(kinds).toContain('image');
    expect(kinds).toContain('video');
    // <script> 的内容不该变成「文本块」
    expect(model.items.some((i) => i.text?.includes('console.log'))).toBe(false);
  });

  it('② 只有叶子元素才是文本块（含子元素的段落不进列表）', () => {
    const { model } = parseHtml(HTML);
    const texts = model.items.filter((i) => i.kind === 'text');
    // 「带 加粗 的段落」有子元素 <b> ⇒ 不作为可编辑文本块
    expect(texts.some((t) => t.text?.includes('带'))).toBe(false);
    // 「停留 5 分钟」是叶子 ⇒ 在列表里
    expect(texts.some((t) => t.text === '停留 5 分钟')).toBe(true);
  });

  it('③ 图片读得到尺寸 / alt / 已在 <a> 里的链接', () => {
    const { model } = parseHtml(HTML);
    const img = model.items.find((i) => i.kind === 'image' && i.label === '封面');
    expect(img).toBeDefined();
    expect(img!.src).toBe('./assets/hero.png');
    expect(img!.width).toBe(600);
    expect(img!.height).toBe(400);

    const logo = model.items.find((i) => i.kind === 'image' && i.label === 'Logo');
    expect(logo!.href).toBe('https://example.com');
  });

  it('④ 页面设置读得到背景色与文字色', () => {
    const { model } = parseHtml(HTML);
    expect(model.page.background).toBe('#102030');
    expect(model.page.color).toBe('#ffffff');
  });
});

describe('htmlModel —— 编辑', () => {
  it('⑤ 改文本块正文', () => {
    const parsed = parseHtml(HTML);
    const target = parsed.model.items.find((i) => i.text === '停留 5 分钟')!;
    setElementText(resolveByPath(parsed.doc, target.path), '停留 10 分钟');
    expect(resolveByPath(parsed.doc, target.path)!.textContent).toBe('停留 10 分钟');
  });

  it('⑥ 改尺寸：写 width 属性，**不动**内联 style', () => {
    const parsed = parseHtml(HTML);
    const img = parsed.model.items.find((i) => i.label === '封面')!;
    setElementSize(resolveByPath(parsed.doc, img.path), 300, 200);
    const el = resolveByPath(parsed.doc, img.path)!;
    expect(el.getAttribute('width')).toBe('300');
    expect(el.getAttribute('height')).toBe('200');
    expect(el.getAttribute('style')).toBeNull();
  });

  it('⑦ 加链接：不在 <a> 里就包一层；已在里面就改 href', () => {
    const parsed = parseHtml(HTML);
    const img = parsed.model.items.find((i) => i.label === '封面')!;
    // ⭐ 用**元素引用**而不是路径 —— 包一层之后位置路径就失效了
    //   （`body > img` 变成 `body > a > img`）⇒ 这正是模型存 `el` 的原因。
    setElementLink(img.el, 'https://clawdao.com');
    expect(img.el.parentElement!.tagName.toLowerCase()).toBe('a');
    expect(img.el.parentElement!.getAttribute('href')).toBe('https://clawdao.com');

    const logo = parsed.model.items.find((i) => i.label === 'Logo')!;
    setElementLink(logo.el, 'https://changed.com');
    expect(logo.el.parentElement!.getAttribute('href')).toBe('https://changed.com');
  });

  it('⑧ 改页面背景色 / 文字色', () => {
    const parsed = parseHtml(HTML);
    setPageStyle(parsed.doc.body, 'background-color', '#ff0000');
    setPageStyle(parsed.doc.body, 'color', '#000000');
    expect(parsed.doc.body.style.backgroundColor).toBe('rgb(255, 0, 0)');
    expect(parsed.doc.body.style.color).toBe('rgb(0, 0, 0)');
  });

  it('⑨ 改资源地址', () => {
    const parsed = parseHtml(HTML);
    const img = parsed.model.items.find((i) => i.label === '封面')!;
    setElementAttribute(resolveByPath(parsed.doc, img.path), 'src', './assets/new.png');
    expect(resolveByPath(parsed.doc, img.path)!.getAttribute('src')).toBe('./assets/new.png');
  });
});

describe('htmlModel —— 序列化', () => {
  it('⑩ doctype 原样保留', () => {
    const parsed = parseHtml(HTML);
    const out = serializeHtml(parsed);
    expect(out.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(out).toContain('停留 5 分钟');
  });

  it('⑪ 片段文件不被套上 <html><body>', () => {
    const fragment = '<div class="card"><p>你好</p></div>';
    const parsed = parseHtml(fragment);
    expect(parsed.isFragment).toBe(true);
    const out = serializeHtml(parsed);
    expect(out).not.toContain('<html');
    expect(out).not.toContain('<body');
    expect(out).toContain('<div class="card">');
  });

  it('⑫ 编辑后模型会跟着更新（列表立刻反映新值）', () => {
    const parsed = parseHtml(HTML);
    const target = parsed.model.items.find((i) => i.text === '停留 5 分钟')!;
    setElementText(resolveByPath(parsed.doc, target.path), '新标题');
    const rebuilt = buildModel(parsed.doc);
    expect(rebuilt.items.some((i) => i.text === '新标题')).toBe(true);
    expect(rebuilt.items.some((i) => i.text === '停留 5 分钟')).toBe(false);
  });
});
