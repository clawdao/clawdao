/**
 * components/common/ChatInputActions.tsx — v1.0.27 收尾批 v7
 *
 * 会话输入条的右侧按钮集群。两个窗口共用：
 *   - MainStage 左列的 CeoChat（CEO 视角）
 *   - App.tsx activeView='stage' 时的 SessionPanel（员工视角）
 *
 * ⭐ **v1.0.34 / plan 094 W2 —— 工具条瘦身**（用户 2026-11-06 批注 ②
 * 「把这些按钮收进『+更多』」）：
 *   批注前这里直接渲染 **📎 上传 / 📁 上传文件夹 / 🧠思考 / 🔓授权 / ＋更多 / 🎙mic**
 *   6 个元素，把工具条挤成一排；而「＋更多」里只有「目标 / 浏览器操控」2 项
 *   —— 常用的上传与思考反而在外面。
 *   ⇒ 现在本组件只负责 **「＋更多」按钮 + 麦克风**，
 *     上传 / 思考 / 授权 / 目标 / 浏览器操控 全部收进
 *     `<ChatInputMoreMenu />`（**独立文件**，避免本文件撞长度守门）。
 *   ⇒ **props 一字未改**（两个调用点都无需改）—— 只是渲染位置变了。
 *
 * v1.0.27 v7 设计（用户反馈后精简）：
 *   1. 📎  上传文件 / 图片          ⇢ 现已移入「＋更多」
 *   2. 🧠  思考                    ⇢ 现已移入「＋更多」⇒ **v1.0.35 再移出「＋更多」**
 *                                     （统一到「模型选择」里 ⇒ 只剩一个落点）
 *   3. 🔓  授权                    ⇢ 现已移入「＋更多」
 *   4. 🎙  mic                     ⇢ **仍在本组件**
 *
 * ⭐ **v1.0.35 / plan 133 —— 「思考」彻底移出本组件**（用户 2026-11-19 批注③）：
 *   「删除 更多 按钮里的『思考』选择按钮，**因为在模型选择里已经有了**」。
 *   ⇒ 思考档位**只剩一个落点**：模型 chip 打开的 `ModelPickerPopover`（effort 区）。
 *   ⇒ 本组件不再持有 `thinkingLevel` / `onChangeThinkingLevel`
 *   ⇒ 也顺带**消灭了「两份档位表」**（本文件曾经的 `THINK_LEVELS`
 *     vs 弹窗里的 `EFFORT_LEVELS` —— 违反单一机制，coding-standards §10）。
 *
 * 删除项（v6 → v7）：
 *   - 工具+ 按钮（重复 CapabilityDropdown / PluginsPopover）
 *   - 模型 dropdown（跟"以员工为准" 跟员工 chip 重复，模型已选后改由 centerToolbar 模型 chip 显示）
 *   - 「…」more 按钮 + 4 项 popover（重复 / 体验差）
 *   - 4 个 popover 组件（PluginsPopover/ModelPickerPopover/GoalPickerPopover/McpCenterPopover 整批删）
 *
 * 数据源：
 *   - L1 model default / L2 employee chatParams → 通过 sessionSlice / ceoChat.slice 注入
 *   - L3 per-call (skill) → onCommand
 *
 * ⚠️ Δ183 更正：这里原来还列了第四条
 *   「L4 per-session override → sessionSlice.chatParamsOverride（"以本会话为准" toggle）」——
 *   **那不是本组件的数据源**：`chatParamsOverride` 既没有 UI，
 *   写它的 action 也从未被 dispatch（`resolveChatParams` 的 L4 无生产喂入点）。
 *   上面「删除项」里的**模型 dropdown 已被删**，正好说明
 *   「以员工为准 / 以本会话为准」这组对照在 UI 上**本来就没有留下落点**。
 *   真相见 `store/sessionSlice.ts` 同名字段注释。
 *
 * ⚠️ **模型下拉不在本组件里**（2026-11-06 用户拍板改口径，plan 094 §4.1）：
 *   模型下拉由宿主（`stage/components/ceo-chat.tsx`）挂在 composer 的
 *   `rightToolbar` 上，用的是**共用**的 `ModelPickerPopover`
 *   ⇒ 输入区里模型选择器**有且只有一份实现**。
 *   （本文件里**不许**出现 `<ModelPicker` / `<ModelPickerPopover`。）
 */
