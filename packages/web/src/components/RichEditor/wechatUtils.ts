import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { DEFAULT_STYLE_CONFIG } from './StyleConfigPanel';
import { generateThemeCss } from './themeUtils';

const INLINE_STYLE_PROPERTIES = [
  'color',
  'background-color',
  'background-image',
  'background-position',
  'background-repeat',
  'background-size',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-decoration',
  'text-indent',
  'white-space',
  'word-break',
  'word-wrap',
  'list-style-type',
  'list-style-position',
  'list-style-image',
  'box-shadow',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-left-radius',
  'border-bottom-right-radius',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'display',
  'vertical-align',
  'float',
  'clear',
];

const applyInlineStyles = (
  sourceRoot: HTMLElement,
  targetRoot: HTMLElement,
) => {
  const sourceWalker = document.createTreeWalker(
    sourceRoot,
    NodeFilter.SHOW_ELEMENT,
  );
  const targetWalker = document.createTreeWalker(
    targetRoot,
    NodeFilter.SHOW_ELEMENT,
  );

  let sourceNode = sourceRoot;
  let targetNode = targetRoot;

  const copyStyles = (s: HTMLElement, t: HTMLElement) => {
    const computed = window.getComputedStyle(s);
    let styleText = INLINE_STYLE_PROPERTIES.map((prop) => {
      const value = computed.getPropertyValue(prop);
      if (
        !value ||
        value === 'none' ||
        value === 'auto' ||
        value === '0px' ||
        value === 'rgba(0, 0, 0, 0)' ||
        value === 'normal'
      ) {
        if (prop === 'display' && value === 'none') return `${prop}: ${value};`;
        return '';
      }
      return `${prop}: ${value};`;
    })
      .filter(Boolean)
      .join(' ');

    const tagName = s.tagName.toLowerCase();
    if (['img', 'video', 'iframe', 'table', 'hr'].includes(tagName)) {
      const w = computed.getPropertyValue('width');
      const h = computed.getPropertyValue('height');
      if (w && w !== 'auto') styleText += ` width: ${w};`;
      if (h && h !== 'auto') styleText += ` height: ${h};`;
    }

    if (styleText) {
      t.setAttribute('style', styleText.trim());
    }
    t.removeAttribute('class');
    t.removeAttribute('id');
    t.removeAttribute('contenteditable');
    t.removeAttribute('spellcheck');
  };

  copyStyles(sourceNode, targetNode);

  while (sourceWalker.nextNode() && targetWalker.nextNode()) {
    sourceNode = sourceWalker.currentNode as HTMLElement;
    targetNode = targetWalker.currentNode as HTMLElement;
    copyStyles(sourceNode, targetNode);
  }
};

/**
 * Convert Markdown to WeChat HTML with inline styles (no DOM dependency).
 */
export const generateWechatHtmlHeadless = (
  markdown: string,
  theme: string = 'classic',
  styleConfig: any = null,
) => {
  const html = marked.parse(markdown || '');
  const cleanHtml = DOMPurify.sanitize(html as string);

  let themeClass = 'theme-clean';

  let parsedStyleConfig = styleConfig;
  if (typeof styleConfig === 'string') {
    try {
      parsedStyleConfig = JSON.parse(styleConfig);
    } catch {
      parsedStyleConfig = null;
    }
  }

  if (
    parsedStyleConfig &&
    typeof parsedStyleConfig === 'object' &&
    !parsedStyleConfig.primaryColor
  ) {
    parsedStyleConfig = null;
  }

  let currentStyleConfig = parsedStyleConfig || DEFAULT_STYLE_CONFIG;

  if (theme === 'warm') {
    themeClass = 'theme-warm';
    if (!parsedStyleConfig) {
      currentStyleConfig = {
        ...DEFAULT_STYLE_CONFIG,
        themePreset: 'grace',
        primaryColor: '#fa8c16',
        headingStyles: { h2: 'border-bottom' },
      };
    }
  } else if (theme === 'clean') {
    themeClass = 'theme-clean';
    if (!parsedStyleConfig) {
      currentStyleConfig = {
        ...DEFAULT_STYLE_CONFIG,
        themePreset: 'simple',
        primaryColor: '#1890ff',
        headingStyles: {},
      };
    }
  } else if (theme === 'classic') {
    themeClass = 'theme-classic';
    if (!parsedStyleConfig) currentStyleConfig = DEFAULT_STYLE_CONFIG;
  } else if (theme.startsWith('dynamic-')) {
    themeClass = 'theme-dynamic';
  }

  const generatedCss = generateThemeCss(currentStyleConfig);
  const scopedCss = generatedCss
    .replace(/:root/g, '.wechat-theme-wrapper')
    .replace(/#output/g, '.wechat-theme-wrapper');

  const sourceWrapper = document.createElement('div');
  sourceWrapper.id = `wechat-headless-source-${Date.now()}`;
  sourceWrapper.className = `wechat-theme-wrapper ${themeClass}`;
  sourceWrapper.style.position = 'fixed';
  sourceWrapper.style.left = '-99999px';
  sourceWrapper.style.top = '0';
  sourceWrapper.style.width = '750px';
  sourceWrapper.innerHTML = cleanHtml;

  const styleEl = document.createElement('style');
  styleEl.innerHTML = scopedCss;
  document.head.appendChild(styleEl);
  document.body.appendChild(sourceWrapper);

  const targetWrapper = sourceWrapper.cloneNode(true) as HTMLElement;

  try {
    applyInlineStyles(sourceWrapper, targetWrapper);
  } catch (e) {
    console.error('[generateWechatHtmlHeadless] 样式转换失败:', e);
  }

  const finalHtml = targetWrapper.outerHTML;

  document.head.removeChild(styleEl);
  document.body.removeChild(sourceWrapper);

  const metaTag = `<meta name="ddn-theme" content="${theme}">`;
  const charsetTag = "<meta charset='utf-8'>";

  return `${charsetTag}\n${metaTag}\n${finalHtml}`;
};
