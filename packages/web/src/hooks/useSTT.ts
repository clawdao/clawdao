import { useState, useCallback, useRef, useEffect } from 'react';
import { useAudioRecorder } from './useAudioRecorder';
import { useVAD } from './useVAD';
import { listen, isTauriMode, type UnlistenFn } from '@/services/tauri';
import { safeUnlistenAll } from '../services/tauriUnlisten';
import {
  createWebSpeechRecognition,
  isWebSpeechSupported,
  getWebSpeechUnsupportedReason,
  pingLocalSTTService,
  type STTOptions,
  type STTState,
} from '../services/stt';
// ⭐ v1.0.37 / plan 150 —— 浏览器语音识别的**轻量标点还原**
//   （Web Speech API 不输出标点 ⇒ 用户报「没有标点符号」）。
import { punctuateTranscript } from '../services/stt-punctuation';
// ⭐ 整段重转写的结果 → 状态映射（纯函数；本文件卡在 800 行硬阈值）。
import { resolveWholeSuccess, resolveWholeFailure } from '../services/stt-whole-outcome';
// ⭐ v1.0.37 / plan 153 —— 实时分段的转写 / 队列 / 拼接（独立成 hook：
//   `useSTT.ts` 已到 800 行硬阈值，见 coding-standards §1）。
import { useSTTSegments } from './useSTTSegments';
// ⭐ v1.0.37 / plan 153 —— `STTState` 的真身搬到 `services/stt.ts`（本文件已到 800 行硬阈值）。
export type { STTState } from '../services/stt';
// ⭐ v1.0.37 / plan 153 —— 转写失败的人话映射（独立成模块）。
import { presentTranscriptionError, describeWebSpeechError } from '../services/stt-errors';
// ⭐ plan 197 §27 —— 停顿后「续说确认」，避免句内停顿误发半句话（独立成 hook 控行数）。
import { useSttTurnEnd } from './useSttTurnEnd';
// ⭐ plan 197 §29 —— 回声门控（播报期间保持聆听 + 能量 barge-in）。
import { useSttEchoGate } from './useSttEchoGate';


/**
 * React Hook for Speech-to-Text.
 * Supports Web Speech API (streaming) and API-based providers (OpenAI, FunASR Local, etc.).
 *
 * v1.1: Refactored to use onStopRecord callback instead of useEffect polling on audioBlob,
 *       preventing duplicate transcriptions caused by parent re-renders.
 */
