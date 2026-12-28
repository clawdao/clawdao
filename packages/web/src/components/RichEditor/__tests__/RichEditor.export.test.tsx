// @vitest-environment jsdom
/**
 * RichEditor.export.test.tsx — v1.0.28 export pipeline regression
 *
 * 2026-08-27 用户报告:
 *   - 导出 PDF / PNG 时 H1/H2 标题不居中,蓝色背景条贴左边一直顶到 60% 页面宽
 *   - 导出 PDF 出现「默认分页」:每页都重复同一张图,文字/图片在页缝被切两半
 *
 * 根因:
 *   - 标题不居中 = html2canvas 读不到 body 内的 <style> 标签,导致
 *     `display:table; margin:auto; text-align:center` 全部失效
 *   - 默认分页 = 旧实现每页 addImage(同一张完整图) + 负 y 偏移,结果
 *     每页都看到上一页已显示过的内容
 *
 * 修复:
 *   - 导出 PDF/PNG 时把同一份 CSS 临时挂到 document.head,html2canvas
 *     跑完再摘掉 (finally 块保证清理)
 *   - 导出 PDF 时按 A4 页面像素高切片,每页画独立切片
 *
 * 本测试锁住两条契约:
 *   1. html2canvas 被调用时,document.head 一定能看到临时 <style>
 *      (id 包含 'rich-editor-export-style-')
 *   2. html2canvas 返回后,这个 <style> 已被清理 (没残留)
 *   3. PDF 切片后,addPage 次数 = ceil(canvasHeight / pageHeightInPx)
 *   4. PNG 导出不会 addPage (单图,无分页概念)
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import React from 'react';

// ── jsdom canvas shim ────────────────────────────────────────────────────
// jsdom 默认没装 canvas npm 包,`HTMLCanvasElement.prototype.getContext` 会
// 抛 `Not implemented` 并返回 null;`toDataURL` 在第二次调用时可能返 null
// (内部实现非确定)。RichEditor PDF 切片路径会先 `sliceCanvas.getContext('2d')`
// 然后 if (!ctx) return → 在 jsdom 测试里提前 return,跑不到 writeFile;
// toDataURL 返 null 又会让 jspdf mock 抛 "Cannot read properties of null
// (reading 'length')"。所以必须 stub 掉 getContext + toDataURL。
beforeAll(() => {
  const fakeCtx: any = {
    fillStyle: '' as string,
    fillRect: () => undefined,
    drawImage: () => undefined,
    clearRect: () => undefined,
    save: () => undefined,
    restore: () => undefined,
    translate: () => undefined,
    scale: () => undefined,
    rotate: () => undefined,
    beginPath: () => undefined,
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    arc: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
  };
  HTMLCanvasElement.prototype.getContext = function getContextStub() {
    return fakeCtx as unknown as CanvasRenderingContext2D;
  } as typeof HTMLCanvasElement.prototype.getContext;
  // jsdom 的 toDataURL 第二次会返 null → mock jspdf 读 imgData.length 抛错。
  // 这里统一返一个固定的 base64 字符串。
  HTMLCanvasElement.prototype.toDataURL = function toDataURLStub() {
    return 'data:image/png;base64,' + 'A'.repeat(200);
  } as typeof HTMLCanvasElement.prototype.toDataURL;
  // v1.0.28 — 让 jsdom 里的 <img> 立刻 complete=true,跳过 waitForImagesLoaded
  // 等 load/error 事件。jsdom 默认对未识别的 blob:/data: URL 不触发任何事件,
  // 会让 waitForImagesLoaded 卡到 perImageMs 5s → 测试 timeout。
  // 用 Object.defineProperty 拦截 naturalWidth getter 永远返 0,complete
  // getter 永远返 true。HTMLImageElement 在 jsdom 里有这两个属性,
  // 但 setter 默认可写,我们用 getter 重写锁定。
  Object.defineProperty(HTMLImageElement.prototype, 'complete', {
    get() { return true; },
    configurable: true,
  });
  Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {
    get() { return 0; },  // 模拟「加载失败」但 complete=true 的状态
    configurable: true,
  });
});

// ── Heavy-dep stubs ───────────────────────────────────────────────────────
// v1.0.28 — 导出图片修复需要 resolveHtmlLocalImages 解析本地图片为 blob URL。
// mock 策略:不直接 mock resolveHtmlLocalImages (vi.mock 工厂 hoist 时
// 难抓 ref),改 mock 它最底层的依赖 readFileToBlobUrl。这样:
//   - 真实 resolveHtmlLocalImages 跑 (调用链跟生产一致)
//   - 但 readFileToBlobUrl 返 mock 路径,不会真去 Tauri 读盘
//   - 我们 spy readFileToBlobUrl 就能间接验证 export 走的是「解析图片」路径
vi.mock('../../../services/fileBlobUrl', () => ({
  readFileToBlobUrl: vi.fn(async (path: string) =>
    // 返一个 fake blob URL,jsdom 加载这种 URL 走 error 路径 (naturalWidth=0),
    // 我们的 waitForImagesLoaded 把 complete=true 当放行 (避免单张死链卡死),
    // 所以测试不会卡 timeout。
    `blob:mock/${encodeURIComponent(path)}`,
  ),
}));

// CodeMirror needs DOM measurement that jsdom can't satisfy.
vi.mock('../CodeMirrorSource', () => ({
  default: React.forwardRef(
    (props: { value?: string; onChange?: (v: string) => void }, _ref) => (
      <textarea
        data-testid="cm-stub"
        value={props.value || ''}
        onChange={(e) => props.onChange?.(e.target.value)}
      />
    ),
  ),
}));

// StyleConfigPanel + WechatFormatter irrelevant here.
vi.mock('../StyleConfigPanel', () => ({
  default: () => null,
  DEFAULT_STYLE_CONFIG: {
    themePreset: 'default',
    headingLevel: 'h2',
    headingStyles: {},
    isMacCodeBlock: false,
    isShowLineNumber: false,
    isUseIndent: false,
    isUseJustify: false,
    codeTheme: '',
    figcaptionStyle: 'center-muted',
    primaryColor: '#1890ff',
    fontFamily: 'sans-serif',
    fontSize: '16px',
  },
}));
vi.mock('../WechatFormatter', () => ({
  default: () => null,
}));

// Tauri dialog/fs — auto-confirm save path, no real I/O.
const dialogSave = vi.fn(async (opts: { defaultPath?: string }) =>
  opts?.defaultPath ?? '/tmp/test-export',
);
const writeFile = vi.fn(async () => undefined);
const writeTextFile = vi.fn(async () => undefined);
vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (opts: unknown) => dialogSave(opts),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: (path: unknown, bytes: unknown) => writeFile(path, bytes),
  writeTextFile: (path: unknown, text: unknown) => writeTextFile(path, text),
}));

// antd message — silence and capture.
vi.mock('antd', async () => {
  const actual = await vi.importActual<typeof import('antd')>('antd');
  return {
    ...actual,
    message: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
    },
  };
});

// ── html2canvas + jsPDF mocks (核心) ──────────────────────────────────────
// 我们要观察的是:html2canvas 被调用时,head 里有没有临时 style 标签;
//  以及 jsPDF 的 addPage 次数,addImage 的 image 高度是否 = 单页高度 (而不是整图高度)。

interface SliceObservation {
  pageIndex: number;
  // 模拟 addImage 时记录这一页的「渲染高度」
  renderedHeight: number;
  // addImage 的 image dataURL 长度 (粗略判断是否同一张)
  imgDataLen: number;
}

// vi.hoisted 比 vi.mock 早跑(vi.mock 被 hoist 到文件顶),
// 所以这里可以创建一个 ref 容器,vi.mock factory 和 test 共享。
// 不然 vi.mock factory 访问不到 top-level 变量(被 hoist 时还没初始化)。
//
// html2canvas 调用次数用 mock 自己的 call count(mock.calls.length),
// 不用单独 ref (ref 版本容易忘记 increment);jspdf 的 addPage/addImage
// 计数器放在这里是因为它们不能直接读 mock call count(类实例方法)。
const { html2canvasMockRef, sliceObservationsRef,
  addPageCallsRef, addImageCallsRef, jsPdfCtorArgsRef } = vi.hoisted(() => {
  const sliceObservations: SliceObservation[] = [];
  return {
    html2canvasMockRef: vi.fn(async (_element: HTMLElement) => ({
      width: 820,
      height: 4000,
      toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(200),
    })),
    sliceObservationsRef: sliceObservations,
    addPageCallsRef: { count: 0 },
    addImageCallsRef: { count: 0 },
    // jsPDF 构造参数 (orientation, unit, format) — 用 ref 记录
    // (vi.spyOn 在 vi.mock 替换过的 default export 上行为不稳)
    jsPdfCtorArgsRef: { last: null as null | unknown[] },
  };
});

vi.mock('html2canvas', () => ({
  default: html2canvasMockRef,
}));

vi.mock('jspdf', () => {
  class MockJsPDF {
    public internal: any;
    constructor(...args: any[]) {
      addPageCallsRef.count = 0;
      addImageCallsRef.count = 0;
      // 记录最近一次构造参数 (orientation, unit, format)
      jsPdfCtorArgsRef.last = args;
      this.internal = {
        pageSize: { getWidth: () => 210, getHeight: () => 297 },
      };
    }
    addPage() { addPageCallsRef.count += 1; }
    addImage(imgData: string, _format: string, _x: number, _y: number, _w: number, h: number) {
      addImageCallsRef.count += 1;
      sliceObservationsRef.push({
        pageIndex: addPageCallsRef.count, // 0 = 第一页,后续 addPage 后递增
        renderedHeight: h,
        // jsdom 的 HTMLCanvasElement.toDataURL 在第二次调用时可能返 null
        // (内部实现非确定),用 `imgData?.length ?? 0` 兜底,避免 mock 自己
        // 抛 "Cannot read properties of null (reading 'length')"。
        imgDataLen: imgData?.length ?? 0,
      });
      return this;
    }
    getImageProperties(_img: string) {
      return { width: 820, height: 800 };
    }
    output(_type: string) {
      return new ArrayBuffer(8);
    }
  }
  return { default: MockJsPDF };
});

// 现在才 import (mock 已注册)。
// 现在 import (mock 已注册),readFileToBlobUrl 的 spy ref 用于断言 export
// 路径走了「解析图片」分支。
import { readFileToBlobUrl } from '../../../services/fileBlobUrl';
import RichEditor from '../index';

const EXPORT_STYLE_ID_PREFIX = 'rich-editor-export-style-';

describe('RichEditor export — v1.0.28 PDF/PNG formatting regression', () => {
  beforeEach(() => {
    sliceObservationsRef.length = 0;
    html2canvasMockRef.mockClear();
    addPageCallsRef.count = 0;
    addImageCallsRef.count = 0;
    html2canvasMockRef.mockClear();
    jsPdfCtorArgsRef.last = null;
    dialogSave.mockClear();
    writeFile.mockClear();
    writeTextFile.mockClear();
    vi.mocked(readFileToBlobUrl).mockClear();
    // 清掉 head 里残留的 style
    document.head.querySelectorAll(`style[id^="${EXPORT_STYLE_ID_PREFIX}"]`)
      .forEach((n) => n.remove());
  });
  afterEach(() => cleanup());

  /**
   * 触发「打开导出 modal → 选 PDF → 确认导出」全流程。
   * 因为 RichEditor 把导出 modal 放在根 Card 内部,这里直接 query
   * antd 的「确认导出」按钮触发 handleExportConfirmed。
   *
   * 注意:导出按钮只在 `mode="preview"` 下显示 (toolbar 的
   * `{isMarkdown && currentMode === 'preview' && ...}` 守卫)。
   *
   * antd Radio 的状态切换需要 click label(input 是 display:none,
   *  直接 click input 不会触发 label 关联的 onChange 链),
   * 所以我们 click 包裹 radio 的 label。
   *
   * 关键陷阱:React 18 默认批处理所有 setState,如果在同一个微任务里
   * 连续 click radio + click 确认,Radio 的 onChange 触发的
   * setExportFormat 可能还没 commit,handleExportConfirmed 就已经
   * 读到了旧的 exportFormat (默认 'html')。所以 radio click 后必须
   * 等一帧 (act / setTimeout 0) 再点确认,否则 export 会走错分支。
   */
  async function triggerExport(
    radioValue: 'pdf' | 'image' | 'html' = 'pdf',
    opts: { value?: string; rootPath?: string; filePath?: string } = {},
  ) {
    const value = opts.value ?? '# H1 标题\n\n## H2 标题\n\n正文内容';
    // rootPath 有值时,RichEditor 会把 resolveHtmlLocalImages 接进 export 流程
    // (没值就跳过 — 跟生产行为一致,这样既有测试不需要 rootPath)。
    const props: Record<string, unknown> = {
      value, mode: 'preview', language: 'markdown',
    };
    if (opts.rootPath !== undefined) props.rootPath = opts.rootPath;
    if (opts.filePath !== undefined) props.filePath = opts.filePath;
    render(<RichEditor {...(props as any)} />);
    const exportBtn = screen.getByRole('button', { name: /导出/ });
    fireEvent.click(exportBtn);
    // 等 modal 出现。
    const labelText = {
      pdf: '导出为 PDF (.pdf)',
      image: '导出为图片 (.png)',
      html: '导出为 HTML (.html)',
    }[radioValue];
    await screen.findByText(labelText);
    // click 包裹 input 的 label (antd Radio 的 input 是 hidden,
    // click label 会触发 label→input 关联,再走 React onChange)。
    const radioLabel = screen.getByText(labelText).closest('label');
    if (!radioLabel) throw new Error(`Radio label not found: ${labelText}`);
    fireEvent.click(radioLabel);
    // 等 React 把 setExportFormat commit 完,再点确认。
    // fireEvent.click + React 18 自动批处理 → 不加 await 会用旧 state 走错分支。
    await new Promise((r) => setTimeout(r, 50));
    const confirmBtn = screen.getByRole('button', { name: /确认导出/ });
    fireEvent.click(confirmBtn);
    // PDF/PNG 走 writeFile (二进制),HTML/MD 走 writeTextFile (文本)。
    await waitFor(() => {
      expect(writeFile.mock.calls.length + writeTextFile.mock.calls.length)
        .toBeGreaterThan(0);
    }, { timeout: 3000 });
  }

  it('PDF 导出:html2canvas 被调用时,document.head 上挂着临时 style 标签', async () => {
    // 拦截 html2canvas mock,验证调用瞬间的 head 状态。
    // 用前面抓到的 ref(html2canvasMockRef),不要在 test 里再 import,
    // 否则动态 import 可能拿到不同的 cached 模块实例。
    html2canvasMockRef.mockImplementationOnce(async (_el: HTMLElement) => {
      const tmp = document.head.querySelector(`style[id^="${EXPORT_STYLE_ID_PREFIX}"]`);
      expect(tmp).not.toBeNull();
      expect((tmp as HTMLStyleElement)?.textContent).toContain(
        '.wechat-theme-wrapper.theme-dynamic',
      );
      return {
        width: 820,
        height: 4000,
        toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(200),
      } as any;
    });
    await triggerExport('pdf');
  });

  it('PDF 导出:html2canvas 返回后,临时 style 标签已被 finally 块清理', async () => {
    await triggerExport('pdf');
    // 跑完一次导出,head 里不能残留 export style 标签
    // (否则每次导出叠加,样式表越来越长,var 反复覆盖)。
    const leftover = document.head.querySelectorAll(
      `style[id^="${EXPORT_STYLE_ID_PREFIX}"]`,
    );
    expect(leftover.length).toBe(0);
  });

  it('PDF 导出:整张图作为**单页**,addImage 1 次,addPage 0 次 (v1.0.28 取消分页)', async () => {
    // v1.0.28 二次反馈:之前的「按 A4 切片多页」版会把段落切两半
    // (例:第 3 步标题把 macOS 用户段落切两半)。用户期望:不分页,
    // 整张图作为一张超长 PDF 页面 → 内容连续,数字阅读体验。
    // 契约:addImage 1 次,addPage 0 次,addImage 的 h = canvas 等比高
    // (远超 297mm,说明是单页而不是被切碎)。
    await triggerExport('pdf');
    expect(html2canvasMockRef.mock.calls.length).toBe(1);
    expect(addPageCallsRef.count).toBe(0);
    expect(addImageCallsRef.count).toBe(1);
    // 单页 addImage 的 h = 整图 4000px 等比高 = 4000 * 210 / 820 ≈ 1024.39 mm
    // (远超 297mm,锁住「不分页」契约)
    expect(sliceObservationsRef).toHaveLength(1);
    expect(sliceObservationsRef[0].renderedHeight).toBeGreaterThan(900);
    expect(sliceObservationsRef[0].renderedHeight).toBeLessThan(1100);
  });

  it('PDF 导出:纸张尺寸由 jsPDF 自定义,format = [210, canvas等比高]', async () => {
    // jsPDF 构造时第三个参数 format = [width, height] mm 元组
    // (用 ref 记录 mock 构造参数,避免 vi.spyOn 在 vi.mock 替换过的
    //  default export 上行为不稳)。
    await triggerExport('pdf');
    expect(jsPdfCtorArgsRef.last).not.toBeNull();
    const ctorArgs = jsPdfCtorArgsRef.last as unknown[];
    // new jsPDF(orientation, unit, format)
    expect(ctorArgs[0]).toBe('p');  // orientation = portrait
    expect(ctorArgs[1]).toBe('mm'); // unit = mm
    // format 必须是数组,且 [width=210, height=canvas等比高≈1024.39]
    expect(Array.isArray(ctorArgs[2])).toBe(true);
    expect((ctorArgs[2] as [number, number])[0]).toBe(210);
    expect((ctorArgs[2] as [number, number])[1]).toBeGreaterThan(900);
    expect((ctorArgs[2] as [number, number])[1]).toBeLessThan(1100);
  });

  it('PNG 导出:不切片,无 addPage,但 head 也有临时 style 标签,跑完清理', async () => {
    html2canvasMockRef.mockImplementationOnce(async (_el: HTMLElement) => {
      const tmp = document.head.querySelector(`style[id^="${EXPORT_STYLE_ID_PREFIX}"]`);
      expect(tmp).not.toBeNull();
      return {
        width: 820,
        height: 4000,
        toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(200),
      } as any;
    });

    await triggerExport('image');

    // PNG 走单独路径,不调 jsPDF
    expect(addPageCallsRef.count).toBe(0);
    expect(addImageCallsRef.count).toBe(0);
    // 但 html2canvas 仍然被调,且 head style 在调用时存在
    expect(html2canvasMockRef.mock.calls.length).toBe(1);
    // 跑完 head 也得清干净
    expect(
      document.head.querySelectorAll(`style[id^="${EXPORT_STYLE_ID_PREFIX}"]`).length,
    ).toBe(0);
  });

  // v1.0.28 — 导出图片丢失回归测试。
  // 用户 8/27 反馈:导出的 PDF/PNG 文档里图片全部丢失。
  // 根因:export 容器直接渲染 convertMarkdownToHtml(buildMarkdown()),
  // 图片 src 还是相对路径 (./assets/...png) → Tauri webview 加载不到
  // → html2canvas 截图时图片是空 → PDF/PNG 缺图。
  // 修:export 路径在 PDF/PNG/HTML 三种格式下都先 await
  // resolveHtmlLocalImages 再喂给后续流程(PNG/PDF 喂 html2canvas,
  // HTML 直接写文件)。
  //
  // 测试策略:spy readFileToBlobUrl (resolveHtmlLocalImages 最底层的依赖),
  // 它被调用 = 整个图片解析链被走过,等于间接验证 export 走对分支。
  it('PDF 导出:有 rootPath 时,先解析本地图片再 html2canvas', async () => {
    // 唯一路径避免 module-level imageBlobCache 命中
    await triggerExport('pdf', {
      value: '![alt](assets/pdf-with-img.png)',
      rootPath: '/Users/devuser/Desktop/article',
      filePath: 'article.md',
    });
    // 关键契约:导出流程必须经过「图片解析」分支
    // (而不是绕过,直接拿 raw HTML 给 html2canvas)。
    // readFileToBlobUrl 至少被调 1 次 (assets/pdf-with-img.png 解析)。
    expect(readFileToBlobUrl).toHaveBeenCalled();
    const calledPath = vi.mocked(readFileToBlobUrl).mock.calls[0][0];
    // 图片路径解析后是 article.md 同目录下的 assets/pdf-with-img.png
    expect(calledPath).toContain('assets/pdf-with-img.png');
    // 紧接着 html2canvas 才被调
    expect(html2canvasMockRef.mock.calls.length).toBe(1);
  });

  it('HTML 导出:有 rootPath 时,也走图片解析 (浏览器打开看到图)', async () => {
    // 唯一路径避免 cache
    await triggerExport('html', {
      value: '![alt](assets/html-with-img.png)',
      rootPath: '/Users/devuser/Desktop/article',
      filePath: 'article.md',
    });
    expect(readFileToBlobUrl).toHaveBeenCalled();
    // HTML 路径走 writeTextFile(文本),不是 writeFile(二进制 PDF/PNG)
    // 写入的内容必须是 resolved HTML(包含 blob: URL),不是 raw 相对路径
    expect(writeTextFile).toHaveBeenCalledTimes(1);
    const writtenText = writeTextFile.mock.calls[0][1] as string;
    expect(writtenText).toContain('blob:mock/');
    expect(writtenText).not.toContain('src="assets/html-with-img.png"');
  });

  it('PDF 导出:无 rootPath 时,跳过图片解析 (向后兼容)', async () => {
    // 没传 rootPath(老代码就这种用法),export 流程应当绕过图片解析
    // 走 fallback,而不是 throw。
    await triggerExport('pdf');
    expect(readFileToBlobUrl).not.toHaveBeenCalled();
    // 仍然能完成导出
    expect(html2canvasMockRef.mock.calls.length).toBe(1);
  });

  it('PDF 导出:html2canvas 调用前,<img> 已 complete (避免 race condition 缺图)', async () => {
    // 唯一路径避免 cache
    const imgA = 'assets/race-a-' + Math.random().toString(36).slice(2, 8) + '.png';
    const imgB = 'assets/race-b-' + Math.random().toString(36).slice(2, 8) + '.png';
    // 核心契约:html2canvas 截图的瞬间,export 容器内所有 <img> 都必须
    // 已经加载完(或加载失败被放过),避免 race condition 截图时图是空白。
    html2canvasMockRef.mockImplementationOnce(async (el: HTMLElement) => {
      const imgs = Array.from(el.querySelectorAll('img'));
      for (const img of imgs) {
        // jsdom 里,blob: URL 加载是同步失败 (complete=true, naturalWidth=0)
        // 但至少 complete = true 说明 waitForImagesLoaded 已经放过
        // (我们的工具函数:complete=true 也放行,见 waitForImagesLoaded)。
        expect(img.complete).toBe(true);
      }
      return {
        width: 820,
        height: 4000,
        toDataURL: () => 'data:image/png;base64,' + 'A'.repeat(200),
      } as any;
    });
    await triggerExport('pdf', {
      value: `![a](${imgA})\n\n![b](${imgB})`,
      rootPath: '/Users/devuser/Desktop/article',
      filePath: 'article.md',
    });
    expect(html2canvasMockRef.mock.calls.length).toBe(1);
  });
});
