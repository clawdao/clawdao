/**
 * hooks/useAudioRecorder.ts — 录音 + **分段**能力
 *
 * v1.1: Added onStopRecord callback registration to avoid useEffect polling.
 *       Fixed leak where multiple startRecordingWithStream calls left old MediaRecorders running.
 *
 * ⭐ v1.0.37 / plan 153 —— 增加「**分段**」与「**整段**」两套取音频的方式。
 *
 * ## 为什么需要分段
 *
 * 用户 2026-11-26 的诉求（对照 DeepSeek 的 SenseVoice 体验）：
 * 「可以实时的，**一直说下去**，自动翻译文字并输入到输入框里」。
 * ⇒ 本地模型不是流式模型 ⇒ 只能靠「静音检测切段 → 逐段转写 → 逐段出字」来模拟。
 *
 * ## 为什么不能靠「停一次录一次」
 *
 * `MediaRecorder.stop()` 会**结束**录音 ⇒ 停了就录不到了。
 * ⇒ 正确做法：MediaRecorder **一直不停**，用「chunk 水位线」把音频切成若干段：
 *   - `markSegmentStart()`：记下当前水位线；
 *   - `takeSegmentBlob()`：取「水位线 → 现在」这一段，并把水位线推到末尾；
 *   - `stopRecording()`：真正结束，取**整段**。
 *
 * ⭐ 这样「用户点完成」时拿到的是**从第一句到最后一句的完整音频**
 *   ⇒ 可以用它做一次「整段重转写」⇒ 最终文字没有假断句（plan 153 §3）。
 */
import { useState, useCallback, useRef } from 'react';
import { findInitSegmentLength, hasContainerHeader } from '../services/stt-init-segment';

export interface AudioRecorderState {
  isRecording: boolean;
  audioBlob: Blob | null;
  error: string | null;
}

export type OnStopRecordCallback = (blob: Blob) => void | Promise<void>;