export function useSTT(options: STTOptions) {
  const [state, setState] = useState<STTState>({
    transcript: '',
    isListening: false,
    isProcessing: false,
    interimTranscript: '',
    error: null,
    statusMessage: '',
  });

  const recognitionRef = useRef<any | null>(null);
  // v1.0.33-fix —— `interimRef`：onend 收尾时把说话结尾补进 transcript（否则最后几个字丢）；
  // `forceFinishRef`：浏览器不触发 onend 时的收尾兜底；`stopFallbackTimerRef`：等 onend 的兜底定时器。
  const interimRef = useRef('');
  const forceFinishRef = useRef<(() => void) | null>(null);
  const stopFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 会话代次：旧 recognition 的 onend 可能晚于新会话开始才到达
  // （「停止 → 立刻再点麦克风」）；不比对代次 ⇒ 新会话被旧会话收尾覆盖。
  const sessionGenRef = useRef(0);
  const {
    startRecordingWithStream,
    stopRecording,
    clearRecording,
    onStopRecord,
    // ⭐ v1.0.37 / plan 153 —— 分段取音频（录音**不中断**，靠水位线切段）。
    markSegmentStart,
    takeSegmentBlob,
    // ⭐ plan 197 §29 —— 回声窗口两端点（门控开标记起点 / 关门物理删除）。
    markEchoWindowStart,
    dropEchoWindow,
  } = useAudioRecorder();

  // ── v1.0.34 / plan 097：实际生效的 provider ────────────────────────────
  // 「配置的」与「实际生效的」可能不同（本地服务没起 ⇒ 降级浏览器默认）。
  // 会话作用域：startListening 时解析一次写入 `sessionOptionsRef`，停止清空；
  // 这两个 ref 是降级后的真相源（VAD 回调 / 转写 / 停止逻辑都读它）。
  const sessionOptionsRef = useRef<STTOptions | null>(null);
  const activeProviderRef = useRef<string>(options.provider);

  // Track VAD state separately for better UI feedback
  const [isVADListening, setIsVADListening] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  // ── v1.0.37 / plan 153：实时语音的 UI 状态 ────────────────────────────
  // `level`（0..1，节流 ~12fps）⇒ 录音条波形；`elapsedSec` ⇒ 录音计时。
  const [level, setLevel] = useState(0);
  const levelThrottleRef = useRef(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // ⭐ `finalTranscript`：**整段重转写**后的最终文本（用户点「✓ 完成」时给出）。
  //   与 `transcript`（实时分段拼接）的区别：最终文本看得到完整上下文，
  //   所以**没有分段造成的假断句**。
  const [finalTranscript, setFinalTranscript] = useState('');
  // 用户点了「✕ 取消」⇒ 整段重转写的结果要**丢掉**。
  const cancelledRef = useRef(false);

  // Use refs to avoid re-creating VAD callbacks and creating dependency loops.
  // VAD state changes (volume every frame) would otherwise cause infinite re-renders
  // because startListening/stopListening depend on the vad object.
  const vadMethodsRef = useRef<{
    startListening: () => Promise<void>;
    stopListening: () => void;
    /** ⭐ v1.0.37 / plan 152 —— 当前音频流（录音器必须复用同一条）。 */
    getStream: () => MediaStream | null;
  }>({
    startListening: async () => {},
    stopListening: () => {},
    getStream: () => null,
  });

  // Stable wrapper callbacks passed to useVAD so startListening inside useVAD doesn't recreate every render
  const onSpeechStartRef = useRef<(stream: MediaStream) => void>(() => {});
  const onSpeechEndRef = useRef<() => void>(() => {});

  // ⭐ plan 197 §29 —— options ref 与回声门控要**先于** useVAD（onLevel 里要做
  //   barge-in 检测）；下方原注册点只保留赋值。
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const echoGate = useSttEchoGate({ optionsRef, markEchoWindow: markEchoWindowStart, dropEcho: dropEchoWindow });

  const vad = useVAD({
    threshold: options.vadThreshold ?? 0.02,
    // ⭐ v1.0.37 / plan 153 —— 静音阈值**由设置页控制**
    //   （`voice.sttSegmentSilenceMs`）：它决定「安静多久算一句说完、可以出字了」。
    //   默认 1500ms（比旧的 3000ms 快一倍 ⇒ 更接近「实时」的体感）。
    silenceTimeoutMs: options.segmentSilenceMs ?? 1500,
    minSpeechDurationMs: 300,
    onSpeechStart: useCallback((stream: MediaStream) => {
      onSpeechStartRef.current(stream);
    }, []),
    onSpeechEnd: useCallback(() => {
      onSpeechEndRef.current();
    }, []),
    onLevel: useCallback((value: number) => {
      // ⭐ plan 197 §29 —— 门控期间做 barge-in 检测（持续大声 ⇒ 打断播报）。
      echoGate.noteLevel(value);
      // ⭐ 节流：每帧都进 state 会把宿主页面拖进 60fps 重渲染。
      const now = Date.now();
      if (now - levelThrottleRef.current < 80) return;
      levelThrottleRef.current = now;
      setLevel(value);
    }, []),
  });

  // Update the refs so callbacks always see latest state without causing re-renders
  vadMethodsRef.current.startListening = vad.startListening;
  vadMethodsRef.current.stopListening = vad.stopListening;
  vadMethodsRef.current.getStream = vad.getStream;

  // Register onStopRecord callback once. The callback reference is stable
  // because it reads from a ref that we update below.
  // ⭐ plan 197 §29 —— `optionsRef` 已上移到 useVAD 之前（echoGate 需要）。
  const turnEnd = useSttTurnEnd(optionsRef);
  // ⭐ v1.0.37 / plan 153 —— 分段转写（候选链 + 串行队列 + 实时拼接）。
  //
  // `getActiveOptions` 读的是**降级后的真相源**（`sessionOptionsRef`）。
  const segments = useSTTSegments({
    getActiveOptions: useCallback(
      () => sessionOptionsRef.current ?? optionsRef.current,
      [],
    ),
  });
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  // ⭐ v1.0.37 / plan 152 —— **整段录音**：`startListening` 起录、`stopListening` 停录。
  //   旧 VAD 切片会制造假断句且只停 MediaRecorder 不停 VAD（麦克风仍开着）；
  //   现在 VAD 只负责拿音频流 + 电平，录音起止完全由宿主决定。
  onSpeechStartRef.current = (_stream: MediaStream) => {
    // ⭐ plan 197 §29 —— 回声门控期间忽略 VAD（录到的是 CEO 的声音，不是用户）。
    if (!echoGate.allowVadEvents()) return;
    // 用户重新开口 ⇒ 取消「待确认发送」，继续同一回合（plan 197 §27）。
    turnEnd.onSpeechStart();
    // 录音早已开始（见 startListening）⇒ 这里只更新文案。
    setState((prev) => ({ ...prev, statusMessage: '正在录音...' }));
  };

  // ⭐ v1.0.37 / plan 153 —— 静音 ⇒ 切一段 ⇒ 转写 ⇒ 出字；**不停止录音**、不改 isListening
  //   （用户要「一直说下去」；§29 起门控期间 VAD 被忽略，不切段、不进续说确认）。
  onSpeechEndRef.current = () => {
    if (!echoGate.allowVadEvents()) return;
    // 对话模式：停顿只进入「续说确认」窗口，确认期满才结束并发送；听写走下面切段逻辑。
    if (optionsRef.current.onSpeechDone) {
      turnEnd.onPause();
      return;
    }
    // ⭐ 取段是异步的（要读第一个 chunk 解析容器初始化段），
    //   但水位线在 `takeSegmentBlob` 内部**同步**推进 ⇒ 不会重复取同一段。
    void (async () => {
      const blob = await takeSegmentBlob();
      if (!blob) {
        setState((prev) => ({ ...prev, statusMessage: '静音中…（继续说，或点 ✓ 结束）' }));
        return;
      }
      setState((prev) => ({ ...prev, statusMessage: '识别中…' }));
      try {
        const joined = await segmentsRef.current.transcribeSegment(blob);
        setState((prev) => ({ ...prev, transcript: joined, statusMessage: '正在聆听…' }));
      } catch (err: any) {
        console.error('[useSTT] Segment transcription failed:', err?.message);
        setState((prev) => ({
          ...prev,
          statusMessage: '识别失败',
          error: err?.message ?? '识别失败',
        }));
      }
    })();
  };

  const transcriptRef = useRef(state.transcript);
  transcriptRef.current = state.transcript;

  const isListeningRef = useRef(state.isListening);
  isListeningRef.current = state.isListening;
  const isProcessingRef = useRef(state.isProcessing);
  isProcessingRef.current = state.isProcessing;
  const isStartingRef = useRef(false);

  useEffect(() => {
    // ⭐ v1.0.34 / plan 097 —— **始终**注册转写回调（修复前 web-speech-api 直接
    //   return ⇒ 运行时降级到云端后没人处理 blob，音频白录）；
    //   回调内部再按「当前实际生效的 provider」决定怎么处理。
    const unsubscribe = onStopRecord(async (audioBlob) => {
      try {
        // ⭐ v1.0.37 / plan 153 —— 用户点了「✕ 取消」⇒ 这一段结果要**丢掉**。
        if (cancelledRef.current) {
          console.log('[useSTT] Transcription skipped — session cancelled');
          return;
        }
        console.log('[useSTT] Transcribing whole audio blob:', audioBlob.size, 'bytes');
        // ⭐ **整段重转写**（不是最后一段）：模型看得到完整上下文 ⇒ 断句与标点
        //   都是对的 ⇒ 最终文字没有分段造成的假断句。
        //   （用户 2026-11-26 选定：「要，整段重转写」。）
        // ⭐ 体积闸门 / 失败兜底的映射住在 `stt-whole-outcome`（本文件卡 800 行）。
        const { text, usedLabel, fallback } =
          await segmentsRef.current.transcribeWhole(audioBlob);
        console.log('[useSTT] Transcription result:', text, fallback ?? '');
        const outcome = resolveWholeSuccess({ text, usedLabel, fallback });
        // ⚠️ `finalTranscript` 是**独立**的 state（不在 `STTState` 里）
        //   ⇒ 必须单独 set，不能塞进 `setState` 的 payload。
        setFinalTranscript(outcome.finalTranscript);
        setState((prev) => ({
          ...prev,
          // ⚠️ **替换**（不是追加）：整段结果已经包含了实时分段的所有内容。
          transcript: outcome.finalTranscript || prev.transcript,
          isProcessing: false,
          statusMessage: outcome.statusMessage,
          notice: outcome.notice ?? prev.notice ?? null,
        }));
      } catch (e) {
        const { error, statusMessage } = presentTranscriptionError(e);
        console.error('[useSTT] Transcription error:', error);
        // ⭐ 整段重转写失败 ≠ 用户说的话丢了：实时分段文本还在（见 outcome 模块）。
        const outcome = resolveWholeFailure({
          fallbackText: segmentsRef.current.fallbackText(),
          statusMessage,
        });
        setFinalTranscript(outcome.finalTranscript);
        setState((prev) => ({
          ...prev,
          // 与成功路径同口径：整段结果**替换**实时拼接（`useVoiceDraft` 按长度记账）。
          transcript: outcome.finalTranscript || prev.transcript,
          error,
          isProcessing: false,
          statusMessage: outcome.statusMessage,
          notice: outcome.notice ?? prev.notice ?? null,
        }));
      } finally {
        clearRecording();
      }
    });

    return unsubscribe;
    // ⚠️ 依赖里**不能**再有 `options.provider` —— 降级后 provider 会变，
    //   若因此重新注册回调，会把「已注册」的事实与回调引用搅在一起。
    //   回调内部读的是 ref（`sessionOptionsRef` / `optionsRef`）⇒ 无需重建。
  }, [onStopRecord, clearRecording]);

  // Web Speech API mode
  const startWebSpeech = useCallback(() => {
    // v1.0.29-pi bug fix — 旧版本在这里直接 `throw new Error(reason)`（Web Speech API
    // 不可用时）：异常同步冒出 React onClick，(a) 批量 setState 有时没刷出，(b) 控制台
    // 抛用户看不见的未捕获错误 ⇒ 界面表现是「点了麦克风没反应」（2026-09-01 用户报的回归）。
    //
    // 现在改为设置 error / statusMessage 后 early-return：React state 干净提交，
    // 调用方 UI（读 `stt.error` / `stt.statusMessage`）立刻呈现原因；用户修好底层
    // 问题（如在设置里换 STT provider）后下一次 `startListening` 正常进行。
    if (!isWebSpeechSupported()) {
      const reason = getWebSpeechUnsupportedReason();
      setState((prev) => ({
        ...prev,
        error: reason,
        statusMessage: '语音识别不可用',
        isListening: false,
        isProcessing: false,
      }));
      return;
    }

    // ⭐ v1.0.37 / plan 150：启动前先把**上一个** recognition 收掉。
    //
    // 现场（2026-11-25，用户报「第一次点击总是出各种错误」）：
    //   「停止 → 立刻再点一次」时，上一个 recognition 还没触发 `onend`
    //   ⇒ 它仍占着麦克风 ⇒ 新会话拿不到麦克风 / 报 `InvalidStateError`
    //   ⇒ 而**旧会话的 onerror 还会把错误消息写进新会话的界面**。
    //
    // ⇒ ① 先 `abort()` 旧的；② 所有回调都按**会话代次**过滤（见 `gen`）。
    const previous = recognitionRef.current;
    if (previous) {
      recognitionRef.current = null;
      try {
        previous.abort();
      } catch {
        /* 忽略：旧会话本来就要作废 */
      }
    }

    // ⭐ v1.0.37 / plan 150：语言在**本次会话内固定** ——
    //   标点还原、错误文案都用它 ⇒ 不能各处各读一次（可能读到不同值）。
    const language = sessionOptionsRef.current?.language ?? optionsRef.current.language ?? 'zh-CN';

    const recognition = createWebSpeechRecognition({
      language,
      continuous: true,
      interimResults: true,
    });
    if (!recognition) {
      const reason = getWebSpeechUnsupportedReason();
      setState((prev) => ({
        ...prev,
        error: reason,
        statusMessage: '语音识别不可用',
        isListening: false,
        isProcessing: false,
      }));
      return;
    }

    recognitionRef.current = recognition;
    // ⭐ v1.0.37 / plan 150：final 结果**按段存**，不直接拼字符串 ——
    //   标点还原需要「一整条文本」才能判断连接词边界（见 stt-punctuation.ts）。
    const finalSegments: string[] = [];
    // v1.0.33-fix — 记录「已经计过 final」的结果下标。
    // Web Speech 的 `event.results` 是**累积**数组，`resultIndex` 指向本次
    // 发生变化的第一条结果；当一条结果从 interim 转成 final 时，`resultIndex`
    // 会退回到它。若无脑累加，同一段文字会被加两遍（用户看到「你好你好」）。
    const finalizedResults = new Set<number>();
    interimRef.current = '';
    // 本次会话的代次（见 sessionGenRef 的注释）
    const gen = ++sessionGenRef.current;

    const finishSession = () => {
      // 已经开始了新会话 ⇒ 这份收尾属于上一场，丢弃。
      if (sessionGenRef.current !== gen) return;
      const tail = interimRef.current;
      interimRef.current = '';
      // ⭐ 标点还原：final 段 + 最后那段还没定稿的 interim 一起还原。
      const full = punctuateTranscript([...finalSegments, tail], language);
      recognitionRef.current = null;
      if (stopFallbackTimerRef.current) {
        clearTimeout(stopFallbackTimerRef.current);
        stopFallbackTimerRef.current = null;
      }
      setState((prev) => ({
        ...prev,
        isListening: false,
        transcript: full,
        interimTranscript: '',
        statusMessage: '',
      }));
    };
    forceFinishRef.current = finishSession;

    recognition.onstart = () => {
      // ⭐ v1.0.37 / plan 150：旧会话的 onstart 不能影响新会话。
      if (sessionGenRef.current !== gen) return;
      setState((prev) => ({ ...prev, isListening: true, error: null, statusMessage: '正在聆听...' }));
    };

    recognition.onresult = (event: any) => {
      if (sessionGenRef.current !== gen) return;
      let interim = '';
      let gotFinal = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0].transcript;
        if (result.isFinal) {
          if (!finalizedResults.has(i)) {
            finalizedResults.add(i);
            finalSegments.push(transcript);
          }
          gotFinal = true;
        } else {
          interim += transcript;
        }
      }
      // 对话模式：final 只是「待确认」，出现 interim（用户续说）就取消（plan 197 §27）
      if (optionsRef.current.onSpeechDone && (gotFinal || interim)) {
        if (interim) turnEnd.onSpeechActivity();
        else turnEnd.onFinalText();
      }
      interimRef.current = interim;
      setState((prev) => ({
        ...prev,
        transcript: punctuateTranscript(finalSegments, language),
        interimTranscript: interim,
        statusMessage: interim ? '识别中...' : '正在聆听...',
      }));
    };

    recognition.onerror = (event: any) => {
      // ⭐ v1.0.37 / plan 150：旧会话的错误**不能**弹到新会话的界面上
      //   （旧会话是我们自己 abort 掉的，它的 'aborted' 不是故障）。
      if (sessionGenRef.current !== gen) return;
      if (event.error === 'no-speech') return; // Ignore no-speech errors

      // ⭐ 文案映射在 `services/stt-errors.ts`（WHY 注释在那里）。
      const { errorMessage, statusMessage } = describeWebSpeechError(
        event.error,
        language,
        isTauriMode(),
      );
      if (event.error === 'aborted') return;

      setState((prev) => ({ ...prev, error: errorMessage, statusMessage }));
    };

    recognition.onend = () => {
      // v1.0.33-fix — 收尾统一走 finishSession：它会把最后一段 interim
      // 一起并进 transcript。此前这里读 `prev.interimTranscript` 兜底，而
      // `stopWebSpeech` 已经先把该字段清空 ⇒ 说话结尾那几个字直接丢。
      // ⭐ v1.0.37：finishSession 内部按会话代次过滤 ⇒ 旧会话的 onend 不会
      //   把新会话的 isListening 置 false。
      finishSession();
    };

    try {
      recognition.start();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // ⭐ v1.0.37 / plan 150：`InvalidStateError` = 「这个 recognition 已经在跑了」
      //   ⇒ 多半是上一次会话的残留（我们已 abort 旧的）⇒ 换成人话，
      //   而不是把英文异常原样甩给用户。
      const friendly = /InvalidStateError|already started/i.test(msg)
        ? '上一次语音识别还没完全结束，请稍等一下再点麦克风。'
        : `无法启动语音识别: ${msg}`;
      setState((prev) => ({
        ...prev,
        error: `${friendly}。若持续失败，请在「设置 → 语音」改用本地模型或云端识别。`,
        statusMessage: '启动失败',
      }));
    }
  }, [options.language]);

  const stopWebSpeech = useCallback(() => {
    const recognition = recognitionRef.current;
    if (!recognition) {
      // 没有活着的 recognition（例如还没 onstart 就被停掉）—— 直接复位。
      setState((prev) => ({
        ...prev,
        isListening: false,
        interimTranscript: '',
        statusMessage: '',
      }));
      return;
    }
    try {
      recognition.stop();
    } catch {
      // Ignore errors when stopping
    }
    // ⚠️ 这里**不能**立刻把 isListening 置 false。
    // 「会话结束」必须等 `onend` —— 它负责把最后一段 interim 并进 transcript。
    // 提前置 false 会让宿主以为会话已结束，在最后一段 interim 到达之前就把
    // 文字提交进输入框 ⇒ 结尾几个字丢失、且输入框里的文字比说的少一截。
    // 兜底：个别内核 stop() 后不触发 onend —— 3 秒后强制收尾。
    if (stopFallbackTimerRef.current) clearTimeout(stopFallbackTimerRef.current);
    stopFallbackTimerRef.current = setTimeout(() => {
      stopFallbackTimerRef.current = null;
      forceFinishRef.current?.();
    }, 3000);
  }, []);

  /**
   * ⭐ v1.0.34 / plan 097 —— **启动前预检**：本地型 provider 先探活。
   *
   * ⭐ 为什么必须在**用户开口之前**探：修复前的行为是「先录完 → 再转写 → 才炸」
   * ⇒ 用户说完整句话，最后听到一句「服务未启动」⇒ **说的话全丢**。
   * 现在探活放在最前面 ⇒ 不可用就**当场换 provider**，用户照常说话即可。
   */
  const resolveSessionOptions = useCallback(async (): Promise<
    { ok: true; options: STTOptions; notice?: string } | { ok: false; error: string }
  > => {
    const cfg = optionsRef.current;
    const fallbacks = cfg.fallbacks ?? [];

    // 只有本地型需要探活（云端/浏览器默认的失败发生在真正请求时）。
    if (cfg.provider === 'funasr-local') {
      const reachable = cfg.localUrl ? await pingLocalSTTService(cfg.localUrl) : false;
      if (!reachable) {
        const fb = fallbacks[0];
        if (!fb) {
          return {
            ok: false,
            error:
              `本地语音识别服务未启动（${cfg.localUrl ?? '未配置端点'}）。` +
              `请在「设置 → 语音」改用浏览器语音识别或云端识别。`,
          };
        }
        return {
          ok: true,
          options: { ...cfg, ...fb, fallbacks: fallbacks.slice(1) },
          notice:
            `本地语音识别服务未启动（${cfg.localUrl ?? '未配置端点'}），` +
            `已自动切换到${fb.label ?? '其它识别方式'}`,
        };
      }
    }
    return { ok: true, options: cfg };
  }, []);

  const startListening = useCallback(async () => {
    // Guard 1: if currently starting, do nothing
    if (isStartingRef.current) {
      console.log('[useSTT] startListening ignored — isStartingRef is true');
      return;
    }
    // Guard 2: if processing (API-based), do nothing
    if (isProcessingRef.current && activeProviderRef.current !== 'web-speech-api') {
      console.log('[useSTT] startListening ignored — API-based processing');
      return;
    }
    // Guard 3: if isListening is true AND recognition instance exists, do nothing
    // If isListening is true but recognition is null, state is stale — allow restart
    if (isListeningRef.current && recognitionRef.current) {
      console.log('[useSTT] startListening ignored — already active with live recognition');
      return;
    }
    if (isListeningRef.current && !recognitionRef.current) {
      console.log('[useSTT] isListening stale (recognition is null) — forcing reset and restarting');
    }

    isStartingRef.current = true;
    turnEnd.cancel();

    try {
      // v1.0.33-fix — 新会话开始：把上一场残留的临时识别文字清干净，
      // 否则收尾时会被当成这一场的内容并进 transcript。
      interimRef.current = '';
      forceFinishRef.current = null;
      // 让上一场还没到达的 onend 失效（否则它会把新会话的 isListening 置 false）。
      sessionGenRef.current += 1;
      if (stopFallbackTimerRef.current) {
        clearTimeout(stopFallbackTimerRef.current);
        stopFallbackTimerRef.current = null;
      }
      setState({
        transcript: '',
        isListening: false,
        isProcessing: false,
        interimTranscript: '',
        error: null,
        statusMessage: '',
        notice: null,
      });
      // ⭐ v1.0.37 / plan 153 —— 新会话：清掉上一场的分段与「最终文本」，
      //   并把「取消」标记复位。
      segmentsRef.current.reset();
      setFinalTranscript('');
      cancelledRef.current = false;
      setLevel(0);
      levelThrottleRef.current = 0;
      setElapsedSec(0);

      // ⭐ v1.0.34 / plan 097：**探活 + 降级**（在用户开口之前）。
      const resolved = await resolveSessionOptions();
      if (resolved.ok === false) {
        // ⚠️ 先取出来再进闭包 —— 判别联合的窄化在**回调内部**会丢失。
        const failureMessage = resolved.error;
        setState((prev) => ({
          ...prev,
          error: failureMessage,
          statusMessage: '语音识别不可用',
          isListening: false,
          isProcessing: false,
        }));
        return;
      }
      sessionOptionsRef.current = resolved.options;
      activeProviderRef.current = resolved.options.provider;
      const notice = resolved.notice ?? resolved.options.notice;
      if (notice) {
        setState((prev) => ({ ...prev, notice }));
      }

      if (resolved.options.provider === 'web-speech-api') {
        startWebSpeech();
      } else {
        // For API-based providers: 打开麦克风并**整段录音**。
        //
        // ⭐ v1.0.37 / plan 152 —— 录音从这一刻开始，一直持续到 `stopListening`。
        //   旧行为是「等 VAD 检测到说话才开始录」⇒ 开头几个字会被切掉，
        //   而且静音 3 秒就切段 ⇒ 识别结果碎成 `「A。B。C。」`。
        try {
          await vadMethodsRef.current.startListening();
          setIsVADListening(true);
          // 复用 VAD 的**同一条**音频流（再 getUserMedia 一次会二次独占麦克风）。
          const stream = vadMethodsRef.current.getStream();
          if (!stream) {
            throw new Error('无法获取麦克风音频流');
          }
          await startRecordingWithStream(stream);
          setIsRecording(true);
          // ⭐ 计时器：录音条上的「0:15」那种读秒。
          if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
          elapsedTimerRef.current = setInterval(() => {
            setElapsedSec((prev) => prev + 1);
          }, 1000);
          setState((prev) => ({ ...prev, isListening: true, statusMessage: '正在聆听…' }));
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          // 起失败 ⇒ 麦克风不能留着（否则又是「界面说关闭、后台还开着」）。
          vadMethodsRef.current.stopListening();
          setIsVADListening(false);
          setIsRecording(false);
          if (elapsedTimerRef.current) {
            clearInterval(elapsedTimerRef.current);
            elapsedTimerRef.current = null;
          }
          setState((prev) => ({
            ...prev,
            error: `麦克风启动失败: ${error}`,
            statusMessage: '启动失败',
            isListening: false,
          }));
        }
      }
    } finally {
      isStartingRef.current = false;
    }
  }, [resolveSessionOptions, startWebSpeech]);

  const stopListening = useCallback(() => {
    // 任何来源的停止（手动 ✓ / 头像播报 / 取消）都作废待确认计时器，避免重复发送。
    turnEnd.cancel();
    // ⭐ v1.0.37 / plan 097：按**实际生效**的 provider 收尾（可能是降级后的）。
    if (activeProviderRef.current === 'web-speech-api') {
      stopWebSpeech();
    } else {
      // ⭐ v1.0.37 / plan 152 —— **真停**：先停录音（产出整段 blob → 触发
      //   「整段重转写」），再停 VAD（**真正释放麦克风**）。
      //
      //   旧行为只停 MediaRecorder，VAD 继续持有 MediaStream ⇒
      //   界面显示「已关闭」而麦克风还开着（用户 2026-11-26 报的第二条）。
      //
      // ⚠️ `stopRecording()` 返回「是否真的停了一次」：没在录时它不会触发
      //   `onstop` ⇒ 转写回调不会来 ⇒ 此时**不能**置 `isProcessing=true`，
      //   否则界面会永远卡在「正在识别…」。
      // ⭐ plan 197 §29 —— 门控还开着就停录（barge-in 流里用户说完）⇒
      //   先把回声窗口丢掉，整段重转写才不会被 CEO 的声音污染。
      if (echoGate.isActive()) dropEchoWindow();
      const didStop = stopRecording();
      setIsRecording(false);
      vadMethodsRef.current.stopListening();
      setIsVADListening(false);
      // 计时器收尾
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
      setLevel(0);
      // ⚠️ `isProcessing = didStop` ⇒ 整段重转写期间界面显示「正在识别…」。
      //   ⭐ 这一段期间宿主**不会**把文字提交进输入框（`useVoiceDraft` 的提交
      //   条件是「不聆听且不处理中」）⇒ 等整段结果到达时一次性写入，
      //   用户看到的就是**一条干净、没有假断句**的最终文字。
      setState((prev) => ({
        ...prev,
        isListening: false,
        isProcessing: didStop,
        statusMessage: didStop ? '正在识别...' : '',
      }));
    }
    // 会话结束 ⇒ 降级结果作废 ⇒ 下次会话重新解析（用户可能刚把服务起好了）。
    sessionOptionsRef.current = null;
  }, [stopWebSpeech, stopRecording]);

  /**
   * ⭐ v1.0.37 / plan 153 —— **取消**（录音条上的「✕」）。
   *
   * 语义：停止录音 + **丢弃**本次识别结果。
   *
   * ⭐ 为什么不用「回滚输入框」：实时文字从来没有真正写进输入框
   *   （`useVoiceDraft` 只在会话**结束**时才提交）⇒ 取消只要把
   *   `transcript` 清空即可，输入框自然保持原样。
   */
  const cancelListening = useCallback(() => {
    cancelledRef.current = true;
    segmentsRef.current.reset();
    setFinalTranscript('');
    setState((prev) => ({
      ...prev,
      transcript: '',
      interimTranscript: '',
      isListening: false,
      isProcessing: false,
      statusMessage: '',
    }));
    stopListening();
    // 取消后要把状态文案清掉（stopListening 会置「正在识别…」）。
    setState((prev) => ({
      ...prev,
      transcript: '',
      interimTranscript: '',
      isListening: false,
      isProcessing: false,
      statusMessage: '',
    }));
  }, [stopListening]);

  const clearTranscript = useCallback(() => {
    setState((prev) => ({ ...prev, transcript: '', interimTranscript: '' }));
  }, []);

  // Cleanup on unmount only — use a ref to avoid dependency on stopListening
  const stopListeningRef = useRef(stopListening);
  stopListeningRef.current = stopListening;

  useEffect(() => {
    return () => {
      stopListeningRef.current();
      // v1.0.33-fix — 卸载时清掉 stop() 的兜底定时器，避免它在组件
      // 卸载后才触发 setState。
      if (stopFallbackTimerRef.current) {
        clearTimeout(stopFallbackTimerRef.current);
        stopFallbackTimerRef.current = null;
      }
      // ⭐ v1.0.37 / plan 153 —— 计时器也要清（否则卸载后还在跑）。
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
    };
  }, []);

  // Pause STT when TTS starts (prevent AI voice from being captured as user input)
  useEffect(() => {
    let mounted = true;
    const unlisteners: UnlistenFn[] = [];

    const setup = async () => {
      const u1 = await listen('avatar:speak', () => {
        if (!mounted) return;
        // ⭐ plan 197 §29 —— 回声门控开启时**不关麦**：播报期间保持聆听，
        //   由门控忽略 VAD + 关门丢音频来防回声，由能量 barge-in 支持语音打断。
        if (echoGate.isActive()) {
          console.log('[useSTT] TTS started — echo gate on, keeping mic open for barge-in');
          return;
        }
        console.log('[useSTT] TTS started — pausing STT to prevent echo');
        stopListeningRef.current();
      });
      if (mounted) unlisteners.push(u1);

      // NOTE: we do NOT auto-resume STT on avatar:stop.
      // STT must be restarted by explicit user action (wake word or mic button)
      // to prevent runaway conversation chains.
    };

    setup();
    return () => {
      mounted = false;
      safeUnlistenAll(unlisteners);
    };
  }, []);

  return {
    ...state,
    isVADListening,
    isRecording,
    // ── v1.0.37 / plan 153：实时语音的 UI 状态（录音条用）────────────
    /** 当前音量 0..1（节流到 ~12fps）⇒ 波形动画。 */
    level,
    /** 本次录音已进行的秒数 ⇒ 录音条上的计时。 */
    elapsedSec,
    /** 整段重转写后的**最终文本**（会话结束时给出；实时阶段为空）。 */
    finalTranscript,
    startListening,
    stopListening,
    /** ⭐ plan 197 §29 —— 回声门控开关（语音回合在播报开始/结束时调用）。 */
    setPlaybackGate: echoGate.setPlaybackGate,
    /** 取消本次录音并丢弃识别结果（录音条上的「✕」）。 */
    cancelListening,
    clearTranscript,
  };
}