import React, { useEffect, useRef } from 'react';
// v1.0.29-pi follow-up — surface STT errors as an AntD toast
// instead of an inline red line under the mic button. The user
// explicitly asked for a 弹窗 (dialog/toast), not inline text;
// `message.error` renders a top-of-window toast that auto-dismisses
// and stacks cleanly across repeated clicks.
import { message } from 'antd';
import { ChatInputMoreMenu } from './ChatInputMoreMenu';

export interface ChatInputActionsStt {
  isListening: boolean;
  isProcessing: boolean;
  startListening: () => void;
  stopListening: () => void;
  // v1.0.29-pi follow-up — surface STT errors near the mic button.
  // `useSTT` already exposes `error` / `statusMessage`; we forward
  // them so users see *why* the mic didn't react instead of a silent
  // no-op. Both fields are optional for back-compat with hosts that
  // pre-date this change (they just render the mic as before).
  error?: string | null;
  statusMessage?: string;
  /**
   * ⭐ v1.0.34 / plan 097 —— **非错误**的提示。
   *
   * 典型内容：「本地语音识别服务未启动，已自动切换到浏览器语音识别」。
   * ⇒ 与 `error` 分开走 info 样式：用户看到的是「**发生了什么 + 换成了什么**」，
   *   而不是一句吓人的红色报错（其实麦克风现在是好的）。
   */
  notice?: string | null;
}

/**
 * 🎙 麦克风按钮（**唯一一份实现**）。
 *
 * ⭐ 为什么抽出来：CEO 页现在把「听写 / 对话」收敛成**一个麦克风 + 模式开关**
 * （用户 2026-12-25：「两个按钮的设计，不太好」）。对话模式点它要走语音回合
 * （`onClick` 覆盖），听写模式仍是原来的听写行为 —— 两种模式**共用同一个按钮**，
 * 所以图标 / 样式 / 无障碍标签只留这一份（coding-standards §10 单一机制）。
 */
export interface VoiceMicButtonProps {
  /** 听写状态源。传了就用默认行为（点一下开始 / 再点一下停止）。 */
  stt?: Pick<ChatInputActionsStt, 'isListening' | 'isProcessing' | 'startListening' | 'stopListening'>;
  /** 覆盖点击行为（对话模式：进语音回合，而不是听写）。 */
  onClick?: () => void;
  /** 覆盖「正在聆听」高亮（不传则读 `stt.isListening`）。 */
  active?: boolean;
  /** 覆盖忙碌（转圈）态（不传则读 `stt.isProcessing`）。 */
  busy?: boolean;
  /** 禁用（CEO 回合进行中时不允许开新回合）。 */
  disabled?: boolean;
  /** Tooltip（不传则用 `labels` 或默认「开启语音 / 关闭语音」）。 */
  title?: string;
  /** 无障碍标签（不传则同 `title`）。 */
  ariaLabel?: string;
  /** 默认 tooltip 字符串。 */
  labels?: { startVoice?: string; stopVoice?: string };
}

export function VoiceMicButton({
  stt,
  onClick,
  active,
  busy,
  disabled,
  title,
  ariaLabel,
  labels,
}: VoiceMicButtonProps): React.ReactElement {
  const listening = active ?? stt?.isListening ?? false;
  const processing = busy ?? stt?.isProcessing ?? false;
  const startTitle = labels?.startVoice ?? '开启语音';
  const stopTitle = labels?.stopVoice ?? '关闭语音';
  const tip = title ?? (listening ? stopTitle : startTitle);

  return (
    <button
      type="button"
      onClick={() => {
        if (onClick) {
          onClick();
          return;
        }
        if (stt) (stt.isListening ? stt.stopListening() : stt.startListening());
      }}
      disabled={disabled}
      className={`${ICON_BUTTON} ${
        listening ? 'bg-red-500/20 text-red-400 animate-pulse' : ''
      } disabled:opacity-50`}
      title={tip}
      aria-label={ariaLabel ?? tip}
    >
      {processing ? (
        <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      ) : (
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="w-4 h-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" y1="19" x2="12" y2="23" />
          <line x1="8" y1="23" x2="16" y2="23" />
        </svg>
      )}
    </button>
  );
}

