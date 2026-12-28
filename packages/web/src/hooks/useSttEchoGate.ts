/**
 * hooks/useSttEchoGate.ts —— **回声门控**：播报期间保持聆听 + 能量 barge-in
 * （plan 197 §29/§30，2026-12-26 用户真机反馈「无法打断 / 说完就结束」）。
 *
 * ## 背景（为什么需要它）
 *
 * 旧架构：`useSTT` 听到 `avatar:speak` 就**立刻关麦**（防回声），且注释明说
 * 「绝不自动恢复」⇒ 两个后果：
 *   1. CEO 播报期间麦克风是死的，用户**说话无法打断**（只能点「打断并说话」）；
 *   2. 播报结束会话就断了，用户必须重新点麦克风 —— 「对话」变成「一问一答」。
 *
 * ## 新机制（参考 opensky / tryvoice-oss 后的折中实现）
 *
 * - **门控期间不关麦**：MediaRecorder 与电平计照常跑，但 **VAD 事件全部忽略**
 *   （切段 / 续说确认都不触发）—— CEO 的声音不会被转写、也不会误触发发送；
 * - **关门即丢音频**：门控关闭（播完 / 被打断）时，把门控期间录到的音频整段
 *   丢弃（`dropEchoWindow`）⇒ 回声既不进实时分段、也不进「整段重转写」，
 *   最终文字不会被 CEO 说过的话污染；
 * - **自适应能量 barge-in**：门控期间电平**持续**超过门槛达 `BARGE_IN_SUSTAIN_MS`
 *   ⇒ 触发一次 `onBargeIn`（宿主停播报、麦克风继续录 —— 用户的话从触发点开始
 *   进入转写）。
 *
 * ## ⭐ 为什么要「自适应」门槛（§30，真机复验 0.35 固定门限打不断）
 *
 * `useVAD` 的电平是**裸 RMS（0..1）**：正常人说话一般只有 0.05~0.3，随麦克风
 * 增益 / AGC / 距离波动很大 —— 固定 0.35 在真机上**高于**很多用户的说话电平
 * ⇒ 永远打不断（2026-12-26 真机截图取证）。改为：
 *
 * ```
 * 门槛 = clamp(底噪估计 × BARGE_IN_FLOOR_RATIO, BARGE_IN_ABS_LEVEL, BARGE_IN_CEILING)
 * ```
 *
 * - 底噪估计：门控内**低于当前门槛**的电平做慢速 EMA —— AEC 残余回声会慢慢
 *   抬高门槛（防「CEO 自己打断自己」），安静环境门槛收敛到绝对下限 0.12；
 * - **暖机期**（`BARGE_IN_WARMUP_MS`）：门控刚开的前 800ms 不判打断 ——
 *   TTS 起音瞬态 / 回声爬升集中在这段时间；
 * - 误触发代价 = 播报被打断（音频同样被丢弃，无文字污染）；漏触发代价 =
 *   用户点一下按钮 —— 都可接受。
 *
 * ## 边界
 *
 * - 纯 ref 状态，零渲染开销；`useSTT` 在 800 行硬阈值边缘 ⇒ 独立成文件。
 * - 默认**关闭**（`keepListeningDuringSpeak` 不传 ⇒ `avatar:speak` 照旧关麦，
 *   听写 / 员工会话等所有既有调用方行为零变化）。
 */

import { useCallback, useRef } from 'react';

/** barge-in 绝对下限（0..1）：再安静的房间，真人说话也至少有这个量级。 */
export const BARGE_IN_ABS_LEVEL = 0.12;
/** 相对门限比例：门槛 = 底噪估计 × 3（AEC 残余回声会被底噪跟随消化）。 */
export const BARGE_IN_FLOOR_RATIO = 3;
/** barge-in 门限上限（0..1）：底噪再吵，门槛也不高于它（留出打断的可能）。 */
export const BARGE_IN_CEILING = 0.35;
/** 电平持续超过门槛多久才算「真人在说话」（防 TTS 瞬态 / 咳嗽误触发）。 */
export const BARGE_IN_SUSTAIN_MS = 500;
/** 门控刚开的暖机期：TTS 起音瞬态 / 回声爬升集中于此，不判打断。 */
export const BARGE_IN_WARMUP_MS = 800;
/** 底噪估计的 EMA 步长（只在低于门槛时跟随 ⇒ 回声爬升不影响判断）。 */
const FLOOR_EMA_ALPHA = 0.05;

