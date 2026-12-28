/**
 * services/voice/sentence-splitter.ts —— 流式文本的**句级切分**。
 *
 * ## 为什么需要它
 *
 * CEO 的回复是**流式**到达的（Pi SDK 的 `text_delta`）。
 * 而 TTS 合成首包延迟与文本长度正相关 ⇒ 等整段回复合成完再播，用户要等好几秒。
 *
 * 句级切分让播报层做到「**第一句生成完就合成、合成完就播**」，
 * 首包延迟从此与回复总长脱钩。
 *
 * ## 边界
 *
 * - 本模块**只负责「哪里算一句」**，不做 Markdown 规整（那是 `speech-script.ts`）、
 *   不做合成、不做播放。
 * - 纯函数 / 纯状态机、零 DOM 依赖 ⇒ 可单测。
 *
 * ## 切分口径（保守：宁可少切，不可切碎）
 *
 * - 中文句末标点 `。！？；` 之后即断（连同紧随的省略号与收尾引号一起吞掉）。
 * - 英文 `!` `?` 与 `.` 只有在**后面是空白**时才算句末
 *   ⇒ `3.14` / `example.com` / `v1.0` 不会被切开。
 * - 换行也是断句点（Markdown 的列表项 / 段落）。
 * - 流未结束时，**末尾的英文候选断点不算**（等更多文本），避免把半句切出去。
 * - **围栏代码块内的文本不产生句子**（默认开启）——
 *   流式场景下代码块经常还没闭合，若不处理，半截代码会被念出来。
 */

/** 句级切分选项。 */
export interface SentenceSplitterOptions {
  /**
   * 合并过短片段的最小字符数（按去空白后的长度算）。
   *
   * 「好。」「嗯。」这类碎片单独合成会让 TTS 产生很突兀的停顿，
   * 所以与下一句合并。默认 4。
   */
  readonly minLength?: number;
  /**
   * 围栏代码块（``` / ~~~）内的文本**不产生句子**。
   *
   * 默认 `true`。关掉它的唯一理由是「调用方自己已经剥过代码块」。
   */
  readonly skipFencedCode?: boolean;
}

/** 流式句级切分器。 */
export interface SentenceSplitter {
  /**
   * 喂入一段增量文本。
   *
   * @param delta 本次增量（可以是半个字，也可以是一整段）。
   * @returns 因此**新完成**的句子（可能为空数组）。
   */
  push(delta: string): string[];
  /**
   * 结束本次流，返回缓冲区里**还没成句**的剩余文本。
   *
   * @returns 剩余文本（缓冲区为空时返回空数组）。
   */
  flush(): string[];
  /** 当前缓冲区里尚未成句的文本（调试 / 打断时展示用）。 */
  peek(): string;
  /** 清空缓冲区与围栏状态（打断 / 取消时用）。 */
  reset(): void;
}

/** 默认的最短片段长度。 */
export const DEFAULT_MIN_SENTENCE_LENGTH = 4;

/** 中文句末标点。 */
const ZH_STOPS = new Set(['。', '！', '？', '；']);

/** 英文句末标点（需要后接空白才生效）。 */
const EN_STOPS = new Set(['!', '?']);

/** 收尾符号：跟在句末标点后面的引号 / 括号要一起带走。 */
const CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '"', "'"]);

/** 省略号字符。 */
const ELLIPSIS = '…';

/** 围栏标记字符。 */
const FENCE_CHARS = new Set(['`', '~']);

/** 判断字符是不是空白。 */
function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** 判断字符是不是数字。 */
function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= '0' && ch <= '9';
}

/**
 * 在 `buffer` 中从 `from` 起找**下一个**句子结束位置。
 *
 * @param buffer 当前累积文本。
 * @param from 扫描起点。
 * @returns 句子结束下标（**不含**）；找不到（或候选断点落在流末尾、需等更多文本）时返回 `-1`。
 */
export function findSentenceEnd(buffer: string, from: number): number {
  for (let i = from; i < buffer.length; i += 1) {
    const ch = buffer[i];
    const next = buffer[i + 1];

    if (ch === '\n') {
      return i + 1;
    }

    if (ZH_STOPS.has(ch)) {
      // 吞掉连续的句末标点、省略号与收尾引号。
      let end = i + 1;
      while (
        end < buffer.length &&
        (ZH_STOPS.has(buffer[end]) || buffer[end] === ELLIPSIS || CLOSERS.has(buffer[end]))
      ) {
        end += 1;
      }
      return end;
    }

    if (EN_STOPS.has(ch)) {
      // 流还没结束且后面不是空白 ⇒ 可能还有字符（`!important`）⇒ 先不切。
      if (next === undefined) return -1;
      if (!isSpace(next)) continue;
      let end = i + 1;
      while (end < buffer.length && CLOSERS.has(buffer[end])) end += 1;
      // 句末标点后的空白一并带走 ⇒ 句子本身是干净的，下一句不会以空格开头。
      while (end < buffer.length && isSpace(buffer[end])) end += 1;
      return end;
    }

    if (ch === '.') {
      if (next === undefined) return -1; // 等更多文本
      if (isDigit(buffer[i - 1]) && isDigit(next)) continue; // 小数：3.14
      if (!isSpace(next)) continue; // example.com / v1.0 / 文件名
      let end = i + 1;
      while (end < buffer.length && CLOSERS.has(buffer[end])) end += 1;
      while (end < buffer.length && isSpace(buffer[end])) end += 1;
      return end;
    }
  }
  return -1;
}