export interface ChatInputActionsProps {
  /** Paperclip onClick — typically `pickFiles` from `useAttachmentPicker`. */
  onPickFiles: () => void;
  /**
   * v1.0.30 — folder picker。Tauri-only。`useAttachmentPicker.pickFolder`。
   * 不传则「＋更多」里不渲染「上传整个文件夹」（向后兼容 hosts 还没升级 hook 的情况）。
   */
  onPickFolder?: () => void;
  /** Disable the paperclip while a request is in flight. */
  disabled?: boolean;
  /** Mic listening/processing controls — usually the return of `useSTT()`. */
  stt: ChatInputActionsStt;
  /**
   * ⭐ 替换内置 🎙 的自定义入口（CEO 页传「模式开关 + 麦克风」）。
   *
   * 不传 ⇒ 行为与从前完全一样（内置 🎙 = 听写），员工会话页不受影响。
   * 传了 ⇒ 由宿主负责麦克风的全部交互（单一机制：这里**不再**渲染第二个麦克风）。
   */
  micSlot?: React.ReactNode;

  // ── v1.0.27-pi follow-up — 始终授权（🔓）──
  /** 始终授权 toggle 状态。 */
  alwaysApproveOn?: boolean;
  /** 始终授权 toggle 点击。 */
  onToggleAlwaysApprove?: () => void;

  // ── v1.0.27 v7.5 — 「目标」在「＋更多」popover 里 ──
  /** 目标状态（active goal 存在 = true）。 */
  goalOn?: boolean;
  /** 「目标」点击 — host 复用输入框进目标模式（不弹模态）；popover 自动关。 */
  onOpenGoalMode?: () => void;
  /** v1.0.27 v7.7 — 清除目标（CEO 视角在「＋更多」里暴露「清除」入口，
   *  因为 CEO 视角没有 ActiveGoalStatusLine 渲染）。
   *  走 goalSlice.clearGoal thunk，目标不存在时父组件不传此 prop。 */
  onClearGoal?: () => void;
  /** 浏览器操控 toggle 状态。 */
  browserOn?: boolean;
  /** 浏览器操控 toggle 点击 — host 写回 slice。 */
  onToggleBrowser?: () => void;
  /** ⭐ plan 197 §24 —— 电脑操控 toggle 状态。 */
  computerOn?: boolean;
  /** ⭐ 电脑操控 toggle 点击 — host 写回 slice。 */
  onToggleComputer?: () => void;
  /** ⭐ 电脑操控副标题（权限 / 平台提示）。 */
  computerHint?: string;

  /** Tooltip 字符串。Defaults to Chinese. */
  labels?: {
    upload?: string;
    uploadFolder?: string;
    startVoice?: string;
    stopVoice?: string;
  };
}

const ICON_BUTTON =
  'w-8 h-8 rounded-full flex items-center justify-center transition-colors text-claude-textSecondary hover:text-claude-text';

/**
 * v1.0.34 / plan 094 W2 —— **「＋更多」按钮 + 🎙 mic**。
 * 上传 / 授权 / 目标 / 浏览器操控 / 电脑操控 已全部收进 `<ChatInputMoreMenu />`。
 *
 * ⭐ v1.0.35 / plan 133 —— **「思考」已移出本组件**（用户 2026-11-19 批注③）：
 *   思考档位现在**只在「模型选择」里**（`ModelPickerPopover` 的 effort 区）
 *   ⇒ 本组件不再持有 thinkingLevel / onChangeThinkingLevel
 *   ⇒ 也顺带消灭了「两份档位表」（这里的 THINK_LEVELS vs 弹窗里的 EFFORT_LEVELS）。
 */
