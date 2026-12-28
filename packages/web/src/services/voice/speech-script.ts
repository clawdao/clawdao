/**
 * services/voice/speech-script.ts —— **播报稿**：把 CEO 的 Markdown 回复转成「能念出来」的文本。
 *
 * ## 为什么需要它
 *
 * CEO 的回复是给**眼睛**看的 Markdown：代码块、表格、链接、标题符号、列表符号。
 * 直接把这段文本交给 TTS ⇒ 念出来是「井号 井号 步骤 星号 星号 配置点 json」这种噪音。
 *
 * 播报层必须先把回复转成**给耳朵**的文本，所以「播报稿」是独立的一层：
 * 回复原文不动（界面照常渲染），只有送去合成的文本被规整。
 *
 * ## 边界
 *
 * - 本模块**只做文本规整**，不碰 TTS、不碰播放、不做摘要（摘要需要 LLM，属另一层）。
 * - 纯函数、零 DOM / 零网络依赖 ⇒ 可单测。
 * - 被丢弃的结构（代码块 / 表格 / 图片）**要计数返回** ——
 *   界面要据此提示「有 N 段代码未朗读」，否则用户会以为「CEO 什么都没说」。
 */

/** 播报稿规整结果。 */
export interface SpeechScript {
  /** 可直接交给 TTS 的文本（已去 Markdown、不含代码块 / 表格 / 图片）。 */
  readonly text: string;
  /** 被丢弃的围栏代码块数量。 */
  readonly droppedCodeBlocks: number;
  /** 被丢弃的表格数量（按「连续的表格行」计一组）。 */
  readonly droppedTables: number;
  /** 被丢弃的图片数量。 */
  readonly droppedImages: number;
  /** 是否因为超过 `maxChars` 被截断。 */
  readonly truncated: boolean;
}

/** 播报稿规整选项。 */
export interface SpeechScriptOptions {
  /**
   * 播报稿最长字符数。超过时在**句子边界**截断（找不到边界才硬截断）。
   *
   * 语音播报不适合长文：CEO 一次回复可能上千字，全念既慢又抓不住重点。
   * 默认 600 字（约 2 分钟语音）。
   */
  readonly maxChars?: number;
}

/** 默认播报稿长度上限。 */
export const DEFAULT_SPEECH_SCRIPT_MAX_CHARS = 600;

/** 围栏代码块（``` 或 ~~~，可带语言标记）。 */
const FENCED_CODE_BLOCK = /(?:```|~~~)[^\n]*\n?[\s\S]*?(?:```|~~~)|(?:```|~~~)[\s\S]*?(?:```|~~~)/g;

/** Markdown 图片：`![alt](url)`。必须在链接之前处理（否则会被当成链接）。 */
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g;

/** Markdown 链接：`[text](url)` —— 保留 text，丢掉 url。 */
const LINK = /\[([^\]]*)\]\([^)]*\)/g;

/** 表格行：以 `|` 开头并以 `|` 结尾（允许首尾空白）。 */
const TABLE_ROW = /^\s*\|.*\|\s*$/;

/** 水平分割线。 */
const HORIZONTAL_RULE = /^\s*(?:[-*_]\s*){3,}$/;

/** 标题前缀。 */
const HEADING = /^\s*#{1,6}\s+/;

/** 引用前缀。 */
const QUOTE = /^\s*>\s?/;

/** 无序列表前缀。 */
const BULLET = /^\s*[-*+]\s+/;

/** 有序列表前缀（保留序号，念出来是「第 N 条」的自然顺序）。 */
const ORDERED = /^\s*(\d+)[.)]\s+/;

/** HTML 标签。 */
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;

/** 句末标点（用于截断时找边界）。 */
const SENTENCE_END = /[。！？!?；…\n]/;

