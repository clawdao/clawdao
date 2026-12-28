export const THEME_PRESETS: Record<string, string> = {
  // ⭐⭐⭐ v1.0.34 / plan 120 —— `display: table` → `width: fit-content`。
  //
  // 【真机事故（2026-11-14）】用户在右栏「空间」里预览
  // `直播脚本-顺道大叔版-v9-纯文本版.md`（64KB）⇒ 标题
  // 「顺道大叔·直播脚本 v9（纯文本版）」**一个汉字一行**（竖排成一条线）。
  //
  // 【根因】`display: table` 的**表格宽度算法在 WebKit 与 Blink 上不一致**：
  //   · Blink（Chrome/Edge）：`width: auto` 的表格按 CSS2.1 §17.5.2.2 取
  //     「包含块宽度」与「列的最小宽度」中**较大者** ⇒ 表格**填满**容器。
  //   · WebKit（**Tauri macOS 的 WKWebView 就是它**）：`width: auto` 的表格
  //     **收缩到内容宽度**（shrink-to-fit）⇒ 而表格列的最小内容宽度 =
  //     **一个汉字**（CJK 可逐字断行）⇒ 表格塌成 ~19px ⇒ 每个字一行。
  //
  // 【为什么不能只靠「加宽面板」绕过去】面板宽度是**用户可拖的**
  // （`ResizableTreePanel` / dock 拖拽）⇒ 只要用户把预览拖窄，同样的塌陷
  // 就会复现 ⇒ 必须在**样式源头**修。
  //
  // 【修法】`width: fit-content` 是**两个引擎语义一致**的写法：
  //   used width = min(max-content, max(min-content, available))
  //   ⇒ 宽面板下仍「下划线只贴文字」（保持公众号排版意图），
  //     窄面板下退化为「填满可用宽度」（不再塌成 1 个字）。
  // ⇒ 顺带 `max-width: 100%` 兜住 padding 溢出。
  default: `#output h1 {
  width: fit-content;
  max-width: 100%;
  padding: 0 1em;
  border-bottom: 2px solid var(--md-primary-color);
  margin: 2em auto 1em;
  color: var(--md-primary-color);
  font-size: calc(var(--md-font-size) * 1.2);
  font-weight: bold;
  text-align: center;
}
#output h2 {
  width: fit-content;
  max-width: 100%;
  padding: 0 0.2em;
  margin: 4em auto 2em;
  color: #fff;
  background: var(--md-primary-color);
  font-size: calc(var(--md-font-size) * 1.2);
  font-weight: bold;
  text-align: center;
}
#output h3 {
  padding-left: 8px;
  border-left: 3px solid var(--md-primary-color);
  margin: 2em 8px 0.75em 0;
  font-size: calc(var(--md-font-size) * 1.1);
  font-weight: bold;
  line-height: 1.2;
}
#output h4 {
  margin: 2em 8px 0.5em;
  color: var(--md-primary-color);
  font-size: calc(var(--md-font-size) * 1);
  font-weight: bold;
}
#output blockquote {
  font-style: normal;
  padding: 1em;
  border-left: 4px solid var(--md-primary-color);
  border-radius: 6px;
  background: rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.1);
  margin-bottom: 1em;
}
#output pre.code__pre,
#output .hljs.code__pre {
  font-size: 90%;
  overflow-x: auto;
  border-radius: 8px;
  padding: 0 !important;
  line-height: 1.5;
  margin: 10px 8px;
}`,
  grace: `#output h1 {
  padding: 0.5em 1em;
  border-bottom: 2px solid var(--md-primary-color);
  font-size: calc(var(--md-font-size) * 1.4);
  text-shadow: 2px 2px 4px rgba(0, 0, 0, 0.1);
}
#output h2 {
  padding: 0.3em 1em;
  border-radius: 8px;
  font-size: calc(var(--md-font-size) * 1.3);
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
}
#output blockquote {
  font-style: italic;
  padding: 1em 1em 1em 2em;
  border-left: 4px solid var(--md-primary-color);
  border-radius: 6px;
  background: rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.05);
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.05);
}`,
  simple: `#output h1 {
  padding: 0.5em 1em;
  font-size: calc(var(--md-font-size) * 1.4);
}
#output h2 {
  padding: 0.3em 1.2em;
  font-size: calc(var(--md-font-size) * 1.3);
  border-radius: 8px 24px 8px 24px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.06);
  /* ADR-025: replaced color-mix(in srgb, var(--md-primary-color) 10%, transparent)
     with rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.1). color-mix() landed
     in Safari 16.2 (2022-12) and is only fully reliable in 16.4+ -- the
     macOS 13.0.1 (Ventura) WebView is Safari 16.0, which would drop the
     entire background: rule. The rgba() form works on every browser. */
  background: rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.1);
}
#output h3 {
  padding-left: 12px;
  font-size: calc(var(--md-font-size) * 1.2);
  border-radius: 6px;
  border-left: 4px solid var(--md-primary-color);
  background: rgba(var(--md-primary-color-rgb, 24, 144, 255), 0.05);
}`,
};