export const ChatInputActions: React.FC<ChatInputActionsProps> = ({
  onPickFiles,
  onPickFolder,
  disabled,
  stt,
  micSlot,
  alwaysApproveOn = false,
  onToggleAlwaysApprove,
  goalOn = false,
  onOpenGoalMode,
  onClearGoal,
  browserOn = false,
  onToggleBrowser,
  computerOn = false,
  onToggleComputer,
  computerHint,
  labels,
}) => {
  // v1.0.29-pi follow-up — surface STT errors as an AntD toast on
  // every `null → string` transition. We track the *previous* error
  // in a ref rather than firing on every render so:
  //   1. The toast doesn't re-fire while the error field stays the
  //      same value across re-renders (e.g. parent re-renders for
  //      unrelated reasons).
  //   2. The toast DOES fire the next time `useSTT` sets a fresh
  //      error (e.g. user retries after a failed permission grant).
  // `useSTT.startWebSpeech` now early-returns with a populated
  // `error` field instead of `throw`ing, so the hook's React state
  // commits cleanly and we observe the transition here. The toast
  // uses the `message` API's default 3s auto-dismiss so it stays
  // out of the user's way for routine `recognition` errors.
  const [messageApi, contextHolder] = message.useMessage();
  const lastShownErrorRef = useRef<string | null>(null);
  const lastShownNoticeRef = useRef<string | null>(null);
  useEffect(() => {
    const next = stt.error ?? null;
    if (next && next !== lastShownErrorRef.current) {
      messageApi.error({
        content: next,
        duration: 5,
        // Top-center keeps it close to the chat area (where the user
        // is looking) and away from the Tauri title bar / window
        // controls where the default top-right position would clip
        // on macOS traffic-light mode.
        style: { marginTop: '20vh' },
      });
      lastShownErrorRef.current = next;
    } else if (!next) {
      // Clear the gate so a re-occurrence of the same error message
      // (e.g. user fixed the permission and then revoked it again)
      // re-fires the toast.
      lastShownErrorRef.current = null;
    }
  }, [stt.error, messageApi]);

  // ⭐ v1.0.34 / plan 097 —— 降级提示走 **info** 样式。
  //
  // ⭐ 为什么与 `error` 分开：降级**不是故障** —— 麦克风现在是好的，
  //   只是「换了个识别方式」。用红色报错会让用户以为功能坏了。
  useEffect(() => {
    const next = stt.notice ?? null;
    if (next && next !== lastShownNoticeRef.current) {
      messageApi.info({ content: next, duration: 4, style: { marginTop: '20vh' } });
      lastShownNoticeRef.current = next;
    } else if (!next) {
      lastShownNoticeRef.current = null;
    }
  }, [stt.notice, messageApi]);

  return (
    <>
      {/*
        v1.0.29-pi — AntD `message.useMessage()` contextHolder. The
        toast container must be mounted somewhere in the React tree
        for the `messageApi` calls in the effect above to actually
        render anything. Putting it here (inside ChatInputActions) is
        safe because the action row is always present whenever the
        mic button is.
      */}
      {contextHolder}

      {/* 1. ＋ 更多（上传 / 授权 / 目标 / 浏览器操控 / 电脑操控）*/}
      <ChatInputMoreMenu
        onPickFiles={onPickFiles}
        onPickFolder={onPickFolder}
        disabled={disabled}
        alwaysApproveOn={alwaysApproveOn}
        onToggleAlwaysApprove={onToggleAlwaysApprove}
        goalOn={goalOn}
        onOpenGoalMode={onOpenGoalMode}
        onClearGoal={onClearGoal}
        browserOn={browserOn}
        onToggleBrowser={onToggleBrowser}
        computerOn={computerOn}
        onToggleComputer={onToggleComputer}
        computerHint={computerHint}
      />

      {/* 2. 🎙 mic —— 宿主传了 micSlot 就用宿主的（CEO 页：模式开关 + 麦克风） */}
      {micSlot ?? <VoiceMicButton stt={stt} labels={labels} />}
      {/* v1.0.29-pi — STT error visibility was previously rendered
          here as an inline red line under the mic button. The user
          (2026-09-01) explicitly asked for a 弹窗 instead. The error
          now surfaces as an AntD `message.error` toast fired from
          the effect above — no inline element below the toolbar. */}
    </>
  );
};

export default ChatInputActions;
