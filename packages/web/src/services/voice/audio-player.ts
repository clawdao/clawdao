/**
 * services/voice/audio-player.ts —— `SpeechPlayer` 的**生产实现**（合成 + 播放）。
 *
 * ## 为什么单独一层
 *
 * `speech-queue.ts` 只管调度（串行 / 打断 / 预合成），
 * 「怎么把一句话变成声音」是另一件事 —— 走 `services/tts.ts` 的多 provider 合成，
 * 再用 AudioContext 播放；浏览器原生（Web Speech API）没有 buffer，走另一条路。
 *
 * ## ⭐ 两条硬契约（队列依赖它们）
 *
 * 1. `speak()` 在这一句**播完**时 resolve；
 * 2. `stop()` 之后，正在进行的 `speak()` **必须尽快 resolve**
 *    —— 否则队列会一直等它，后面的句子再也播不出来。
 *
 * ## 与既有 `useTTS` 的关系
 *
 * `useTTS` 是「念一整段文本」的 hook（朗读按钮 / 头像口型）。
 * 本模块是「按句排队播放」的播放器，两者共用 `services/tts.ts` 的合成实现，
 * 但**调度**各管各的（整段 vs 逐句排队），不重复实现合成。
 */

import {
  isWebSpeechSynthesisSupported,
  synthesize,
  speakWithWebSpeech,
  stopSpeech,
  type TTSOptions,
} from '../tts';
import type { SpeechPlayer } from './speech-queue';

/** 播放器配置。 */
export interface AudioSpeechPlayerOptions {
  /**
   * 取「当前生效」的 TTS 配置。
   *
   * ⭐ 每次合成时读（不是构造时固定）⇒ 用户在设置里换 provider / 音色立即生效。
   */
  getOptions: () => TTSOptions;
  /** 开始念一句（驱动头像口型 / 外部状态）。 */
  onSpeak?: (text: string) => void;
  /** 播报被打断（`stop()`）时调用。 */
  onInterrupt?: () => void;
  /**
   * 一句**没播出来**（合成失败 / 浏览器原生报错 / 浏览器语音合成静默空转）。
   *
   * ⭐ 为什么必须有它：修复前失败是**完全静默**的（只有 `console.warn`）——
   *   用户说了话、CEO 也回了话，却**听不到任何声音也不知道为什么**（没配 TTS、
   *   凭据过期、浏览器不支持…）。「快速听取回复」这条链断在这里时必须让用户看见。
   *
   * ⚠️ 被打断后迟到的失败**不算**错误（用户自己停的）；浏览器原生的
   *   `interrupted` / `canceled` / `cancelled` 也不算。
   */
  onError?: (error: unknown, text: string) => void;
  /**
   * ⭐ 外部合成失败但**已自动降级到浏览器原生合成**（用户听得到，只是换了声音）。
   *
   * 为什么与 `onError` 分开：降级不是故障 —— 用户拿到了回复的声音，
   * 不该看一句红色报错；但**该知道声音为什么变了**（否则第三方服务挂了会一直被忽略）。
   */
  onDegraded?: (error: unknown, text: string) => void;
}

/** 合成结果缓存上限（按句缓存，避免长回复把内存吃满）。 */
const MAX_CACHE_ENTRIES = 8;

/**
 * 创建一个真实的语音播放器。
 *
 * @param options 播放器配置。
 * @returns 满足 `SpeechPlayer` 契约的播放器。
 */
