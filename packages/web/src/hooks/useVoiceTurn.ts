/**
 * hooks/useVoiceTurn.ts —— **语音回合控制器**：说话 → 自动发送 → 听回复。
 *
 * ## 它把什么和什么接起来
 *
 * ```
 *   麦克风 ──useSTT──▶ 识别文本 ──▶ onSend() ──▶ CEO 回合
 *                                              │
 *                                    text_delta ┘
 *                                              ▼
 *                     speech-streamer（切句 + 播报稿 + 长度上限）
 *                                              ▼
 *                     speech-queue（串行 + 预合成 + 可打断）
 *                                              ▼
 *                     audio-player（合成 + 播放）
 * ```
 *
 * ## ⭐ 与 plan 152 的关系（重要）
 *
 * plan 152（v1.0.37）按用户要求把「语音入口自动发送 + LLM + TTS」整段删掉了：
 * 语音识别结果只写进输入框草稿，发送权在用户手里。
 *
 * 本 hook **不恢复**那条隐式行为，而是提供**显式的语音回合**：
 * 只有宿主主动调 `start()` 才进入回合，`finish()` 才会自动发送。
 * 输入框的「听写」按钮（`useVoiceDraft`）行为不变。
 *
 * ## ⭐ barge-in 为什么是显式打断（不是 VAD 自动打断）
 *
 * `useSTT` 内部监听 `avatar:speak` 会**立刻停止聆听**（防止 CEO 的声音被当成
 * 用户输入）。也就是说播报期间麦克风是关的 ⇒ 自动打断在当前架构下做不到，
 * 强行做必须先解决回声抵消（WebView 里不现实）。
 *
 * ⇒ 现在：播报期间**用户点麦克风**（`start()`）即打断播报并开始聆听 ——
 * 既满足「随时打断」，又不引入回声。
 *
 * ## ⭐⭐ 播报门控（两条，缺一条就出事）
 *
 * 1. **只播报语音回合发起的会话**：`armedRef` 由自动发送置位，宿主在**任何非语音发送**
 *    时调 `disarm()`。修复前是无条件播报 ⇒ 打字发的消息、排队消息、无关后台回复全被朗读。
 * 2. **绝不掐断听写**：`stt.isListening` 时不播报 —— 因为播报会 `emit('avatar:speak')`，
 *    `useSTT` 听到就 `stopListening()` ⇒ 用户正在输入框听写时被中途掐断。
 *
 * ## ⭐ 回合结束必须让入口可恢复
 *
 * `endStream()` 把 phase 收回 `idle`（除非正在聆听）。修复前只有
 * `prev === 'speaking'` 才回收 ⇒ 回复里没有正文增量（纯工具 / 报错 / 空回复）时
 * phase 永远卡在 `thinking`，而该阶段不渲染任何按钮 ⇒ 入口不可恢复。
 *
 * ⭐ 但**队列还在播时不能假装播完了**（2026-12-25 真实浏览器取证：一段 5 句的
 * 回复播了约 20 秒，入口却在第一句刚开始时就回到 idle ⇒ 用户整段播报期间
 * 看不到「正在播报…」也点不到「打断」）。⇒ 队列还在播就保持 `speaking`，
 * 排空时由队列订阅收回 `idle`（见 `drainingRef`）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { emit } from '@/services/tauri';
import { createSpeechQueue, type SpeechQueue } from '../services/voice/speech-queue';
import { createAudioSpeechPlayer } from '../services/voice/audio-player';
import { createSpeechStreamer, type SpeechStreamer } from '../services/voice/speech-streamer';
import type { TTSOptions } from '../services/tts';

/** 语音回合的阶段。 */
export type VoiceTurnPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

/** 本 hook 只需要 `useSTT()` 返回里的这些字段（便于测试替身）。 */
export interface VoiceTurnStt {
  /** 实时拼接的识别文本（会话内单调增长）。 */
  transcript: string;
  /** 还没定稿的临时文本。 */
  interimTranscript: string;
  /** 停止后「整段重转写」的最终文本（断句干净）。 */
  finalTranscript: string;
  isListening: boolean;
  isProcessing: boolean;
  error: string | null;
  startListening: () => void | Promise<void>;
  stopListening: () => void;
  cancelListening: () => void;
  /**
   * ⭐ plan 197 §29 —— 回声门控开关（可选；旧测试替身没有它也能跑）。
   * 播报开始 ⇒ `true`（麦克风保持开着、VAD 忽略、关门丢回声音频）；
   * 播完 / 被打断 ⇒ `false`。
   */
  setPlaybackGate?: (on: boolean) => void;
}

