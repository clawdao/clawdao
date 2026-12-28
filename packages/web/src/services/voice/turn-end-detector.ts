/**
 * services/voice/turn-end-detector.ts —— 对话模式「停顿即说完」的**两段式回合结束确认**。
 *
 * ## 为什么不能「静音 900ms 就立刻发送」（2026-12-26 真机反馈）
 *
 * plan 197 §21 用 `VOICE_DIALOG_SILENCE_MS = 900` 在 VAD 静音后直接触发
 * `voiceTurn.finish()`，导致中文说话时**句内自然停顿**（思考、换气、逗号）
 * 被当成「说完了」⇒ 整段重转写只拿到半句话，发出去的是
 * 「你，等我说我。」「现在你可以用本机。」这类残缺文本，CEO 只能逐条猜测或追问
 * ⇒ 用户批注「断句太差，没有拿到完整信息就发送了，没有聊天感」。
 *
 * ## 修法（纯逻辑，不引入新模型）
 *
 * 把「一次静音 = 结束」拆成两段：
 *
 * | 阶段 | 时长 | 行为 |
 * |---|---|---|
 * | ① 停顿检测 | `VOICE_DIALOG_SILENCE_MS = 700ms`（由 `useVAD` 完成） | 只进入「待确认」，**不结束录音、不发送** |
 * | ② 续说确认 | `VOICE_DIALOG_CONFIRM_MS = 800ms`（本模块） | 用户在这段窗口里**重新开口 / 有新识别活动** ⇒ 立即取消待发送，继续同一回合；始终安静到期 ⇒ 才 `onTurnEnd()` ⇒ `finish()` |
 *
 * 这样既保留「一停顿就准备回答」的对话手感（而非对讲机手动点 ✓），
 * 又不会在用户还在组织下一句时把半句话发出去。整段重转写拿到的是**完整音频**，
 * 断句与标点由模型看全上下文一次给出。
 *
 * Web Speech 路径共用同一份确认窗口：第一条 `isFinal` 只是待确认，
 * 后续出现 interim（用户还在说）就取消，避免「final 一出炉就发」。
 *
 * ## 时长（plan 197 §32，用户 2026-12-26 拍板）
 *
 * `700ms + 800ms = 1.5s`：此前 900 + 1200 = 2.1s，接话偏慢；
 * 调短后句内停顿超过 1.5 秒仍可能被当作说完 —— 两段式机制不变，只改常量。
 */

/** ① 停顿检测阈值（毫秒）：与 `useVAD` 的 `silenceTimeoutMs` 对齐。 */
export const VOICE_DIALOG_SILENCE_MS = 700;

/** ② 续说确认窗口（毫秒）：给用户留出「顿一下继续说」的余量。 */
export const VOICE_DIALOG_CONFIRM_MS = 800;

export interface TurnEndDetectorOptions {
  /** 确认期满（期间用户没有续说）时调用：宿主通常是 `voiceTurn.finish()`。 */
  readonly onTurnEnd: () => void;
  /** 续说确认窗口；默认 `VOICE_DIALOG_CONFIRM_MS`。 */
  readonly confirmMs?: number;
}

export interface TurnEndDetector {
  /** 用户重新开口（VAD `onSpeechStart`）⇒ 取消待发送。 */
  onSpeechStart(): void;
  /** 停顿已达 `VOICE_DIALOG_SILENCE_MS` ⇒ 启动确认窗口。 */
  onPause(): void;
  /** Web Speech 产出一条 `isFinal` ⇒ 启动确认窗口（不清空已有窗口，重置计时）。 */
  onFinalText(): void;
  /** 用户仍有语音活动（Web Speech interim）⇒ 取消待发送。 */
  onSpeechActivity(): void;
  /** 宿主取消 / 停止聆听 ⇒ 清空计时器。 */
  cancel(): void;
  /** 是否正处于「等确认」窗口。 */
  isPending(): boolean;
}

/** 创建一次性回合结束检测器（由宿主每轮或常驻持有一个实例）。 */
export function createTurnEndDetector(options: TurnEndDetectorOptions): TurnEndDetector {
  const confirmMs = options.confirmMs ?? VOICE_DIALOG_CONFIRM_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;

  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending = false;
  };

  const arm = (): void => {
    cancel();
    pending = true;
    timer = setTimeout(() => {
      timer = null;
      pending = false;
      options.onTurnEnd();
    }, confirmMs);
  };

  return {
    onSpeechStart: cancel,
    onPause: arm,
    onFinalText: arm,
    onSpeechActivity: cancel,
    cancel,
    isPending: () => pending,
  };
}
