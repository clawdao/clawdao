/**
 * services/stt-segments.ts —— 语音分段的**拼接规整**
 * （v1.0.37 / plan 153）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 *
 * 本地模型不是流式模型 ⇒ 实时体验靠「静音切段 → 逐段转写 → 逐段出字」
 * （用户 2026-11-26：「可以实时的，一直说下去，自动翻译文字并输入到输入框里」）。
 *
 * ⭐ 但**逐段拼接**有个硬伤：模型给每一段都**各自**加了句末标点
 *   （SenseVoice 尤其明显），而切点常常落在**词与词之间** ⇒ 拼起来是
 *
 *   `当前的项目是openmotion这个声音。` + `识别是有问题的，你怎么能自动？`
 *   ⇒ `当前的项目是openmotion这个声音。识别是有问题的，你怎么能自动？`
 *
 *   中间那个句号是**假的**（用户 2026-11-26 截图里的 `「。当前的项目。是。」`
 *   同源）。
 *
 * ── 这里的规矩 ────────────────────────────────────────────────────────────
 *
 * 1. **段首标点一律去掉** —— 模型在段首补的标点是噪声
 *    （那个孤零零的 `。` 就是这么来的）。
 * 2. **段末句末标点（`。！？`）去掉** —— 下一段很可能就是这句话的后半句。
 *    ⇒ 实时阶段读起来是**连贯的一条流水文字**，句末标点由
 *      「完成时的整段重转写」一次性给出（那时模型看得到完整上下文）。
 * 3. **段内标点保留** —— 模型对**这一段内部**的韵律判断是可信的
 *    （「你怎么能自动提交呢」里的逗号就是对的）。
 *
 * ⇒ 纯函数、零 DOM 依赖 ⇒ 可单测。
 */

import { punctuateSegment } from './stt-punctuation';

/**
 * 句末标点（中文 + 英文）。
 *
 * ⭐ 含英文句号 `.`：英文段的模型输出同样会在段末补句号
 *   （`hello world.` ⇒ 下一段很可能续接 ⇒ 实时阶段不要它）。
 */
const TERMINAL_PUNCTUATION = /[。！？!?….]+$/;

/** 段首可能被模型补上的标点（中文 + 英文 + 引号）。 */
const LEADING_PUNCTUATION = /^[。，、；：,.;:!?…"'“”‘’（）()【】\[\]《》<>~～\-—]+/;

/**
 * 判断语言是不是中文（含繁体）—— 中文段间**直接相连**，英文用空格。
 */
function isChinese(language: string | undefined): boolean {
  if (!language) return true;
  return /^(zh|cmn)/i.test(language);
}

/**
 * 规整**一段**识别结果：去掉段首标点与段末句末标点。
 *
 * @param segment 一段识别结果（原始文本）。
 */
export function normalizeSpeechSegment(segment: string): string {
  let text = (segment ?? '').trim();
  if (!text) return '';
  // 段首标点：噪声（模型在段首补的）。
  text = text.replace(LEADING_PUNCTUATION, '').trim();
  // 段末句末标点：下一段很可能续接 ⇒ 实时阶段不要它。
  text = text.replace(TERMINAL_PUNCTUATION, '').trim();
  return text;
}

/**
 * 把多段识别结果拼成**一条连贯**的实时文字。
 *
 * @param segments 每个语音段的识别结果（按顺序）。
 * @param language BCP-47 语言标签（决定段间用不用空格）。
 */
export function joinSpeechSegments(segments: readonly string[], language?: string): string {
  const zh = isChinese(language);
  const parts = (segments ?? [])
    .map((s) => normalizeSpeechSegment(s))
    .filter((s) => s.length > 0);
  if (parts.length === 0) return '';
  return zh ? parts.join('') : parts.join(' ');
}

/**
 * 「整段重转写」的体积闸门（字节）。
 *
 * ⭐ 为什么要有闸门（真机故障模式）：
 *   1. 本地 ASR 走 Tauri HTTP Proxy，`transcribeWithFunASRLocal` 把整个 blob
 *      `Array.from()` 成**数字数组**再过 IPC ⇒ 体积随录音时长线性膨胀，
 *      长录音会直接拖垮 IPC（几 MB 音频 ⇒ 十几 MB JSON）。
 *   2. 桥接注释里记的真实故障：`peer disconnected` = 模型进程 OOM
 *      （"audio blob too large for the model under the current memory budget"）。
 *
 * ⇒ 超过闸门就**不发这个注定失败的请求**，直接用实时文本兜底（见
 *   `buildFallbackTranscript`）—— 宁可标点粗糙，也不能把用户说的一整段弄丢。
 *
 * 8MB ≈ opus 32~128kbps 下 8~30 分钟连续语音；正常语音输入远低于它。
 */
export const WHOLE_TRANSCRIBE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 整段音频是否大到不该再发「整段重转写」请求。
 *
 * @param bytes 整段音频字节数。
 * @param maxBytes 闸门（默认 `WHOLE_TRANSCRIBE_MAX_BYTES`）。
 */
export function isWholeTranscribeTooLarge(
  bytes: number,
  maxBytes: number = WHOLE_TRANSCRIBE_MAX_BYTES,
): boolean {
  if (!Number.isFinite(bytes) || bytes < 0) return false;
  return bytes > maxBytes;
}

/**
 * 整段重转写**没做成**（超限 / 失败）时的兜底文本。
 *
 * ⭐ 为什么不直接用 `joinSpeechSegments` 的结果：
 *   实时拼接为了不造假断句，把每段末尾的句末标点**全剥掉了**
 *   ⇒ 兜底文本会是一条**完全没有句读**的流水文字（断句不自然）。
 *
 * ⇒ 这里在「不造假断句」的前提下把标点补回来：
 *   先按实时规矩拼接（去段首噪声标点 + 去段末假句号），
 *   再走 `punctuateSegment`（连接词前补逗号 + 末尾补一个句末标点）。
 *
 * 结论：宁可**少**断句，也不造**假**断句 —— 段内的逗号是模型自己给的，可信。
 *
 * @param segments 本次会话累积的**原始**分段识别结果。
 * @param language BCP-47 语言标签。
 */
export function buildFallbackTranscript(
  segments: readonly string[],
  language?: string,
): string {
  const joined = joinSpeechSegments(segments, language);
  if (!joined) return '';
  return punctuateSegment(joined, language);
}
