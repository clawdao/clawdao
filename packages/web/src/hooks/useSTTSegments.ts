/**
 * hooks/useSTTSegments.ts —— **实时分段**的转写与拼接
 * （v1.0.37 / plan 153）。
 *
 * ## 为什么单独成文件
 *
 * `useSTT.ts` 在 plan 153 之后超过了 800 行的硬阈值（coding-standards §1）。
 * 而「分段转写」是**独立于 STT 状态机**的一块职责：
 *   - 转写**候选链**（本地挂了 → 云端）；
 *   - 转写**串行队列**（段转写与整段重转写不能并发打同一个服务）；
 *   - 实时文本的**分段累积与拼接规整**。
 * ⇒ 按职责拆到这里，`useSTT` 只负责「什么时候切段 / 什么时候停」。
 *
 * ## 实时拼接的规矩（`services/stt-segments.ts`）
 *
 * 模型给**每一段**都加了句末标点，而切点常落在词中间 ⇒ 直接拼会出现
 * 「这个声音。识别是有问题的」这种**假句子**（用户 2026-11-26 截图同源）。
 * ⇒ 段首噪声标点去掉、段末假句号去掉、段内标点保留。
 */
import { useCallback, useRef } from 'react';

import { transcribe, type STTOptions } from '../services/stt';
import { isPunctuationOnly } from '../services/stt-punctuation';
import {
  joinSpeechSegments,
  buildFallbackTranscript,
  isWholeTranscribeTooLarge,
} from '../services/stt-segments';

export interface UseSTTSegmentsOptions {
  /**
   * 取「当前实际生效」的 options（**降级后的真相源**）。
   *
   * ⚠️ 必须是**稳定**的引用（`useCallback([])` + 内部读 ref）⇒
   *   否则每次渲染都会重建本 hook 的回调。
   */
  getActiveOptions: () => STTOptions;
}

export interface STTSegmentsApi {
  /** 转写**一段**并把它并进实时文本；返回拼接后的实时文本。 */
  transcribeSegment: (blob: Blob) => Promise<string>;
  /**
   * 整段重转写（用户点「✓ 完成」时用）。
   *
   * ⭐ 整段音频超过体积闸门时**不发请求**，直接返回实时文本兜底
   *   （`fallback: 'too-large'`）—— 见 `WHOLE_TRANSCRIBE_MAX_BYTES` 的 WHY。
   */
  transcribeWhole: (
    blob: Blob,
  ) => Promise<{ text: string; usedLabel?: string; fallback?: 'too-large' }>;
  /** 清空本次会话累积的分段（开始新会话时调用）。 */
  reset: () => void;
  /** 本次会话累积的实时文本。 */
  currentLiveText: () => string;
  /**
   * 整段重转写**没做成**时的兜底文本（实时分段 + 补标点，不造假断句）。
   *
   * ⭐ 失败时用它顶替「完全没标点的流水文字」⇒ 断句仍然自然。
   */
  fallbackText: () => string;
}

export function useSTTSegments(options: UseSTTSegmentsOptions): STTSegmentsApi {
  const getActiveOptionsRef = useRef(options.getActiveOptions);
  getActiveOptionsRef.current = options.getActiveOptions;

  // 本次会话累积的**实时分段**（用于拼成连贯的实时文字）。
  const liveSegmentsRef = useRef<string[]>([]);
  // 转写**串行队列**：段转写与「整段重转写」可能几乎同时到达
  // ⇒ 两个并发请求打同一个本地服务 ⇒ 结果乱序 / 服务被打爆。
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());

  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = queueRef.current.then(task, task);
    queueRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }, []);

  /**
   * 转写**候选链**（实际生效的方案 + 备选）。
   *
   * ⭐ **只留能吃 blob 的** —— 浏览器默认（Web Speech API）自己出文字，
   *   没有「拿 blob 去转写」这条路（它已经在流式地出字了）。
   */
  const transcribeWithChain = useCallback(
    async (blob: Blob): Promise<{ text: string; usedLabel?: string }> => {
      const active = getActiveOptionsRef.current();
      const chain = [active, ...(active.fallbacks ?? [])].filter(
        (o) => o.provider !== 'web-speech-api',
      );
      let lastError: unknown = null;
      let text = '';
      let usedLabel: string | undefined;
      for (const candidate of chain) {
        try {
          text = await transcribe(blob, candidate);
          usedLabel =
            candidate === active
              ? undefined
              : (candidate as { label?: string }).label ?? candidate.provider;
          lastError = null;
          break;
        } catch (e) {
          // ⚠️ **不直接抛**：换下一个候选再试（同一段音频，不重录）。
          lastError = e;
          console.warn(
            '[useSTT] Transcription failed for provider',
            candidate.provider,
            e instanceof Error ? e.message : e,
          );
        }
      }
      if (lastError) throw lastError;
      return { text, usedLabel };
    },
    [],
  );

  const currentLiveText = useCallback(() => {
    const language = getActiveOptionsRef.current().language;
    return joinSpeechSegments(liveSegmentsRef.current, language);
  }, []);

  const transcribeSegment = useCallback(
    async (blob: Blob): Promise<string> => {
      const { text } = await enqueue(() => transcribeWithChain(blob));
      // ⭐ 纯标点的结果（模型对纯噪声的输出）直接丢掉。
      if (text && !isPunctuationOnly(text)) {
        liveSegmentsRef.current.push(text);
      }
      return currentLiveText();
    },
    [enqueue, transcribeWithChain, currentLiveText],
  );

  const transcribeWhole = useCallback(
    async (
      blob: Blob,
    ): Promise<{ text: string; usedLabel?: string; fallback?: 'too-large' }> => {
      // ⭐ 体积闸门：超限就不发这个注定失败的请求（IPC 数组膨胀 / 模型 OOM），
      //   直接用实时文本兜底 —— 保住「用户说的一整段都在」。
      if (isWholeTranscribeTooLarge(blob.size)) {
        const language = getActiveOptionsRef.current().language;
        console.warn(
          '[useSTT] Whole audio too large for re-transcription —',
          blob.size,
          'bytes; falling back to live segments',
        );
        return {
          text: buildFallbackTranscript(liveSegmentsRef.current, language),
          fallback: 'too-large',
        };
      }
      return enqueue(() => transcribeWithChain(blob));
    },
    [enqueue, transcribeWithChain],
  );

  const fallbackText = useCallback(() => {
    const language = getActiveOptionsRef.current().language;
    return buildFallbackTranscript(liveSegmentsRef.current, language);
  }, []);

  const reset = useCallback(() => {
    liveSegmentsRef.current = [];
  }, []);

  return { transcribeSegment, transcribeWhole, reset, currentLiveText, fallbackText };
}
