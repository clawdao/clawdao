// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { Fragment, useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Button } from 'antd';
import { useAppSelector, useAppDispatch } from '../../store/hooks';
// ⭐ v1.0.36 / plan 146 —— 唤醒回流的**系统细条** + 等待期的**观察中状态条**。
import { DispatchWakeStrip } from '../../components/chat/DispatchWakeStrip';
import { DispatchWaitingBar } from '../../components/chat/DispatchWaitingBar';
import { store } from '../../store';
import {
  setCeoGoalId,
  setCeoAllowBrowser,
  setCeoAllowComputerUse,
} from '../../store/slices/ceoChat.slice';
import { useCeoChat } from '../hooks/useCeoChat';
import { useStageVoice } from '../context/StageVoiceContext';
// v1.0.27-pi UX follow-up — input draft persistence. See
// hooks/useChatDraft.ts for the storage contract.
import {
  useChatDraft,
  consumeChatDraftHandoff,
  consumeSkillHandoff,
} from '../../hooks/useChatDraft';
import { selectAllEmployees } from '../../store/slices/employee.slice';
import { CEO_SESSION_KEY, toCeoSessionKey } from '../../services/pi/ceoSessionKey';
// ⭐ v1.0.33 — 「始终授权」实时同步用的 sessionKey 归一入口（前端唯一来源）。
import { alwaysApproveSessionKey } from '../../services/session/sessionIdentity';
// ⭐ v1.0.33 — 把开关实时同步给 sidecar（否则当前回合不生效）。
import { syncAlwaysApprove } from '../../services/security/alwaysApproveSync';
// v1.0.33 / plan 074 W4 — 停滞提示（sidecar 看门狗 → 只提示，不干预）
import {
  selectStallHint,
  type StallHintSliceState,
} from '../../store/slices/stallHint.slice';
import { CurrentModelBadge } from './CurrentModelBadge';
import { PaperClipIcon } from '@heroicons/react/24/outline';
import { ChatInput } from '../../components/common/ChatShell';
import { ChatInputActions } from '../../components/common/ChatInputActions';
import { MemoChatBubble, MessageStopSeparator, DEFAULT_VISIBLE_MESSAGES, LOAD_EARLIER_STEP } from '../../components/ChatBubble';
import { PlanBlock, parsePlanFromChatMessage } from '../../components/chat/PlanBlock';
import { PlanStrip } from '../../components/chat/PlanStrip';
// v1.0.33 / fix-32 W3 — 老板页的「目标」胶囊（此前老板页**完全没有**目标展示）。
import { GoalPill } from '../../components/chat/GoalPill';
import { TokenUsageStrip } from '../../components/chat/TokenUsageStrip';
import { SessionVolumePill } from '../../components/chat/SessionVolumePill';
import { SessionArtifactPill } from '../../components/chat/SessionArtifactPill';
import { MessageActions } from '../../components/chat/MessageActions';
import type { ChatSessionMeta } from '../../services/chat/types';
// ⭐ v1.0.33 / fix-38 —— 「这一轮真的还在跑吗」的**唯一判据**
//   （live 占位气泡 + 独立「正在思考…」提示**必须同源**）。
import {
  isLivePlaceholder as isLivePlaceholderMsg,
  shouldShowStandaloneThinking,
} from '../../services/chat/live-placeholder';
// v1.0.27-pi bug 022 follow-up — message-queue indicator above
// the input. Rendered when the user has sent messages while a
// turn is in flight; lets them steer (cancel + send) or drop
// individual queued entries.
import { QueueIndicator } from './QueueIndicator';
import { CapabilityDropdown } from '../../features/capabilities';
import { ProjectDirSelector } from '../../components/SessionPanel/ProjectDirSelector';
import { ProjectChip } from '../../components/SessionPanel/ProjectChip';
import { setActiveProject } from '../../store/slices/project.slice';
import { resolveBoundProject, resolveBoundProjectLabel } from '../../services/project/resolveBoundProject';
import { setSessionProject } from '../../services/http/gatewayService';
import { PromptTemplatePicker } from '../../components/chat/PromptTemplatePicker';
// ⭐ v1.0.34 / plan 094 W3 —— 模板的当前类别（触发器文案 + 面板选框共用同一份）。
import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  type PromptCategory,
} from '../../components/chat/promptTemplateData';
import {
  selectCeoChatSessions,
  selectActiveCeoSessionId,
  updateCeoMessage,
  setCeoThinkingLevel,
  setCeoAlwaysApprove,
  setCeoSessionProject,
} from '../../store/slices/ceoChat.slice';
import { clearGoal as clearGoalAction } from '../../store/slices/goalSlice';
import {
  hydrateCeoFromSidecar,
  restoreCeoChatFromDisk,
  // v1.0.32（用户反馈 2026-09-29）— 「会话过长」预警条上的「新建会话」
  // 按钮。与 right-panel 的会话列表「+ 新建会话」走同一个 action。
  createSession as createCeoSession,
  selectCeoSessionMeta,
} from '../../store/slices/ceoChat.slice';
import { isTauriMode } from '../../services/tauri';
import type { Project } from '../../apps/project/types';
import { ensureBrowserMcpServersEnabled } from '../../services/mcp/autoStartBrowser';
import {
  computerUseBlockReason,
  probeComputerUseCapabilities,
} from '../../services/computerUseCapabilities';
import { useSTT } from '../../hooks/useSTT';
import { useVoiceDraft } from '../../hooks/useVoiceDraft';
// ⭐ 语音回合（点击说话 → 自动发送 → 句级播报）。与 plan 152 的「听写进草稿」
//   是两个显式入口：听写仍需用户点发送，语音回合才自动发送。
import { useVoiceTurn, type VoiceTurn } from '../../hooks/useVoiceTurn';
import { useOmniDuplex } from '../../hooks/useOmniDuplex';
import { useOmniStage } from '../../hooks/useOmniStage';
import { transcribe as transcribeAudio } from '../../services/stt';
import { canTranscribeUtterance } from '../../services/voice/omniUtterance';
import { omniStageBridge } from '../../services/voice/omniStageBridge';
import { buildCeoHandoffMessage, needsCeoHandoff } from '../../services/voice/omniHandoff';
// ⭐ 麦克风收敛成「一个 🎙 + 模式开关」（用户 2026-12-25：两个按钮不在一条线、不好）。
//   入口搬进输入框动作条（`ChatInputActions.micSlot`），播报失败提示行单独渲染在输入框上方。
import {
  VoiceMicEntry,
  VOICE_DIALOG_SILENCE_MS,
  VOICE_DIALOG_CONFIRM_MS,
  type VoiceMicMode,
} from './VoiceMicEntry';
import { VoiceTurnError } from './VoiceTurnButton';
import { useAttachmentPicker } from '../../hooks/useAttachmentPicker';
// ⭐ v1.0.34 / plan 097 —— 语音配置解析收敛到共享 hook（合并规则 + provider
//   降级计划各**一份**）。修复前本页有一份逐字副本，规则还与另两处不一致。
import { useResolvedVoiceConfig } from '../../hooks/useResolvedVoiceConfig';

