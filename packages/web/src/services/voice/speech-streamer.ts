/**
 * services/voice/speech-streamer.ts —— 把 CEO 的**流式回复**变成**排队播报**。
 *
 * ## 为什么需要它
 *
 * 播报层有三个零件，各自只做一件事：
 *
 * - `sentence-splitter` —— 哪里算一句（并吞掉围栏代码块）；
 * - `speech-script` —— 这一句怎么念（剥 Markdown）；
 * - `speech-queue` —— 串行播放 + 可打断。
 *
 * 本模块把它们串起来，并补上一条它们各自都不知道的规则：
 * **整段回复的播报上限** —— 逐句入队时累计长度，超出就停播并提示
 * 「其余内容请看会话」，而不是把一千字从头念到尾。
 *
 * ## 边界
 *
 * - 不做合成、不做播放（由注入的队列负责）⇒ 纯逻辑、可单测。
 * - 不知道「回合」的概念 —— 谁在喂增量、什么时候结束，由调用方决定。
 */

import { createSentenceSplitter, type SentenceSplitterOptions } from './sentence-splitter';
import { toSpeechScript } from './speech-script';

/** 只需队列的两个方法（便于测试替身）。 */
export interface StreamerQueue {
  enqueue(text: string): void;
  stop(): void;
}

/** 流式播报控制器配置。 */
export interface SpeechStreamerOptions {
  /** 播报队列。 */
  readonly queue: StreamerQueue;
  /**
   * 整段回复最多播报多少字符。超出部分不播，改为播一句提示。
   * 默认 600（约 2 分钟语音）。
   */
  readonly maxChars?: number;
  /** 超长时播的提示语。 */
  readonly overflowHint?: string;
  /** 句级切分选项（一般不用改）。 */
  readonly splitter?: SentenceSplitterOptions;
}

/** 流式播报控制器状态快照。 */
export interface SpeechStreamerState {
  /** 已经入队播报的字符数。 */
  readonly spokenChars: number;
  /** 是否因为超过上限而截断。 */
  readonly truncated: boolean;
  /** 是否已被取消（取消后不再接收增量）。 */
  readonly cancelled: boolean;
}

/** 流式播报控制器。 */
export interface SpeechStreamer {
  /** 喂入一段正文增量。 */
  push(delta: string): void;
  /** 文字流结束 —— 把还没成句的尾部也播掉。 */
  end(): void;
  /** 取消本次播报（用户打断）：停止队列 + 之后不再接收增量。 */
  cancel(): void;
  /** 开始新一段回复（清空状态，可重新接收）。 */
  reset(): void;
  /** 状态快照。 */
  state(): SpeechStreamerState;
}

/** 默认播报上限。 */
export const DEFAULT_STREAM_MAX_CHARS = 600;

/** 默认超长提示。 */
export const DEFAULT_OVERFLOW_HINT = '其余内容较长，请查看会话记录。';

/**
 * 创建一个流式播报控制器。
 *
 * @param options 配置。
 * @returns 控制器。
 *
 * @example
 * const s = createSpeechStreamer({ queue });
 * s.push('好的，我');        // 还没成句
 * s.push('来处理。');         // => 入队「好的，我来处理。」
 * s.end();
 */
export function createSpeechStreamer(options: SpeechStreamerOptions): SpeechStreamer {
  const maxChars = options.maxChars ?? DEFAULT_STREAM_MAX_CHARS;
  const overflowHint = options.overflowHint ?? DEFAULT_OVERFLOW_HINT;

  let splitter = createSentenceSplitter(options.splitter);
  let spoken = 0;
  let truncated = false;
  let cancelled = false;

  function emit(sentence: string): void {
    if (cancelled || truncated) return;
    const script = toSpeechScript(sentence);
    const text = script.text;
    if (!text) return;

    if (spoken + text.length > maxChars) {
      truncated = true;
      options.queue.enqueue(overflowHint);
      return;
    }
    spoken += text.length;
    options.queue.enqueue(text);
  }

  return {
    push(delta: string): void {
      if (cancelled) return;
      for (const sentence of splitter.push(delta)) emit(sentence);
    },

    end(): void {
      if (cancelled) return;
      for (const sentence of splitter.flush()) emit(sentence);
    },

    cancel(): void {
      cancelled = true;
      splitter.reset();
      options.queue.stop();
    },

    reset(): void {
      splitter = createSentenceSplitter(options.splitter);
      spoken = 0;
      truncated = false;
      cancelled = false;
    },

    state(): SpeechStreamerState {
      return { spokenChars: spoken, truncated, cancelled };
    },
  };
}