/**
 * 创建一个流式句级切分器。
 *
 * @param options 切分选项。
 * @returns 切分器。
 *
 * @example
 * const s = createSentenceSplitter();
 * s.push('你好，我是 CEO。');      // => ['你好，我是 CEO。']
 * s.push('现在派工');              // => []（还没成句）
 * s.flush();                       // => ['现在派工']
 */
export function createSentenceSplitter(
  options: SentenceSplitterOptions = {},
): SentenceSplitter {
  const minLength = options.minLength ?? DEFAULT_MIN_SENTENCE_LENGTH;
  const skipFencedCode = options.skipFencedCode ?? true;

  let buffer = '';
  /** 是否正处在围栏代码块内部（跨 `push` 保持）。 */
  let inFence = false;

  /**
   * 把缓冲区里的围栏代码块内容剥掉。
   *
   * 末尾若是**半截**围栏标记（1~2 个反引号 / 波浪号），保留在缓冲区里等下一段增量 ——
   * 否则流式时 ` ``` ` 分三次到达会被当成三个普通反引号，围栏状态就错位了。
   */
  function stripFencedCode(): void {
    const source = buffer;
    let out = '';
    let i = 0;

    while (i < source.length) {
      const ch = source[i];

      if (FENCE_CHARS.has(ch)) {
        let j = i;
        while (j < source.length && source[j] === ch) j += 1;
        const run = j - i;

        if (run >= 3) {
          inFence = !inFence;
          out += '\n'; // 围栏边界当作断句点
          i = j;
          continue;
        }
        // 不足 3 个且已到流末尾 ⇒ 可能是半截围栏 ⇒ 留到下一次 push。
        if (j === source.length) {
          buffer = out + source.slice(i);
          return;
        }
        out += source.slice(i, j);
        i = j;
        continue;
      }

      if (inFence) {
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    }

    buffer = out;
  }

  return {
    push(delta: string): string[] {
      if (!delta) return [];
      buffer += delta;
      if (skipFencedCode) stripFencedCode();

      const out: string[] = [];
      // `from` = **还没吐出的文本起点**；`scanFrom` = 已经扫到哪。
      // ⭐ 两者必须分开：短句要「留着跟下一句合并」，只推进扫描位置，
      //   不能推进起点 —— 否则短句会被悄悄丢掉（只会念出后半句）。
      let from = 0;
      let scanFrom = 0;

      for (;;) {
        const end = findSentenceEnd(buffer, scanFrom);
        if (end < 0) break;
        const trimmed = buffer.slice(from, end).trim();

        // 纯空白片段（围栏边界 / 连续换行）直接丢弃，不进队列。
        if (!trimmed) {
          from = end;
          scanFrom = end;
          continue;
        }
        // 片段太短**且**后面还有内容 ⇒ 与下一句合并（避免「好。」「嗯。」这种碎片）。
        if (trimmed.length < minLength && end < buffer.length) {
          scanFrom = end;
          continue;
        }
        out.push(trimmed);
        from = end;
        scanFrom = end;
      }

      buffer = buffer.slice(from);
      return out;
    },

    flush(): string[] {
      // 缓冲区里剩下的正常文本（围栏内容已在 push 时剥掉）；
      // 末尾的半截围栏标记不能念出去。
      const rest = buffer.replace(/[`~]+$/, '').trim();
      buffer = '';
      inFence = false;
      return rest ? [rest] : [];
    },

    peek(): string {
      return buffer;
    },

    reset(): void {
      buffer = '';
      inFence = false;
    },
  };
}

/**
 * 一次性把整段文本切成句子（`createSentenceSplitter` 的便捷包装）。
 *
 * @param text 完整文本。
 * @param options 切分选项。
 * @returns 句子数组（已去掉纯空白片段）。
 */
export function splitIntoSentences(
  text: string,
  options: SentenceSplitterOptions = {},
): string[] {
  const splitter = createSentenceSplitter(options);
  return [...splitter.push(text ?? ''), ...splitter.flush()];
}