export function createAudioSpeechPlayer(options: AudioSpeechPlayerOptions): SpeechPlayer {
  let context: AudioContext | null = null;
  /** 当前正在播的音源（`null` = 没有）。 */
  let source: AudioBufferSourceNode | null = null;
  /** 让「正在等待的那一句」立刻收尾的函数（`null` = 没有在等的句子）。 */
  let settle: (() => void) | null = null;
  const cache = new Map<string, AudioBuffer>();

  function getContext(): AudioContext {
    if (!context || context.state === 'closed') {
      context = new AudioContext();
    }
    return context;
  }

  /** 合成一句（带缓存 —— 预合成与正式播放共用同一份结果）。 */
  async function synthesizeBuffer(text: string): Promise<AudioBuffer> {
    const hit = cache.get(text);
    if (hit) return hit;
    const buffer = await synthesize(text, options.getOptions());
    cache.set(text, buffer);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return buffer;
  }

  return {
    async prepare(text: string): Promise<void> {
      // 浏览器原生合成没有「先合成再播放」这一步。
      if (options.getOptions().provider === 'web-speech-api') return;
      try {
        await synthesizeBuffer(text);
      } catch {
        // 预合成失败不致命：真正 speak 时会再报一次错。
      }
    },

    speak(text: string): Promise<void> {
      return new Promise<void>((resolve) => {
        let done = false;
        let myNode: AudioBufferSourceNode | null = null;

        const finishThis = (): void => {
          if (done) return;
          done = true;
          if (settle === finishThis) settle = null;
          if (source === myNode) source = null;
          resolve();
        };

        settle = finishThis;
        options.onSpeak?.(text);
        const ttsOptions = options.getOptions();

        /**
         * 浏览器原生合成 —— **唯一一份**（原生 provider 与「外部合成失败后的降级」共用）。
         *
         * ⭐ 静默不发声检测：真实浏览器取证（2026-12-25，内置 Browser / Electron）
         *   —— `speechSynthesis.speak()` 可能**一次 `start` 都不给就直接 `end`**
         *   （引擎不可用 / 无系统语音 / 无音频输出），队列于是以为「播完了」，
         *   用户**一点声音都听不到且没有任何提示**。这与合成失败是同一类故障，
         *   必须同样上浮。正常引擎的事件顺序是 start → end，不会误报。
         */
        const playWithBrowserSpeech = (): void => {
          let started = false;
          speakWithWebSpeech(text, {
            rate: ttsOptions.speed,
            onStart: () => {
              started = true;
            },
            onEnd: () => {
              // 被打断后迟到的 end（`done` 已置位）不算故障。
              if (!done && !started) {
                options.onError?.(new Error('浏览器语音合成未实际发声'), text);
              }
              finishThis();
            },
            onError: (e) => {
              const msg = e instanceof Error ? e.message : String(e);
              // ⭐ 被打断（cancel / interrupt）不是故障 ⇒ 不上抛。
              if (!done && !/^(interrupted|canceled|cancelled)$/i.test(msg)) {
                options.onError?.(e, text);
              }
              finishThis();
            },
          });
        };

        if (ttsOptions.provider === 'web-speech-api') {
          playWithBrowserSpeech();
          return;
        }

        void synthesizeBuffer(text)
          .then((buffer) => {
            // ⭐ 合成是异步的 —— 期间可能已经被打断（用户开口了）。
            if (done) return;
            const ctx = getContext();
            const node = ctx.createBufferSource();
            node.buffer = buffer;
            node.connect(ctx.destination);
            myNode = node;
            source = node;
            node.onended = finishThis;
            node.start();
          })
          .catch((e: unknown) => {
            console.warn('[audio-player] synthesize failed:', e);
            // 被打断后迟到的失败不算错误（用户自己停的）。
            if (done) return;
            // ⭐⭐ 降级：外部 TTS 不可用（真机实测 2026-12-25：Edge TTS 握手 403 Forbidden）
            //   不该让「说 → 听回复」整条断掉 ⇒ 退到浏览器原生合成再试一次。
            //   降级成功 ⇒ 用户听得到，不算失败（走 onDegraded 提示「声音换了」）。
            if (isWebSpeechSynthesisSupported()) {
              options.onDegraded?.(e, text);
              playWithBrowserSpeech();
              return;
            }
            // ⭐ 降级也没有 ⇒ 失败不能静默：用户听不到声音必须知道原因（见 onError 的 WHY）。
            options.onError?.(e, text);
            finishThis();
          });
      });
    },

    stop(): void {
      stopSpeech();
      if (source) {
        try {
          source.stop();
        } catch {
          // 已经停了 / 还没 start ⇒ 忽略
        }
      }
      // ⭐ 契约 2：让正在等的那一句立刻收尾（否则队列会一直等）。
      settle?.();
      options.onInterrupt?.();
    },
  };
}
