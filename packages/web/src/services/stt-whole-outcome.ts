/**
 * services/stt-whole-outcome.ts —— 「整段重转写」的结果 → 界面 / 播报层要的状态。
 *
 * ── 为什么单独成模块 ───────────────────────────────────────────────────────
 *
 * 1. `useSTT.ts` 卡在 800 行硬阈值（coding-standards §1）—— 与既有做法一致
 *    （`STTState` / 分段转写 / 错误文案都已经被抽出去），把**纯映射**抽到这里。
 * 2. 这段映射是**有分支的**（纯标点丢弃 / 体积超限 / 换用备选方案 / 失败兜底），
 *    抽出来才能直接单测，而不必起一个录音会话。
 *
 * 纯函数、零 DOM 依赖。
 */

import { isPunctuationOnly } from './stt-punctuation';

/** 整段重转写**成功**（含「超限直接兜底」这种没有真正发请求的成功）。 */
export interface WholeSuccessInput {
  /** 识别文本（超限兜底时 = 实时分段兜底文本）。 */
  text: string;
  /** 实际换用的备选方案标签（候选链降级时给出）。 */
  usedLabel?: string;
  /** `too-large` = 整段音频超过体积闸门，**没有发请求**。 */
  fallback?: 'too-large';
}

/** 整段重转写**失败**。 */
export interface WholeFailureInput {
  /** 实时分段兜底文本（没有任何分段时为空串）。 */
  fallbackText: string;
  /** `presentTranscriptionError` 给出的状态文案。 */
  statusMessage: string;
}

/** 映射结果。 */
export interface WholeOutcome {
  /**
   * 交给 `finalTranscript` 的最终文本。
   *
   * ⚠️ 纯标点 ⇒ 空串（SenseVoice 对纯噪声会输出一个孤零零的句号）。
   */
  finalTranscript: string;
  /** 录音条上的状态文案。 */
  statusMessage: string;
  /**
   * 需要告诉用户的话；`null` = **没有新话要说**（调用方保留原 notice）。
   */
  notice: string | null;
}

/** 整段重转写成功 ⇒ 状态。 */
export function resolveWholeSuccess(input: WholeSuccessInput): WholeOutcome {
  const meaningful = !isPunctuationOnly(input.text);
  return {
    finalTranscript: meaningful ? input.text : '',
    statusMessage: meaningful ? '' : '未检测到语音',
    notice:
      input.fallback === 'too-large'
        ? '录音较长，已直接采用实时识别文本（未做整段重转写）'
        : input.usedLabel
          ? `已切换到${input.usedLabel}完成识别`
          : null,
  };
}

/**
 * 整段重转写失败 ⇒ 状态。
 *
 * ⭐ 失败**不等于**用户说的话丢了：实时分段文本还在，用「实时文本 + 补标点」
 *   顶上来（宁可少断句，不造假断句）；错误本身照常上抛，用户知道发生过降级。
 */
export function resolveWholeFailure(input: WholeFailureInput): WholeOutcome {
  return {
    finalTranscript: input.fallbackText,
    statusMessage: input.statusMessage,
    notice: input.fallbackText ? '整段重转写失败，已采用实时识别文本' : null,
  };
}
