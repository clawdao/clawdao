/**
 * editorGlue —— 跑在预览文档里的胶水的**行为级**守卫。
 *
 * ⭐ 这一组用例钉住的是**实测出来的真 bug**：
 *
 * > slide-editor 用 inline `display` 切页，而真实 deck（v3）用 `.active` + `opacity`
 * > 控制可见性 ⇒ 编辑器切到第 3 页时，那一页 `display:flex` 但 `opacity:0`
 * > ⇒ **屏幕上是一片空白**（真机截图确认）。
 *
 * ⇒ 胶水的职责：探测出 deck 的「可见性类名」，切页时同步它。
 *
 * 另外钉住：
 *   ① ⭐ 导出前**恢复初始可见页**（否则用户的源文件会「从最后一页开始」）；
 *   ② ⭐ 导出后**恢复编辑态**（导出是一次快照，不该打断正在编辑的页面）；
 *   ③ ⭐ **令牌校验**：令牌不对的消息一律不理（opaque origin ⇒ 不能靠 origin）；
 *   ④ ⭐ 编辑器工具条的「导出」被改成**回传宿主**（而不是下载文件）。
 *
 * ## ⚠️ 为什么每个用例的令牌都不一样
 *
 * 胶水会往 `window` 上挂一个**常驻**的 `message` 监听器（真实运行时文档只加载一次，
 * 但**测试里每个用例都会再跑一遍胶水**）⇒ 旧实例仍在监听 ⇒ 它们会**顺手回**消息。
 * ⇒ 用例必须用**唯一令牌**、并**按令牌筛消息**，否则会读到旧实例的回包。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import glueSource from '../editorGlue.js?raw';

/** 两条幻灯片（第二页没有 `active` ⇒ 不可见），模仿真实 v3 deck。 */
const DECK_HTML = `
<div id="deck">
  <section class="slide bg-deep active"><h1>第一页</h1></section>
  <section class="slide bg-mint"><h1>第二页</h1></section>
</div>`;

type Posted = { type: string; token?: string; html?: string; source?: string };

let posted: Posted[] = [];
let originalGetComputedStyle: typeof getComputedStyle;
let originalAnchorClick: typeof HTMLAnchorElement.prototype.click;
let originalCreateObjectURL: typeof URL.createObjectURL | undefined;
/** ⭐ 每次 boot 都换一个令牌（隔离上一个用例留下的监听器）。 */
let tokenSeq = 0;

/**
 * 模拟 deck 的可见性规则：`.slide` 默认 `opacity:0`，`.slide.active` 才 `opacity:1`。
 *
 * ⭐ jsdom 的 `getComputedStyle` 对 `opacity` 这类**继承/级联**属性的支持不完整
 * ⇒ 这里直接按类名给值，**让判据可测**（而不是碰运气）。
 */