/**
 * 把 Markdown 文本规整成可朗读的播报稿。
 *
 * 处理顺序**有讲究**：先摘掉代码块（否则代码里的 `#` / `*` / `|` 会被后续规则误伤），
 * 再处理图片（必须早于链接）、表格，最后才是行内符号与空白规整。
 *
 * @param markdown CEO 回复原文（Markdown）。
 * @param options 规整选项。
 * @returns 播报稿 + 被丢弃结构的计数。
 *
 * @example
 * toSpeechScript('好的，已派给 **Zuckerberg**。\n\n```ts\nconst x = 1;\n```\n')
 * // => { text: '好的，已派给 Zuckerberg。', droppedCodeBlocks: 1, droppedTables: 0, droppedImages: 0, truncated: false }
 */
export function toSpeechScript(
  markdown: string,
  options: SpeechScriptOptions = {},
): SpeechScript {
  const maxChars = options.maxChars ?? DEFAULT_SPEECH_SCRIPT_MAX_CHARS;
  const source = markdown ?? '';

  // ── ① 围栏代码块：计数后整块删除 ──────────────────────────────────
  let droppedCodeBlocks = 0;
  let text = source.replace(FENCED_CODE_BLOCK, () => {
    droppedCodeBlocks += 1;
    return '\n';
  });

  // ── ② 图片：计数后删除（必须早于链接，否则 `![a](b)` 会被当链接留下 `!a`）──
  let droppedImages = 0;
  text = text.replace(IMAGE, () => {
    droppedImages += 1;
    return '';
  });

  // ── ③ 逐行处理：表格 / 分割线 / 标题 / 引用 / 列表 ─────────────────
  const lines = text.split('\n');
  const kept: string[] = [];
  let droppedTables = 0;
  let inTable = false;

  for (const rawLine of lines) {
    const line = rawLine;

    if (TABLE_ROW.test(line)) {
      // 连续的表格行算「一组表格」，只在进入时计一次。
      if (!inTable) {
        droppedTables += 1;
        inTable = true;
      }
      continue;
    }
    inTable = false;

    if (HORIZONTAL_RULE.test(line)) continue;

    let next = line.replace(HEADING, '').replace(QUOTE, '');
    next = next.replace(BULLET, '');
    next = next.replace(ORDERED, '$1. ');
    kept.push(next);
  }

  text = kept.join('\n');

  // ── ④ 行内符号 ────────────────────────────────────────────────────
  // 链接：留文字、丢 URL（念 URL 没有任何信息量）。
  text = text.replace(LINK, '$1');
  // 行内代码：留内容、去反引号（`config.json` 念成「config.json」是对的）。
  text = text.replace(/`([^`]*)`/g, '$1');
  // HTML 标签。
  text = text.replace(HTML_TAG, '');
  // 强调：成对的 **x** / __x__ / *x*。
  // ⚠️ 刻意**不**处理单个 `_x_` —— `snake_case_name` 这类标识符会被切坏。
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*([^*\n]+)\*/g, '$1');
  // 删除线。
  text = text.replace(/~~([^~]+)~~/g, '$1');

  // ── ⑤ 空白规整 ────────────────────────────────────────────────────
  // 换行是合法的断句点 ⇒ 先把「连续空行」压成一行，再把行内多余空白压平。
  text = text.replace(/[ \t ]+/g, ' ');
  text = text.replace(/[ \t]*\n[ \t\n]*/g, '\n');
  text = text.trim();

  // ── ⑥ 长度截断（在句子边界）────────────────────────────────────────
  const truncated = text.length > maxChars;
  if (truncated) {
    const head = text.slice(0, maxChars);
    let cut = -1;
    for (let i = head.length - 1; i >= 0; i -= 1) {
      if (SENTENCE_END.test(head[i])) {
        cut = i + 1;
        break;
      }
    }
    // 找不到句末边界 ⇒ 硬截断（宁可少念，也不要念到半句就停）。
    text = (cut > 0 ? head.slice(0, cut) : head).trim();
  }

  return { text, droppedCodeBlocks, droppedTables, droppedImages, truncated };
}