export const CeoChat: React.FC = () => {
  const dispatch = useAppDispatch();
  // ⭐ 语音回合的回调桥：`useCeoChat` 在上（要用它的 send）、
  //   `useVoiceTurn` 在下（要用 stt + send）⇒ 用 ref 打破顺序依赖。
  const voiceTurnRef = useRef<VoiceTurn | null>(null);
  const {
    messages,
    isProcessing,
    pendingMessageId,
    send,
    abort,
    // v1.0.27-pi bug 022 follow-up — message-queue surface.
    // The indicator is rendered above the input whenever
    // pendingQueue is non-empty (the user has sent messages
    // while a turn is in flight).
    pendingQueue,
    removeFromQueue,
    steerNext,
  } = useCeoChat({
    // ⭐ 正文增量 / 回合结束 → 播报层（句级切分 + 播报稿 + 队列）。
    //   `useCeoChat` 内部把这两个回调存 ref ⇒ 这里捕获 ref 不会读到旧值。
    onStreamText: (delta) => voiceTurnRef.current?.feedStreamText(delta),
    onStreamEnd: () => voiceTurnRef.current?.endStream(),
  });
  const sessions = useAppSelector(selectCeoChatSessions);
  const activeSessionId = useAppSelector(selectActiveCeoSessionId);
  // v1.0.33 / plan 074 W4 —— 停滞看门狗的前端状态。
  // ⭐ 只提示、**不干预**：绝不因为停滞去停会话（深度思考本来就慢）。
  const stallHint = useAppSelector((s) =>
    selectStallHint(s as { stallHint: StallHintSliceState }, toCeoSessionKey(activeSessionId)),
  );
  // CEO session key is hardcoded; see piRuntimeManager.CEO_SESSION_KEY.
  // 2026-07-25 — bug 020: hydrateCeoFromSidecar dispatches ChatSessionMeta
  // (with execSteps) to ceoChat.meta. Read it directly instead of
  // useSessionMetaForBubble which looks in chatSession.sessions (no CEO entry).
  //
  // v1.0.33 / plan 077 —— 根槽 `ceoChat.meta` 只装 **active 会话**的 meta
  //   ⇒ 切到别的会话会拿到上一个会话的步骤（而且 `hydrateCeoFromSidecar`
  //   对「已有消息」的会话直接 early-return ⇒ 永远补不上）。
  //   ⇒ 现在按会话存（`metaBySession`），这里按 activeSessionId 取；
  //   根槽只作兜底（老 session / 未恢复的会话）。
  // ⭐ 用 slice 里的**纯函数**选择器（可测、不漂移）——
  //   不要把这段逻辑内联到组件里：静态守卫只能证明「出现过某个字符串」，
  //   那种守卫换个写法就绕过去了（实测过）。
  const ceoMeta = useAppSelector((s) => selectCeoSessionMeta(s as any, activeSessionId));
  const ceoSessionMeta = React.useMemo<ChatSessionMeta | null>(() => {
    if (!ceoMeta) return null;
    return {
      compactions: ceoMeta.compactions,
      labels: ceoMeta.labels,
      branchSummaries: ceoMeta.branchSummaries,
      modelChanges: ceoMeta.modelChanges,
      thinkingLevelChanges: ceoMeta.thinkingLevelChanges,
      execSteps: ceoMeta.execSteps ?? [],
      legacyExecSteps: ceoMeta.legacyExecSteps ?? [],
    };
  }, [ceoMeta]);
  const voice = useStageVoice();
  // v1.0.30+ — CEO 会话跟员工 spotlight 解耦：chat header / turn badge
  // / model badge 永远看 ceoEmployee，不看 spotlightEmployee。spotlight 只
  // 影响 Stage 区域（avatar scene）。
  // Unified CEO: derive from director employee or title CEO instead of hardcoded 'Alex'
  const employees = useAppSelector(selectAllEmployees);
  const ceoEmployee = employees.find(
    (e) => e.role === 'director' || e.title?.toLowerCase() === 'ceo'
  ) || null;
  // UI 改版 —— ceoTurn / TurnBadge 随 CEO 会话头整条删除（原 header 的「正在说话」徽标）。
  // v1.0.27-pi UX follow-up — replace the bare `useState`
  // input with `useChatDraft` so the half-typed prompt
  // survives page navigations, app reloads, and accidental
  // tab switches. The hook reads / writes a per-session
  // localStorage entry (`clawdao:ceo-chat:draft:v1:<sessionId>`)
  // and exposes a `clearDraft` we call after a successful
  // send so the in-memory + on-disk state stay in sync.
  const { draft: input, setDraft: setInput, clearDraft } = useChatDraft(activeSessionId);
  // ⭐ v1.0.35 / plan 123 —— 「在老板页打开」交接稿的消费端。
  //   「发现 › 反馈」的任务卡把 issue 正文写成交接稿（`features/feedback/openInBoss.ts`）
  //   并跳到本页 ⇒ 这里把它填进输入框（用户直接按发送即可开工）。
  //   ⚠️ 只消费一次（读完即删）⇒ 不会在切会话时反复灌进来。
  // ⭐ 2026-11-29 图1批注：「能力」chips 的选中态必须与交接稿一起带到本页。
  //    声明放在消费 effect 之前（避免 TDZ）。
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  useEffect(() => {
    // ⭐ 会话 id 还没恢复 ⇒ **先不消费**：`useChatDraft` 在会话切换时会用
    //   该会话自己的草稿覆盖输入框 ⇒ 此刻消费会落进 `__default__` 桶并被立刻冲掉。
    if (!activeSessionId) return;
    // 技能先消费：即使正文为空，也要把「能力」选中态带过来
    const skillIds = consumeSkillHandoff();
    if (skillIds.length > 0) setSelectedSkillIds(skillIds);
    const handoff = consumeChatDraftHandoff();
    if (!handoff) return;
    // 已有半截草稿 ⇒ 追加（不覆盖用户写的东西）
    setInput(prev => (prev ? `${prev}\n\n${handoff}` : handoff));
  }, [activeSessionId, setInput]);
  // ponytail: copy-feedback mirrors SessionPanel — icon flips to ✓
  // for 2s, reset on the same msg id only so a stale timeout can't
  // clear a newer copy.
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Edit-in-place for user messages — mirrors SessionPanel's flow.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  // v1.0.30+ — CEO 会话列表搬到了 RightPanel「会话」tab，header 不再
  // 渲染 session switcher dropdown；sessionId / 命名 / 删除都走右栏。
  // v1.0.27 — / 命令错误提示，4 秒自动消失
  const [slashError, setSlashError] = useState<string | null>(null);
  // Plan 053 §3.8 — 提示词模板选择器。
  const [templateOpen, setTemplateOpen] = useState(false);
  // ⭐ v1.0.34 / plan 094 W3 — 模板的**当前类别**。
  //   触发器按钮要显示「📋 写作 ›」⇒ 类别状态必须活在**这里**（宿主），
  //   触发器与面板（`<PromptTemplatePicker />`）共读同一份。
  //   默认 = `CATEGORY_ORDER[0]`（写作）—— 与批注前弹窗的默认选中项**同一个**。
  const [templateCategory, setTemplateCategory] = useState<PromptCategory>(CATEGORY_ORDER[0]);
  // v1.0.30+ — 弹窗底边对齐输入框顶部用的锚点（视口底部到输入框顶部的
  // 距离，px）。打开时量一次，见 📋 模板 按钮的 onClick。
  const [templateAnchorBottom, setTemplateAnchorBottom] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!slashError) return;
    const t = setTimeout(() => setSlashError(null), 4000);
    return () => clearTimeout(t);
  }, [slashError]);
  // v1.0.27-pi perf（老板页卡死修复）— CEO 会话历史可能 2000+ 条，
  // 全量 ReactMarkdown 渲染会冻结主线程；默认只渲染最近 N 条，顶部
  // 「显示更早消息」逐步展开。会话切换时重置窗口。
  const [visibleMessageCount, setVisibleMessageCount] = useState(DEFAULT_VISIBLE_MESSAGES);
  useEffect(() => {
    setVisibleMessageCount(DEFAULT_VISIBLE_MESSAGES);
  }, [activeSessionId]);
  // v1.0.30+ — 旧 sessionMenuRef 随 header dropdown 一并删除。
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const tauriAvailable = isTauriMode();

  // STT drives the mic icon; useStageVoice stays for the avatar
  // speaking indicator above the panel header.
  const settings = useAppSelector((s: any) => s.settings.settings);
  const globalVoiceSettings: Record<string, unknown> = (settings?.voice ?? {}) as Record<string, unknown>;
  const modelEntries = useAppSelector((s: any) => s.model.entries);
  const aigcInstances = useAppSelector((s: any) => s.aigc.instances);
  const aigcPackages = useAppSelector((s: any) => s.aigc.packages);

  // ⭐ v1.0.34 / plan 097 —— 语音配置解析**收敛到共享 hook**。
  //
  // 修复前这里是一份**逐字副本**（另两份在 `SessionPanel/index.tsx` 与
  // `hooks/useResolvedVoiceConfig.ts`），且**规则不一致**：
  //   - 「员工自带字段就算覆盖」这条规则只有本页有；
  //   - `employee.voice` 只有本页读，其余读 `extensions.voice`；
  //   - **没有降级**：设置里存着 `funasr-local` 就直连那个端点，
  //     服务没起 ⇒ 麦克风彻底不可用（用户 2026-11-06 报的那条）。
  //
  // ⇒ 现在统一走 `useResolvedVoiceConfig`（合并规则与 provider 计划各一份），
  //   本地服务没起时**自动降级到浏览器默认（Web Speech API）**。
  //
  // ⚠️ 变量名不能叫 `voice` —— 本文件上方已经有 `const voice = useStageVoice()`
  //   （头像语音对话模式），同名会遮蔽掉它。
  const {
    effectiveVoiceSettings: voiceSettings,
    sttOptions,
    ttsOptions,
  } = useResolvedVoiceConfig(
    ceoEmployee,
    globalVoiceSettings,
    aigcInstances,
    modelEntries,
    aigcPackages,
  );

  // ⭐ 麦克风模式：默认「对话」（说 → 停顿自动发送 → 听回复），「听写」保留但不占主位置。
  //   忙碌时（聆听中 / 识别收尾 / 回合进行中）由 `VoiceMicEntry` 禁用切换。
  const [voiceMode, setVoiceMode] = React.useState<VoiceMicMode>('dialog');

  // ⭐ 端侧 MiniCPM-o 4.5 全双工语音（plan 197 A 线，用户 2026-12-25 授权
  //   放宽「CEO 大脑唯一」）：仅「对话」模式启用，听写 / 文字会话 / 派工零改动。
  //   硬件或运行时不可用 ⇒ 自动回落既有半双工 `voiceTurn` 并显式提示。
  // ⭐ 2026-12-26 —— 全双工协议**不回传用户转写** ⇒ 用同一路麦克风 PCM 并行
  //   做一遍 STT（`omniUtterance.ts`），识别文本作为用户消息发进当前 CEO 会话
  //   （修复前用户说的指令进不了会话，只有「模型自称办不了」才被启发式转交）。
  const omni = useOmniDuplex({
    enabled: voiceMode === 'dialog',
    onUserText: (text) => {
      void send(text);
    },
    transcribeUserAudio: canTranscribeUtterance(sttOptions.provider)
      ? (wav) => transcribeAudio(wav, sttOptions)
      : undefined,
  });
  // ⭐ plan 197 §36 #3 —— 舞台接线快照：降级提示同步到输入框上方（舞台折叠时也看得到）。
  const omniStage = useOmniStage();

  // ⭐ 对话模式「停顿即说完」→ 自动结束聆听并发送。
  //   用 ref 转发而不是直接把 `voiceTurn.finish` 传进 `useSTT`：
  //   `voiceTurn` 依赖 `stt`，直接传会形成循环依赖。
  const autoFinishRef = React.useRef<() => void>(() => {});
  const stt = useSTT({
    ...sttOptions,
    ...(voiceMode === 'dialog'
      ? {
          segmentSilenceMs: VOICE_DIALOG_SILENCE_MS,
          turnEndConfirmMs: VOICE_DIALOG_CONFIRM_MS,
          onSpeechDone: () => autoFinishRef.current(),
          // ⭐ plan 197 §29 —— barge-in：播报期间保持聆听，检测到真人持续说话
          //   就停播报（麦克风不关，话从触发点继续转写）。走 ref 防 hook 循环依赖。
          onBargeIn: () => voiceTurnRef.current?.interruptPlayback(),
        }
      : {}),
  });

  // ⭐ 语音回合（点击说话 → 自动发送 → 句级流式播报）。
  //   与「听写进草稿」（`useVoiceDraft`）共用同一个 `stt` 实例 ⇒
  //   两个入口在 UI 上互斥（见 VoiceTurnButton 的 isDictating）。
  //   ⭐ plan 197 §29 —— 对话模式开连续对话循环：一轮播完自动重新聆听，
  //   用户不显式停止（✕ / 打断）会话就不结束（真机反馈「停留 4s 就自动结束」）。
  const voiceTurn = useVoiceTurn({
    stt,
    getTtsOptions: () => ttsOptions,
    autoRelisten: voiceMode === 'dialog',
    onSend: (text) => {
      void send(text);
    },
  });
  voiceTurnRef.current = voiceTurn;
  autoFinishRef.current = voiceTurn.finish;

  // ⭐ 对话模式优先端侧全双工；不可用时回落既有 `voiceTurn.start()`（零行为变化）。
  const omniStart = omni.start;
  const handleMicStart = React.useCallback(() => {
    if (voiceMode === 'dialog') {
      void omniStart().then((started) => {
        if (!started) void voiceTurn.start();
      });
      return;
    }
    void voiceTurn.start();
  }, [voiceMode, omniStart, voiceTurn]);

  // ⭐ plan 197 §32 —— 全双工「需要办事 ⇒ 转交 CEO」（用户 2026-12-26 拍板）。
  //   全双工里的模型只会聊天、没有工具。它在一轮回复说完时表示「这件事办不了」⇒
  //   挂起全双工，把转交消息发给 CEO，并进入语音语境：CEO 的回复会播报，
  //   用户可以接着用语音确认或补充。
  //   ⚠️ 协议不回传用户原话 ⇒ CEO 拿到的是模型的回绝，文案要求它先复述确认再执行。
  //   办完事再点一次麦克风即可回到全双工（本地模型进程未被释放，接入是即时的）。
  const omniSuspend = omni.suspend;
  const omniReply = omni.reply;
  const handoffSentSeqRef = React.useRef(0);
  React.useEffect(() => {
    if (omniReply.seq === 0 || omniReply.seq === handoffSentSeqRef.current) return;
    // ⭐ 这一轮的用户原话已经作为用户消息发进会话 ⇒ 不再发「转交」合成消息。
    if (omniReply.userTextForwarded) {
      handoffSentSeqRef.current = omniReply.seq;
      return;
    }
    if (!needsCeoHandoff(omniReply.text)) return;
    handoffSentSeqRef.current = omniReply.seq;
    omniSuspend('这件事已转交 CEO 处理，可以直接用语音回应它');
    void send(buildCeoHandoffMessage(omniReply.text));
    void voiceTurn.armForReply();
  }, [omniReply, omniSuspend, send, voiceTurn.armForReply]);

  // ⭐ plan 197 A4 —— 全双工字幕转给舞台接线（舞台字幕条 + 降级时间线消费）。
  //   音频 / 阶段由 `omniDuplex` 直接喂桥，字幕只有这里知道 ⇒ 由这里转发。
  const omniSubtitle = omni.subtitle;
  const omniActive = omni.active;
  React.useEffect(() => {
    if (!omniActive) return;
    omniStageBridge.setSubtitle(omniSubtitle);
  }, [omniActive, omniSubtitle]);

  // v1.0.33-fix（语音输入直写输入框）——
  //
  // 之前这里是一段本文件自带的「会话结束后把 transcript 追加进输入框」的
  // effect，但它有三个让用户觉得「怪」的毛病（2026-10-22 用户实测反馈：
  // 「语音输入有问题，不能直接将语音识别的文字输入到输入框里」）：
  //
  //   1. 条件是 `if (stt.isListening || stt.isProcessing) return;`
  //      ⇒ **必须先停止录音**识别结果才会进框；全程输入框是空的。
  //   2. 临时识别文字渲染在输入框**外面**（下面那行斜体小字），
  //      看着像「识别出来了但没进框」。
  //   3. 说话结尾没定稿的那几个字会丢（`useSTT` 收尾顺序问题，已修）。
  //
  // 现在统一交给共享 hook `useVoiceDraft`：
  //   - `displayValue` = 输入框已有文字 + 实时识别文字 ⇒ **边说边显示在框里**；
  //   - 会话结束时把识别文字真正提交进输入框（可继续编辑）；
  //   - `isVoiceActive` ⇒ 聆听中输入框只读、发送按钮禁用。
  //
  // CEO 视角与员工会话视角（SessionPanel）共用同一套逻辑，保证两边一致。
  // ⚠️ 变量名不能叫 `voice` —— 本文件上方已经有 `const voice = useStageVoice()`
  // （头像语音对话模式），同名会遮蔽掉它。
  // ⭐ §33 —— 对白模式（自动发送）不把识别文字写回输入框：文字已经发给 CEO 了，
  //   再追加进输入框 = 「你说的话又回到输入框」⇒ 一按发送就重复发一遍（且草稿会落
  //   localStorage）。听写模式保持原样（文字就是要进框）。
  const voiceDraft = useVoiceDraft({
    stt,
    value: input,
    onChange: setInput,
    commitOnEnd: voiceMode !== 'dialog',
  });

  // ⭐ v1.0.37 / plan 153 —— **录音条**（图 2 样式）。
  //
  // 录制中（isListening）或正在做**整段重转写**（isProcessing）⇒ 显示录音条。
  // ⭐ 「✓ 完成」= 停止录音（文字随后落进输入框）；
  //   「✕ 取消」= 丢弃本次识别结果。
  //
  // ⭐ 两种模式**共用这条录音条**，只是 ✓/✕ 的语义不同（2026-12-25 收敛后）：
  //   - 听写：✓ = 停止录音（文字落进输入框，用户自己按发送）；✕ = 丢弃本次识别。
  //   - 对话：**停顿 700ms 进入续说确认（800ms），期间续说则取消、确认期满才
  //     `onSpeechDone` ⇒ `voiceTurn.finish()`（自动发送）**（plan 197 §27）；
  //     ✓ 只是「不想等停顿、提前说完」的快捷按钮，✕ = 取消不发。
  const voiceTurnFinish = voiceTurn.finish;
  const voiceTurnCancel = voiceTurn.cancel;
  const voiceRecording = React.useMemo(() => {
    if (omni.active) return null;
    if (!stt.isListening && !stt.isProcessing) return null;
    const dialog = voiceMode === 'dialog';
    return {
      level: stt.level,
      elapsedSec: stt.elapsedSec,
      onCancel: () => (dialog ? voiceTurnCancel() : stt.cancelListening()),
      onFinish: () => (dialog ? voiceTurnFinish() : stt.stopListening()),
      finalizing: stt.isProcessing,
      finishTitle: dialog ? '立即说完并发送（停顿也会自动完成）' : undefined,
    };
  }, [
    stt.isListening,
    stt.isProcessing,
    stt.level,
    stt.elapsedSec,
    stt.cancelListening,
    stt.stopListening,
    voiceMode,
    voiceTurnFinish,
    voiceTurnCancel,
    omni.active,
  ]);

  // v1.0.29-pi follow-up — 语音文字提交后主动把焦点拉回输入框。
  // 用户报告（2026-09-01）「文字是语音输入的，居然无法手动删除」——
  // macOS Tauri 2 WebKit 上，一轮录音结束后焦点会漂到麦克风按钮上，
  // 于是下一次 Backspace 被按钮吃掉而不是删字。我们只在用户**没有**
  // 正在输入框里打字时才抢焦点。
  useEffect(() => {
    // 只在**会话结束**（识别文字已提交进输入框）后抢一次焦点 ——
    // 聆听过程中 transcript 会持续增长，若每次都抢会把用户从别处拽回输入框。
    if (stt.isListening || !stt.transcript) return;
    const timer = setTimeout(() => {
      const active = document.activeElement;
      const isAlreadyInInput =
        active?.tagName === 'TEXTAREA' &&
        (active as HTMLTextAreaElement).getAttribute('aria-label') === 'message';
      if (isAlreadyInInput) return;
      const ta = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="message"]',
      );
      ta?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [stt.transcript, stt.isListening]);

  const {
    attachments: pendingAttachments,
    addAttachments,
    addInternalAttachments,
    removeAttachment,
    clearAttachments,
    pickFiles,
    pickFolder,
    handleBrowserChange,
    fileInputRef,
    accept,
  } = useAttachmentPicker({
    // ⭐ v1.0.39 / plan 181 —— 附件暂存按会话分桶（与文字草稿同一语义）：
    // 切窗口 / 切应用 / 切会话再回来，暂存的图片还在。
    draftScope: activeSessionId,
  });

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;

  // 应用与会话 1 对 1：打开 session → 自动把全局 active project 切到该
  // session 绑定的应用。session 没绑定时不动全局态（自由选）。
  // 切换 session（activeSessionId 变）或当前 session 改绑，都触发重同步。
  //
  // v1.0.30+：绑定是 (projectPath, projectId) 一对，path 才是磁盘真身
  // （`sessions/ceo/session-projects.json`；同一个 path 在磁盘上甚至挂着
  // 两个不同 UUID），所以解析统一走 `resolveBoundProject`（path 优先 →
  // id 兜底），右侧栏 dock 用的是同一个函数（coding-standards §10）。
  const sessionProjectPath = activeSession?.projectPath ?? null;
  const sessionProjectId = activeSession?.projectId ?? null;
  // 显式标注 Project[]：`any` 会让 `resolveBoundProject` 的泛型退化成
  // 最小结构 `{ id, path }`，下面取 `.name` 就没了。
  const allProjects = useAppSelector((s: any) => s.project?.projects as Project[] | undefined);
  const sessionProject = useMemo(
    () =>
      activeSession
        ? resolveBoundProject(allProjects, {
            projectId: sessionProjectId,
            projectPath: sessionProjectPath,
          })
        : null,
    [activeSession, allProjects, sessionProjectId, sessionProjectPath],
  );

  const activeProjectId = useAppSelector(
    (s: any) => s.project.activeProjectId as string | null,
  );

  // ⭐⭐⭐ v1.0.36 / plan 136 —— 锁定 chip 的**显示名**。
  //
  //   旧口径：`sessionProject?.name` —— 而 `sessionProject` 来自
  //   `resolveBoundProject`，它在**项目列表里找不到**那个应用时返回 null
  //   （刻意不硬造 Project）⇒ `projectName` 是 undefined ⇒
  //   `ProjectChip` 回落 `selectActiveProject` ⇒ **显示「当前应用」**
  //   （用户 2026-11-20 实测：`openmotion` 的旧会话显示成当前应用）。
  //
  //   ⇒ 列表落空时改用**磁盘真身**（`session.projectPath`）的 basename ⇒
  //   chip 显示回它自己绑定的应用。
  const sessionProjectLabel = useMemo(
    () =>
      resolveBoundProjectLabel(allProjects, {
        projectId: sessionProjectId,
        projectPath: sessionProjectPath,
      }),
    [allProjects, sessionProjectId, sessionProjectPath],
  );

  // 打开 session → 自动把全局 active project 切到该 session 绑定的应用。
  // 写「解析出来的」id 而不是 session.projectId 原始值：后者可能是失效
  // 的旧 UUID，照抄会把 activeProjectId 设成解析不到任何项目的值，右栏
  // dock / 应用 chip 会一起变空。session 没绑定时不动全局态。
  useEffect(() => {
    if (sessionProject && activeProjectId !== sessionProject.id) {
      dispatch(setActiveProject(sessionProject.id));
    }
  }, [sessionProject, activeProjectId, dispatch]);

  // 绑定动作（Redux + 落盘）。落盘走 sidecar 的
  // `sessions/ceo/session-projects.json`（不碰 .jsonl，原因见
  // pi-runtime.setSessionProject 注释：SDK 会静默丢弃没有 assistant
  // 消息时的 appendCustomEntry）。失败只 warn，不阻塞 UI。
  // v1.0.30+ 同时落 projectPath：path 是磁盘上的真身，localStorage 项目
  // 列表被清空后仍能用；UUID 是 app handle，清缓存就废。
  const bindSessionProject = useCallback(
    (sessionId: string, projectId: string, projectPath: string | null) => {
      dispatch(setCeoSessionProject({ sessionId, projectId, projectPath }));
      void setSessionProject(
        // v1.0.30 — the FE id `ceo-<ts>-<n>` IS the disk filename stem
        // (`sessions/ceo/ceo-<ts>-<n>.jsonl`), so the canonical BE key is
        // the double prefix `clawdao:ceo:ceo-<ts>-<n>`. toCeoSessionKey()
        // is idempotent and keeps the `ceo-` prefix.
        toCeoSessionKey(sessionId),
        projectId,
        projectPath ?? undefined,
      ).catch((err) =>
        console.warn('[ceo-chat] persist session project failed:', err),
      );
    },
    [dispatch],
  );

  // 应用 ↔ 会话 1 对 1 的绑定只在用户「开始执行」（handleSend）那一刻
  // 发生 —— 之前选/换应用的过程保持可改，不锁 chip。
  // 「打开 session → 把全局 active project 切到该 session 的 projectId」
  // 仍由上方另一个 useEffect 负责，已绑定会话的同步不受影响。

  // v1.0.27 v7.3 — 4 toggle（思考 / 授权 / + 号 popover 内的目标 + 浏览器操控），跟 SessionPanel 一致
  // 工具 / 模型 / 员工入口由 centerToolbar（CapabilityDropdown / 员工 chip）承载
  const reasoningOn = activeSession?.reasoningOn ?? false;
  const alwaysApprove = activeSession?.alwaysApprove ?? false;
  const allowBrowser = activeSession?.allowBrowser ?? true;
  // ⭐ plan 197 §24 —— 电脑操控默认关，用户在「＋更多」显式打开。
  const allowComputerUse = activeSession?.allowComputerUse ?? false;
  const [computerHint, setComputerHint] = useState<string | undefined>(undefined);
  // v1.0.27-pi follow-up — 思考深度：thinkingLevel 优先，缺失时按
  // reasoningOn 推导（true→medium / false→off），保证旧数据兼容。
  const thinkingLevel = (activeSession?.thinkingLevel as 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined)
    ?? (reasoningOn ? 'medium' : 'off');
  const handleChangeThinkingLevel = useCallback((level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max') => {
    if (!activeSessionId) return;
    dispatch(setCeoThinkingLevel({ sessionId: activeSessionId, level }));
  }, [activeSessionId, dispatch]);
  const handleToggleAlwaysApprove = useCallback(() => {
    if (!activeSessionId) return;
    const next = !alwaysApprove;
    dispatch(
      setCeoAlwaysApprove({ sessionId: activeSessionId, always: next }),
    );
    // ⭐⭐⭐ v1.0.33 — **实时**同步给 sidecar。
    //
    // 为什么必须这一步（用户实测「授权是亮的，CEO 却仍被审批门拦」）：
    //   sidecar 原来只在**回合开始**时读一次授权态 ⇒ 用户在回合进行中
    //   打开开关 ⇒ 本回合照样被拦 ⇒ 3 次 60s 超时 ⇒ 熔断 ⇒ CEO 回话
    //   「请开启始终授权」（而按钮明明是亮的）。
    // ⇒ 立刻同步 ⇒ **当前回合**就放行。
    void syncAlwaysApprove(alwaysApproveSessionKey(activeSessionId), next);
  }, [activeSessionId, alwaysApprove, dispatch]);
  // v1.0.27-pi follow-up — CEO 视角 goalOn 改读 goalSlice 真实目标
  //（session.goalId 已弃用且永远为 null，导致「目标」入口永远显示
  // "设置目标"、清除目标永不出现 — 见排查记录）。
  const ceoGoal = useAppSelector((st: any) => st.goal?.bySession?.[CEO_SESSION_KEY]);
  const goalOn = Boolean(ceoGoal?.objective);
  // v1.0.27 v7.6 — CEO 视角也接 inline 目标编辑（跟 SessionPanel 同模式）
  //   - 点「目标」= 复用输入框进目标模式
  //   - Enter 调 runSlashCommand('goal', `/goal <arg>`, {flavor: 'ceo', sessionKey: CEO_SESSION_KEY})
  //   - goalService 写 goalSlice.bySession[CEO_SESSION_KEY]，ActiveGoalStatusLine 渲染
  const [goalModeActive, setGoalModeActive] = useState(false);
  const handleOpenGoalPrompt = useCallback(() => {
    if (!activeSessionId) return;
    const currentGoal = (store.getState() as any).goal?.bySession?.[CEO_SESSION_KEY];
    if (currentGoal?.objective) {
      setInput(`/goal ${currentGoal.objective}`);
    } else {
      setInput('/goal ');
    }
    setGoalModeActive(true);
  }, [activeSessionId, setInput]);
  const handleCloseGoalMode = useCallback(() => setGoalModeActive(false), []);
  // v1.0.27 v7.7 — CEO 视角清除目标（+ 更多 popover 入口）
  // 走 goalSlice.clearGoal（直接清 goalSlice.bySession[CEO_SESSION_KEY]）。
  // 二次确认防止误删。
  const handleClearGoal = useCallback(async () => {
    const current = (store.getState() as any).goal?.bySession?.[CEO_SESSION_KEY];
    if (!current?.objective) return;
    const ok = await safeConfirm(
      `确定要清除目标「${current.objective}」？\n清除后会话将不再绑定此目标。`,
      { title: '清除目标', kind: 'warning' },
    );
    if (!ok) return;
    void dispatch(clearGoalAction({ sessionId: CEO_SESSION_KEY }));
  }, [dispatch]);
  const handleToggleBrowser = useCallback(() => {
    if (!activeSessionId) return;
    const next = !allowBrowser;
    dispatch(
      setCeoAllowBrowser({ sessionId: activeSessionId, allow: next }),
    );
    // ON 方向要"供给"而不只是"放行"：开关本身只做服务端 tool gate，
    // browser 工具只在 playwright/chrome-devtools MCP 启用后才注册。
    // v1.0.39 —— 不再静默：env 推送失败 / 工具未真的就绪都弹可见提示。
    if (next) {
      void ensureBrowserMcpServersEnabled().then((r) => {
        if (!r.ok) {
          const detail = r.serversFailed.map((id) => `${id}: ${r.errors[id] ?? '未知错误'}`).join('；');
          setSlashError(`浏览器操控开启失败：${detail}`);
          return;
        }
        if (!r.supplyReady) {
          const detail = Object.entries(r.supplyErrors).map(([id, msg]) => `${id}: ${msg}`).join('；');
          setSlashError(`浏览器操控已开启，但浏览器工具未就绪：${detail}`);
        }
      });
    }
  }, [activeSessionId, allowBrowser, dispatch]);
  // ⭐ plan 197 §24 —— 「电脑操控」开关：写回本会话 prefs + 探测 TCC 权限并给可见提示。
  //   开关本身只决定 sidecar 的 tool-gating 是否放行 computer_use_*；
  //   写操作仍一律过 approval-gate（needsHand 即使「始终授权」也不放行）。
  const handleToggleComputer = useCallback(() => {
    if (!activeSessionId) return;
    const next = !allowComputerUse;
    dispatch(setCeoAllowComputerUse({ sessionId: activeSessionId, allow: next }));
    if (next) {
      void probeComputerUseCapabilities().then((caps) => {
        const reason = computerUseBlockReason(caps);
        setComputerHint(reason ?? undefined);
        if (reason) setSlashError(`电脑操控已开启，但${reason}`);
      });
    } else {
      setComputerHint(undefined);
    }
  }, [activeSessionId, allowComputerUse, dispatch]);
  // 会话原先已打开时（重启 / 切会话）补一次探测，避免菜单显示「已开」却不知道权限没了。
  useEffect(() => {
    if (!allowComputerUse) {
      setComputerHint(undefined);
      return;
    }
    let alive = true;
    void probeComputerUseCapabilities().then((caps) => {
      if (alive) setComputerHint(computerUseBlockReason(caps) ?? undefined);
    });
    return () => { alive = false; };
  }, [allowComputerUse]);
  // v1.0.27 v7.4 弃用 setCeoGoalId（CEO 不接目标）— import 保留以便 v1.0.28 接
  void setCeoGoalId;

  // v1.0.27 v7.8 — 切回窗口时强制 re-render messages 列表
  //   用户反馈：CEO 提交任务后切到其他页面再回来，「正在思考…」占位气泡丢失
  //   （变成一个无状态小灰圈），但后台仍在跑。原因是 ChatBubble 的 CSS
  //   animation 在 background 时被浏览器节流，切回来时 react 不会自动
  //   re-render。强制 key 变更让 ChatBubble 重新 mount，恢复 spinner 动画。
  const [visibilityKey, setVisibilityKey] = useState(0);
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible' && isProcessing) {
        setVisibilityKey((k) => k + 1);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [isProcessing]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, visibilityKey]);

  // Pull the latest session JSONL from the Pi sidecar; localStorage
  // is only a fallback when the sidecar is offline.
  useEffect(() => {
    void dispatch(hydrateCeoFromSidecar());
  }, [dispatch, activeSessionId]);

  // v1.0.32 — one-shot disk restore. Plan 048 W6 removed ceoChat's
  // localStorage persistence, so on reload every earlier CEO session
  // was gone; this rebuilds the session list + history from the
  // sidecar's `sessions/ceo/*.jsonl` (module-level once-guard inside
  // the thunk — remounts and tab switches are no-ops after success).
  useEffect(() => {
    void dispatch(restoreCeoChatFromDisk());
  }, [dispatch]);

  const handleSend = (text: string) => {
    // v1.0.27-pi bug 022 follow-up — don't gate the send on
    // `isProcessing`. The hook (useCeoChat.send) handles the
    // busy case by enqueuing the message (rendered as a
    // QueueIndicator above the input). Gating here was the parent
    // of the same race the hook's own `processingRef` check used
    // to cause — clicking send during a 1-2s cancel unwind was
    // eaten silently.
    if (!text.trim() && pendingAttachments.length === 0) return;
    // 应用 ↔ 会话 1 对 1：「开始执行」这一刻把当前应用锁给该会话。
    // 只写未绑定的会话；已绑定的保持原应用不变（锁定语义）。
    // v1.0.30+ 同时写 projectPath：path 是磁盘上的真身，localStorage
    // 项目列表被清空后仍能用。
    if (activeSessionId && !activeSession?.projectId && activeProjectId) {
      const activeProject = activeProjectId
        ? (store.getState() as any).project?.projects?.find((p: any) => p.id === activeProjectId)
        : null;
      bindSessionProject(activeSessionId, activeProjectId, activeProject?.path ?? null);
    }
    // ⭐ 打字发送 = 退出「语音语境」：之后的回复不再朗读（修复前任何回复都会被念出来，
    //   而且每句播报都会 emit('avatar:speak') ⇒ useSTT 立刻停录 ⇒ 听写被掐断）。
    voiceTurnRef.current?.disarm();
    send(
      text,
      pendingAttachments.length > 0 ? pendingAttachments : undefined,
      selectedSkillIds.length > 0 ? selectedSkillIds : undefined,
      // v1.0.27-pi follow-up — per-turn runtime prefs (思考/授权/浏览器).
      {
        thinkingLevel,
        alwaysApprove,
        allowBrowser,
        allowComputerUse,
      },
    );
    // v1.0.27-pi UX follow-up — wipe both the React state
    // AND the localStorage copy after a successful send.
    // `setInput('')` already empties the input via the hook's
    // setState; `clearDraft()` calls the hook's explicit
    // teardown which also `localStorage.removeItem`s the
    // key (so a future re-mount starts fresh).
    setInput('');
    clearDraft();
    clearAttachments();
  };

  // Edit-in-place for user messages — mirrors SessionPanel.
  const handleStartEdit = (msgId: string, content: string) => {
    setEditingId(msgId);
    setEditDraft(content);
  };
  const handleCancelEdit = () => {
    setEditingId(null);
    setEditDraft('');
  };
  const handleSaveEdit = (msgId: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    dispatch(updateCeoMessage({ id: msgId, content: trimmed }));
    handleCancelEdit();
  };

  // v1.0.27-pi perf（老板页卡死修复）— 消息列表窗口：默认只渲染最近
  // visibleMessageCount 条，顶部「显示更早消息」逐步展开，避免长历史
  // CEO 会话全量 ReactMarkdown 渲染冻结主线程。
  //
  // v1.0.32（2026-09-29 输入法卡顿修复）— 这两行必须 memo 住。
  // `messages.slice()` 每次渲染都产出**新数组**；下游 footer memo 以它
  // 为依赖，数组不稳 → 依赖永远变 → footer 元素每次重建 →
  // `MemoChatBubble` 的 `React.memo` 浅比较必然失败 → 按一次键就重跑
  // 120 条消息的 ReactMarkdown。`messages` 来自 Redux（Immer 结构共享，
  // 未变更会话引用稳定），所以按它 + 窗口尺寸 memo 即可。
  const totalMessages = messages.length;
  const visibleMessages = Math.min(totalMessages, visibleMessageCount);
  const visibleMessagesList = useMemo(
    () => messages.slice(totalMessages - visibleMessages),
    [messages, totalMessages, visibleMessages],
  );

  // 2026-09-29 输入法卡顿修复 — footer 元素引用稳定化。
  //
  // `MemoChatBubble` 用 `React.memo` 挡流式输出时全量重渲染，但 memo 是
  // **浅比较**：`footer` 这个 prop 只要换引用就失效。过去这里把
  // `<MessageActions .../>` 直接写在 JSX 里 —— 每次渲染都是全新元素 +
  // 全新闭包，memo 100% 被打穿，于是"会话越长输入法越卡"（成本 ∝ 可见
  // 消息数 × 消息长度）。改为按 messageId 预先 memo 整张表。
  //
  // 依赖只放**原始值**（isSpeaking / currentText / currentMessageId /
  // copiedId）：`voice.tts` 是 `useStageVoiceChat` 返回的未 memo 对象字
  // 面量，一旦进依赖就会每次渲染都变，等于没 memo。speak/stop 通过 ref
  // 取最新值，闭包永不陈旧。
  const voiceTtsRef = useRef(voice.tts);
  voiceTtsRef.current = voice.tts;
  const footerByMessageId = useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    for (const m of visibleMessagesList) {
      if (m.role === 'user') continue;
      map.set(
        m.id,
        <MessageActions
          messageId={m.id}
          text={m.content}
          tts={{
            isSpeaking: voice.tts.isSpeaking,
            currentText: voice.tts.currentText,
            // v1.0.28+ bug 028 — surface the current messageId so
            // duplicate messages don't all flash the "停止" state.
            currentMessageId: voice.tts.currentMessageId,
          }}
          onSpeak={(text, messageId) => {
            void voiceTtsRef.current.speak(text, messageId);
          }}
          onStopSpeak={() => voiceTtsRef.current.stop()}
          copied={copiedId === m.id}
          onCopy={(id, content) => {
            void navigator.clipboard
              .writeText(content ?? '')
              .catch(() => {});
            setCopiedId(id);
            setTimeout(
              () =>
                setCopiedId((p) =>
                  p === id ? null : p,
                ),
              2000,
            );
          }}
        />,
      );
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    visibleMessagesList,
    voice.tts.isSpeaking,
    voice.tts.currentText,
    voice.tts.currentMessageId,
    copiedId,
  ]);

  return (
    // min-w-0 keeps the flex column from overflowing (see docs §bug 013).
    <div className="h-full min-w-0 flex flex-col bg-claude-surface">
      {/* UI 改版 —— CEO 会话头工具条按 demo 整条删除（头像 / 名字 / CEO 标签 /
          清除对话 / 语音红点）。舞台按钮已上移顶栏；CEO 身份见左侧当前会话行，
          语音状态见 composer。clearMessages 不再从 header 调用。 */}
      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-4">
        {messages.length === 0 && (
          <div className="text-center py-8 text-claude-textSecondary text-sm">
            {ceoEmployee?.greeting || ceoEmployee?.firstMessage || `你好！我是 ${ceoEmployee?.name || 'CEO'}，有什么需要我帮忙的吗？`}
          </div>
        )}
        {/* v1.0.27 v7.8 — visibilityKey 强制 key 重新 mount messages 列表
            （切回窗口时让 ChatBubble 重新挂载，恢复 spinner 动画 + 状态行） */}
        <div key={`msgs-${visibilityKey}`}>
        {totalMessages > visibleMessages && (
          <div className="w-full flex justify-center">
            <button
              type="button"
              onClick={() => setVisibleMessageCount((v) => v + LOAD_EARLIER_STEP)}
              className="text-xs text-claude-textSecondary hover:text-claude-accent transition-colors py-1"
              data-testid="ceo-load-earlier-messages"
            >
              显示更早 {totalMessages - visibleMessages} 条消息
            </button>
          </div>
        )}
        {visibleMessagesList.map((msg, msgIdx) => {
          // ⭐⭐ v1.0.36 / plan 146 —— 「系统提示」消息（派工结果回流）**不是**用户气泡。
          //
          // ⚠️ 以前它是一条**右对齐、用用户身份渲染**的气泡 ⇒ 用户看着像
          //   「有人（员工？系统？）给 CEO 下了一道指令」
          //   （真机反馈 2026-11-23：「感觉员工重新发了一条指令让 CEO 执行」）。
          // ⇒ 现在渲染成一条**居中的细条** ⇒ 对话流读起来是
          //   「派工 → 员工回报 → CEO 接着往下做」（同一个 CEO 在推进）。
          if (msg.systemNotice) {
            return (
              <Fragment key={msg.id}>
                <DispatchWakeStrip notice={msg.systemNotice} />
              </Fragment>
            );
          }
          // Plan 044 (W3) — CEO 消息流穿插：最近一次 update_plan 快照 → PlanBlock。
          const updatePlan = parsePlanFromChatMessage(msg);
          // v1.0.31 — live placeholder detector. Drives the
          // <ChatBubble isLive /> + <ThinkingIndicator /> pair so
          // the bubble shows the spinner + cycling "让我想一想…"
          // phrase while the LLM is in flight.
          //
          // Two sources can create a placeholder:
          //   1. Local CEO chat (useCeoChat._runSendCycle) — the
          //      hook's local `pendingMessageId` ref matches a
          //      bubble with empty content.
          //   2. IM-triggered CEO chat
          //      (runCeoChatResponse in
          //      services/agentRouter/ceoChatRouter.ts) — the
          //      router can't publish a React state ref, so it
          //      sets the message's persisted `status` field to
          //      'thinking' instead. The renderer now recognises
          //      BOTH: `pendingMessageId` (legacy local path) OR
          //      `status === 'thinking'` (new IM path + any
          //      future non-hook caller).
          //
          // The status check is necessary, not just convenient:
          // pre-v1.0.31 the IM path's placeholder never rendered
          // as a live bubble, so the operator saw an empty chat
          // list for the entire LLM call (5-30 s of dead air).
          //
          // ⭐ v1.0.33 / fix-38 —— 判据收拢到 `services/chat/live-placeholder.ts`
          //   的 `isLivePlaceholder()`（**唯一真相源**）。
          //   这里的判据与下面「正在思考…」那条**必须同源** ——
          //   两处各写一份时它们漂移过一次（用户 2026-10-28 截图：
          //   委派结果都回来了还挂着「正在思考…」）。
          const isLivePlaceholder = isLivePlaceholderMsg(msg, pendingMessageId);
          // v1.0.27-pi bug 022 — the previous render gate was
          // `msg.content || isLivePlaceholder`, which means a
          // stopped-but-empty placeholder (the user clicked 停止
          // before any token streamed in) rendered as a tiny empty
          // bubble with NO <StopFootnote />. The footnote lives inside
          // <ChatBubble />, so the bubble has to render for the
          // "⏹ 在此处停止" indicator to show. Now we render whenever
          // the bubble has *any* meaningful state — content, live
          // placeholder, or stopped.
          const shouldRenderBubble =
            !!msg.content || isLivePlaceholder || !!msg.stoppedAt;
          // v1.0.27-pi bug 022 follow-up — the stop indicator
          // is rendered as a SEPARATOR AT THE TOP of this
          // message (not inside the bubble, not below). The
          // previous "below" placement looked right for
          // messages with truncated body content, but felt
          // wrong for the common case where the user clicks
          // 停止 BEFORE any content streams in (the placeholder
          // is just the "..." spinner) — the indicator then
          // visually hung below an empty bubble. Placing the
          // separator at the top of the cancelled message
          // gives a clean "the user stopped HERE, before
          // anything was written" affordance, regardless of
          // whether the body ended up empty or truncated.
          //
          // The Fragment is keyed by the message id so React
          // can move the bubble and the separator together if
          // the user re-sends a message.
          return (
          <Fragment key={msg.id}>
          {msg.stoppedAt && (
            <MessageStopSeparator
              key={`stop-separator-before-${msg.id}`}
              at={msg.stoppedAt}
              note={msg.stopNote}
            />
          )}
          <div
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            {/* group/message keeps the hover affordance tied to both
                the bubble and the action row beneath it. */}
            <div className={`flex flex-col max-w-[85%] group/message ${
              msg.role === 'user' ? 'items-end' : 'items-start'
            }`}>
            <div
              className={`w-full rounded-xl px-3 py-2 text-sm ${
                msg.role === 'user'
                  // v1.0.27 v7.8 — user 消息使用 surfaceInset 作为浅色背景
                  //（跟 chat-bg 区分但不抢眼）。之前用 claude-accent/40 在
                  // Tailwind var()-based 调色板下被 Safari 13 / 旧 macOS 渲染
                  // 成接近背景的灰色，user 反馈"原来有背景，现在没了"。
                  // surfaceInset (#F0F0F2) 是真正的浅色，对比度刚好够区分
                  // user vs ceo 气泡。
                  ? 'bg-claude-surfaceInset text-claude-text'
                  : // v1.0.27 v7.9.3 — user removed the ceo response
                    // bubble border. Keep the rounded card + tiny
                    // shadow for separation but no hard border.
                    'bg-white text-gray-900 shadow-sm'
              }`}
            >
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {msg.attachments.map((att) => (
                    att.isImage && att.data ? (
                      // eslint-disable-next-line jsx-a11y/img-alt
                      <img
                        key={att.id}
                        src={att.data}
                        alt={att.name}
                        className="max-w-[180px] max-h-[180px] object-cover rounded border border-white/30"
                      />
                    ) : (
                      <div
                        key={att.id}
                        className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-white/20 text-white"
                        title={att.mime}
                      >
                        <PaperClipIcon className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[140px]">{att.name}</span>
                        {att.size > 0 && (
                          <span className="text-[10px] opacity-75 shrink-0">
                            {att.size < 1024
                              ? `${att.size} B`
                              : att.size < 1024 * 1024
                                ? `${(att.size / 1024).toFixed(1)} KB`
                                : `${(att.size / 1024 / 1024).toFixed(1)} MB`}
                          </span>
                        )}
                      </div>
                    )
                  ))}
                </div>
              )}
              {/* ⭐ v1.0.33 / fix-39 —— 这里曾渲染「CEO 消息下的任务卡」，
                  那是 `<<tasks>>` 标签派工的产物 ⇒ 随那条链路一起退役。
                  CEO 派工现在只有 sidecar 原生 `dispatch_to_employee` 一条，
                  其结果在同一回合内回灌给 CEO（表现为 CEO 的回复正文）。 */}
              {shouldRenderBubble && (
                msg.role === 'user' && editingId === msg.id ? (
                  <div className="flex flex-col gap-2">
                    <textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      rows={Math.min(8, editDraft.split('\n').length + 1)}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          handleSaveEdit(msg.id);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          handleCancelEdit();
                        }
                      }}
                      className="w-full bg-transparent border border-claude-border rounded px-2 py-1 text-sm text-claude-text focus:outline-none focus:ring-2 focus:ring-claude-accent/30 resize-y"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <span className="text-[10px] text-claude-textTertiary mr-auto">⌘+Enter 保存 · Esc 取消</span>
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        className="text-xs px-2 py-1 rounded hover:bg-claude-surfaceInset"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(msg.id)}
                        disabled={!editDraft.trim()}
                        className="text-xs px-2 py-1 rounded bg-claude-accent text-white hover:opacity-90 disabled:opacity-50"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <MemoChatBubble
                    id={msg.id}
                    role={msg.role}
                    content={msg.content}
                    createdAt={msg.createdAt}
                    stoppedAt={msg.stoppedAt}
                    thinkingBlocks={msg.thinkingBlocks}
                    toolCalls={msg.toolCalls}
                    toolResults={msg.toolResults}
                    attachments={msg.attachments}
                    isLive={isLivePlaceholder}
                    // 会话级元数据（压缩/标签/模型变更）只在**最后一条**气泡下
                    // 渲染一次。之前每条消息都挂同一份 → 同一块「会话元数据 (N)」
                    // 在整屏重复出现（用户报的"反复出现"）。
                    meta={msgIdx === visibleMessagesList.length - 1 ? ceoSessionMeta : undefined}
                    // v1.0.33 / plan 077 —— 根因 A：执行步骤是**会话级**的
                    // 步骤全集，但 `meta` 只挂在最后一条气泡上 ⇒ 重启后前面
                    // 所有消息的执行历史**全部渲染不出来**（图2：只剩原始输出）。
                    // ⇒ 步骤走独立通道：每条气泡都拿到全集，由 <ChatBubble />
                    // 自己按 `msg.id` 过滤出属于自己的那几步。
                    execSteps={ceoSessionMeta?.execSteps}
                    // v1.0.27-pi bug 022 follow-up — the stop
                    // indicator is rendered as a separator
                    // *between* messages (see
                    // `MessageStopSeparator` below), not
                    // inside the bubble. Without
                    // `showStopFootnote={false}` the user
                    // would see two ⏹ copies for the same
                    // message: one inside the truncated
                    // bubble, one between the bubbles.
                    showStopFootnote={false}
                    // 2026-09-01 — bug 027 follow-up: pass
                    // the shared <MessageActions /> row so
                    // CEO chat bubbles get the 复制 / 下载 /
                    // 朗读 footer the SessionPanel already
                    // has. TTS state + speak/stop callbacks
                    // are wired through the StageVoiceContext
                    // (the same `useTTS` instance the stage
                    // auto-read-aloud uses) so the user can
                    // press the 朗读 button to stop a chatty
                    // reply that won't shut up — and so we
                    // don't open a second TTS provider on
                    // top of the existing one (the §10 single
                    // mechanism that was previously violated).
                    //
                    // v1.0.32 — 引用取自 `footerByMessageId`（按 messageId
                    // memo 住）。这里**绝不能**再写内联 JSX：那会让
                    // React.memo 每次浅比较都失败，输入法卡顿回归。
                    // 回归证据见 components/__tests__/ChatBubbleMemo.perf.test.tsx。
                    footer={footerByMessageId.get(msg.id)}
                  />
                )
              )}
            </div>
              {/* v1.0.33 / plan 074 W4 — 停滞提示：回合长时间没有任何输出时，
                  sidecar 看门狗发 `session.stalled` ⇒ 这里显示「已等待 N 分钟」。
                  ⭐ 只提示、**不打断**（深度思考本来就慢，打断会毁掉长回合）。 */}
              {isLivePlaceholder && stallHint && (
                <div
                  className="w-full mt-1 text-[11px] text-claude-textSecondary flex items-center gap-1"
                  data-testid="ceo-stall-hint"
                >
                  <span>
                    模型仍在思考，已等待 {Math.max(1, Math.round(stallHint.waitedMs / 60000))} 分钟
                    {stallHint.alertCount > 1 ? `（第 ${stallHint.alertCount} 次提醒）` : ''}
                  </span>
                </div>
              )}
              {/* Plan 044 (W3) — update_plan 快照穿插在气泡下方的消息流里 */}
              {updatePlan && (
                <div className="w-full mt-1">
                  <PlanBlock explanation={updatePlan.explanation} plan={updatePlan.plan} />
                </div>
              )}
              {/*
                v1.0.31 — IM-originated user message: show a
                "🟢 来自：企业微信 · zzw" label above the hover-action
                row, mirroring the SessionPanel IM-user affordance
                (see SessionPanel/index.tsx — same `source` shape).
                `source` is set by imRouter.dispatchMessage when the
                message comes in via an IM sidecar; regular typed
                input leaves it undefined and we render nothing.
                Pinned to the right edge of the user bubble
                (justify-end) so the right-alignment of user
                messages stays consistent — the operator identifies
                the source at a glance without it fighting the
                bubble's body for attention.
              */}
              {msg.role === 'user' && msg.source && (
                <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-claude-textTertiary">
                  {msg.source.icon && <span aria-hidden="true">{msg.source.icon}</span>}
                  <span>来自：</span>
                  <span className="font-medium text-claude-textSecondary">
                    {msg.source.platformName || msg.source.platform}
                  </span>
                  {msg.source.senderId && msg.source.senderId !== 'unknown' && (
                    <span className="text-claude-textTertiary">· {msg.source.senderId}</span>
                  )}
                </div>
              )}
              {msg.role === 'user' && editingId !== msg.id && (
                <div className="opacity-0 group-hover/message:opacity-100 transition-opacity mt-1 flex items-center gap-2 text-[10px] text-claude-textTertiary">
                  <span className="tabular-nums">
                    {new Date(msg.createdAt ?? new Date().toISOString()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(msg.content ?? '').catch(() => {});
                      setCopiedId(msg.id);
                      setTimeout(() => setCopiedId((p) => (p === msg.id ? null : p)), 2000);
                    }}
                    className="hover:text-claude-text transition-colors"
                    title="复制"
                  >
                    {copiedId === msg.id ? '已复制 ✓' : '复制'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStartEdit(msg.id, msg.content ?? '')}
                    className="hover:text-claude-text transition-colors"
                    title="编辑"
                  >
                    编辑
                  </button>
                </div>
              )}
            </div>
          </div>
          </Fragment>
          );
        })}
        </div>

        {/* Show a "正在思考…" line only while there's no live bubble
            yet — once the empty placeholder is rendered, its own
            timeline takes over and we don't duplicate it.

            ⭐⭐ v1.0.33 / fix-38 —— 判据从「**最后一条** ceo 消息是不是空的」
            改成「**有没有一个真正的 live 占位**」（`live-placeholder.ts` 的
            `shouldShowStandaloneThinking()`，与上面那个气泡**同源**）。

            ⚠️⚠️ 旧判据为什么错（用户 2026-10-28 截图实锤）：
              「委派结果」是由 `taskQueue` **异步**追加的 `addCeoMessage`
              ⇒ 它插到占位气泡**之后** ⇒ `lastCeo` 变成那张卡片（content 非空）
              ⇒ 判据说「没有占位」⇒ **「正在思考…」被画出来**
              ⇒ 视觉上就是：委派结果已经回来了，下面还挂着「正在思考…」。
            */}
        {shouldShowStandaloneThinking({
          isProcessing,
          messages: messages as any,
          pendingMessageId,
        }) && (
          <div className="flex justify-start">
            <div className="bg-claude-surfaceInset rounded-lg px-3 py-2 text-sm text-claude-textSecondary flex items-center gap-2">
              <span className="inline-flex gap-1 shrink-0">
                <span className="w-1.5 h-1.5 bg-claude-textSecondary rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                <span className="w-1.5 h-1.5 bg-claude-textSecondary rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                <span className="w-1.5 h-1.5 bg-claude-textSecondary rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
              </span>
              <span className="text-claude-textSecondary truncate">正在思考…</span>
            </div>
          </div>
        )}

        {/* v1.0.34 — 实时识别文字**不再渲染进消息列表**。

            用户 2026-11-09 批注（截图圈红这条斜体橙底气泡 + 箭头指向它）：
              「语音翻译不应该出现在这里，请检查处理」

            ⚠️ 病根：这里把 `voice.interimTranscript`（**还没定稿**的实时识别
            文字）画成了**一条消息气泡**（`justify-end` + 气泡底色 + 斜体），
            而它所在的容器正是消息列表的滚动区 ⇒ 视觉上就是「用户已经发出去
            的一条消息」，可实际上它随时会被下一帧覆盖、也从未进过 messages。
            用户当场就把它误读成了「一条不该出现的消息」。

            ⭐ 被移除的**只是这一个渲染点**，识别状态并没有变瞎：
              · 底部状态栏（`stage/components/control-bar.tsx`）在
                `interimTranscript` 非空时显示「识别中...」；
              · 主播台/浮窗字幕条（`subtitle-bar.tsx`）负责展示播报文字。
            ⇒ 消息列表里一条消息都不应该由「进行中的语音」产生。

            ⚠️ 若将来要恢复「边识别边看」的预览，**不要**再放回这个滚动区
            （那正是本次的 bug）；应作为输入框上方的独立提示条，且要同步更新
            `__tests__/voiceInterimTranscriptPlacement.test.ts` 的判据。 */}

        <div ref={messagesEndRef} />
      </div>

      {/* v1.0.27 — / 命令错误提示（点击 ✕ 关闭，4 秒自动消失） */}
      {slashError && (
        <div className="px-3 pt-1 pb-0">
          <div className="px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 bg-red-50 border border-red-200 text-red-700">
            <span>⚠️</span>
            <span className="flex-1 truncate">/{slashError}</span>
            <button
              type="button"
              onClick={() => setSlashError(null)}
              className="ml-1 text-red-400 hover:text-red-600"
              title="关闭"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Codex-style chat input: attachments above the textarea, toolbar
          below. (快捷指令 chips 已删 —— 与「模板」功能重复。) */}
      <div className="px-3 py-2 border-t border-claude-border">
        {/* v1.0.27-pi bug 022 follow-up — message-queue indicator.
            Renders when the user has sent messages while a turn
            is in flight. The indicator shows the queue size +
            the first queued message as a preview + a 立即发送
            (steer) button to interrupt the current turn and
            send the next message right now. When the current
            turn finishes, the queue auto-drains (each message
            is sent with `streamingBehavior: 'followUp'`). */}
        <QueueIndicator
          queue={pendingQueue as any}
          onSteerNext={() => {
            // ⭐ 「立即发送」排队消息同样是非语音发送 ⇒ 退出语音语境。
            voiceTurnRef.current?.disarm();
            void steerNext();
          }}
          onRemove={removeFromQueue}
        />
        {/* ⭐ 播报失败必须看得见（修复前只有 console.warn ⇒ 用户听不到声音也不知道为什么）。
            入口本身已搬进输入框动作条（`ChatInputActions.micSlot`）⇒ 这里只留提示行，
            避免长文案把那条 `shrink-0` 的动作行撑爆。 */}
        {voiceTurn.speechError ? (
          <div className="mb-1.5 flex items-center">
            <VoiceTurnError message={voiceTurn.speechError} />
          </div>
        ) : null}
        {/* ⭐ 降级提示（非故障）：外部语音服务不可用、已自动改用浏览器语音。 */}
        {voiceTurn.speechNotice ? (
          <div className="mb-1.5 flex items-center">
            <span className="text-xs text-claude-textSecondary" data-testid="voice-turn-notice" role="status">
              {voiceTurn.speechNotice}
            </span>
          </div>
        ) : null}
        {/* ⭐ 端侧全双工状态 / 字幕 / 回落提示（plan 197 A5）。 */}
        {omni.notice && !voiceTurn.speechNotice && !omni.active ? (
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs text-claude-textSecondary" data-testid="voice-omni-notice" role="status">
              {omni.notice}
            </span>
            {(omni.needInstall || omni.gate && !omni.gate.allowed) ? (
              <button
                type="button"
                data-testid="voice-omni-open-models"
                onClick={omni.openVoiceSettings}
                className="text-xs text-claude-accent underline hover:opacity-80 whitespace-nowrap"
              >
                {omni.needInstall && omni.gate?.allowed ? '去语音识别下载' : '去语音识别查看'}
              </button>
            ) : null}
          </div>
        ) : null}
        {omni.active ? (
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-xs text-claude-accent" data-testid="voice-omni-status" role="status">
              {omni.notice}
            </span>
            {omni.subtitle ? (
              <span className="text-xs text-claude-textSecondary truncate">{omni.subtitle}</span>
            ) : null}
          </div>
        ) : null}
        {/* ⭐ plan 197 §36 #3 / #4 —— 舞台降级提示同步到这里（舞台折叠时也看得到），
            并给「立即重试」绕过重探的退避窗口。 */}
        {omniStage.active && omniStage.mode === 'degraded' && omniStage.notice ? (
          <div className="mb-1.5 flex items-center gap-2">
            <span
              className="text-xs text-claude-textSecondary truncate"
              data-testid="voice-omni-stage-notice"
              title={omniStage.notice}
              role="status"
            >
              {omniStage.notice}
            </span>
            <button
              type="button"
              data-testid="voice-omni-stage-retry"
              onClick={omniStageBridge.retryNow}
              className="text-xs text-claude-accent underline hover:opacity-80 whitespace-nowrap"
            >
              立即重试
            </button>
          </div>
        ) : null}
        <ChatInput
          // v1.0.33-fix — 语音识别文字**实时显示在输入框里**（而不是像
          // 之前那样挂在框外面、或要等停止录音才进框）。见 useVoiceDraft。
          value={voiceDraft.displayValue}
          onChange={setInput}
          // 聆听中：输入框只读 + 发送按钮禁用（避免与语音增量打架）。
          voiceActive={voiceDraft.isVoiceActive || voiceTurn.phase === 'listening'}
          // ⭐ v1.0.37 / plan 153 —— 录音条（✕ 取消 / 🎙 / 波形 / 计时 / ✓ 完成）。
          voiceRecording={voiceRecording}
          // v1.0.27 v7.6 — CEO 视角：目标模式下 Enter 调 /goal 命令
          onSubmit={
            goalModeActive
              ? () => {
                  const arg = input.replace(/^\/goal\s*/, '').trim();
                  if (!arg) {
                    setSlashError('目标内容不能为空');
                    return;
                  }
                  (async () => {
                    try {
                      const { runSlashCommand } = await import('../../services/chat/runSlashCommand');
                      const result = await runSlashCommand('goal', `/goal ${arg}`, {
                        sessionKey: CEO_SESSION_KEY,
                        flavor: 'ceo',
                      });
                      if (result.ok) {
                        setInput('');
                        setGoalModeActive(false);
                        // v1.0.27 v7.8 — /goal 完成后把目标当 user message 推给 LLM 真正执行
                        if (result.sideEffect.kind === 'pursueGoal') {
                          setSlashError(
                            `目标已更新并已发送给 LLM：${arg.slice(0, 30)}${arg.length > 30 ? '…' : ''}`,
                          );
                          handleSend(arg);
                        } else {
                          setSlashError(`目标已更新：${arg.slice(0, 30)}${arg.length > 30 ? '…' : ''}`);
                        }
                      } else {
                        setSlashError(
                          result.sideEffect.kind === 'error'
                            ? result.sideEffect.message
                            : '目标执行失败',
                        );
                      }
                    } catch (err) {
                      setSlashError(`目标异常：${err instanceof Error ? err.message : String(err)}`);
                    }
                  })();
                }
              : () => handleSend(input)
          }
          onStop={abort}
          goalMode={goalModeActive}
          onGoalModeClose={handleCloseGoalMode}
          onCommand={async (cmd, rawText) => {
            try {
              const { runSlashCommand } = await import('../../services/chat/runSlashCommand');
              // v1.0.27 修 / 命令 bug：rawText 保留完整 /cmd arg 文本
              const result = await runSlashCommand(cmd.id, rawText, {
                // v1.0.32 — sessionKey 语义修正（2026-09-07 反馈 /compact 报
                // 「没有可压缩的条目」）：v1.0.30+ 每个 CEO 会话的文件在
                // `clawdao:ceo:<id>`（sessions/ceo/<id>.jsonl）。裸 `clawdao:ceo`
                // 是 v1.0.30 前单体文件时代的残留 → 文件命令（/compact /export
                // /model）全部解析到不存在的 sessions/ceo.jsonl。
                // 这里传裸 FE session id；runSlashCommand 内按命令语义归一化：
                //   文件命令 → 自动补 `clawdao:ceo:` 前缀（toBeFileKey）
                //   /goal     → CEO 目标仍是单体镜像（goal.bySession[CEO_SESSION_KEY]，
                //               ceo-chat 305/314/327 硬编码读它，goalMode Enter 也传
                //               裸 CEO_SESSION_KEY）——保持单体 key
                //   /approve /name /status → FE session 行/镜像查找，裸 id 即可
                sessionKey: activeSessionId
                  ? cmd.id === 'goal'
                    ? CEO_SESSION_KEY
                    : activeSessionId
                  : null,
                flavor: 'ceo',
              });
              if (!result.ok) {
                console.warn('[ceo-chat] slash command failed:', result.sideEffect);
                // 弹 toast 给用户看，别静默失败
                if (result.sideEffect.kind === 'error') {
                  setSlashError(result.sideEffect.message);
                }
                // 失败时输入框保留原文字供用户修改（不 clear）
                return;
              }
              // 成功：清空输入框（之前会残留 /model anthropic/... 之类的命令文字）
              setInput('');
              if (result.sideEffect.kind === 'showResume') {
                // v1.0.30+ — 旧 dropdown 已迁到右栏。/resume 用户改去
                // RightPanel「会话」tab 手动选。后续需要自动展开右栏 + 切 tab 时
                // 再加 thunk/事件桥。
              } else if (result.sideEffect.kind === 'showStatus') {
                // v1.0.27 v7 — /status 命令：弹状态 toast
                // v1.0.32 — sideEffect.sessionKey 现在是裸 FE session id（见上
                // onCommand 注释）；CEO goal 镜像仍在单体 CEO_SESSION_KEY 下 → 兜底。
                const goalMirror = (store.getState() as any).goal?.bySession ?? {};
                const goalObj =
                  goalMirror[result.sideEffect.sessionKey] ??
                  goalMirror[CEO_SESSION_KEY] ??
                  undefined;
                const objective = goalObj?.objective ?? '（未设置）';
                const tokens = goalObj?.tokenBudget
                  ? `${goalObj.tokensUsed ?? 0} / ${goalObj.tokenBudget}`
                  : '无预算';
                setSlashError(
                  `当前 session #${result.sideEffect.sessionKey.slice(0, 8)} · 目标：${objective} · tokens：${tokens}`,
                );
              } else if (result.sideEffect.kind === 'pursueGoal') {
                // v1.0.27 v7.8 — /goal 完成后把目标当 user message 推给 LLM 真正执行
                setSlashError(
                  `目标已更新并已发送给 LLM：${result.sideEffect.objective.slice(0, 30)}${result.sideEffect.objective.length > 30 ? '…' : ''}`,
                );
                handleSend(result.sideEffect.objective);
              }
            } catch (err) {
              console.warn('[ceo-chat] slash command threw:', err);
            }
          }}
          isProcessing={isProcessing}
          placeholder={
            stt.isListening
              ? '正在聆听… 再次点击麦克风停止'
              : '输入指令…（Enter 发送，Shift+Enter 换行）'
          }
          processingPlaceholder="处理中..."
          attachments={pendingAttachments}
          onAttachmentRemove={removeAttachment}
          onDropFiles={addAttachments}
          // W3 内部拖拽(文件树 / 列表 → 输入框)。协议端全部就绪
          // (FileList 写 `application/x-clawdao-file`、ChatShell 解、
          // useAttachmentPicker.addInternalAttachments 收),只差这个 prop
          // 没人传 —— 于是 ChatShell 在 `if (!onDropInternalEntries) return`
          // 那行把内部拖拽静默丢掉了。
          onDropInternalEntries={addInternalAttachments}
          // v1.0.32 — `@` 资源选择器：文件根取该会话绑定的应用目录，
          // 「本地资源」两个动作项复用工具栏同一对 picker。
          // projectId 必须显式给：CEO 会话不在 `state.session.sessions` 里，
          // 只传 sessionId 会落到默认工作区，列出来的是 `~/ClawDao/` 而不是
          // 当前应用的文件。
          sessionId={activeSessionId}
          projectId={activeSession?.projectId}
          onPickFiles={pickFiles}
          onPickFolder={pickFolder}
          // v1.0.30 — token pill 通过 inputAccessory slot 嵌入到 chips 与
          // 输入框之间，自带「文字宽度 + 浅灰凸起 chip」样式，紧贴输入框上沿。
          // v1.0.32 — Plan 044 (W3) 的常驻计划条也从消息区上方挪进来：
          // plan 小条 + token pill 并排居中一行（宽度对齐，用户要求）。
          //
          // ponytail: v1.0.30+ 每个 CEO FE session 都有自己的 .jsonl（`sessions/ceo/<id>.jsonl`），
          // BE sidecar 把 sessionKey 解析为 `clawdao:ceo:<id>`。TokenUsageStrip 直接用
          // `clawdao:ceo:<activeSessionId>` 即可命中该文件，跟 SessionPanel 的
          // activeSessionId → .jsonl 模式一致——切换 session 自动清缓存。
          // v1.0.30 — BE key = `clawdao:ceo:ceo-<id>` (matches the
          // `sessions/ceo/ceo-<id>.jsonl` file). toCeoSessionKey() is
          // idempotent and preserves the `ceo-` prefix.
          inputAccessory={
            activeSessionId ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {/* v1.0.33 / fix-32 W3 — 「目标」胶囊。
                    ⭐ 老板页此前**没有任何**目标标识（目标 UI 全在「会话」页的
                    SessionPanel）⇒ 用户反馈「这是一个目标任务，但看不到目标胶囊」。
                    位置：同一行药丸的**最左**（目标是上下文里最该先看到的那条）。 */}
                <GoalPill sessionKey={CEO_SESSION_KEY} onEdit={handleOpenGoalPrompt} />
                <PlanStrip sessionId={activeSessionId} />
                <TokenUsageStrip sessionKey={toCeoSessionKey(activeSessionId)} />
                {/* v1.0.32（2026-09-29）— 会话体积预警药丸。按会话正文字符数
                    触发（不是上下文占用率），只有一颗「新建会话」，长度用颜色
                    表达。位置：token 药丸与产物药丸**之间**，同行居中。 */}
                <SessionVolumePill
                  sessionKey={toCeoSessionKey(activeSessionId)}
                  onNewSession={() => dispatch(createCeoSession(undefined))}
                />
                {/* v1.0.30+ — session 级产物胶囊（用户批注 2026-09-16）：
                    从 ChatBubble 消息流搬到 TokenUsageStrip 右侧；
                    会话里的 inline 列表 / 单 chip 链路已在本次清理。 */}
                <SessionArtifactPill sessionId={activeSessionId} />
                {/* ⭐⭐ v1.0.36 / plan 146 —— 「观察中」状态条。
                    派工是**异步**的（fix-43）⇒ 等待员工干活的那段时间里
                    回合已经结束、界面一动不动 ⇒ 用户以为系统死了。
                    ⇒ 这里显示「⏳ 正在等待 Zuckerberg 完成派工 · 2:14」，
                      回报到达后自动消失 ⇒ 主会话「一直在观察」的观感。 */}
                <DispatchWaitingBar
                  sessionKey={activeSessionId ? toCeoSessionKey(activeSessionId) : undefined}
                />
              </div>
            ) : null
          }
          centerToolbar={
            <div className="flex items-center gap-2 flex-wrap">
              {/* 应用与会话 1 对 1：activeSession.projectId 决定 chip 状态。
                  有 projectId → 锁定到该 session 绑定的应用（useEffect 自动切全局 active project）；
                  无 projectId → 自由选。SessionPanel 那边同款见 ProjectChip.tsx。 */}
              {activeSession?.projectId ? (
                /* 显式传 projectName：避免其他面板改了全局 active project 后
                   把锁定的 chip 覆盖掉。ProjectChip locked 默认读 selectActiveProject，
                   这里绕过那个 selector。 */
                <ProjectChip locked projectName={sessionProjectLabel} />
              ) : (
                <ProjectDirSelector />
              )}
              <CapabilityDropdown
                selectedIds={selectedSkillIds}
                onChange={setSelectedSkillIds}
                scope="chat-input"
                disabled={isProcessing}
                browserDisabled={!allowBrowser}
              />
            </div>
          }
          rightToolbar={
            <div className="flex items-center gap-2">
              {/* ⭐ v1.0.34 / plan 094 W3 —— 模板按钮显示**当前类别**
                  （用户批注 ④：「默认显示『第一个类别>>』点击弹出所有类别选框」）。
                  默认类别 = `CATEGORY_ORDER[0]`（写作），与批注前弹窗的默认
                  选中项**同一个** ⇒ 不产生新旧默认割裂。 */}
              <Button
                size="small"
                onClick={() => {
                  // 打开前量一次 composer 的位置：弹窗底边要贴齐输入框顶部
                  // （用户图3 批注）。Modal 是 portal 到 body 的 fixed 层，
                  // 只能换算成「视口底部到输入框顶部」的距离传进去。
                  const card = document.querySelector('[data-composer-card]');
                  const top = card?.getBoundingClientRect().top;
                  setTemplateAnchorBottom(
                    top != null ? Math.max(8, window.innerHeight - top + 8) : undefined,
                  );
                  setTemplateOpen(true);
                }}
                disabled={isProcessing}
                data-testid="ceo-open-prompt-template"
              >
                📋 {CATEGORY_LABELS[templateCategory]} <span aria-hidden="true">›</span>
              </Button>
              {/* ⭐ v1.0.34 / plan 094 W3 —— 模型下拉搬进输入框（用户批注 ③）。
                  位置 = 模板按钮之后、「＋更多」之前（与 demo 一致）。
                  复用 `CurrentModelBadge`（variant="composer"）⇒ 健康点 /
                  effort / 弹窗实现全部是**同一份**，不新建第二份。 */}
              <CurrentModelBadge
                variant="composer"
                ceo={ceoEmployee}
                spotlightEmployee={null}
                modelEntries={modelEntries}
                // ⭐ fix-52 —— 弹窗里的 effort 档位 = 当前会话的 thinkingLevel
                thinkingLevel={thinkingLevel}
                onChangeThinkingLevel={handleChangeThinkingLevel}
              />
              <ChatInputActions
                onPickFiles={pickFiles}
                onPickFolder={pickFolder}
                disabled={isProcessing}
                stt={stt}
                // ⭐ 麦克风唯一入口：模式开关 + 一个 🎙（替换内置听写麦克风）。
                micSlot={
                  <VoiceMicEntry
                    mode={voiceMode}
                    onModeChange={setVoiceMode}
                    stt={stt}
                    phase={voiceTurn.phase}
                    onStart={handleMicStart}
                    onFinish={voiceTurn.finish}
                    onCancel={voiceTurn.cancel}
                    onInterrupt={voiceTurn.interrupt}
                    omniActive={omni.active}
                    omniAvailable={omni.availability === 'ready'}
                    onOmniStop={omni.stop}
                    disabled={isProcessing}
                  />
                }
                // ⭐ v1.0.35 / plan 133 —— 「思考」不再进「＋更多」
                //   （思考档位由上面的**模型 chip** 承担 ⇒ 只剩一个落点）。
                alwaysApproveOn={alwaysApprove}
                onToggleAlwaysApprove={handleToggleAlwaysApprove}
                goalOn={goalOn}
                onOpenGoalMode={handleOpenGoalPrompt}
                onClearGoal={handleClearGoal}
                browserOn={allowBrowser}
                onToggleBrowser={handleToggleBrowser}
                computerOn={allowComputerUse}
                onToggleComputer={handleToggleComputer}
                computerHint={computerHint}
              />
            </div>
          }
          labels={{ submit: '发送', stop: '停止' }}
        />
        {/* v1.0.33-fix — 原来这里渲染了一行框外的斜体临时识别文字。
            现在识别文字直接显示在输入框内部（value={voiceDraft.displayValue}），
            框外再挂一份只会让人以为「框里没字」。 */}
        {/* Web-mode file input — Tauri path goes through the dialog API. */}
        {!tauriAvailable && (
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={accept}
            onChange={handleBrowserChange}
            className="hidden"
          />
        )}
      </div>
      <PromptTemplatePicker
        open={templateOpen}
        anchorBottom={templateAnchorBottom}
        onClose={() => setTemplateOpen(false)}
        // ⭐ v1.0.34 / plan 094 W3 —— 类别**受控**：触发器文案与面板选框共读同一份。
        category={templateCategory}
        onCategoryChange={setTemplateCategory}
        onPick={(tpl) => {
          // v1.0.30 — 模板正文直接 setInput；用户可继续编辑 / Enter 发送
          setInput(tpl.prompt);
          // ⭐ 2026-11-29 图1批注：模板自带 skillIds 时同步选中「能力」chips，
          //    否则点「创建技能」只填了字，AI 未必会调用 skill-creator。
          if (tpl.skillIds?.length) setSelectedSkillIds(tpl.skillIds);
        }}
      />
    </div>
  );
};

/**
 * v1.0.29+ visual review 2026-08-19 round 7 — RightPanelToggle 组件整段删掉。
 * 之前是 chat header 右上角「右栏↔」按钮，toggle isStageOpen gate。
 * round 7 删掉：RightPanel 默认 always render（main-stage 不再 gate），
 * 且默认 collapsed = true（44px 图标条）。展开/折叠由 panel 内部 3 个
 * tab 图标自身 + X 按钮管理，header 不再需要这个 toggle。
 */