export function useAudioRecorder() {
  const [state, setState] = useState<AudioRecorderState>({
    isRecording: false,
    audioBlob: null,
    error: null,
  });

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const onStopCallbacksRef = useRef<Set<OnStopRecordCallback>>(new Set());
  // ⭐ v1.0.37 / plan 153 —— 段起点（水位线）。`chunksRef` 只增不减，
  //   所以「段」= `chunksRef.slice(mark)`。
  const segmentMarkRef = useRef(0);
  // ⭐ plan 197 §29 —— 回声窗口：门控开时记下起点，关门时把「起点 → 现在」
  //   的 chunk **物理删除**（CEO 播报期间录到的 TTS 回声不进分段、不进整段
  //   重转写）。用两点标记而不是单一水位线 ⇒ 门控开**之前**的用户语音保留。
  const echoWindowStartRef = useRef<number | null>(null);
  /** ⭐ plan 197 §31 —— 每个 chunk 的落盘时刻（与 `chunksRef` 下标平行），供关门时按「开口时刻」保留用户的话。 */
  const chunkTsRef = useRef<number[]>([]);
  // ⭐ 容器初始化段（第一个 chunk 里的容器头，**不含音频**）；懒解析一次。
  //   `null` = 认不出容器 / 解析失败 ⇒ 保持原行为（不加头）。
  const initBytesRef = useRef<Uint8Array | null>(null);
  const initResolvedRef = useRef(false);

  const onStopRecord = useCallback((callback: OnStopRecordCallback): (() => void) => {
    onStopCallbacksRef.current.add(callback);
    return () => {
      onStopCallbacksRef.current.delete(callback);
    };
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      await startRecordingWithStream(stream);
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Failed to start recording';
      setState({ isRecording: false, audioBlob: null, error });
    }
  }, []);

  const startRecordingWithStream = useCallback(async (stream: MediaStream) => {
    // Prevent concurrent recordings.
    // ⭐ plan 197 §30 —— 幂等 no-op，不打日志（重复 start 是正常竞态，warn 会刷屏）。
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      return;
    }
    try {

      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4',
      });

      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];
      chunkTsRef.current = [];
      // ⭐ 新会话 ⇒ 段水位线归零（整段 = 本次会话的全部音频）。
      segmentMarkRef.current = 0;
      echoWindowStartRef.current = null;
      // ⭐ 新会话 ⇒ 初始化段要重新解析（上一场的 chunk 不能拿来当这一场的头）。
      initBytesRef.current = null;
      initResolvedRef.current = false;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
          chunkTsRef.current.push(Date.now());
        }
      };

      mediaRecorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mediaRecorder.mimeType });
        setState((prev) => ({ ...prev, isRecording: false, audioBlob: blob }));
        // Notify all registered callbacks
        onStopCallbacksRef.current.forEach((cb) => {
          try {
            cb(blob);
          } catch (e) {
            console.error('[useAudioRecorder] onStopRecord callback error:', e);
          }
        });
      };

      mediaRecorder.onerror = () => {
        setState((prev) => ({ ...prev, isRecording: false, error: 'Recording error' }));
      };

      mediaRecorder.start(100); // Collect data every 100ms
      setState({ isRecording: true, audioBlob: null, error: null });
    } catch (e) {
      const error = e instanceof Error ? e.message : 'Failed to start recording';
      setState({ isRecording: false, audioBlob: null, error });
    }
  }, []);

  /**
   * 标记「下一段从这里开始」。
   *
   * ⭐ 只挪水位线，**不动录音** ⇒ MediaRecorder 一直在录 ⇒ 不会漏字。
   */
  const markSegmentStart = useCallback(() => {
    segmentMarkRef.current = chunksRef.current.length;
  }, []);

  /** 读一个 blob 的前 n 字节（读不了就返回 `null` ⇒ 调用方保持原行为）。 */
  const readHead = useCallback(async (blob: Blob, n: number): Promise<Uint8Array | null> => {
    try {
      return new Uint8Array(await blob.slice(0, n).arrayBuffer());
    } catch {
      return null;
    }
  }, []);

  /**
   * 懒解析「容器初始化段」：第一个 chunk 里第一个 Cluster / moof 之前的字节。
   *
   * ⭐ 为什么需要（实测）：`MediaRecorder` 的容器头**只写在第一个 chunk**，
   *   之后每个 chunk 是裸 Cluster（webm）/ moof+mdat（mp4）。本地 ASR 桥接用
   *   `ffmpeg -i` 解码 ⇒ **无头的段直接 `Invalid data`（exit 183）**
   *   ⇒ 实时出字从第二段起就断了。拼上初始化段后 ffmpeg 正常解码。
   */
  const resolveInitSegment = useCallback(async (): Promise<Uint8Array | null> => {
    if (initResolvedRef.current) return initBytesRef.current;
    initResolvedRef.current = true;
    const first = chunksRef.current[0];
    if (!first) return null;
    try {
      const bytes = new Uint8Array(await first.arrayBuffer());
      const length = findInitSegmentLength(bytes);
      // ⚠️ 只取「第一个 Cluster/moof 之前」的部分 ⇒ **不重复任何音频**。
      initBytesRef.current = length === null || length <= 0 ? null : bytes.slice(0, length);
    } catch {
      initBytesRef.current = null;
    }
    return initBytesRef.current;
  }, []);

  /**
   * 取「上一段标记 → 现在」这一段音频，并把水位线推到末尾。
   *
   * ⭐ 第 2 段起会**补上容器初始化段**（见 `resolveInitSegment`）；
   *   认不出容器时保持原行为（不加头）。
   *
   * @returns 这一段的音频（没有内容时返回 `null`）。
   */
  const takeSegmentBlob = useCallback(async (): Promise<Blob | null> => {
    // ⚠️ 水位线必须**同步**推进：等待期间再来一次切段也不会重复取同一段。
    const mark = segmentMarkRef.current;
    const slice = chunksRef.current.slice(mark);
    segmentMarkRef.current = chunksRef.current.length;
    if (slice.length === 0) return null;
    const mimeType = mediaRecorderRef.current?.mimeType || 'audio/webm';

    if (mark > 0) {
      const head = await readHead(slice[0], 8);
      // 段自己已经带容器头（不该发生，但认得出就绝不重复加）或读不出来 ⇒ 原样返回。
      if (head && !hasContainerHeader(head)) {
        const init = await resolveInitSegment();
        if (init && init.length > 0) {
          // ⚠️ `Uint8Array<ArrayBufferLike>` 与 lib.dom 的 `BlobPart`（要求
          //   `ArrayBufferView<ArrayBuffer>`）在 TS 5.7 下不兼容 ⇒ 这里显式转换；
          //   运行时就是普通字节数组。
          return new Blob([init as unknown as BlobPart, ...slice], { type: mimeType });
        }
      }
    }
    return new Blob(slice, { type: mimeType });
  }, [readHead, resolveInitSegment]);

  /**
   * 取**整段**音频（从会话开始到现在的全部 chunk）。
   *
   * ⭐ 用于「用户点完成后的整段重转写」⇒ 最终文字没有分段造成的假断句。
   */
  const takeAllBlob = useCallback((): Blob | null => {
    if (chunksRef.current.length === 0) return null;
    const mimeType = mediaRecorderRef.current?.mimeType || 'audio/webm';
    return new Blob(chunksRef.current, { type: mimeType });
  }, []);

  /**
   * ⭐ plan 197 §29 —— 回声门控的两个端点。
   *
   * - `markEchoWindowStart()`（门控开）：记下「从这里开始可能是回声」；
   * - `dropEchoWindow()`（门控关）：把「标记 → 现在」的 chunk **物理删除** ——
   *   CEO 播报期间麦克风保持开着（barge-in 需要），但录到的是 CEO 自己的
   *   声音，不删就会混进「整段重转写」污染最终文字。
   *
   * ⛔ `chunk 0` 永远保留：它装着容器初始化段（webm 头），删了之后实时分段
   *   会 ffmpeg 解码失败（plan 153 实测）；它最多含 ~100ms 回声，可接受。
   *   同理门控开**之前**的音频（用户自己的话）必然保留 —— 两点标记的意义。
   */
  const markEchoWindowStart = useCallback((): void => {
    echoWindowStartRef.current = chunksRef.current.length;
  }, []);

  const dropEchoWindow = useCallback((keepFromTs?: number): void => {
    const start = echoWindowStartRef.current;
    echoWindowStartRef.current = null;
    if (start === null) return;
    const from = Math.max(start, 1);
    const total = chunksRef.current.length;
    if (total <= from) return;
    // ⭐ plan 197 §31 —— barge-in 触发时传「开口时刻」：只删回声、**保留用户开口后的话**。
    //   修复前把「标记 → 现在」整段删掉 ⇒ 用户打断时说的前 ~500ms
    //   （持续大声的判定时间）一起被丢 ⇒ 「帮我查一下」变成「一下」。
    let end = total;
    if (keepFromTs !== undefined) {
      // 多留一个 chunk（100ms 粒度）的余量：开口判定本身有延迟，宁可多留一点回声也不切字。
      let i = from;
      while (i < total && chunkTsRef.current[i] !== undefined && chunkTsRef.current[i] + 100 < keepFromTs) i++;
      end = i;
    }
    if (end <= from) return;
    const removed = end - from;
    chunksRef.current.splice(from, removed);
    chunkTsRef.current.splice(from, removed);
    // 分段水位线跟着下标平移；不许越过删完后的末尾（退回去会把回声当下一段）。
    const mark = segmentMarkRef.current;
    segmentMarkRef.current = mark <= from ? mark : Math.max(from, mark - removed);
  }, []);

  /**
   * 停止录音。
   *
   * ⭐ v1.0.37 / plan 152 —— **返回是否真的停了一次录音**。
   *
   * 为什么需要返回值：调用方（`useSTT`）要用它决定「要不要进入『正在识别…』状态」。
   * 若录音器本来就没在跑，`MediaRecorder.stop()` 不会触发 `onstop`
   * ⇒ 转写回调也不会来 ⇒ 若调用方无条件置 `isProcessing=true`，界面会**永远**卡在
   * 「正在识别…」（用户看到的就是「后台一直有一个声音在执行」）。
   */
  const stopRecording = useCallback((): boolean => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      return true;
    }
    return false;
  }, []);

  const clearRecording = useCallback(() => {
    setState({ isRecording: false, audioBlob: null, error: null });
    chunksRef.current = [];
    chunkTsRef.current = [];
    segmentMarkRef.current = 0;
    echoWindowStartRef.current = null;
    initBytesRef.current = null;
    initResolvedRef.current = false;
  }, []);

  return {
    ...state,
    startRecording,
    startRecordingWithStream,
    stopRecording,
    clearRecording,
    markSegmentStart,
    takeSegmentBlob,
    takeAllBlob,
    markEchoWindowStart,
    dropEchoWindow,
    onStopRecord,
  };
}
