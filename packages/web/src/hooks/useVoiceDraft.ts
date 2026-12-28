/**
 * hooks/useVoiceDraft.ts — v1.0.33-fix（语音输入直写输入框）
 *
 * 用户实测反馈（2026-10-22，CEO 对话页 / 员工会话页）：
 *   「语音输入有问题，不能直接将语音识别的文字输入到输入框里，怪怪的」
 *
 * 改之前的实际行为（三处叠加，缺一不可）：
 *
 *   1. **临时识别文字渲染在输入框外面** —— `ceo-chat.tsx` /
 *      `SessionPanel/index.tsx` 在输入框**下面**单独渲染了一行斜体小字
 *      （`stt.interimTranscript`）。用户看着像「识别出来了，但没进框」。
 *
 *   2. **最终文字要等会话结束才进框** —— 两个宿主各自的 effect 条件是
 *      `if (stt.isListening || stt.isProcessing) return;`，也就是**必须
 *      先停止录音**，识别结果才会被追加进输入框。用户全程看着输入框是空的。
 *
 *   3. **说话结尾的几个字会丢** —— `useSTT.stopWebSpeech` 先把
 *      `interimTranscript` 清空，紧接着浏览器才触发 `onend`；`onend` 里
 *      的兜底 `finalTranscript || prev.interimTranscript` 读到的已经是
 *      空串 ⇒ 最后一段没被定稿的话直接消失。
 *
 * 本 hook 把这三件事一次解决：
 *
 *   - **实时显示**：`displayValue` = 输入框已有文字 + 还没提交的识别文字
 *     （已定稿的增量 + 当前临时识别）。它直接交给 `<ChatInput value=… />`
 *     ⇒ 识别文字**就显示在输入框里**，边说边出。
 *
 *   - **收尾提交**：会话结束（不聆听、不处理中）时，把 `transcript` 里
 *     还没进框的部分**追加**进输入框（函数式更新 ⇒ 不会覆盖用户手敲的
 *     文字），并记下已提交长度，避免重复追加。
 *
 *   - **不丢结尾**：配合 `useSTT` 的收尾改造（onend 才是「会话结束」的
 *     信号，且会把最后一段 interim 并进 transcript），说话结尾那几个字
 *     会跟着一起进框。
 *
 * 为什么语音进行中输入框要只读（`isVoiceActive`）：
 *   识别文字是「挂在已有文字后面」的增量。如果用户在聆听期间手敲，
 *   `onChange` 拿到的值会同时包含「已有文字 + 识别文字」，再和待显示的
 *   增量相加就会**重复一遍**。只读是最省事也最不容易出错的收口 ——
 *   停止聆听后文字立刻变成普通可编辑文本。
 */
import { useEffect, useRef } from 'react';

export interface VoiceDraftStt {
  /** 已定稿（final）的识别文字 —— 会话内单调增长，下一场会话清零。 */
  transcript: string;
  /** 当前还没定稿的临时识别文字。 */
  interimTranscript: string;
  /** 正在录音。 */
  isListening: boolean;
  /** 正在转写（API 型 provider 的转写窗口）。 */
  isProcessing: boolean;
}

export interface VoiceDraftOptions {
  /** `useSTT()` 的返回（只需要这四个字段）。 */
  stt: VoiceDraftStt;
  /** 输入框当前真实值。 */
  value: string;
  /** 写回输入框。必须支持函数式更新（`useChatDraft.setDraft` 支持）。 */
  onChange: (next: string | ((prev: string) => string)) => void;
  /**
   * ⭐ plan 197 §33 —— 会话结束后是否把识别文字**追加进输入框**（默认 `true` = 听写语义）。
   *
   * 对话模式（自动发送）必须传 `false`：识别文字已经被 `useVoiceTurn` 发给了 CEO，
   * 再追加进输入框就是「你说的话又回到输入框里」—— 用户一按发送就重复发一遍，
   * 而且草稿会持久化进 localStorage，下一轮还在那里。
   * 聆听过程中的实时显示（`displayValue`）不受影响（照样边说边出字）。
   */
  commitOnEnd?: boolean;
}

export interface VoiceDraftResult {
  /**
   * 传给输入框的显示值 = 已有文字 + 还没提交的识别文字。
   * 语音进行中它是实时增长的；会话结束后它等于输入框的真实值。
   */
  displayValue: string;
  /** 语音进行中（输入框应只读、发送按钮禁用）。 */
  isVoiceActive: boolean;
}

export function useVoiceDraft({
  stt,
  value,
  onChange,
  commitOnEnd = true,
}: VoiceDraftOptions): VoiceDraftResult {
  // 已经并进 `value` 的 transcript 长度。会话内单调增长；
  // 下一场会话开始（transcript 被清零）时归零。
  const committedLenRef = useRef(0);

  const commitOnEndRef = useRef(commitOnEnd);
  commitOnEndRef.current = commitOnEnd;

  // ── 新一场会话开始（transcript 被清零）⇒ 记账归零 ──────────────────
  //
  // ⚠️ 这个 effect **不能**跟着 `isListening` 提前 return：新会话开始时
  // `isListening` 通常已经是 true，若在这里 return，committedLen 会停留在
  // 上一场的长度 ⇒ 新一场的文字会被当成「已经提交过」而**再也不进框**。
  // （这条是被 useVoiceDraft.test.ts 的「新会话之后新文字仍能进框」用例抓出来的。）
  useEffect(() => {
    if (!stt.transcript) committedLenRef.current = 0;
  }, [stt.transcript]);

  // ── 会话结束：把识别到的文字真正写进输入框 ──────────────────────────
  useEffect(() => {
    // 还在听 / 还在转写 ⇒ 先不提交，实时显示由下面的 displayValue 负责。
    if (stt.isListening || stt.isProcessing) return;

    const all = stt.transcript || '';
    if (!all) return; // 这一场没识别到文字
    if (all.length <= committedLenRef.current) return; // 已经并进去了

    const delta = all.slice(committedLenRef.current);
    committedLenRef.current = all.length;
    // ⭐ §33 —— 对话模式（自动发送）：文字已经发给 CEO 了 ⇒ 只推进记账（把它从
    //   输入框的「待提交」里去掉），**不写回输入框**。
    if (!commitOnEndRef.current) return;
    // 函数式更新：追加到**最新**的输入框内容上，而不是 effect 调度那一刻
    // 的快照 —— 用户手敲的文字不会被覆盖。
    onChange((prev) => (prev ? prev + delta : delta));
  }, [stt.transcript, stt.isListening, stt.isProcessing, onChange]);

  // ── 实时显示：还没并进 value 的那部分 ──────────────────────────────
  // `transcript` 只增不减 ⇒ 按长度切增量是安全的。
  // ⭐ §33 —— `commitOnEnd=false`（对白模式自动发送）：会话结束后文字已经发给 CEO
  //   了 ⇒ 不能再铺在输入框里（否则用户一按发送就重发一遇）。
  const sessionActive = stt.isListening || stt.isProcessing;
  const pendingFinal =
    commitOnEnd || sessionActive ? stt.transcript.slice(committedLenRef.current) : '';
  const pending = pendingFinal + stt.interimTranscript;
  const displayValue = pending ? value + pending : value;

  return { displayValue, isVoiceActive: stt.isListening };
}

export default useVoiceDraft;