/** `useSTT` 的 options ref（读最新的 `onBargeIn`）。 */
interface EchoGateDeps {
  optionsRef: React.RefObject<{
    onBargeIn?: () => void;
  }>;
  /** 门控开：标记回声窗口起点（来自 `useAudioRecorder().markEchoWindowStart`）。 */
  markEchoWindow: () => void;
  /**
   * 门控关：物理删除回声窗口（来自 `useAudioRecorder().dropEchoWindow`）。
   * 传入 `keepFromTs` 时保留该时刻之后的音频（barge-in 触发 ⇒ 用户已开口，§31）。
   */
  dropEcho: (keepFromTs?: number) => void;
}

/** 回声门控（见模块注释）。 */
export interface SttEchoGate {
  /** 播报门控开关（`useVoiceTurn` 在队列 `isSpeaking` 变化时调用）。 */
  setPlaybackGate(on: boolean): void;
  /** 门控是否开着（开着 ⇒ `avatar:speak` 不关麦）。 */
  isActive(): boolean;
  /** VAD 事件是否放行（门控期间忽略，防 CEO 声音被当用户输入）。 */
  allowVadEvents(): boolean;
  /** 每帧电平喂入：门控期间做持续大声检测。 */
  noteLevel(value: number): void;
}

export function useSttEchoGate(deps: EchoGateDeps): SttEchoGate {
  const gateRef = useRef(false);
  // 底噪估计：门控开时复位；门控内低于门槛的电平慢速跟随。
  const floorRef = useRef(0.02);
  const loudSinceRef = useRef(0);
  const gateOpenAtRef = useRef(0);
  const firedRef = useRef(false);
  /** ⭐ §31 —— barge-in 触发时的「开口时刻」：关门时据此保留用户开口后的话。 */
  const keepFromTsRef = useRef<number | null>(null);
  const markRef = useRef(deps.markEchoWindow);
  markRef.current = deps.markEchoWindow;
  const dropRef = useRef(deps.dropEcho);
  dropRef.current = deps.dropEcho;
  const optionsRef = deps.optionsRef;

  const setPlaybackGate = useCallback((on: boolean): void => {
    if (gateRef.current === on) return;
    gateRef.current = on;
    loudSinceRef.current = 0;
    firedRef.current = false;
    if (on) {
      // ⭐ 开门：记下回声窗口起点（开之前的音频是用户自己的话，保留），
      //   并复位底噪估计与暖机计时。
      markRef.current();
      floorRef.current = 0.02;
      gateOpenAtRef.current = Date.now();
      return;
    }
    // ⭐ 关门（播完 / 被打断）⇒ 门控期间录到的回声物理删除。
    //   barge-in 触发的打断：保留「开口时刻」之后的音频（用户正在说的话）。
    const keepFromTs = keepFromTsRef.current ?? undefined;
    keepFromTsRef.current = null;
    dropRef.current(keepFromTs);
  }, []);

  const noteLevel = useCallback((value: number): void => {
    if (!gateRef.current || firedRef.current) return;
    const threshold = Math.min(
      Math.max(floorRef.current * BARGE_IN_FLOOR_RATIO, BARGE_IN_ABS_LEVEL),
      BARGE_IN_CEILING,
    );
    if (value < threshold) {
      // ⭐ 底噪跟随：AEC 残余回声 / 环境噪声慢慢抬高门槛（防自打断）。
      floorRef.current += (value - floorRef.current) * FLOOR_EMA_ALPHA;
      loudSinceRef.current = 0;
      return;
    }
    // ⭐ 暖机期：TTS 起音瞬态 / 回声爬升，不判打断。
    if (Date.now() - gateOpenAtRef.current < BARGE_IN_WARMUP_MS) return;
    const now = Date.now();
    if (loudSinceRef.current === 0) {
      loudSinceRef.current = now;
      return;
    }
    if (now - loudSinceRef.current >= BARGE_IN_SUSTAIN_MS) {
      firedRef.current = true;
      // ⭐ 记下开口时刻：宿主停播 ⇒ 门控关 ⇒ 只删这之前的回声，不切掉用户开头的话。
      keepFromTsRef.current = loudSinceRef.current;
      loudSinceRef.current = 0;
      // ⭐ 触发日志：真机诊断「为什么（没）打断」的关键取证（§30）。
      console.info(
        `[useSTT] barge-in fired: level=${value.toFixed(3)} threshold=${threshold.toFixed(3)}`,
      );
      optionsRef.current?.onBargeIn?.();
    }
  }, [optionsRef]);

  return {
    setPlaybackGate,
    isActive: () => gateRef.current,
    allowVadEvents: () => !gateRef.current,
    noteLevel,
  };
}