/** 配置。 */
export interface UseVoiceTurnOptions {
  /** 宿主的 `useSTT()` 实例。 */
  readonly stt: VoiceTurnStt;
  /** 取「当前生效」的 TTS 配置（每次合成时读）。 */
  readonly getTtsOptions: () => TTSOptions;
  /** 把识别出的文本发给 CEO（宿主通常是 `useCeoChat().send`）。 */
  readonly onSend: (text: string) => void;
  /** 单次回复最多播报多少字符。默认 600。 */
  readonly maxChars?: number;
  /**
   * ⭐ plan 197 §29 —— **连续对话循环**：一轮播完自动重新聆听，直到用户
   * 显式取消（✕ / 打断）。对话模式传 `true`；听写与其它宿主不传（行为不变）。
   */
  readonly autoRelisten?: boolean;
}

/** 语音回合控制器。 */
export interface VoiceTurn {
  /** 当前阶段。 */
  readonly phase: VoiceTurnPhase;
  /** 是否正在播报。 */
  readonly isSpeaking: boolean;
  /**
   * 最近一次「没播出来」的原因（`null` = 没有）。
   *
   * ⭐ 为什么要有：播报失败原本是**完全静默**的 —— 用户说了话、CEO 也回了话，
   *   却听不到声音也不知道为什么（没配 TTS / 凭据过期 / 浏览器不支持）。
   *   现在由 `VoiceTurnButton` 显示出来。
   */
  readonly speechError: string | null;
  /**
   * 最近一次「外部语音服务不可用、已自动降级到浏览器语音」的说明（`null` = 没有）。
   *
   * ⭐ 与 `speechError` 分开：降级后用户**听得到**，不该是红字报错；
   *   但要让人知道声音为什么变了（真机实测 2026-12-25：Edge TTS 握手 403）。
   */
  readonly speechNotice: string | null;
  /** 开始说话（点击麦克风）。正在播报时调用会先打断播报。 */
  start: () => Promise<void>;
  /** 说完了：停止聆听并**自动发送**识别结果。 */
  finish: () => void;
  /** 取消本次聆听（丢弃识别结果，不发送）。 */
  cancel: () => void;
  /** 只打断播报（不开始聆听）。`thinking` 阶段也用它放弃等待、让入口可恢复。 */
  interrupt: () => void;
  /**
   * ⭐ plan 197 §29 —— 只停播报（麦克风保持开着，回到聆听）。
   * 回声门控检测到「真人在说话」时由 `useSTT.onBargeIn` 调用；
   * 与 `interrupt` 的区别：**不结束聆听会话** —— 用户的话从触发点继续转写。
   */
  interruptPlayback: () => void;
  /** 进入语音语境等回复并开麦聆听（全双工转交 CEO 后用，plan 197 §32）。 */
  armForReply: () => Promise<void>;
  /**
   * 退出「语音语境」：宿主在**任何非语音发送**（打字发送 / 立即发送排队消息）时调用。
   *
   * ⭐ 为什么必须有（修复前是**无条件播报**）：`ceo-chat` 把 `onStreamText` 无条件接到
   *   播报层 ⇒ 打字发的消息、排队消息、无关的后台回复**全都会被朗读**；而每句播报都会
   *   `emit('avatar:speak')`，`useSTT` 听到就 `stopListening()` ⇒ **用户正在输入框听写时
   *   被中途掐断**，直接违背「语音输入完整」。
   */
  disarm: () => void;
  /** 接 `useCeoChat` 的 `onStreamText`。 */
  feedStreamText: (delta: string) => void;
  /** 接 `useCeoChat` 的 `onStreamEnd`。 */
  endStream: () => void;
}

/**
 * 语音回合控制器。
 *
 * @param options 配置。
 * @returns 控制器。
 */
