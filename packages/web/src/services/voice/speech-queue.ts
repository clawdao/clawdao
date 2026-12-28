/**
 * services/voice/speech-queue.ts —— 播报队列：**串行合成播放 + 可打断**。
 *
 * ## 为什么需要它
 *
 * CEO 的回复是流式的，句级切分会把回复变成一串句子。
 * 直接把每句丢给 TTS 会有三个问题：
 *
 * 1. **并发** —— 多句同时合成播放 ⇒ 声音叠在一起；
 * 2. **打断不了** —— 用户开口（barge-in）时要能**立刻**停；
 * 3. **空等** —— 上一句播完才去合成下一句 ⇒ 每句之间都有一段合成静音。
 *
 * 本模块解决这三条：**串行**（一句播完才播下一句）、**可打断**（代次令牌）、
 * **预合成**（播当前句时并行合成下一句）。
 *
 * ## 边界
 *
 * - 队列**只管调度**，不做合成、不做播放 —— 真正的合成播放由注入的 `SpeechPlayer` 负责
 *   （生产实现走 `services/tts.ts` + AudioContext；测试用假 player）。
 * - 纯逻辑、零 DOM / 零 React 依赖 ⇒ 可单测。
 *
 * ## ⭐ Player 契约（实现方必须遵守）
 *
 * - `speak(text)` 的 Promise 在这一句**播完**时 resolve；
 * - 调用 `stop()` 之后，**正在进行的 `speak()` 必须尽快 resolve 或 reject**
 *   （否则队列会一直等它，后续句子再也播不出来）。
 */

/** 合成并播放的抽象（生产实现 / 测试替身都要满足）。 */
export interface SpeechPlayer {
  /**
   * 合成并播放一句话。
   *
   * @param text 要念的文本（已过播报稿规整）。
   * @returns 这一句**播完**时 resolve。
   */
  speak(text: string): Promise<void>;
  /**
   * 可选：提前合成（不播放）。
   *
   * 队列会在播当前句时**并行**调用它合成下一句，
   * 把下一句的合成耗时藏在当前句的播放时间里。
   */
  prepare?(text: string): Promise<void>;
  /** 立即停止当前播放。 */
  stop(): void;
}

/** 队列状态快照。 */
export interface SpeechQueueState {
  /** 是否正在播（含合成中）。 */
  readonly isSpeaking: boolean;
  /** 队列里还没开始播的句数。 */
  readonly pending: number;
  /** 当前正在播的句子（没有则为 `null`）。 */
  readonly current: string | null;
}

/** 播报队列。 */
export interface SpeechQueue {
  /**
   * 入队一句话（按入队顺序播放）。
   *
   * @param text 要念的文本；空串会被忽略。
   */
  enqueue(text: string): void;
  /** 立即打断：停当前句 + 清空队列 + 作废进行中的合成结果。 */
  stop(): void;
  /** 当前状态快照。 */
  state(): SpeechQueueState;
  /**
   * 订阅状态变化。
   *
   * @param listener 每次状态变化都会被调用。
   * @returns 取消订阅函数。
   */
  subscribe(listener: (state: SpeechQueueState) => void): () => void;
}

/**
 * 创建一个播报队列。
 *
 * @param player 合成播放实现。
 * @returns 队列。
 *
 * @example
 * const q = createSpeechQueue(player);
 * q.enqueue('好的，我来处理。');
 * q.enqueue('已经派给设计师了。');
 * q.stop(); // 用户开口打断
 */
export function createSpeechQueue(player: SpeechPlayer): SpeechQueue {
  let queue: string[] = [];
  let current: string | null = null;
  /**
   * 串行链：每次入队都接在链尾 ⇒ 天然不重叠。
   *
   * ⭐ 打断的正确性**不靠代次令牌**，靠两件事：
   *   ① `stop()` 清空 `queue`（旧句子不会再被取出来）；
   *   ② 串行链（旧 `drain` 退出后新 `drain` 才启动 ⇒ 不会两个一起播）。
   * 曾有一版加了「代次令牌」防打断，变异验证显示它对行为零影响（去掉后 10 个用例
   * 全绿）⇒ 已删除，避免留一个「看起来在防什么、其实什么都没防」的机制。
   */
  let chain: Promise<void> = Promise.resolve();
  const listeners = new Set<(state: SpeechQueueState) => void>();

  function snapshot(): SpeechQueueState {
    return {
      isSpeaking: current !== null || queue.length > 0,
      pending: queue.length,
      current,
    };
  }

  function notify(): void {
    const state = snapshot();
    listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (e) {
        console.warn('[speech-queue] listener threw:', e);
      }
    });
  }

  async function drain(): Promise<void> {
    while (queue.length > 0) {
      const text = queue.shift() as string;
      const next = queue[0];
      // 播当前句的同时并行合成下一句（合成耗时藏在播放时间里）。
      const preparing =
        next !== undefined && player.prepare ? player.prepare(next) : null;
      preparing?.catch(() => {
        /* 预合成失败不致命：真正 speak 时会再报错 */
      });

      current = text;
      notify();

      try {
        await player.speak(text);
      } catch (e) {
        // ⭐ 单句失败**不卡死队列**：跳过它继续播下一句。
        console.warn('[speech-queue] speak failed:', e);
      }

      if (preparing) {
        try {
          await preparing;
        } catch {
          /* 同上 */
        }
      }
    }
    current = null;
    notify();
  }

  return {
    enqueue(text: string): void {
      const trimmed = (text ?? '').trim();
      if (!trimmed) return;
      queue.push(trimmed);
      notify();
      chain = chain.then(drain);
    },

    stop(): void {
      // ⭐ 必须清空 `queue` —— 这是「打断后不再念旧句子」的**唯一**保证。
      queue = [];
      current = null;
      try {
        player.stop();
      } catch (e) {
        console.warn('[speech-queue] player.stop threw:', e);
      }
      notify();
    },

    state(): SpeechQueueState {
      return snapshot();
    },

    subscribe(listener: (state: SpeechQueueState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