export const DEFAULT_THEME_CONFIG = {
  themePreset: 'default',
  headingLevel: 'h2',
  headingStyles: {},
  isMacCodeBlock: false,
  isShowLineNumber: false,
  isUseIndent: false,
  isUseJustify: false,
  codeTheme:
    'https://cdn-doocs.oss-cn-shenzhen.aliyuncs.com/npm/highlightjs/11.11.1/styles/default.min.css',
  figcaptionStyle: 'center-muted',
  primaryColor: '#1890ff',
  fontFamily: 'sans-serif',
  fontSize: '16px',
};

export const HEADING_STYLE_MAP: Record<string, string> = {
  'color-only': `#output __LEVEL__ {
  color: var(--md-primary-color);
  background: none;
  border: none;
  padding: 0;
}`,
  'border-bottom': `#output __LEVEL__ {
  border-bottom: 2px solid var(--md-primary-color);
  padding-bottom: 6px;
}`,
  'border-left': `#output __LEVEL__ {
  border-left: 4px solid var(--md-primary-color);
  padding-left: 10px;
}`,
  custom: `#output __LEVEL__ {
  /* 自定义样式 */
}`,
};

export const FIGCAPTION_STYLE_MAP: Record<string, string> = {
  'center-muted': `#output figcaption,
#output .md-figcaption {
  text-align: center;
  color: #888;
  font-size: 0.8em;
}`,
  left: `#output figcaption,
#output .md-figcaption {
  text-align: left;
  color: #666;
  font-size: 0.85em;
}`,
  minimal: `#output figcaption,
#output .md-figcaption {
  text-align: center;
  color: rgba(0,0,0,0.6);
  font-size: 0.75em;
  letter-spacing: 0.08em;
}`,
  hidden: `#output figcaption,
#output .md-figcaption {
  display: none;
}`,
};

export const TOGGLE_BLOCKS: Record<
  string,
  { start: string; end: string; content: string }
> = {
  indent: {
    start: '/* toggle:indent:start */',
    end: '/* toggle:indent:end */',
    content: `#output p {
  text-indent: 2em !important;
}`,
  },
  justify: {
    start: '/* toggle:justify:start */',
    end: '/* toggle:justify:end */',
    content: `#output p {
  text-align: justify !important;
}`,
  },
  mac: {
    start: '/* toggle:mac:start */',
    end: '/* toggle:mac:end */',
    content: `#output pre {
  position: relative;
  padding-top: 30px !important;
  border-radius: 8px !important;
  background: #282c34 !important;
  color: #abb2bf !important;
}
#output pre code {
  color: #abb2bf !important;
}
#output pre::before {
  content: "";
  position: absolute;
  top: 10px;
  left: 10px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ff5f56;
  box-shadow: 20px 0 0 #ffbd2e, 40px 0 0 #27c93f;
  z-index: 10;
}`,
  },
  lineNo: {
    start: '/* toggle:lineNo:start */',
    end: '/* toggle:lineNo:end */',
    content: `#output code {
  counter-reset: line;
}
#output code .code-line {
  display: block;
  position: relative;
  padding-left: 3.5em;
}
#output code .code-line::before {
  counter-increment: line;
  content: counter(line);
  position: absolute;
  left: 0;
  width: 3em;
  text-align: right;
  color: #666;
  border-right: 1px solid #666;
  margin-right: 0.5em;
  padding-right: 0.5em;
}`,
  },
};