export function useVoiceTurn(options: UseVoiceTurnOptions): VoiceTurn {
  const { stt } = options;
  const [phase, setPhase] = useState<VoiceTurnPhase>('idle');
  const [isSpeaking, setIsSpeaking] = useState(false);
  /** 最近一次「没播出来」的原因（见 `VoiceTurn.speechError`）。 */
  const [speechError, setSpeechError] = useState<string | null>(null);
  /**
   * 最近一次「外部语音服务不可用、已自动降级到浏览器语音」的说明。
   *
   * ⭐ 与 `speechError` 分开：降级后用户**听得到**，不该是红字报错；
   *   但要让人知道声音为什么变了（真机实测：Edge TTS 握手 403 ⇒ 整条链会静默断掉）。
   */
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);

  // ⭐ 回调 / 配置存 ref：播放器在 effect 里创建一次，之后永远读到最新值。
  const getTtsOptionsRef = useRef(options.getTtsOptions);
  getTtsOptionsRef.current = options.getTtsOptions;
  const onSendRef = useRef(options.onSend);
  onSendRef.current = options.onSend;
  const maxCharsRef = useRef(options.maxChars);
  maxCharsRef.current = options.maxChars;

  const queueRef = useRef<SpeechQueue | null>(null);
  const streamerRef = useRef<SpeechStreamer | null>(null);
  /** 「停止聆听后要自动发送」这件事只做一次。 */
  const awaitingSendRef = useRef(false);
  /** 读最新的 stt（`feedStreamText` 的回调依赖是 `[]` ⇒ 不能直接闭包 `stt`）。 */
  const sttRef = useRef(stt);
  sttRef.current = stt;
  /**
   * 语音语境：**只有语音回合发起的会话才播报**（见 `VoiceTurn.disarm` 的 WHY）。
   * 由自动发送路径置位，由宿主的非语音发送（`disarm()`）复位。
   */
  const armedRef = useRef(false);
  /**
   * 回合已结束、**只剩队列在播** ⇒ 队列一空就把入口收回 idle。
   *
   * ⭐ 真实浏览器取证（2026-12-25，plan 197 §10）：一段 5 句的回复播了约 20 秒，
   *   而 `endStream()` 在第一句刚开始播时（`t=9364`）就把 phase 收回 idle
   *   ⇒ 用户在整段播报期间**看不到「正在播报…」也点不到「打断」**。
   *   修复前只有「流式期间」算 speaking —— 回合一结束就假装播完了。
   */
  const drainingRef = useRef(false);
  /**
   * ⭐ plan 197 §29 —— 连续对话循环：一轮播完自动重新聆听（`autoRelisten`）。
   */
  const autoRelistenRef = useRef(options.autoRelisten ?? false);
  autoRelistenRef.current = options.autoRelisten ?? false;
  /**
   * ⭐ plan 197 §33 —— **用户显式退出连续对话**（✕ 取消 / 打断 / 打字发送）。
   *
   * 为什么必须有：`autoRelisten` 的续听挂在「队列排空」上。用户播报中途按 ✕
   * （取消本次聆听）之后，队列还会继续播、播完照样触发续听 ⇒ **✕ 退不掉**，
   * 麦克风又被打开、会话又被拉回聆听（违背 §29「用户显式停止（✕ / 打断）才结束」）。
   * `start()` 会把它复位（用户重新点 🎙 = 重新进入对话循环）。
   */
  const loopCancelledRef = useRef(false);
  /**
   * ⭐ plan 197 §29 —— 聆听会话是不是**本 hook 自己开的**（`start()`）。
   * 只有它为 true 时：播报可以压着聆听播（barge-in 语义）、
   * 「听写保护」不生效（那是对听写入口的保护，不是对语音回合自己的保护）。
   */
  const selfListeningRef = useRef(false);
  /** 订阅回调 / 自动续听用的 `start` 最新引用（回调依赖是 `[]`）。 */
  const startRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const player = createAudioSpeechPlayer({
      getOptions: () => getTtsOptionsRef.current(),
      // ⭐ 头像口型 / STT 防回声都靠这两个事件（`useSTT` 听到 `avatar:speak`
      //   会立刻停止聆听 ⇒ 播报期间麦克风是关的）。
      onSpeak: (text) => {
        void emit('avatar:speak', { text });
      },
      onInterrupt: () => {
        void emit('avatar:stop');
      },
      // ⭐ 播报失败必须让用户看见（修复前只有 console.warn ⇒ 静默）。
      onError: (error, text) => {
        const detail = error instanceof Error ? error.message : String(error);
        console.warn('[useVoiceTurn] 播报失败:', text, detail);
        setSpeechError(`语音播报失败：${detail}。回复内容已显示在会话里。`);
      },
      // ⭐ 外部 TTS 挂了但已自动降级 ⇒ 只提示「换成了什么」，不上红字。
      onDegraded: (error, text) => {
        const detail = error instanceof Error ? error.message : String(error);
        console.warn('[useVoiceTurn] 语音服务不可用，已降级:', text, detail);
        setSpeechNotice(`当前语音服务不可用（${detail}），已改用浏览器语音朗读。`);
      },
    });
    const queue = createSpeechQueue(player);
    const streamer = createSpeechStreamer({ queue, maxChars: maxCharsRef.current });

    queueRef.current = queue;
    streamerRef.current = streamer;
    const unsubscribe = queue.subscribe((state) => {
      setIsSpeaking(state.isSpeaking);
      // ⭐ plan 197 §29 —— 回声门控：播报期间麦克风保持开着（barge-in），
      //   门控关闭时 useSTT 会把回声窗口的音频整段丢弃。
      sttRef.current.setPlaybackGate?.(state.isSpeaking);
      // ⭐ 回合已结束、队列也播完了 ⇒ 入口收回 idle（见 `drainingRef` 的取证）。
      //   只在 speaking 阶段回收：listening（用户已开新回合）绝不能被覆盖。
      if (!state.isSpeaking && drainingRef.current) {
        drainingRef.current = false;
        // ⭐ plan 197 §29 —— 连续对话：播完自动重新聆听（用户没停就不结束）。
        // ⭐ §33 —— 但用户已显式退出（✕ / 打断 / 打字发送）⇒ 不再续听。
        if (autoRelistenRef.current && !loopCancelledRef.current) {
          if (selfListeningRef.current) {
            // 门控 barge-in 会话：麦克风还开着、还在同一场聆听 ⇒ 保持聆听阶段
            // （文字会随续说确认自动发送，不能 reset 掉这场录音）。
            setPhase((prev) => (prev === 'speaking' ? 'listening' : prev));
            return;
          }
          void startRef.current();
          return;
        }
        setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
      }
    });

    return () => {
      unsubscribe();
      queue.stop();
      queueRef.current = null;
      streamerRef.current = null;
    };
  }, []);

  // ── 停止聆听 ⇒ 自动发送 ──────────────────────────────────────────────
  //
  // ⭐ 用 `finalTranscript`（整段重转写）优先于 `transcript`（实时拼接）：
  //   整段重转写看得到完整上下文 ⇒ 断句与标点都是对的（plan 153 §3）。
  useEffect(() => {
    if (!awaitingSendRef.current) return;
    if (stt.isListening || stt.isProcessing) return;

    awaitingSendRef.current = false;
    const text = (stt.finalTranscript || stt.transcript || '').trim();
    if (!text) {
      // ⭐ plan 197 §29 —— 连续对话：识别到空（静音 / 只有噪音）⇒ 不结束，
      //   直接回到聆听，等用户下一句（用户没停止就不能结束）。
      if (autoRelistenRef.current) {
        // ⭐ §33 —— 回复正在播时**不能** `start()`：`start()` 是 barge-in 语义，
        //   会 `queue.stop()` 把 CEO 的回复当场掐掉（麦克风保持开启后，噪声误触发的
        //   空回合会走到这里）。⇒ 交给「队列排空 ⇒ 续听」，不打断播报。
        if (queueRef.current?.state().isSpeaking) {
          drainingRef.current = true;
          return;
        }
        void startRef.current();
        return;
      }
      setPhase('idle');
      return;
    }
    setPhase('thinking');
    // ⭐ 这次发送是语音回合发起的 ⇒ 进入语音语境（之后的回复 / 派工回报才播报）。
    armedRef.current = true;
    onSendRef.current(text);
    // ⭐⭐ plan 197 §33 —— 连续对话「麦克风跨回合不关」：发送成功后**立刻**重开聆听。
    //
    // 修复前（§29/§30）麦克风只在 `finish()` 里关掉，要等**队列播完**才自动重开
    // ⇒ 整个 `thinking` + `speaking` 期间**麦克风是关的** ⇒ `setPlaybackGate` /
    // `noteLevel` / barge-in 全部不可达（真机反复报「还是打不断」的真正原因：
    // 门控开了、门槛也调了，但那时根本没在录）。现在麦克风一直开着：
    // 播报期间靠回声门控忽略 VAD + 关门丢回声，用户开口持续 500ms ⇒ barge-in 停播、
    // 话音从开口时刻继续进转写（`interruptPlayback` 不重启麦克风）。
    if (autoRelistenRef.current) void startRef.current();
  }, [stt.isListening, stt.isProcessing, stt.finalTranscript, stt.transcript]);

  // ── 听写保护（补）：**已排队的句子也必须停** ────────────────────────────
  //
  // ⭐⭐ 真实浏览器取证（2026-12-25，plan 197 §12）：门控 2（`feedStreamText` 里
  //   `stt.isListening` ⇒ 不 push）只挡「听写开始**后**才到的正文」；队列里**已经
  //   排好**的句子会继续播，而每句开播都会 `emit('avatar:speak')`
  //   ⇒ `useSTT` 立刻 `stopListening()`（`useSTT.ts:758`）
  //   ⇒ 用户刚开的听写在**下一句响起时被掐断**。
  //
  //   实测：播报队列还有句子时点输入区 🎙 ⇒ 聆听正常开始，约 6.2s 后第 3 句开播
  //   ⇒ 听写被掐断（用户没碰任何东西）。
  //
  // ⇒ 听写一开始就把队列与 streamer 停掉（幂等）。**只把 `speaking` 回收成 idle**：
  //   `listening` 是语音回合自己的聆听（`start()` 已经停过一遍，再停一次幂等），
  //   `thinking` 是还在等 CEO ⇒ 两者都不动。
  useEffect(() => {
    if (!stt.isListening) return;
    // ⭐ plan 197 §29 —— 语音回合自己的聆听不触发这条保护：播报压着聆听播
    //   正是 barge-in 语义（门控期间 VAD 被忽略，不会掐断识别）。
    if (selfListeningRef.current) return;
    const queue = queueRef.current;
    const streamer = streamerRef.current;
    if (!queue && !streamer) return;
    streamer?.cancel();
    queue?.stop();
    streamer?.reset();
    drainingRef.current = false;
    setPhase((prev) => (prev === 'speaking' ? 'idle' : prev));
  }, [stt.isListening]);

  const start = useCallback(async () => {
    // barge-in：正在播报 ⇒ 先停掉（否则用户的新问题会被旧回复盖住）。
    drainingRef.current = false;
    loopCancelledRef.current = false; // ⭐ §33 —— 重新进入对话循环
    streamerRef.current?.cancel();
    queueRef.current?.stop();
    streamerRef.current?.reset();
    awaitingSendRef.current = false;
    // 新回合开始 ⇒ 上一回合的播报失败 / 降级提示作废。
    setSpeechError(null);
    setSpeechNotice(null);
    setPhase('listening');
    selfListeningRef.current = true;
    try {
      await stt.startListening();
    } catch (e) {
      console.warn('[useVoiceTurn] startListening failed:', e);
      selfListeningRef.current = false;
      setPhase('idle');
    }
  }, [stt]);
  startRef.current = start;

  /**
   * ⭐ plan 197 §32 —— 不是由语音回合发起、但要进入语音语境等回复：全双工转交 CEO 后调用。
   *   之后 CEO 的流式回复会播报，同时开麦聆听（可语音打断、说完接着聊）。
   *   开麦失败时回复照常播报，用户点一次麦克风即可继续语音对话。
   */
  const armForReply = useCallback(async () => {
    armedRef.current = true;
    drainingRef.current = false;
    await startRef.current();
  }, []);

  const finish = useCallback(() => {
    // 没在录 ⇒ 没什么可等的（否则 `awaitingSend` 会悬着，下次状态变化误触发）。
    if (!stt.isListening && !stt.isProcessing) {
      setPhase('idle');
      return;
    }
    selfListeningRef.current = false;
    awaitingSendRef.current = true;
    stt.stopListening();
  }, [stt]);

  const cancel = useCallback(() => {
    awaitingSendRef.current = false;
    selfListeningRef.current = false;
    // ⭐ §33 —— ✕ = 退出连续对话：队列播完不得再把它拉回聆听（见 loopCancelledRef）。
    loopCancelledRef.current = true;
    drainingRef.current = false;
    stt.cancelListening();
    setPhase('idle');
  }, [stt]);

  const interrupt = useCallback(() => {
    drainingRef.current = false;
    loopCancelledRef.current = true; // ⭐ §33 —— 打断 = 结束这一轮对话循环
    streamerRef.current?.cancel();
    queueRef.current?.stop();
    streamerRef.current?.reset();
    // 用户主动打断 ⇒ 失败 / 降级提示作废（那是他自己停的，不是故障）。
    setSpeechError(null);
    setSpeechNotice(null);
    setPhase('idle');
  }, []);

  // ⭐ plan 197 §29 —— barge-in：只停播报，**不结束聆听会话**。
  //   `useSTT` 的能量门控检测到真人说话时调用；麦克风一直开着，
  //   门控关闭（播完停）后用户的话继续进入转写。
  const interruptPlayback = useCallback(() => {
    drainingRef.current = false;
    streamerRef.current?.cancel();
    queueRef.current?.stop();
    streamerRef.current?.reset();
    setSpeechError(null);
    setSpeechNotice(null);
    // 麦克风还开着（门控模式）⇒ 回到聆听；已被关掉 ⇒ 让入口可恢复。
    setPhase(selfListeningRef.current ? 'listening' : 'idle');
  }, []);

  const feedStreamText = useCallback((delta: string) => {
    if (!delta) return;
    // ⭐ 门控 1：不是语音回合发起的会话 ⇒ 不播报（打字 / 排队 / 无关的后台回复）。
    if (!armedRef.current) return;
    // ⭐ 门控 2（plan 197 §29 修订）：只保护**听写入口**开的麦（`selfListeningRef`
    //   为 false）。语音回合自己的聆听不再拦播报 —— 播报压着聆听播正是
    //   barge-in 语义（门控期间 VAD 被忽略，`avatar:speak` 也不再关麦）。
    if (sttRef.current.isListening && !selfListeningRef.current) return;
    // 又有正文进来了 ⇒ 本回合还在流式，不是「等队列播完」。
    drainingRef.current = false;
    streamerRef.current?.push(delta);
    setPhase('speaking');
  }, []);

  const endStream = useCallback(() => {
    const streamer = streamerRef.current;
    // ⭐ 不管有没有正文、是不是语音回合，回合结束**都必须让入口可恢复** ——
    //   修复前只有 `prev === 'speaking'` 才回 idle ⇒ 回复里没有正文增量（纯工具 /
    //   报错 / 空回复）时 phase 永远卡在 `thinking`，而该阶段不渲染任何按钮 ⇒
    //   入口不可恢复（用户只能去打字）。
    if (!armedRef.current) {
      streamer?.cancel();
      queueRef.current?.stop();
      streamer?.reset();
      drainingRef.current = false;
      setPhase((prev) => (prev === 'listening' ? prev : 'idle'));
      return;
    }
    // ⭐ 先 end 再 reset：正常回合要 flush 尾部；
    //   被打断的回合 end 会被内部忽略（cancelled），reset 则让下一轮可用。
    streamer?.end();
    streamer?.reset();
    // ⭐⭐ 回合结束了，但**队列可能还在播**（真实取证：一段回复播 20 秒）。
    //   ⇒ 保持 speaking，让用户看得见「正在播报…」并能打断；
    //     队列排空时由订阅回调收回 idle。队列本来就没在播 ⇒ 立刻回 idle
    //     （「回复里没有正文增量」那条可恢复性不变，见 V21）。
    const stillSpeaking = queueRef.current?.state().isSpeaking === true;
    drainingRef.current = stillSpeaking;
    setPhase((prev) => {
      if (prev === 'listening') return prev;
      return stillSpeaking ? 'speaking' : 'idle';
    });
  }, []);

  const disarm = useCallback(() => {
    armedRef.current = false;
    loopCancelledRef.current = true; // ⭐ §33 —— 打字发送 = 退出语音循环
    // 退出语音语境 ⇒ 正在排队的播报也作废（否则半句话会念出来）。
    streamerRef.current?.cancel();
    queueRef.current?.stop();
    streamerRef.current?.reset();
  }, []);

  return {
    phase,
    isSpeaking,
    speechError,
    speechNotice,
    start,
    finish,
    cancel,
    interrupt,
    interruptPlayback,
    armForReply,
    disarm,
    feedStreamText,
    endStream,
  };
}