function stubComputedStyle(el: Element): CSSStyleDeclaration {
  const real = originalGetComputedStyle(el);
  const isSlide = el.classList?.contains('slide');
  const isActive = el.classList?.contains('active');
  const opacity = isSlide ? (isActive ? '1' : '0') : '1';
  const display = el.style?.display === 'none' ? 'none' : 'block';
  return new Proxy(real, {
    get(target, prop: string) {
      if (prop === 'opacity') return opacity;
      if (prop === 'display') return display;
      if (prop === 'visibility') return 'visible';
      const value = (target as unknown as Record<string, unknown>)[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** slide-editor 的最小替身（只实现胶水用到的那几个方法）。 */
function makeEditorStub() {
  return {
    enabled: false,
    enable(this: { enabled: boolean; showSlide: (i: number) => void }) {
      this.enabled = true;
      this.showSlide(0);
    },
    showSlide(index: number) {
      const slides = Array.from(document.querySelectorAll('.slide'));
      slides.forEach((s, i) => {
        (s as HTMLElement).style.display = i === index ? 'flex' : 'none';
      });
    },
    setCurrentSlide(index: number) {
      this.showSlide(index);
    },
    export() {
      return document.documentElement.outerHTML;
    },
  };
}

/** 启动胶水（等价于宿主把 bundle + token + 胶水拼成一个脚本注入预览文档）。 */
async function bootGlue() {
  const token = `TOKEN-${++tokenSeq}`;
  (window as unknown as Record<string, unknown>).__CLAWDAO_EDITOR_TOKEN = token;

  const editor = makeEditorStub();
  (window as unknown as Record<string, unknown>).__openclawEditor = editor;

  // 宿主侧的 postMessage 接收端（jsdom 里 window.parent === window）。
  (window as unknown as { postMessage: (msg: Posted) => void }).postMessage = (msg: Posted) => {
    posted.push(msg);
  };

  // eslint-disable-next-line no-new-func
  new Function(glueSource)();
  // 「资源加载完」的信号（胶水在 complete 时走 setTimeout，在 loading 时等 load）。
  window.dispatchEvent(new Event('load'));
  await tick();
  await tick();
  return { editor, token };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function slides(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.slide')) as HTMLElement[];
}

/** 宿主 → iframe 的消息（source 必须是 parent，胶水会校验）。 */
function dispatchFromParent(data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data, source: window }));
}

/** ⭐ 只取**本次**胶水（按令牌）回的消息。 */
function findMine(type: string, token: string): Posted | undefined {
  return posted.find((m) => m.type === type && m.token === token);
}

beforeEach(() => {
  posted = [];
  document.body.innerHTML = DECK_HTML;
  originalGetComputedStyle = globalThis.getComputedStyle;
  originalAnchorClick = HTMLAnchorElement.prototype.click;
  originalCreateObjectURL = URL.createObjectURL;
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = stubComputedStyle;
  (window as unknown as { getComputedStyle: unknown }).getComputedStyle = stubComputedStyle;
  // jsdom 没有 URL.createObjectURL ⇒ 补一个假的（胶水会包住它）。
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:fake';
});

afterEach(() => {
  (globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = originalGetComputedStyle;
  (window as unknown as { getComputedStyle: unknown }).getComputedStyle = originalGetComputedStyle;
  HTMLAnchorElement.prototype.click = originalAnchorClick;
  if (originalCreateObjectURL) {
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = originalCreateObjectURL;
  }
  delete (window as unknown as Record<string, unknown>).__openclawEditor;
  delete (window as unknown as Record<string, unknown>).__CLAWDAO_EDITOR_TOKEN;
});

describe('启动', () => {
  it('⭐⭐ 找到 .slide 并向宿主报 ready', async () => {
    const { token } = await bootGlue();
    const ready = findMine('clawdao:editor:ready', token);
    expect(ready).toBeTruthy();
  });

  it('⭐ 没有 .slide ⇒ 报错而不是假装能编辑', async () => {
    document.body.innerHTML = '<div class="not-a-slide">x</div>';
    const { token } = await bootGlue();
    expect(findMine('clawdao:editor:error', token)).toBeTruthy();
  });

  it('⭐ 没有令牌 ⇒ 拒绝启动（不发任何消息）', async () => {
    document.body.innerHTML = DECK_HTML;
    (window as unknown as Record<string, unknown>).__CLAWDAO_EDITOR_TOKEN = '';
    const editor = makeEditorStub();
    (window as unknown as Record<string, unknown>).__openclawEditor = editor;
    (window as unknown as { postMessage: (msg: Posted) => void }).postMessage = (msg: Posted) => {
      posted.push(msg);
    };
    // eslint-disable-next-line no-new-func
    new Function(glueSource)();
    await tick();
    expect(posted).toHaveLength(0);
    expect(editor.enabled).toBe(false);
  });
});

describe('⭐⭐ 切页同步（实测 bug 的回归守卫）', () => {
  it('⭐⭐ 编辑器切到第 2 页 ⇒ `.active` 必须跟着过去（否则那页是空白）', async () => {
    const { editor, token } = await bootGlue();
    expect(token).toBeTruthy();

    // 初始：第 1 页可见（active），第 2 页不可见。
    expect(slides()[0].classList.contains('active')).toBe(true);
    expect(slides()[1].classList.contains('active')).toBe(false);

    // 模拟用户在编辑器的「页面导航器」里点了第 2 页。
    (
      window as unknown as { __openclawEditor: { setCurrentSlide: (i: number) => void } }
    ).__openclawEditor.setCurrentSlide(1);

    // ⭐ 关键断言：第 2 页拿到 `active`（⇒ opacity 1 ⇒ 看得见），第 1 页摘掉。
    expect(slides()[1].classList.contains('active')).toBe(true);
    expect(slides()[0].classList.contains('active')).toBe(false);
    // 编辑器自己也确实切了（inline display）。
    expect(slides()[1].style.display).toBe('flex');
    expect(editor.enabled).toBe(true);
  });

  it('⭐ deck 自己翻页 ⇒ 编辑器跟上（不会各走各的）', async () => {
    await bootGlue();
    // deck 自己的翻页 = 直接改 `.active`（不动 inline display）。
    slides()[0].classList.remove('active');
    slides()[1].classList.add('active');
    await tick();
    await tick();

    // 编辑器被拉齐到第 2 页。
    expect(slides()[1].style.display).toBe('flex');
    expect(slides()[0].style.display).toBe('none');
  });
});

describe('导出', () => {
  it('⭐⭐ 导出前恢复初始可见页 ⇒ 源文件仍从第 1 页开始', async () => {
    const { token } = await bootGlue();
    // 用户在编辑器里翻到第 2 页。
    (
      window as unknown as { __openclawEditor: { setCurrentSlide: (i: number) => void } }
    ).__openclawEditor.setCurrentSlide(1);
    expect(slides()[1].classList.contains('active')).toBe(true);

    dispatchFromParent({ type: 'clawdao:editor:request-export', token });
    await tick();

    const res = findMine('clawdao:editor:export-result', token);
    expect(res).toBeTruthy();
    // ⭐ 导出结果里 active 在第 1 页。
    expect(res?.html).toContain('class="slide bg-deep active"');
    expect(res?.html).not.toContain('class="slide bg-mint active"');
    // ⭐ 但**编辑态**没被打断（用户还在第 2 页上）。
    expect(slides()[1].classList.contains('active')).toBe(true);
  });

  it('⭐⭐ 令牌不对 ⇒ 一律不理', async () => {
    const { token } = await bootGlue();
    dispatchFromParent({ type: 'clawdao:editor:request-export', token: `${token}-WRONG` });
    await tick();
    expect(findMine('clawdao:editor:export-result', token)).toBeFalsy();
  });

  it('⭐ 来自非父窗口的消息 ⇒ 不理', async () => {
    const { token } = await bootGlue();
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'clawdao:editor:request-export', token },
        source: {} as MessageEventSource,
      }),
    );
    await tick();
    expect(findMine('clawdao:editor:export-result', token)).toBeFalsy();
  });
});

describe('⭐ 编辑器工具条的「导出」被改成回传宿主', () => {
  it('⭐⭐ 不下载文件，而是把 HTML 回传给宿主', async () => {
    const { token } = await bootGlue();

    const blob = new Blob(['<html><body>导出内容</body></html>'], { type: 'text/html' });
    URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = 'blob:fake';
    anchor.setAttribute('download', 'deck.html');
    anchor.click();
    await tick();
    await tick();

    const res = findMine('clawdao:editor:export-result', token);
    expect(res).toBeTruthy();
    expect(res?.source).toBe('toolbar');
    expect(res?.html).toContain('导出内容');
  });
});
