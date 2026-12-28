/**
 * hooks/useVAD.ts —— 音量 / 静音检测
 *
 * ⭐ v1.0.37 / plan 153 —— **电平不再进 React state**。
 *
 * 旧行为：每帧 `setState({ volume })` ⇒ `useSTT`（以及所有宿主页面）**每帧 re-render**
 * ⇒ 一个 3000 行的 CEO 对话面板在录音时以 60fps 重渲染。
 * ⇒ 现在电平走 **`onLevel` 回调**（ref 驱动，不触发 re-render），
 *   需要驱动波形动画的宿主自己节流后再进 state。
 *
 * ⭐ 静音时长（`silenceTimeoutMs`）由设置页控制（`voice.sttSegmentSilenceMs`）：
 *   它决定「安静多久算一句话说完、可以切段出字了」。
 */
import { useState, useCallback, useRef, useEffect } from 'react';

export interface VADState {
  isSpeaking: boolean;
  isListening: boolean;
  error: string | null;
  audioStream: MediaStream | null;
}

export function useVAD(options: {
  threshold?: number;
  silenceTimeoutMs?: number;
  minSpeechDurationMs?: number;
  onSpeechStart?: (stream: MediaStream) => void;
  onSpeechEnd?: () => void;
  /**
   * ⭐ v1.0.37 / plan 153 —— 当前音量（0..1）。
   *
   * ⚠️ 刻意**不走 state** —— 每帧 setState 会把宿主页面拖进 60fps 重渲染。
   *   需要驱动波形动画的宿主请自己节流（例如 80ms 一次）。
   */
  onLevel?: (level: number) => void;
} = {}) {
  const {
    threshold = 0.02,
    silenceTimeoutMs = 3000,
    minSpeechDurationMs = 300,
    onSpeechStart,
    onSpeechEnd,
    onLevel,
  } = options;

  const [state, setState] = useState<VADState>({
    isSpeaking: false,
    isListening: false,
    error: null,
    audioStream: null,
  });

  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechStartTimeRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const speakingRef = useRef(false);

  // ⭐ 回调放进 ref ⇒ `checkVolume` 闭包里读到的永远是最新值，
  //   同时不必把回调写进 `startListening` 的依赖（否则会重建流）。
  const callbacksRef = useRef({ onSpeechStart, onSpeechEnd, onLevel });
  callbacksRef.current = { onSpeechStart, onSpeechEnd, onLevel };

  const startListening = useCallback(async () => {
    // Prevent concurrent VAD sessions.
    // ⭐ plan 197 §30 —— 幂等 no-op，**不打日志**：多入口共用一个 useSTT 时
    //   （对话回合 / 听写 / 回落路径）重复 start 是正常竞态，warn 会在真机
    //   刷屏（取证：2026-12-26 截图 9+ 条「Already listening」连发）。
    if (audioContextRef.current) {
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const audioContext = new AudioContext({ sampleRate: 16000 });
      audioContextRef.current = audioContext;

      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.8;
      source.connect(analyser);
      analyserRef.current = analyser;

      setState((prev) => ({ ...prev, isListening: true, error: null, audioStream: stream }));

      // Start volume monitoring loop using time-domain data (RMS)
      const dataArray = new Uint8Array(analyser.fftSize);

      const checkVolume = () => {
        if (!analyserRef.current) return;

        analyserRef.current.getByteTimeDomainData(dataArray);

        // Calculate RMS (Root Mean Square) amplitude
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const x = (dataArray[i] - 128) / 128; // Normalize to -1..1
          sum += x * x;
        }
        const rms = Math.sqrt(sum / dataArray.length);

        // ⭐ v1.0.37 / plan 153 —— 电平走回调，不进 state（避免 60fps re-render）。
        callbacksRef.current.onLevel?.(rms);

        const isSpeech = rms > threshold;

        if (isSpeech && !speakingRef.current) {
          // Speech started
          speakingRef.current = true;
          speechStartTimeRef.current = Date.now();
          setState((prev) => ({ ...prev, isSpeaking: true }));
          if (silenceTimerRef.current) {
            clearTimeout(silenceTimerRef.current);
            silenceTimerRef.current = null;
          }
          const currentStream = streamRef.current;
          if (currentStream) {
            callbacksRef.current.onSpeechStart?.(currentStream);
          }
        } else if (!isSpeech && speakingRef.current) {
          // Potential speech end - wait for silence timeout
          if (!silenceTimerRef.current) {
            silenceTimerRef.current = setTimeout(() => {
              const speechDuration = Date.now() - speechStartTimeRef.current;
              speakingRef.current = false;
              setState((prev) => ({ ...prev, isSpeaking: false }));
              silenceTimerRef.current = null;
              // Only trigger onSpeechEnd if speech was long enough to avoid noise blips
              if (speechDuration >= minSpeechDurationMs) {
                callbacksRef.current.onSpeechEnd?.();
              }
            }, silenceTimeoutMs);
          }
        }

        rafRef.current = requestAnimationFrame(checkVolume);
      };

      rafRef.current = requestAnimationFrame(checkVolume);
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Failed to start VAD';
      setState({ isSpeaking: false, isListening: false, error, audioStream: null });
      throw new Error(error);
    }
  }, [threshold, silenceTimeoutMs, minSpeechDurationMs]);

  /**
   * ⭐ v1.0.37 / plan 152 —— 暴露当前正在使用的音频流。
   *
   * 为什么需要：录音器（`useAudioRecorder`）必须复用**同一条** MediaStream。
   * 再调一次 `getUserMedia` 会拿到另一条流 —— 在 macOS / Windows 上会变成
   * 「麦克风被独占两次」，第二路可能直接失败或音质变差。
   */
  const getStream = useCallback(() => streamRef.current, []);

  const stopListening = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    analyserRef.current = null;
    speakingRef.current = false;
    speechStartTimeRef.current = 0;
    setState({ isSpeaking: false, isListening: false, error: null, audioStream: null });
  }, []);

  useEffect(() => {
    return () => stopListening();
  }, [stopListening]);

  return {
    ...state,
    startListening,
    stopListening,
    getStream,
  };
}