export const replaceCssBlock = (
  css: string,
  start: string,
  end: string,
  content: string,
) => {
  const block = `${start}\n${content}\n${end}`;
  if (css.includes(start) && css.includes(end)) {
    const reg = new RegExp(`${start}[\\s\\S]*?${end}`, 'g');
    return css.replace(reg, block);
  }
  return content ? `${css}\n\n${block}` : css;
};

export const generateThemeCss = (config: any) => {
  let css = `:root {
  --md-primary-color: ${config.primaryColor};
  --md-font-family: ${config.fontFamily};
  --md-font-size: ${config.fontSize};
}

#output {
  font-family: var(--md-font-family);
  font-size: var(--md-font-size);
  line-height: 1.6;
  color: #262626;
}

#output h1,
#output h2,
#output h3,
#output h4,
#output h5,
#output h6 {
  line-height: 1.6;
  margin-top: 1.5em;
  margin-bottom: 0.75em;
  word-break: break-word;
  overflow-wrap: break-word;
}

#output p {
  margin: 1em 0;
  word-break: break-word;
  overflow-wrap: break-word;
}

#output ul,
#output ol {
  margin: 1em 0;
  padding-left: 2em;
}

#output li {
  margin-bottom: 0.5em;
}

#output blockquote {
  margin: 1em 0;
  padding: 1em 1.2em;
}

#output pre {
  overflow-x: auto;
  max-width: 100%;
  border-radius: 8px;
  margin: 1em 0;
}

#output pre code {
  display: block;
  padding: 1em;
  overflow-x: auto;
  font-size: 0.9em;
  line-height: 1.6;
}

#output table {
  display: block;
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin: 1em 0;
}

#output th,
#output td {
  padding: 8px 12px;
  border: 1px solid #e8e8e8;
  word-break: break-word;
}

#output th {
  background: #f5f5f5;
  font-weight: 600;
}

#output img {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 1em auto;
}

#output .mdxeditor,
#output .mdxeditor-content,
#output .mdxeditor-rich-text-editor {
  font-family: var(--md-font-family);
  font-size: var(--md-font-size);
  line-height: 1.6;
}

/* theme:preset:start */
${THEME_PRESETS[config.themePreset] || ''}
/* theme:preset:end */

/* code-theme:start */
@import url("${config.codeTheme}");
/* code-theme:end */

/* figcaption-style:start */
${FIGCAPTION_STYLE_MAP[config.figcaptionStyle] || ''}
/* figcaption-style:end */
`;

  (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const).forEach((level) => {
    const style = config.headingStyles?.[level] || 'default';
    const content =
      style === 'default'
        ? ''
        : (HEADING_STYLE_MAP[style] || '').replace(/__LEVEL__/g, level);
    css += `\n/* heading-style:${level}:start */\n${content}\n/* heading-style:${level}:end */`;
  });

  css += `\n${TOGGLE_BLOCKS.indent.start}\n${
    config.isUseIndent ? TOGGLE_BLOCKS.indent.content : ''
  }\n${TOGGLE_BLOCKS.indent.end}`;
  css += `\n${TOGGLE_BLOCKS.justify.start}\n${
    config.isUseJustify ? TOGGLE_BLOCKS.justify.content : ''
  }\n${TOGGLE_BLOCKS.justify.end}`;
  css += `\n${TOGGLE_BLOCKS.mac.start}\n${
    config.isMacCodeBlock ? TOGGLE_BLOCKS.mac.content : ''
  }\n${TOGGLE_BLOCKS.mac.end}`;
  css += `\n${TOGGLE_BLOCKS.lineNo.start}\n${
    config.isShowLineNumber ? TOGGLE_BLOCKS.lineNo.content : ''
  }\n${TOGGLE_BLOCKS.lineNo.end}`;

  return css;
};
