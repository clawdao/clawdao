// file-length-exempt: SessionPanel/index.tsx: 3899 行（5 类消息渲染 + 输入框 + 文件上传 + Agent 切换 + CEO 调度 + 员工会话 LLM 解析）；v1.0.3 后续批拆为 SessionPanel/{MessageList,Input,FileUpload,AgentSwitcher}.tsx

// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import { normalizeAvatarType } from '@clawdao/shared-types';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
// v1.0.29 (fix-01 / ADR-039) — App Right Dock toggle on the
// session panel header (R13). The dock is the same instance as
// on the boss stage, so toggling here also toggles there.
import { DockToggleButton } from '../app-dock/DockToggleButton';
import GuideHelpButton from '../onboarding/GuideHelpButton';
import {
  UserCircleIcon,
  ChevronDownIcon,
  CheckIcon,
  LockClosedIcon,
  ExclamationTriangleIcon,
  XCircleIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline';
// ⭐ 批注（2026-12-13 三次）—— 会话列 UI 与老板页高度重复 ⇒ 抽共享模块：
//   列外壳（拖宽 + 折叠进左侧边沿）+ 列头部（新建会话 + 搜索）。
import { SessionColumnShell } from '../SessionListShell/SessionColumnShell';
import { SessionListHeader } from '../SessionListShell/SessionListHeader';
// 批注（2026-12-13 九次）—— 列底分区索引条（与老板页共享同一份实现）。
import { SessionSectionIndex } from '../SessionListShell/SessionSectionIndex';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { store } from '../../store';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm/officialGateway';
// v1.0.32 / plan 070 W3 —— 会话 key 的唯一构造入口。
import { legacyEmployeeTopic, employeeSessionRefOf } from '../../services/session/sessionIdentity';
// ⭐ v1.0.33 — 「始终授权」实时同步用的 sessionKey 归一入口 + 同步调用。
import { alwaysApproveSessionKey } from '../../services/session/sessionIdentity';
import { syncAlwaysApprove } from '../../services/security/alwaysApproveSync';
import { createSession, switchActiveSession, addMessage, updateMessage, setMessageStopped, setSessionRetrievedChunks, ensureDefaultSession, persistMessage, deleteSession, addToolCall, updateSessionTitle, updateSessionProjectId, setSessionArchived, setDraftProjectId, clearDraftProjectId, setSessionReasoningOn, setSessionThinkingLevel, setSessionAlwaysApprove, setSessionAgentIds, setSessionAllowBrowser, setSessionAllowComputerUse, loadSessions } from '../../store/sessionSlice';
// `updateSessionProjectId` in v1.0.29-pi plan 23 stage 0 is now a thunk
// that persists the binding to Tauri Store — used below at the sidebar
// callback sites where the user explicitly moves a session between
// projects. The retro-tag useEffect (deleted in stage 0b) used to
// dispatch it on every session switch; that's gone — see `switchActiveSession`.
// v1.0.29-pi plan 23 stage 0b — `selectActiveProject` was only used by
// the (deleted) retro-tag useEffect. The remaining two callbacks below
// already read `store.getState()` imperatively.
// v1.0.29-pi visual review 2026-07-19 — `setDraftProjectId` /
// `clearDraftProjectId` power the sidebar `+` draft mode (no phantom
// session record until the first message lands).
import type { RetrievedChunkMeta, SessionMessage } from '../../store/sessionSlice';
import { agentRouter, EVENT_TOOL_CALL } from '../../services/agentRouter';
import { emitToolCallEvent } from '../../services/agentRouter/toolCallBus';
import { ChatInput } from '../common/ChatShell';
import { ChatInputActions } from '../common/ChatInputActions';
import { MemoChatBubble, DEFAULT_VISIBLE_MESSAGES, LOAD_EARLIER_STEP } from '../ChatBubble';
import { useSessionMetaForBubble } from '../chat/useSessionMetaForBubble';
import { MessageActions } from '../chat/MessageActions';
// ⭐ v1.0.34 / plan 089 —— 派工卡片（内嵌可收起的执行摘要；唯一实现在这里）。
import { DispatchExecCard } from '../chat/DispatchExecCard';
import { selectDispatchExecSteps } from '../../store/slices/dispatch.slice';
import { addSession, pushExecStep, completeExecStep, updateExecStepOutput } from '../../store/slices/chatSession.slice';
import { deriveExecStepKind } from '../../services/chat/types';
import { stripAllInjectedBlocks } from '../../services/chat/injectedBlocks';
// ⭐ v1.0.34 / plan 105 —— 发送幂等闸门（一次用户意图 ⇒ 一次派发）。
import { sendGuard, fingerprintOf } from '../../services/chat/send-guard';
import type { ExecStep, ChatRuntimePrefs } from '../../services/chat/types';
import { invoke } from '../../services/tauri';
import { useTranslation } from 'react-i18next';
import { agentRuntime } from '../../services/piRuntimeManager';
import { useSTT } from '../../hooks/useSTT';
import { useVoiceDraft } from '../../hooks/useVoiceDraft';
import { useChatDraft } from '../../hooks/useChatDraft';
import { useAutoScroll } from '../../hooks/useAutoScroll';
import { useTTS } from '../../hooks/useTTS';
import { useShortcutAction } from '../../features/keyboard/useShortcutAction';
import { usePageContextMenu } from '../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../features/contextMenu/editOps';
import { useAttachmentPicker } from '../../hooks/useAttachmentPicker';
import { isCeoSessionId, toCeoSessionKey } from '../../services/pi/ceoSessionKey';
import type { Attachment } from '../../hooks/useAttachmentPicker';
// v1.0.30 — onion 收敛。`attachmentsToContentBlocks` 是全链路唯一
// "data URL → 裸 base64 + mimeType" 翻译点;本组件从 `useAttachmentPicker`
// 拿 Attachment[],在 `chatWithCharacter` 出口处转成 `ContentBlock[]`。
import { attachmentsToContentBlocks } from '../../services/llm/contentBlock';
import { isOfficialGatewayEntry } from '../../services/llm/officialGateway';
import { diagnoseNoUsableModel } from '../../services/llm/llmSetupDiagnose';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import { providerIdFromDisplayName } from '../../services/llm/providerId';
import {
  extractGatewayErrorText,
  promptLlmSetup,
  resolveChatFailure,
} from '../../services/llm/llmSetupPrompt';
// ⭐ v1.0.38 —— 「有没有送到 sidecar」是独立判据（Δ179），已拆到自己的模块
import { isSidecarUnreachable } from '../../services/llm/sidecarUnreachable';
// v1.0.28 — runtime task registry + reactive hook. Replaces the
// 3 component-local refs (activeAbortRef / pendingAgentMessages /
// cancelledPlaceholdersRef) that lost state on panel unmount, which
// is the root cause of the "切页面停止" bug.
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';
import { useChatTaskStatus } from '../../hooks/useChatTaskStatus';
import { withAttachmentPromptSuffix, saveImageAttachmentsToProject } from '../../services/chat/attachmentPrompt';
// ⭐ v1.0.34 / plan 100 —— 逐 token 的正文增量不再每帧 dispatch。
//   `streamDispatchThrottle` 早在 plan 065 就写好了（含 9 条测试），但**从未接线**
//   ⇒ 员工会话的 `text` / `task_output` / `onChunk` 一直是一个增量一次 store 写
//   ⇒ 生产崩溃 E3-19yvc1v（React #185）在 plan 091 之后又从这条路径复发。
import {
  createStreamDispatchThrottle,
  STREAM_DISPATCH_INTERVAL_MS,
  type StreamDispatchThrottle,
} from './streamDispatchThrottle';
import { retrieveDefault, retrieveWithThreshold } from '../../services/knowledgeBase/retriever';
import { buildContextString } from '../../services/knowledgeBase/contextBuilder';
// 038 P1.1：embedding 设置面已迁入 models.json + activeModelByCapability.embedding
// （见 services/knowledgeBase/embedding.ts 注释）。
// ⚠️ 2026-12-07 / plan 167 W0-4 + N3：`components/SettingsPanel/KnowledgeBaseTab.tsx` 已随
// 既有 KB UI 死代码簇删除（它只被不可达的 `EmbeddingSettingsModal` 渲染）；
// `noEmbedEntryError`（services/llm/dispatch.ts）原先「设置 → 知识库」的指向**已改成**
// 真实存在的「设置 → 模型管理」。
// 旧 getProvider/initEmbedding 已删除；这里不需预检，让 embedText/embedTexts 在
// retrieveWithThreshold 里失败时给出 noEmbedEntryError。
import { getChunkCount, isVectorStoreAvailable } from '../../services/knowledgeBase/vectorStore';
import type { CharacterCard } from '../../services/character';
import { employeeToCharacterCard } from '../../services/characterEmployee.js';
// ⭐ v1.0.33 / fix-52 —— provider 引用三种形态（条目 id / wire id / 显示名）的同一匹配口径
import { isModelOfEntry, providerMatchesEntry } from '../../services/llm/resolver';
import { wireProviderIdOfEntry } from '../../services/llm/employeeBinding';
import { selectAllEmployees } from '../../store/slices/employee.slice';
import {
  streamChat,
  resolveEntryApiKey,
  resolveModelConfig,
  modelStateFromEntries,
} from '../../services/llm';
import { accountGoalTurnUsage } from '../../services/goal/GoalAccounting';
import { goalService } from '../../services/goal/GoalService';
import { pauseGoal, resumeGoal, updateGoalStatus, clearGoal } from '../../store/slices/goalSlice';
import { GoalProgress } from './GoalProgress';
import { PlanStrip } from '../chat/PlanStrip';
import { TokenUsageStrip } from '../chat/TokenUsageStrip';
import { SessionVolumePill } from '../chat/SessionVolumePill';
// v1.0.32 / plan 065 Δ9 (E-2) — 官方算力余量药丸
import { OfficialQuotaPill } from '../chat/OfficialQuotaPill';
import { getPlanSnapshot, mirrorUpdatePlanFromToolEvent } from '../../services/plan/planBridge';
import { stringifyToolPayload } from '../../services/plan/planEcho';
import { pairToolEventToStep } from '../../services/chat/execStepPairing';
import { refreshPlanFromSession } from '../../services/plan/planRefresh';
import { recordToolCall, takeTurnSteering } from '../../services/plan/planGuard';
import { buildAskUserQuestionRules, buildPlanUseRules } from '../../services/plan/planSteering';
import type {
  ProviderConfig,
  ModelEntry,
} from '../../services/llm';

import { CapabilityDropdown } from '../../features/capabilities';
// ⭐ v1.0.35 / plan 133 —— 思考档位的**唯一落点**是「模型选择」弹窗
//   （`ModelPickerPopover` 的 effort 区）⇒ 员工会话用它挂一个「思考」芯片。
import { ModelPickerPopover, EFFORT_LEVELS } from '../chat/ModelPickerPopover';
import { ensureBrowserMcpServersEnabled } from '../../services/mcp/autoStartBrowser';
import {
  computerUseBlockReason,
  probeComputerUseCapabilities,
} from '../../services/computerUseCapabilities';
import { TreeView } from '../chat/TreeView';
import { ProjectDirSelector } from './ProjectDirSelector';
import { useSessionMeta } from './useSessionMeta';
import SessionSidebar from './SessionSidebar';
import { OrgMemberCollapsible } from './OrgMemberCollapsible';
// ⭐ v1.0.34 / plan 097 —— 语音配置解析收敛到共享 hook（合并规则 + provider
//   降级计划各**一份**）。修复前本页有一份逐字副本，规则还与另两处不一致。
import { useResolvedVoiceConfig } from '../../hooks/useResolvedVoiceConfig';

export const SessionPanel: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const sessionMeta = useSessionMeta();
  const sessions = useSelector((state: RootState) => state.session.sessions);
  const activeSessionId = useSelector((state: RootState) => state.session.activeSessionId);
  // 批注（2026-12-13）—— 「员工会话的顶部也加一个搜索框」。
  // 纯前端过滤：按会话标题做不区分大小写的子串匹配；空查询 = 全量。
  const [sidebarSearch, setSidebarSearch] = useState('');
  const trimmedSidebarSearch = sidebarSearch.trim().toLowerCase();
  const filteredSidebarSessions = useMemo(() => {
    if (!trimmedSidebarSearch) return sessions;
    return sessions.filter((s) => (s.title || '').toLowerCase().includes(trimmedSidebarSearch));
  }, [sessions, trimmedSidebarSearch]);
  // ⭐ 批注（2026-12-13 九次）—— 列底分区索引条：滚动容器 ref + 由 `SessionSidebar`
  //   上报的分区清单（分区计算仍只在 SessionSidebar 里做一次，单一机制）。
  const sessionListScrollRef = useRef<HTMLDivElement | null>(null);
  const [sidebarSections, setSidebarSections] = useState<{ key: string; label: string; count: number }[]>([]);
  // ponytail: when the user enters this panel and there is an active
  // project, retroactively tag the currently focused session with that
  // project — fixes the "会话 stuck in 任务 bucket despite an active
  // project" UX gap from sessions that were created before the active
  // project was set, or before the Redux projectSlice was wired up.
  // Idempotent: re-tagging an already-tagged session is a no-op.
  const registry = useSelector((state: RootState) => state.agentHub.registry);
  const instances = useSelector((state: RootState) => state.agentRuntime.instances);
  const knowledgeBases = useSelector((state: RootState) => state.knowledgeBase.knowledgeBases);
  const modelEntries = useSelector((state: RootState) => state.model.entries);
  // 2026-10-11 —— 「没有可用模型」引导要用的三个事实（各自单一真值源）。
  const modelActiveIds = useSelector((state: RootState) => state.model.activeModelIds);
  const gatewayBalance = useSelector((state: RootState) => state.officialGateway?.balance ?? null);
  const gatewaySyncReason = useSelector((state: RootState) => state.officialGateway?.syncReason ?? null);
  // ⚠️⚠️ 2026-10-11 修正：原来这里写的是
  //   `Boolean(state.account?.session) || Boolean(state.accountBridge?.session)`，
  //   而 **redux 里根本没有这两个 slice**（会话在 `App.tsx` 的 useState 里）
  //   ⇒ 恒为 false ⇒ 已登录用户被判成未登录 ⇒ 被引导去「登录」。
  //   实测症状截图确认过。改用真实的会话读取（复用既有广播事件）。
  const { loggedIn: ddnHubLoggedIn } = useDdnHubAccountSession();
  const aigcInstances = useSelector((state: RootState) => state.aigc.instances);
  const aigcPackages = useSelector((state: RootState) => state.aigc.packages);
  const busModules = useSelector((state: RootState) => state.daoBus.modules);

  // ⭐⭐⭐ v1.0.39 —— **进入员工页就重新同步一次会话列表**。
  //
  // 真机 2026-12-11 21:13：CEO 派了 3 单 ⇒ 磁盘上有 3 个任务会话文件、
  // `GET /api/sessions` 也返回它们，但员工页左栏**一条都没有**。
  // 病根：会话列表只在**启动时**加载一次（`loadSessions()`），运行期新建的会话
  // （派工任务会话 / 定时任务会话 / 托管承接单会话）默认看不见。
  //
  // ⇒ 这里在**挂载时**（= 用户切进员工页）重新拉一次（后端 `/api/sessions` 是唯一真值）。
  //   `loadSessions` 内部是**合并**语义 ⇒ 不会把前端自建、还没落盘的会话冲掉。
  useEffect(() => {
    void dispatch(loadSessions());
  }, [dispatch]);

  const [newSessionTitle, setNewSessionTitle] = useState('');
  const [selectedCharacter, setSelectedCharacter] = useState<CharacterCard | null>(null);
  const { draft: messageInput, setDraft: setMessageInput, clearDraft } = useChatDraft(activeSessionId);
  // v1.0.29-pi follow-up — useChatDraft replaces the bare `useState`
  // input so half-typed prompts survive page navigations, app reloads,
  // and accidental tab switches (mirrors stage/components/ceo-chat.tsx).
  // Storage key: `clawdao:ceo-chat:draft:v1:<activeSessionId>` (the
  // name is historical — CEO chat was the first consumer — but the
  // hook is generic and used by both surfaces). On successful send
  // we already call `setMessageInput('')`, which the hook treats as
  // an explicit clear (removeItem) so a future re-mount won't
  // re-populate stale content.
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const draftTitleRef = useRef('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // v1.0.28-pi plan 20 follow-up — Codex-style message edit-in-place.
  // `editingId` is the message currently swapped to an inline textarea.
  // Save dispatches `updateMessage` (Redux + IndexedDB). Replay against
  // the active agent is intentionally out of scope — once the user
  // re-submits, they send the edited message as a fresh turn (the
  // original turn stays in history).
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [ragStatus, setRagStatus] = useState<string | null>(null);
  const [activeCitation, setActiveCitation] = useState<number | null>(null);
  // v1.0.27-pi perf（会话页卡死修复）— 消息列表窗口化。长历史会话
  // （CEO 会话可达 2000+ 条消息）一次性全量渲染 ReactMarkdown 会让
  // 主线程冻结数秒；这里默认只渲染最近 N 条，顶部提供「显示更早消息」
  // 按钮逐步展开。会话切换时重置窗口。
  const [visibleMessageCount, setVisibleMessageCount] = useState(DEFAULT_VISIBLE_MESSAGES);
  useEffect(() => {
    setVisibleMessageCount(DEFAULT_VISIBLE_MESSAGES);
  }, [activeSessionId]);
  // v1.0.28-pi plan 20 stage 3 — `/tree` opens this. `/resume` is a
  // signal-only side-effect (the SessionSidebar's existing search box
  // is the resume picker), so no extra state needed.
  const [showTreeView, setShowTreeView] = useState<string | null>(null);
  // v1.0.27 — / 命令错误提示（用 setSlashError 弹到消息区）
  const [slashError, setSlashError] = useState<string | null>(null);
  // v1.0.27 — / 命令错误提示 4 秒自动消失（避免一直挂着占视觉）
  useEffect(() => {
    if (!slashError) return;
    const t = setTimeout(() => setSlashError(null), 4000);
    return () => clearTimeout(t);
  }, [slashError]);
  /**
   * v1.0.28 — task lifecycle moved out of component-local refs into the
   * `chatTaskRegistry` singleton. The hook returns a reactive
   * `isProcessing` (re-renders on every registry change for this
   * sessionId) plus accessors that survive the panel unmounting when
   * the user navigates away (老板 / 员工 / 任务 / 空间 / 能力 / 应用
   * / 发现). The old `useState` + `useRef` lost state on unmount, which
   * is the "切页面停止" bug this fixes.
   *
   * The accessor names match the old refs so the rest of the file
   * reads naturally — `isChatProcessing` keeps its identity, and
   * the dispatch paths below don't need to know about the registry.
   */
  const taskStatus = useChatTaskStatus(activeSessionId);
  const isChatProcessing = taskStatus.isProcessing;
  /**
   * ⭐⭐⭐ v1.0.34 / plan 105 —— **「正在派发」**状态（**不是**「正在跑」）。
   *
   * 为什么需要它（真机 2026-11-10 10:22，用户截图 + 侧写日志）：
   *
   * 发送链路是「**先一长串 await**（知识库召回 + 记忆注入 + 图片落盘），
   * **再**清空输入框、**再**登记占位」。
   * ⇒ 在那段时间里：**输入框里的字还在**、**箭头还是橙色 ↑**、
   *   注册表也还没这一轮 ⇒ 用户看到的就是「**点了没反应**」⇒ 再点一次。
   *
   * ⇒ 现在：**点发送的第一件事**就是把这个状态置起来
   *   （输入框当场清空 + 箭头当场变红色 STOP）。
   *
   * ⚠️ 它只覆盖「**派发之前**」那段窗口；派发之后由注册表的
   * `isProcessing`（真回合）接管 —— 两者用 `||` 合起来给 `ChatInput`。
   */
  const [isSending, setIsSending] = useState(false);
  /** `stopChat` 需要在**自己的**闭包里读到这个状态 ⇒ 用 ref 同步一份。 */
  const isSendingRef = useRef(false);
  /**
   * ⭐ plan 105 —— 「派发前被用户点停」的取消标记。
   *
   * 预派发窗口里注册表**还没有**这一轮 ⇒ `stopChat` 停不到它
   * ⇒ 用这个标记告诉流水线「别发了」。
   */
  const sendCancelledRef = useRef(false);
  const { anchorRef: scrollAnchorRef, scrollToBottom, showScrollButton } = useAutoScroll({
    deps: [sessions, activeSessionId,
    ],
  });

  /**
   * v1.0.28 — release a single module-key handle from the in-flight
   * tracker. The old version mutated component-local refs and reset
   * `isChatProcessing` when the map emptied. The new version drops
   * the placeholder in the singleton registry; the registry auto-
   * flips `isProcessing` to false when the last placeholder is
   * cleared and a new finish pass completes the cycle.
   *
   * Idempotent — safe to invoke from both success and error branches.
   */
  const releaseChatHandle = useCallback((moduleKey: string | null) => {
    if (moduleKey && activeSessionId) {
      // ⭐⭐⭐ plan 105 —— 用 `endTurn()`（而不是 `clearPlaceholder`）：
      //   它会**连同本轮的中止句柄一起摘掉**，并在「该会话再无活占位」时
      //   结束条目 —— 与旧行为等价，但不会给并发多轮留下陈旧的 aborter。
      chatTaskRegistry.endTurn(activeSessionId, moduleKey);
    }
  }, [activeSessionId]);

  const activeSession = sessions.find((s: any) =>s.id === activeSessionId);
  const activeSessionRef = useRef(activeSession);
  activeSessionRef.current = activeSession;

  // ⭐⭐ v1.0.34 / plan 110 —— 重建源是「**执行步骤**」（真机形状）：
  //   真机磁盘上 `update_plan` 只以「assistant 消息内的 toolCall block」+
  //   「toolResult 条目」存在，而 toolResult **不进 messages**（plan 077 根因 B）
  //   ⇒ 扫消息永远扫不到 ⇒ 胶囊重载后仍然空（用户 2026-11-12 报的那个现象）。
  //   真正的证据在 `chatSession.meta.execSteps` 里（`argsPreview` = 原始 args）。

  // v1.0.29-pi visual review 2026-07-19 — persistent execution timeline (plan follow-up). Pulls
  // `ChatSessionMeta` from the unified `chatSession` slice keyed by
  // the active session, so <ChatBubble /> can render the ExecBlocksPanel
  // beneath each assistant message after a reload.
  const sessionMetaForBubble = useSessionMetaForBubble(activeSessionId);

  // ⭐⭐ v1.0.34 / plan 110 —— **重载 / 切回会话时从执行步骤重建计划快照**。
  //
  // 用户 2026-11-12 截图：「消息流里明明有计划卡，输入框处的胶囊却显示
  // 「计划 -」」⇒ 两个面不一致。
  //
  // `planSlice` 只活在内存里（TDL-2），实时镜像的唯一写入口是
  // `planBridge.emitPlanUpdated` ⇒ 重启 / 切走再回来 ⇒ 快照归零 ⇒ 胶囊消失。
  //
  // ⇒ 重建规则收在 `services/plan/planRefresh.ts`（**唯一实现**，派工拉入会话
  //   那条路 `ensureSessionLoaded` 也走它），写入走 `restorePlan`
  //   （**只在空槽位写** ⇒ 实时快照永远优先，不会被老历史倒退）。
  //
  // ⚠️ 依赖用「执行步骤的**条数**」而不是数组本身：步骤是**追加**的，
  //   条数变了才可能有新的 `update_plan` ⇒ 不会每来一个工具事件就重扫一遍。
  // ⚠️ **不要**把 `activeSession.messages` 放进依赖 —— 每轮消息追加都会重跑，
  //   虽然 `restorePlan` 有幂等闸门，但每轮扫一遍整个消息数组
  //   （长会话上万条）是白烧主线程。
  const planRebuildSteps = sessionMetaForBubble?.execSteps;
  useEffect(() => {
    if (!activeSessionId) return;
    // ⚠️ 实现只有一份：`refreshPlanFromSession`（派工拉入会话那条路也走它）。
    refreshPlanFromSession(store, activeSessionId, {
      execSteps: planRebuildSteps,
      messages: activeSessionRef.current?.messages,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, planRebuildSteps?.length]);
  // v1.0.27-pi perf（会话页卡死修复）— 消息列表窗口：默认只渲染最近
  // visibleMessageCount 条，顶部「显示更早消息」逐步展开，避免长历史
  // 会话全量 ReactMarkdown 渲染冻结主线程。
  const totalMessages = activeSession?.messages.length ?? 0;
  const visibleMessages = Math.min(totalMessages, visibleMessageCount);
  // v1.0.32（2026-09-29 输入法卡顿修复）— 必须 memo 住：`slice()` 每次
  // 渲染都产出新数组，而下游 footer memo 以它为依赖 → 依赖每渲染必变 →
  // footer 元素重建 → `MemoChatBubble` 的 React.memo 失效 → 每次按键
  // 重跑全部可见气泡的 ReactMarkdown。`activeSession.messages` 来自 Redux
  //（Immer 结构共享），按它 + 窗口尺寸 memo 即可。
  const visibleMessagesList = useMemo(
    () => activeSession?.messages.slice(totalMessages - visibleMessages) ?? [],
    [activeSession?.messages, totalMessages, visibleMessages],
  );

  // v1.0.27 v7 — 精简到 2 toggle（思考 / 授权），删 4 popover 状态。
  // 工具 / 模型 / 目标 / MCP 入口：
  //   - 工具/能力 → centerToolbar CapabilityDropdown（保留）
  //   - 模型/员工 → centerToolbar 员工 chip（保留）
  //   - 目标 → 输入框 footer 的 ActiveGoalStatusLine（保留）
  // ⭐ plan 108 — 右侧栏（任务 / 目标 / 审计）已整条删除：
  //   用户 2026-11-10 截图批注「会话的右侧栏一直没有发挥作用，建议删除」。
  //   三个 tab 的内容都有别处更合适的落点（见 plan 108 §2），
  //   所以这里不再保留任何 sheet / 抽屉状态。
  const reasoningOn = activeSession?.reasoningOn ?? false;
  const allowBrowser = activeSession?.allowBrowser ?? true;
  // ⭐ plan 197 §24 —— 电脑操控默认关，用户在「＋更多」显式打开。
  const allowComputerUse = activeSession?.allowComputerUse ?? false;
  const [computerHint, setComputerHint] = useState<string | undefined>(undefined);
  const alwaysApprove = activeSession?.alwaysApprove ?? false;
  // 目标：codex 单选 active 风格 — 真实源 = goalSlice.bySession[sessionId]（Tauri
  // 后端 / web fallback 都写入这里）。sessionSlice.goalId 留作未来 L4 override。
  const sessionGoal = useSelector((s: any) =>
    activeSessionId ? s.goal?.bySession?.[activeSessionId] ?? null : null,
  );
  const sessionGoalId = sessionGoal?.goalId ?? null;

  // toggle handlers — 写回 sessionSlice
  // v1.0.27-pi follow-up — 思考深度：thinkingLevel 优先，缺失时按
  // reasoningOn 推导（true→medium / false→off），保证旧数据兼容。
  const thinkingLevel = (activeSession?.thinkingLevel as 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined)
    ?? (reasoningOn ? 'medium' : 'off');
  const handleChangeThinkingLevel = useCallback((level: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max') => {
    if (!activeSessionId) return;
    dispatch(setSessionThinkingLevel({ sessionId: activeSessionId, level }));
  }, [activeSessionId, dispatch]);
  // ⭐ v1.0.35 / plan 133 —— 「思考」芯片的展开态。
  //   思考档位**只在模型选择里**（用户 2026-11-19 批注③：从「＋更多」里删掉），
  //   而员工会话没有模型 chip ⇒ 这里挂一个只开 effort 区的芯片，
  //   复用**同一个** `ModelPickerPopover` ⇒ 全仓思考档位**只有一个落点**。
  const [thinkPickerOpen, setThinkPickerOpen] = useState(false);
  const thinkLevelLabel =
    EFFORT_LEVELS.find((lvl) => lvl.level === thinkingLevel)?.label ?? thinkingLevel;
  const handleToggleAlwaysApprove = useCallback(() => {
    if (!activeSessionId) return;
    const next = !alwaysApprove;
    dispatch(setSessionAlwaysApprove({ sessionId: activeSessionId, always: next }));
    // ⭐⭐⭐ v1.0.33 — **实时**同步给 sidecar。
    //
    // 为什么必须这一步（用户实测「授权是亮的，CEO 却仍被审批门拦」）：
    //   sidecar 原来只在**回合开始**时读一次授权态 ⇒ 用户在回合进行中
    //   打开开关 ⇒ 本回合照样被拦 ⇒ 3 次 60s 超时 ⇒ 熔断 ⇒ CEO 回话
    //   「请开启始终授权」（而按钮明明是亮的）。
    // ⇒ 立刻同步 ⇒ **当前回合**就放行。
    void syncAlwaysApprove(alwaysApproveSessionKey(activeSessionId), next);
  }, [activeSessionId, alwaysApprove, dispatch]);
  // v1.0.27 v7.5 — 「目标」按钮：复用输入框进目标模式（不弹模态）
  //   - 进入：goalModeActive = true，messageInput 切到目标 placeholder，Enter 调 /goal
  //   - 退出：goalModeActive = false（已发送 / Esc / 取消）
  const [goalModeActive, setGoalModeActive] = useState(false);
  const handleOpenGoalMode = useCallback(() => {
    if (!activeSessionId) return;
    // 如果已有目标，把 current objective 预填到输入框（用户继续编辑）
    const currentGoal = (store.getState() as any).goal?.bySession?.[activeSessionId];
    if (currentGoal?.objective) {
      setMessageInput(`/goal ${currentGoal.objective}`);
    } else {
      setMessageInput('/goal ');
    }
    setGoalModeActive(true);
  }, [activeSessionId, setMessageInput]);
  const handleCloseGoalMode = useCallback(() => {
    setGoalModeActive(false);
  }, []);
  const handleToggleBrowser = useCallback(() => {
    if (!activeSessionId) return;
    const next = !allowBrowser;
    dispatch(setSessionAllowBrowser({ sessionId: activeSessionId, allow: next }));
    // ON 方向要"供给"而不只是"放行"：开关本身只做服务端 tool gate，
    // browser 工具只在 playwright/chrome-devtools MCP 启用后才注册。
    // 不开 MCP 的话开关 ON 时 LLM 端 browser 工具数 = 0（名存实亡）。
    // v1.0.39 —— 不再静默：env 推送失败 / 工具未真的就绪（spawn 挂死/失败）
    // 都弹可见提示（旧实现只 console.warn，用户看到的就是「开了没反应」）。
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
  // ⭐ plan 197 §24 —— 「电脑操控」开关：写回本会话 prefs + 探测 TCC 权限。
  const handleToggleComputer = useCallback(() => {
    if (!activeSessionId) return;
    const next = !allowComputerUse;
    dispatch(setSessionAllowComputerUse({ sessionId: activeSessionId, allow: next }));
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
  // Derive citation chunks from Redux session state (persisted across renders/reloads)
  const lastRetrievedChunks: RetrievedChunkMeta[] = activeSession?.lastRetrievedChunks ?? [];

  // v1.0.29-pi plan 23 stage 4 — `sessionLocked = true` once the user
  // has sent at least one `role:'user'` message in the active session.
  // The ChatInput then renders the read-only `<ProjectChip locked />`
  // instead of `<ProjectDirSelector />`, so the session is permanently
  // tied to its project (per D8). Recomputed on every render; cheap
  // since `messages` is small.
  //
  // v1.0.29-pi visual review 2026-07-19 — also true while a draft is
  // pending: clicking sidebar `+` already commits the user to this
  // project (the whole point of the click), so we should NOT show the
  // "无项目" chip in the input pane while they type their first message.
  const draftProjectId = useSelector((state: RootState) => state.session.draftProjectId);

  // v1.0.29-pi visual review 2026-07-19 — single source of truth for
  // "is this session bound to a project right now". Used by ChatInput
  // to decide whether to render the project picker or skip it
  // (project attribution already lives on the sidebar row).
  // Loose sessions (no projectId) keep the picker visible so the user
  // can assign one. Previously this also branched on `hasUserMessage`,
  // which wrongly forced the chip on loose-but-active sessions.
  const effectiveProjectId = draftProjectId ?? activeSession?.projectId ?? null;

  // v1.0.29-pi visual review 2026-07-19 — agents bound to the next
  // session. In draft mode (sidebar 项目 `+` clicked) this is empty
  // until the user picks at least one from the chat-input chip; the
  // materialised `createSession` call carries these ids so the new
  // session can actually route to an LLM. Reset on every fresh draft
  // entry so leftover state from a previous session doesn't bleed in.
  const [boundAgentIds, setBoundAgentIds] = useState<string[]>([]);
  /**
   * ⭐ v1.0.33 / fix-52 —— **新建会话时选的角色**（draft 模式的主员工）。
   *
   * ⚠️ 为什么必须单独一个 state（用户 2026-10-31 截图）：
   *   「新建会话」弹窗里选了 Alex + 应用 ⇒ 进入 *draft* 模式
   *   （`setDraftProjectId`），但输入框上方的员工 chip 在 draft 模式下
   *   **只读 `boundAgentIds`**（局部 state）⇒ 弹窗里的选择只写进了
   *   `draftCharacterRef`（ref，不触发渲染）⇒ chip 仍是空
   *   ⇒ 显示「请选择员工」+ 发送被挡（`required` 红框）。
   *
   *   ⇒ 现在：主员工也进 state，chip 的 `selectedIds` = 主员工 + 额外员工。
   */
  const [draftCharacterId, setDraftCharacterId] = useState<string | null>(null);
  /**
   * 进入 draft 时**预置**的主员工（由「新建会话」/快速开始按钮写入）。
   *
   * 为什么用 ref 中转：写入方先 `setDraftProjectId(...)` 再渲染，而
   * 「进入新 draft 就清空选择」的 effect 会在同一轮渲染后跑 ⇒ 直接
   * setState 会被它清掉。中转到 ref 后由 effect 统一落成 state。
   */
  const pendingDraftCharacterRef = useRef<string | null>(null);
  useEffect(() => {
    if (!draftProjectId) {
      setBoundAgentIds([]);
      setDraftCharacterId(null);
      pendingDraftCharacterRef.current = null;
      return;
    }
    setBoundAgentIds([]);
    setDraftCharacterId(pendingDraftCharacterRef.current);
    pendingDraftCharacterRef.current = null;
  }, [draftProjectId]);

  /** draft 模式下 chip 显示的员工（主员工在前，额外员工去重）。 */
  const draftSelectedIds = draftCharacterId
    ? [draftCharacterId, ...boundAgentIds.filter((id) => id !== draftCharacterId)]
    : boundAgentIds;

  // v1.0.29-pi visual review 2026-07-19 — resolve the draft project's
  // name so the chat-area header can label the in-progress session.
  // Recomputed each render via useSelector; cheap.
  const draftProjectName = useSelector((state: RootState) => {
    if (!draftProjectId) return undefined;
    return state.project.projects.find((p) => p.id === draftProjectId)?.name;
  });
  const projects = useSelector((state: RootState) => state.project.projects);
  const activeProjectId = useSelector((state: RootState) => state.project.activeProjectId);
  const employees = useSelector(selectAllEmployees);
  // 任务队列联动：当前会话绑定了正在执行的系统任务（如应用市场安装）时，
  // 在消息列表末尾渲染「执行中」指示，任务完成/失败后自动消失。
  const runningTask = useSelector((state: RootState) =>
    activeSessionId
      ? ((state.taskQueue?.items ?? []) as any[]).find(
          (t: any) => t.sessionId === activeSessionId && t.status === 'running',
        ) ?? null
      : null,
  );
  // ⭐ v1.0.33 / fix-52 —— 派工执行中（sidecar 事件投影；不是 taskQueue）
  const runningDispatch = useSelector((state: RootState) =>
    state.dispatch
      ? (state.dispatch.items ?? []).find(
          (d) =>
            (d.employeeSessionKey === activeSessionId || d.sessionKey === activeSessionId) &&
            (d.status === 'running' || d.status === 'queued'),
        ) ?? null
      : null,
  );
  // ⭐ v1.0.34 / plan 089 —— 被派工会话的**会话级**执行步骤全集。
  //   与气泡读的是**同一份** `chatSession.sessions[taskKey].meta.execSteps`
  //   ⇒ 卡片与气泡不会各说各话（见 dispatch.slice 的 selectDispatchExecSteps）。
  const runningDispatchSteps = useSelector((state: RootState) =>
    selectDispatchExecSteps(state, runningDispatch ?? undefined),
  );
  const runningTaskEmpName = runningTask
    ? employees.find((e: any) => e.id === runningTask.assigneeId)?.name ?? runningTask.assigneeId
    : null;
  const characters: CharacterCard[] = useMemo(
    () => employees.map(employeeToCharacterCard),
    [employees]
  );
  const settings = useSelector((state: RootState) => state.settings.settings);
  const useCharacterSystem = settings?.useCharacterSystem ?? true;
  const globalVoiceSettings: Record<string, unknown> = settings?.voice ?? {};

  // Determine effective voice settings: character-specific if useGlobalVoice is explicitly false
  const activeCharacter = activeSession?.characterId
    ? characters.find((c) => c.id === activeSession.characterId)
    : undefined;
  // v1.0.33 / plan 074 W4 —— 停滞看门狗的前端状态（员工/角色直连路径）。
  // ⭐ 只提示、**不干预**：绝不因为停滞去停会话（深度思考本来就慢）。
  // session key 格式与 sidecar 的 `employeeIdToSessionKey` 一致：
  // `clawdao:employee:<characterId>`。
  const charStallHint = useSelector((state: RootState) =>
    activeCharacter
      // ⭐ v1.0.32 / plan 070 W3 —— 收拢到 sessionIdentity（前端唯一入口）。
      ? state.stallHint?.bySession?.[legacyEmployeeTopic(activeCharacter.id)]
      : undefined,
  );
  // v1.0.29-pi bug 003 — historical session employee missing detection.
  // True when the session has no employee data at all, OR the referenced
  // employee no longer exists in the current team roster (team switch).
  const sessionEmployeeMissing = !draftProjectId && activeSession
    // ⭐⭐ v1.0.33 / fix-52 —— **CEO 会话不是「缺员工」**。
    //
    // 真机（2026-10-31）：`clawdao:ceo:<sid>` 的会话在 SessionPanel 里也会
    // 命中这条闸门（CEO 没有 characterId / agentIds）⇒ 显示
    // 「该会话的员工数据缺失，无法发送消息」—— 而它根本不需要员工。
    // 用户看到的「员工数据缺失仍然存在」就是这个假阳性。
    && !isCeoSessionId(activeSession.id)
    ? !activeSession.characterId && (!activeSession.agentIds || activeSession.agentIds.length === 0)
      ? true
      : !!(activeSession.characterId && !characters.some(c => c.id === activeSession.characterId))
    : false;
  // ⭐ v1.0.34 / plan 097 —— 语音配置解析**收敛到共享 hook**。
  //
  // 修复前这里是一份**逐字副本**（另两份在 `ceo-chat.tsx` 与
  // `hooks/useResolvedVoiceConfig.ts`），规则还不一致 ⇒ 同一份配置在不同
  // 页面解析出不同结果；且**没有任何降级** ⇒ 本地语音服务没起时，
  // 麦克风彻底不可用（用户 2026-11-06 报的那条）。
  //
  // ⇒ 现在统一走 `useResolvedVoiceConfig`（合并规则与 provider 计划各一份）。
  const {
    effectiveVoiceSettings: voiceSettings,
    sttOptions,
    ttsOptions,
  } = useResolvedVoiceConfig(
    activeCharacter,
    globalVoiceSettings,
    aigcInstances,
    modelEntries,
    aigcPackages,
  );

  // Filter out internal modules (clawdao-bridge etc.) — they are not user-facing agents
  const INTERNAL_AGENT_IDS = new Set(['clawdao-bridge', 'clawdao', 'bridge']);
  const runningAgents = instances.filter((i: any) =>i.status === 'running' && !INTERNAL_AGENT_IDS.has(i.id) && !INTERNAL_AGENT_IDS.has(i.agentType));
  // Debug: log instances only when they change (avoid console spam on every render)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (instances.length > 0) {
      console.log('[SessionPanel] runningAgents:', runningAgents.map((a: any) =>({ id: a.id, type: a.agentType, status: a.status })));
    }
  }, [instances.length, runningAgents.length]);

  // STT for voice input —— ⭐ v1.0.34 / plan 097：选项来自共享 hook
  // （含**降级备选**：本地服务没起 ⇒ 自动改用浏览器默认语音识别）。
  const stt = useSTT(sttOptions);


  // TTS for voice output —— 同样来自共享 hook（避免各处各拼一份）。
  const tts = useTTS(ttsOptions);

  // v1.0.28-pi plan 20 stage 6 — file picker now shared with the
  // CEO chat panel via `useAttachmentPicker`. The hook owns the
  // Tauri dialog vs. browser fallback plus image / text / binary
  // branches. Attachment payloads flow into `handleSendMessage`
  // (set on the user message's `attachments` field; not part of
  // the sidecar JSONL).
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

  // v1.0.32（用户反馈 2026-09-29）— 「沿用当前会话的应用 / 员工 / 角色」
  // 建新会话的单一入口。Ctrl+N 快捷键与 token 药丸上方的「会话过长 →
  // 新建会话」预警按钮共用它，避免两处 payload 漂移。
  const handleInheritNewSession = useCallback(() => {
    void dispatch(createSession({
      title: t('session.defaultTitle', '新会话'),
      agentIds: activeSession?.agentIds ?? [],
      characterId: activeSession?.characterId ?? null,
      avatarType: activeSession?.avatarType ?? null,
      avatarModelUrl: activeSession?.avatarModelUrl ?? null,
      projectId: activeSession?.projectId ?? null,
    }));
  }, [dispatch, t, activeSession]);

  // v1.0.28-pi plan 20 stage 3 — keyboard shortcuts for session ops.
  // Ctrl+N / Cmd+N: create new session. Ctrl+R: focus the active
  // session's rename input (a DOM query; no Redux needed). Ctrl+D /
  // Cmd+D: confirm + delete. The hook filters typing contexts so the
  // shortcuts don't shadow native browser bindings.
  //
  // ⭐ v1.0.37 / plan 157 —— `hooks/useSessionShortcuts.ts` **已删除**：
  //   三个键收编到**统一快捷键注册表**（`features/keyboard`）⇒ 派发只有
  //   一条路，而且这三个键可以在「系统设置 › 快捷键」里改。
  //   派发器会自己跳过「正在打字」的场景（原 hook 的老规矩）。
  useShortcutAction('session.new', handleInheritNewSession, !!activeSessionId);
  useShortcutAction(
    'session.rename',
    () => {
      // ponytail: focus the first rename input found in the sidebar.
      // A more refined impl would scope by session id; for now we
      // pick whichever row is mounted first.
      const input = document.querySelector<HTMLInputElement>(
        'aside input[data-session-rename]',
      );
      input?.focus();
      input?.select();
    },
    !!activeSessionId,
  );
  useShortcutAction(
    'session.delete',
    () => {
      if (!activeSessionId) return;
      const target = sessions.find((s) => s.id === activeSessionId);
      if (!target) return;
      handleDeleteSession(target);
    },
    !!activeSessionId,
  );

  // ⭐ v1.0.37 / plan 157 —— 本页（「员工」）的右键菜单。
  //   基础项（全选 / 复制 / 粘贴…）由宿主自动追加 ⇒ 用户在会话列表里
  //   右键就能复制会话名、粘贴路径等。
  const rootRef = React.useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'sessions',
    items: [
      {
        id: 'sessions.new',
        label: '新建会话',
        icon: 'newFile',
        onSelect: () => handleInheritNewSession(),
      },
      {
        id: 'sessions.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  // Auto-scroll via useAutoScroll hook (v1.0.25 — module bus cleanup)
  // See hooks/useAutoScroll.ts for smart scroll behavior (pause on user scroll, ⬇️ button)

  // v1.0.29-pi plan 23 stage 0b — the previous "retroactive project
  // tag" useEffect is **intentionally removed**: a session's
  // `projectId` is locked at creation and must NOT drift when the
  // user activates a different project. The two real places that
  // mutate projectId (and dispatch the persistence thunk) are now:
  //   1. `handleCreateSession` — sets it on a brand-new session from
  //      the global active project (no change).
  //   2. The sidebar's `onAssignProject / onRemoveProject` callbacks
  //      further down below — explicit user actions on an existing
  //      session row (also unchanged behaviorally, but now persists
  //      to Tauri Store via the thunk).

  // v1.0.33-fix（语音输入直写输入框）——
  //
  // 之前这里是一段本文件自带的「会话结束后把 transcript 追加进输入框」的
  // effect（v1.0.29-pi 引入，替代更早的「100ms 后自动发送」）。它能跑，
  // 但用户体感很差（2026-10-22 实测反馈：「语音输入有问题，不能直接将
  // 语音识别的文字输入到输入框里，怪怪的」）：
  //
  //   1. 条件 `if (stt.isListening || stt.isProcessing) return;`
  //      ⇒ 必须先停止录音，识别结果才进框；说话过程中输入框一直是空的。
  //   2. 临时识别文字渲染在输入框**外面**（下面那行斜体小字），
  //      看着像「识别出来了，但没进框」。
  //   3. 说话结尾没定稿的那几个字会丢（`useSTT` 收尾顺序问题，已修）。
  //
  // 现在统一交给共享 hook `useVoiceDraft`（CEO 视角同一个 hook，两边一致）：
  //   - `displayValue` = 输入框已有文字 + 实时识别文字 ⇒ 边说边显示在框里；
  //   - 会话结束时把识别文字真正提交进输入框（用户可继续编辑）；
  //   - `isVoiceActive` ⇒ 聆听中输入框只读、发送按钮禁用。
  const voiceDraft = useVoiceDraft({
    stt,
    value: messageInput,
    onChange: setMessageInput,
  });

  // ⭐ v1.0.37 / plan 153 —— **录音条**（图 2 样式）。
  //   录制中 / 正在做整段重转写 ⇒ 显示；「✓ 完成」停止录音、「✕ 取消」丢弃结果。
  const voiceRecording = React.useMemo(() => {
    if (!stt.isListening && !stt.isProcessing) return null;
    return {
      level: stt.level,
      elapsedSec: stt.elapsedSec,
      onCancel: () => stt.cancelListening(),
      onFinish: () => stt.stopListening(),
      finalizing: stt.isProcessing,
    };
  }, [
    stt.isListening,
    stt.isProcessing,
    stt.level,
    stt.elapsedSec,
    stt.cancelListening,
    stt.stopListening,
  ]);

  /**
   * v1.0.28 — stop-button handler. Delegates to the chatTaskRegistry
   * singleton:
   *
   *   1. Every live placeholder is marked cancelled (the registry
   *      sets `cancelled: true` so the dispatch layer drops late bus
   *      events for that placeholder).
   *   2. We dispatch `setMessageStopped` per placeholder so ChatBubble
   *      paints the `⏹ 已停止` footnote.
   *   3. The registry's `aborter` runs — that's the same handle
   *      `chatWithCharacter` / `sendMessagesViaBus` registered at task
   *      start. It lives in the singleton, so the call works no matter
   *      which component mount first hit the button.
   *
   * Replaces the old `pendingAgentMessages` + `cancelledPlaceholdersRef`
   * + `activeAbortRef` triple. Those refs were GC'd on panel unmount,
   * which is why the user-reported "切页面停止" symptom broke.
   */
  const stopChat = useCallback(() => {
    if (!activeSessionId) return;
    // ⭐⭐⭐ plan 105 —— **预派发窗口**里的「停止」。
    //
    // 用户点发送后，到真正 POST 出去之前还有一串 await（召回 / 记忆 / 落盘）。
    // 那段时间注册表里**还没有**这一轮 ⇒ 下面的 `abort()` 停不到它。
    // ⇒ 这里先把「这一条不许发出去」的标记立起来（流水线会看到它并放弃派发）。
    if (isSendingRef.current) {
      sendCancelledRef.current = true;
      setSlashError('正在取消这一条发送…');
      return;
    }
    const entry = chatTaskRegistry.getEntry(activeSessionId);
    if (!entry) return;

    const now = new Date().toISOString();
    // plan 065 Δ237 决定 ⑥：把**本次实际路由**一起记下。
    // 官方网关下厂商照跑完、账本全额落账（Δ227 实测）⇒ 气泡要告知；
    // 自有 Key 下 abort 真生效 ⇒ 不告知。详见 `ChatMessage.stoppedViaEntryId`。
    const viaEntryId = entry.viaEntryId;
    for (const [moduleKey, ph] of entry.placeholders) {
      chatTaskRegistry.markPlaceholderCancelled(activeSessionId, moduleKey);
      dispatch(
        setMessageStopped({
          sessionId: activeSessionId,
          messageId: ph.msgId,
          stoppedAt: now,
          viaEntryId,
        }),
      );
    }
    // ponytail: 用户主动停止 = 任务彻底结束。
    // 多 Agent 会话下某些 employee 可能没注册 placeholder
    // （size !== 0），abort 后自然 drain 永远不触发 finish，
    // isProcessing 翻不成 false → 输入区"运行中..."卡死。
    // abort + finish 双调：abort 让 aborter 跑（employeeSession.abort
    // 或 fallback flag），finish 强制设 isProcessing=false 并
    // 清 placeholder。Late events 来了不会进 dispatch handler
    // 的 cancelled 分支（已清），会进 updateMessage 路径但
    // placeholderId 找不到 → safe no-op。
    chatTaskRegistry.abort(activeSessionId);
    chatTaskRegistry.finish(activeSessionId);
  }, [activeSessionId, dispatch]);

  // Listen to agent router events (output from agents, voice input, etc.)
  useEffect(() => {
    const unsub = agentRouter.onEvent((event) => {
      if (!activeSessionId) return;
      const text = event.data?.text as string | undefined;

      // Handle agent output messages
      if (event.type === 'output:gen-ai:chat:message' && text && activeSessionId) {
        // ponytail: forward the streaming text delta to the live
        // timeline so the placeholder bubble shows "💬 …" rows in
        // addition to its final markdown content. Tail-merges with
        // adjacent text events in the reducer-equivalent below.
        const sourceModule = event.data?.sourceModule as string | undefined;
        const agentType = event.data?.agentType as string | undefined;
        const error = event.data?.error as boolean | undefined;

        // v1.0.28 — placeholder lookup moved to the registry. The
        // shape is the same (moduleKey → msgId), but the registry
        // survives panel unmount so a late bus event that arrives
        // after the user navigated away still resolves to the right
        // placeholder id (and is correctly dropped if the user
        // clicked 停止 while on another view).
        const taskEntry = chatTaskRegistry.getEntry(activeSessionId);
        const findPlaceholder = (): { moduleKey: string; msgId: string; cancelled: boolean } | undefined => {
          if (!taskEntry) return undefined;
          if (sourceModule) {
            const ph = taskEntry.placeholders.get(sourceModule);
            if (ph) return { moduleKey: sourceModule, ...ph };
          }
          if (agentType) {
            const exactKey = `${agentType}-${agentType}`;
            const exact = taskEntry.placeholders.get(exactKey);
            if (exact) return { moduleKey: exactKey, ...exact };
            // Fallback: find by agent type prefix (e.g., "opencode-xxx")
            for (const [key, ph] of taskEntry.placeholders.entries()) {
              if (key.startsWith(`${agentType}-`)) {
                return { moduleKey: key, ...ph };
              }
            }
          }
          return undefined;
        };
        const found = findPlaceholder();
        const placeholderId = found?.msgId;

        if (placeholderId) {
          // ponytail: if the user clicked 停止 while this placeholder
          // was in flight, drop the bus reply AND free the registry
          // entry. Without the explicit clear the entry would leak
          // forever (since we no longer clear it all at once in
          // stopChat), and the size===0 detection would never fire
          // to flip isProcessing back to false.
          if (found?.cancelled) {
            if (found) chatTaskRegistry.clearPlaceholder(activeSessionId, found.moduleKey);
            const remaining = chatTaskRegistry.getEntry(activeSessionId);
            if (!remaining || remaining.placeholders.size === 0) {
              chatTaskRegistry.finish(activeSessionId);
            }
            return;
          }
          // Update existing placeholder
          const newContent = error ? `❌ ${text}` : text;
          dispatch(
            updateMessage({
              sessionId: activeSessionId,
              messageId: placeholderId,
              content: newContent,
              status: error ? 'failed' : 'completed',
            })
          );
          // Update in sidecar JSONL
          const origMsg = activeSessionRef.current?.messages.find((m) => m.id === placeholderId);
          if (origMsg) {
            dispatch(persistMessage({ sessionId: activeSessionId, message: {
                id: placeholderId,
                role: origMsg.role as 'user' | 'agent' | 'system',
                agentId: origMsg.agentId || undefined,
                agentName: origMsg.agentName || undefined,
                content: newContent,
                timestamp: origMsg.timestamp,
                status: error ? 'failed' : 'completed',
                } }));
          }
          // Remove from pending after update
          if (found) {
            chatTaskRegistry.clearPlaceholder(activeSessionId, found.moduleKey);
            chatTaskRegistry.completePlaceholder(activeSessionId, found.moduleKey, error ? 'failed' : 'completed');
          }
          // ponytail: stop-button flag — when the bus delivers the
          // final reply, the placeholder is consumed. If no more
          // pending placeholders are left, drop the flag.
          const after = chatTaskRegistry.getEntry(activeSessionId);
          if (!after || after.placeholders.size === 0) {
            chatTaskRegistry.finish(activeSessionId);
          }
          // Auto TTS
          if (voiceSettings?.autoTTS && text && !error) {
            tts.speak(text);
          }
        } else {
          // No placeholder found — check for duplicate before adding.
          // This branch typically runs when the Bus output arrives after the
          // direct execute path has already completed and removed the pending entry.
          const session = activeSessionRef.current;
          const cleanText = text.replace(/^❌\s+/, '').trim();
          const alreadyExists = session?.messages.some((m) => {
            if (m.role !== 'agent') return false;
            if (m.agentId !== (agentType || 'unknown')) return false;
            // Exact match
            if (m.content === text) return true;
            // Near-match: same content without error prefix
            const cleanContent = m.content.replace(/^❌\s+/, '').trim();
            if (cleanContent === cleanText) return true;
            // Recent match: same agent posted very similar content within last 15s
            // (handles streaming race where partial content differs)
            const msgTime = m.timestamp ? new Date(m.timestamp).getTime() : 0;
            if (Date.now() - msgTime < 15000 && cleanContent.slice(0, 120) === cleanText.slice(0, 120)) {
              return true;
            }
            return false;
          });
          if (!alreadyExists) {
            const msg = {
              id: crypto.randomUUID(),
              role: 'agent' as const,
              agentId: agentType || 'unknown',
              agentName: sourceModule || agentType || 'Agent',
              content: text,
              timestamp: new Date().toISOString(),
            };
            dispatch(addMessage({ sessionId: activeSessionId, message: msg }));
            dispatch(persistMessage({ sessionId: activeSessionId, message: msg }));
          }
        }
        return;
      }

      // plan 25 — unified tool-call events from all agent paths
      // forwards `tool_event` from the gateway onto the bus as
      // `output:clawdao:tool-call`. All agent paths (Pi adapter / Base adapter / CEO chat / task queue) emit this.
      // message with a chip showing the tool name + parameters + result.
      if (event.type === EVENT_TOOL_CALL) {
        console.log('[SessionPanel:diag] EVENT_TOOL_CALL', {
          toolName: (event.data?.toolCall as any)?.name,
          activeSessionId,
          agentType: event.data?.agentType,
          sourceModule: event.data?.sourceModule,
          timestamp: new Date().toISOString(),
        });
        const toolCall = event.data?.toolCall as
          | { name: string; parameters?: string; result?: string; success?: boolean; durationMs?: number; callId?: string }
          | undefined;
        if (!toolCall?.name || !activeSessionId) return;
        const sourceModule = event.data?.sourceModule as string | undefined;
        const agentType = event.data?.agentType as string | undefined;
        // ponytail: surface the same tool call in the live timeline of
        // the matching placeholder bubble. The dispatch(addToolCall)
        // below already creates a `role: 'tool'` chip AFTER the
        // placeholder is replaced — this row shows it inline during the
        // streaming phase, before the placeholder→content swap.
        //
        // v1.0.28 — placeholder lookup moved to the registry.
        const liveMsgId = sourceModule
          ? chatTaskRegistry.getPlaceholder(activeSessionId, sourceModule)?.msgId
          : agentType
            ? chatTaskRegistry.getPlaceholder(activeSessionId, `${agentType}-${agentType}`)?.msgId
            : undefined;
        if (liveMsgId) {
          // ponytail: plan 20 stage 2b — the inline tool-call live
          // timeline was deleted. <ChatBubble />'s ToolCard renders
          // the tool invocation from the persisted `role: 'tool'`
          // message dispatched below; no per-event live push needed.
        }
        // Find the agentId matching the source module so the chip can
        // appear under the correct conversation. If we can't match, we
        // still add it to the active session (graceful fallback).
        const matchedAgentId = sourceModule?.includes('-')
          ? sourceModule.split('-').slice(1).join('-')
          : agentType;
        // plan 25 — EXECUTE ALL events (incl Pi adapter) through this listener.
        // Pi adapter path (pi.ts:361): Pi gateway SSE → agentRouter.sendEvent(EVENT_TOOL_CALL)
        //   → SessionPanel listener. This is the ONLY source of ExecStep data for Pi sessions.
        // processUserInput.ts handles ONLY non-Pi module bus tool_call events (Base adapter).
        // No double dispatch. Pi gateway vs module bus = separate event channels.
        // stepSkey normalization ensures session key matches chatSession.slice.
        // accepts both, so we just push with the bare uuid.
        {
          // 2026-07-24 — bug 018: re-resolve the placeholder id here
          // because the outer `let placeholderId` lives in a sibling
          // `if` block (line 444, `output:gen-ai:chat:message`) and
          // TypeScript correctly refuses to extend its scope across
          // event-type branches. The lookup is the same shape used by
          // the liveMsgId lookup at line 578.
          //
          // v1.0.28 — same registry-backed lookup as above.
          const stepMessageId = (sourceModule
            ? chatTaskRegistry.getPlaceholder(activeSessionId, sourceModule)?.msgId
            : agentType
              ? chatTaskRegistry.getPlaceholder(activeSessionId, `${agentType}-${agentType}`)?.msgId
              : undefined) ?? activeSessionId;
          const step: ExecStep = {
            id: toolCall.callId ?? `${activeSessionId}-${toolCall.name}-${Date.now()}`,
            callId: toolCall.callId ?? `${activeSessionId}-${toolCall.name}-${Date.now()}`,
            messageId: stepMessageId,
            kind: deriveExecStepKind(toolCall.name),
            command: toolCall.name,
            argsPreview: toolCall.parameters,
            output: toolCall.result,
            status: toolCall.success === false ? 'failed' : 'completed',
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: toolCall.durationMs,
          };
          const stepSkey = activeSessionId.startsWith('clawdao:') ? activeSessionId : `clawdao:${activeSessionId}`;
          dispatch(addSession({ sessionKey: stepSkey, role: 'employee' }));
          dispatch(pushExecStep({ sessionKey: stepSkey, step }));
          dispatch(completeExecStep({
            sessionKey: stepSkey,
            callId: step.callId,
            status: step.status,
            finishedAt: step.finishedAt ?? new Date().toISOString(),
            output: step.output,
            durationMs: (step as any).durationMs,
          }));
        }
        dispatch(addToolCall({
          sessionId: activeSessionId,
          toolCall: {
            name: toolCall.name,
            parameters: toolCall.parameters,
            result: toolCall.result,
            success: toolCall.success,
            durationMs: toolCall.durationMs,
          },
          agentId: matchedAgentId,
          agentName: agentType || matchedAgentId,
        }));
        return;
      }

      // Handle external input:text events (e.g. from Overlay voice or Pipeline)
      if ((event.type === 'input:text' || event.type === 'input:text:voice') && text) {
        const source = event.data?.source as string | undefined;
        // Ignore events broadcast by handleSendMessage itself to prevent
        // duplicate agent invocation.
        if (source === 'clawdao-user') {
          return;
        }
        const extMsg = {
          id: crypto.randomUUID(),
          role: 'system' as const,
          content: event.type === 'input:text:voice' ? `🎤 [Voice] ${text}` : `[Bus] External input: ${text}`,
          timestamp: new Date().toISOString(),
        };
        dispatch(addMessage({ sessionId: activeSessionId, message: extMsg }));
        dispatch(persistMessage({ sessionId: activeSessionId, message: extMsg }));
        sendMessagesViaBus(text);
      }

      // NOTE: 'input:voice' handling removed — voice input from Overlay now flows
      // through the same path as text input (overlay:voice-transcribed → App.tsx
      // dispatch → session store). The separate 'input:voice' Bus event was causing
      // duplicate agent invocation and duplicate system messages.
    });
    return () => unsub();
  }, [activeSessionId, dispatch]);

  /**
   * Send user message to all agents in the session.
   * Creates placeholders and routes messages via direct adapter execution.
   * Falls back to Module Bus if direct execution is not available.
   */
  const sendMessagesViaBus = (
    message: string,
    extraAgentIds?: string[],
    chatHistory?: Array<{ role: string; content: string; agentName?: string }>
  ) => {
    if (!activeSessionId) return;

    const agentIds = extraAgentIds || activeSession?.agentIds || [];
    for (const agentId of agentIds) {
      const agent = registry.find((a) => a.id === agentId);
      const moduleName = `${agentId}-${agentId}`;

      // v1.0.27-pi bug 022 follow-up — the old "skip if already
      // pending" dedup silently dropped follow-up messages to the
      // same agent. With `streamingBehavior: 'followUp'` in the
      // agent-server + chatWithCharacter (see the GatewayBusyError
      // retry there), we WANT to allow multiple in-flight messages
      // for the same agent — the SDK queues them and runs each in
      // turn. The user gets a new "正在思考" placeholder per
      // message, which is the desired visual signal that the new
      // message is queued after the previous one.
      //
      // We still need ONE place to deduplicate: the case where the
      // same user click accidentally fires `handleSendMessage`
      // twice (React 18 strict mode in dev re-runs effects, double
      // `onSubmit` triggers, etc.). The previous design handled
      // this by skipping the second send, but the dedup key was
      // `pendingAgentMessages.has(moduleName)` — i.e. "is this
      // agent already busy?" — which conflates "double-click" with
      // "user typed a follow-up". A better key is "did we JUST
      // create a placeholder with the same message text?". For
      // now we keep the dedup loose: always proceed, and let
      // chatWithCharacter + the SDK sort out the actual concurrency.
      // (The cost of a single accidental double-click is one extra
      // queued message, not a dropped follow-up.)

      const placeholderId = crypto.randomUUID();

      // v1.0.28 — register the placeholder in the runtime registry.
      // The component-local `pendingAgentMessages` map is gone; the
      // registry is the single source of truth and survives panel
      // unmount so a late bus event still resolves to the right
      // placeholder id. The registry also drives `isProcessing` for
      // us — no separate `setIsChatProcessing(true)` needed.
      //
      // ⭐⭐⭐ plan 105 —— 改用 `beginTurn()`（**追加**而不是「覆盖」）：
      // 旧的 `register()` 会**调用上一轮的 aborter** ⇒ 把同会话正在跑的
      // 角色回合**中途杀掉**（而员工路径的意图恰恰是「同会话允许排队多轮」）。
      chatTaskRegistry.beginTurn({
        sessionId: activeSessionId,
        moduleKey: moduleName,
        msgId: placeholderId,
        // The Bus path is event-driven, not promise-based ⇒ 没有可取消的
        // in-flight promise ⇒ 登记一个 noop，让占位有父条目。
        aborter: () => { /* Bus path has no in-flight promise to cancel */ },
      });

      const placeholderMsg = {
        id: placeholderId,
        role: 'agent' as const,
        agentId,
        agentName: agent?.displayName || agentId,
        content: `${agent?.displayName || agentId} ${t('session.thinking')}`,
        timestamp: new Date().toISOString(),
        status: 'thinking' as const,
      };
      dispatch(addMessage({ sessionId: activeSessionId, message: placeholderMsg }));

      // ponytail: plan 20 stage 2b — the seed pushLiveStep call was
      // deleted. The placeholder's `status: 'thinking'` now drives
      // <ChatBubble isLive /> directly, which renders its own spinner.

      // ── Check agent runtime status BEFORE sending ──
      const runtimeInstance = instances.find(
        (i) => i.agentType === agentId && i.status === 'running'
      );
      if (!runtimeInstance) {
        const errContent = `❌ ${agent?.displayName || agentId} 未启动。请先在 Agent Hub 中启动该 Agent，然后再发送消息。`;
        console.warn('[SessionPanel]', errContent);
        dispatch(
          updateMessage({
            sessionId: activeSessionId,
            messageId: placeholderId,
            content: errContent,
          })
        );
        const origMsg = activeSessionRef.current?.messages.find((m) => m.id === placeholderId);
        if (origMsg) {
          dispatch(persistMessage({ sessionId: activeSessionId, message: {
              id: placeholderId,
              role: origMsg.role as 'user' | 'agent' | 'system',
              agentId: origMsg.agentId || undefined,
              agentName: origMsg.agentName || undefined,
              content: errContent,
              timestamp: origMsg.timestamp,
              status: 'completed',
              } }));
        }
        // ponytail: 2026-07-18 — release the placeholder handle AND
        // re-check the gate (size===0 → idle button). Inline delete
        // alone left the StopIcon stuck when this was the only/last
        // agent in the loop.
        releaseChatHandle(moduleName);
        continue;
      }

      // Use provided history or build from session messages
      const history = chatHistory || activeSession?.messages.slice(-20).map((m: any) =>({
        role: m.role,
        content: m.content,
        agentName: m.agentName,
      })) || [];

      // Check if adapter is registered on the module bus.
      // If registered, we rely on the Bus event-driven path (input:text → adapter consumer → output)
      // and do NOT call execute() directly, avoiding double invocation.
      // If NOT registered, fallback to direct execute for backward compatibility.
      const isRegisteredOnBus = busModules.some(
        (m) => m.name === moduleName || m.name.startsWith(`${agentId}-`)
      );

      if (isRegisteredOnBus) {
        console.log('[SessionPanel] Agent registered on Bus, skipping direct execute:', agentId);
        // The input:text Bus event (from App.tsx or handleSendMessage) will trigger
        // the adapter consumer, and the output:gen-ai:chat:message event will update
        // this placeholder. No further action needed here.
      } else {
        // Fallback: direct execute for adapters not yet migrated to Bus-only
        console.warn('[SessionPanel] Agent not on Bus, using direct execute:', agentId);
        setTimeout(async () => {
          try {
            const result = await agentRuntime.execute(agentId, {
              id: crypto.randomUUID(),
              type: 'input:text',
              payload: { message, sessionId: activeSessionId, history },
            });

            if (result.success && result.data?.text) {
              const newContent = String(result.data.text);
              dispatch(
                updateMessage({
                  sessionId: activeSessionId,
                  messageId: placeholderId,
                  content: newContent,
                  status: 'completed',
                })
              );
              const origMsg = activeSessionRef.current?.messages.find((m) => m.id === placeholderId);
              if (origMsg) {
                dispatch(persistMessage({ sessionId: activeSessionId, message: {
                    id: placeholderId,
                    role: origMsg.role as 'user' | 'agent' | 'system',
                    agentId: origMsg.agentId || undefined,
                    agentName: origMsg.agentName || undefined,
                    content: newContent,
                    timestamp: origMsg.timestamp,
                    status: 'completed',
                    } }));
              }
              if (voiceSettings?.autoTTS) {
                tts.speak(newContent);
              }
            } else if (!result.success) {
              const errText = result.error || result.data?.text || t('session.agentError');
              const failContent = `❌ ${agent?.displayName || agentId}: ${errText}`;
              dispatch(
                updateMessage({
                  sessionId: activeSessionId,
                  messageId: placeholderId,
                  content: failContent,
                  status: 'failed',
                })
              );
              const origMsg = activeSessionRef.current?.messages.find((m) => m.id === placeholderId);
              if (origMsg) {
                dispatch(persistMessage({ sessionId: activeSessionId, message: {
                    id: placeholderId,
                    role: origMsg.role as 'user' | 'agent' | 'system',
                    agentId: origMsg.agentId || undefined,
                    agentName: origMsg.agentName || undefined,
                    content: failContent,
                    timestamp: origMsg.timestamp,
                    status: 'completed',
                    } }));
              }
              // ponytail: 2026-07-18 — same gate-state fix; inline
              // delete alone leaves the StopIcon stuck.
              releaseChatHandle(moduleName);
            }
          } catch (directErr) {
            console.warn('[SessionPanel] Direct execution failed:', directErr);
            const failContent = `❌ ${agent?.displayName || agentId}: ${directErr instanceof Error ? directErr.message : String(directErr)}`;
            dispatch(
              updateMessage({
                sessionId: activeSessionId,
                messageId: placeholderId,
                content: failContent,
                status: 'failed',
              })
            );
            const origMsg = activeSessionRef.current?.messages.find((m) => m.id === placeholderId);
            if (origMsg) {
              dispatch(persistMessage({ sessionId: activeSessionId, message: {
                  id: placeholderId,
                  role: origMsg.role as 'user' | 'agent' | 'system',
                  agentId: origMsg.agentId || undefined,
                  agentName: origMsg.agentName || undefined,
                  content: failContent,
                  timestamp: origMsg.timestamp,
                  status: 'completed',
                  } }));
            }
            // ponytail: 2026-07-18 — direct-execute catch path also
            // runs through releaseChatHandle so the input button
            // returns to send when no other placeholders are
            // pending.
            releaseChatHandle(moduleName);
          }
        }, 50);
      }
    }
  };

  // NOTE: executeAgentTasks has been replaced by sendMessagesViaBus (Bus event-driven)

  const generateDefaultTitle = (agents: string[]) => {
    const now = new Date();
    const timeStr = `${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (agents.length === 0) return `${t('session.newSession')} ${timeStr}`;
    const agentNames = agents
      .map((id) => registry.find((a) => a.id === id)?.displayName || id)
      .join(' + ');
    return `${agentNames} · ${timeStr}`;
  };

  // Resolve LLM config for a character from modelSlice entries.
  //
  // ponytail: 2026-09-30 (clawdao plan 065 §0.0 Δ9 / W3) — the old
  // `if (!character?.provider?.engineId) return null;` was the technical
  // blocker for the "一次设置全部切换到官方算力" master switch. With a
  // hard null the caller spread nothing into the agent-server request, so
  // the sidecar fell into `findInitialModel()` and 500'd with
  // "No API key found for the selected model".
  //
  // That bites exactly when a user flips the global switch: a character
  // with no explicit provider (or one pointing at an entry that just got
  // removed/replaced) must fall through to the shared resolver chain —
  // the SAME chain every other surface uses — not to nothing.
  //
  // Priority is unchanged: an explicit per-character binding still wins.
  // Only when it's absent or dangling do we fall back to
  // `resolveModelConfig` (CEO → any employee → activeModelIds → first
  // enabled), which is what makes the master switch actually take effect
  // for every character at once.
  const resolveCharacterLLM = (
    character: CharacterCard | undefined,
    entries: ModelEntry[]
  ): {
    provider: ProviderConfig;
    model: string;
    temperature?: number;
    maxTokens?: number;
    chatParams?: Record<string, unknown>;
    modelEntry?: ModelEntry;
  } | null => {
    // 1) Explicit character binding — highest priority.
    //
    // ⭐ fix-52：库里存的可能是 **条目 id**（`api-llm-…`）也可能已经是
    //   **wire id**（`deepseek` / `minimax-cn`）⇒ 只按 `e.id ===` 找会
    //   漏掉后者 ⇒ 回落到共享链 ⇒ 实际用 CEO/全局模型（「设置没生效」）。
    //   ⇒ 用 `providerMatchesEntry`（全仓同一份容忍规则）。
    const boundEntry = character?.provider?.engineId
      ? entries.find((e) => e.id === character.provider!.engineId)
        ?? entries.find((e) => providerMatchesEntry(e, character.provider!.engineId))
      : undefined;

    // 2) Fall back to the shared resolver chain. `modelState` is read at
    //    call time (not render time) so a settings change that lands
    //    between render and send is still picked up.
    let entry = boundEntry;
    let fallbackModel = '';

    if (!entry) {
      const resolved = resolveModelConfig('llm', {
        ceo: null,
        employees,
        modelState: modelStateFromEntries(entries) as any,
      });
      if (resolved) {
        entry = resolved.entry;
        fallbackModel = resolved.model;
      }
    }

    if (!entry) return null;
    // ⭐ fix-52：显式给出 **wire providerId** —— 下游（SessionPanel → sidecar）
    //   优先用它；不再靠 `providerIdFromDisplayName(entry.name)` 再推一次
    //   （对非 ASCII 显示名会推成空串）。
    const wireProviderId = wireProviderIdOfEntry(entry);
    // ⭐ v1.0.36 —— 归属校验统一走 resolver.isModelOfEntry（不再本地抄一份）。
    //   这里保留自己的优先级链：角色模型 → resolver 的 fallbackModel → 条目默认。
    const requestedModel = character?.provider?.model;
    const requestedValid = isModelOfEntry(entry, requestedModel);
    return {
      provider: {
        id: entry.id,
        name: entry.name,
        category: 'llm',
        providerId: wireProviderId,
        baseUrl: entry.baseUrl,
        // D-1 (Plan 037 v3 §3.2) — apiKey from auth.json cache, legacy
        // entry field only as fallback.
        apiKey: resolveEntryApiKey(entry),
        models: entry.models,
        defaultModel: entry.defaultModel,
        enabled: entry.enabled,
      },
      // Character's own model wins **if it belongs to this entry**;
      // otherwise whatever the resolver already validated; finally the
      // entry's own defaults.
      model: (requestedValid ? requestedModel : undefined)
        || fallbackModel
        || entry.defaultModel
        || entry.models[0]
        || '',
      temperature: character?.provider?.temperature,
      maxTokens: character?.provider?.maxTokens,
      // v1.0.25 fix-llm-chat-params — per-character chatParams (top_p,
      // reasoning.*, thinking.*, vendor-private). User-setting layer
      // (middle priority) in resolveChatParams's 3-layer merge.
      chatParams: character?.provider?.chatParams,
      // The ModelEntry is what the gateway needs to pull per-model
      // defaults (e.g. Kimi Coding → temperature: 1).
      modelEntry: entry,
    };
  };

  // Chat directly with the character's LLM when no agents are in the session.
  // ponytail: 2026-07-19 — `character`, `sessionId`, and the messages
  // array are passed in as args (not read from render-time closure
  // vars like `activeCharacter` / `activeSessionId` / `activeSession`).
  // In draft mode those closure vars are stale (activeSession is
  // `undefined` because the session didn't exist at render time), so
  // the call would silently bail out. The handleSendMessage draft
  // branch now threads the freshly-materialised session + character
  // through, which is the only way the first message gets routed
  // to the LLM.
  const chatWithCharacter = async (
    message: string,
    memoryFragmentArg: string | undefined,
    character: CharacterCard,
    sessionId: string,
    sessionMessages: SessionMessage[],
    // v1.0.27-pi follow-up — per-turn runtime prefs (能力/思考/授权/浏览器).
    prefs?: ChatRuntimePrefs,
    // v1.0.30 — onion 入口。Attachment[] 由调用方（handleSendMessage）
    // 通过 `attachmentsToContentBlocks` 转成 `ContentBlock[]` 喂给
    // `session.prompt(text, { content })`。这条路径下 image / 文本附件
    // 走原生 content block 通道,不再依赖"写盘 + read 工具"side channel
    // —— vision 模型（如 MiniMax-M3）能直接看到图。
    attachments?: Attachment[],
    // ⭐ v1.0.34 / plan 105 —— 本轮的**内容指纹**（注册表靠它判「同内容重发」）。
    sendFingerprint?: string,
  ) => {
    if (!character || !sessionId) return;

    const placeholderId = crypto.randomUUID();
    const placeholderMsg = {
      id: placeholderId,
      role: 'agent' as const,
      agentId: character.id,
      agentName: character.name,
      content: `${character.name} 正在思考...`,
      timestamp: new Date().toISOString(),
      status: 'thinking' as const,
    };
    dispatch(addMessage({ sessionId, message: placeholderMsg }));

    // ponytail: stop-button wiring — the chatWithCharacter path used to
    // orphan this placeholder from pendingAgentMessages, leaving
    // isChatProcessing false → input button never morphed to the red
    // StopIcon. Register under the same `${id}-${id}` module key the
    // bus text-event handler looks up so (a) the stop button activates
    // AND (b) the eventual text event lands on this placeholder to
    // replace "正在思考…" with the real reply.
    //
    // ⭐⭐⭐ v1.0.34 / plan 105 —— **moduleKey 必须每轮唯一**。
    //
    // 旧 key 是 `${character.id}-${character.id}`（**每轮都一样**）⇒
    // 同一角色的第二轮会把第一轮的占位**顶掉**（map 的 key 相同）
    // ⇒ 第一轮的气泡**永远停在「正在思考」**（真机 2026-11-10 截图里
    // 那三个卡住的气泡就是这么来的）。
    // ⇒ 现在带上本轮的 placeholderId ⇒ 每轮各占各的 key。
    const charModuleKey = `${character.id}-${character.id}#${placeholderId}`;
    // v1.0.28 — placeholder goes to the runtime registry. The old
    // `pendingAgentMessages.current.set(...) + setIsChatProcessing(true)`
    // pair is replaced with a single `setPlaceholder` call. The
    // registry flips isProcessing internally; no separate useState
    // write is needed. The registry outlives the panel so a late bus
    // event that arrives after the user navigated away still resolves
    // to this placeholder id.
    //
    // ⭐⭐⭐ plan 105 —— 改用 `beginTurn()`：**追加**而不是**覆盖**。
    // `register()` 的旧语义是「新的一轮 ⇒ 杀掉上一轮 + 替换整个占位表」，
    // 而员工路径的设计意图恰恰是「同会话允许排队多轮」（见上面的注释）。
    // ⇒ 意图与实现相反 = 卡住的气泡 + 被中途杀掉的回合。
    chatTaskRegistry.beginTurn({
      sessionId,
      moduleKey: charModuleKey,
      msgId: placeholderId,
      ...(sendFingerprint ? { fingerprint: sendFingerprint } : {}),
    });
    // ponytail: plan 20 stage 2b — seed pushLiveStep call deleted; the
    // placeholder's `status: 'thinking'` drives <ChatBubble isLive />.

    // Plan 044 (W2) — 员工/角色直连 Pi 会话绕过 buildEmployeeSystemPrompt，
    // 这里补充共享的 plan-first 规则文本（单一来源，与 CEO/Employee prompt 同源）。
    // Bug fix (v1.0.29 multi-session review) — 还要把 MCP 工具目录 + 技能目录注入，
    // 否则 LLM 看不到 sidecar 已注册的 update_plan / web_search / mcp__* / 技能工具，
    // 就只会用内置的 read/write/edit/bash 5 个，跑长任务时也不会先 update_plan。
    const baseSystemPrompt = await (async () => {
      const parts: string[] = [character.systemPrompt || 'You are a helpful assistant.', buildPlanUseRules(), buildAskUserQuestionRules()];
      try {
        const { buildToolCatalog } = await import('../../features/mcp/buildToolCatalog');
        const { buildConstantSkillCatalog, ensureSkillPoolReady } = await import('../../services/skills/skillCatalogInjection');
        // ⭐ 同 CEO 路径：先确保技能服务已初始化（幂等），否则「init 未完成
        // 就建会话」会让这个会话的 system prompt 里一个技能都没有
        // （而 system prompt 是会话创建时钉死的 ⇒ 事后补不回来）。
        await ensureSkillPoolReady();
        const { prompt: toolPrompt } = await buildToolCatalog({ onlyEnabled: true });
        if (toolPrompt) parts.push(toolPrompt);
        // v1.0.33 / plan 074 W2 —— 恒定层（id 清单），不是完整目录。
        // 与 CEO 路径共用 `skillCatalogInjection` 这个唯一入口（不直接调
        // `buildSkillCatalogShort`），免得两处各拼各的（§10 单一机制）。
        // ⭐ v1.0.33 / plan 075 W3 —— 「浏览器操控」开关关掉时不列 browser 技能
        // （sidecar 会剥离 browser 类工具 ⇒ 列了就是广告调不通的工具）。
        const skillCatalog = buildConstantSkillCatalog(undefined, { allowBrowser });
        if (skillCatalog) parts.push(skillCatalog);
      } catch (e) {
        // ponytail: tool catalog / skill catalog 失败时降级为空 —— 提示词纪律仍生效，
        // LLM 至少能用内置工具 + update_plan；add when：catalog 失败已成常态时改成红屏。
        console.warn('[chatWithCharacter] tool/skill catalog inject failed (non-fatal):', e);
      }
      return parts.join('\n\n');
    })();
    const systemPromptWithMemory = memoryFragmentArg
      ? `${baseSystemPrompt}\n\n${memoryFragmentArg}`
      : baseSystemPrompt;

    // Resolve the project cwd — the session's own project first, else the
    // globally-active project. Pi's native read/write/edit/bash tools operate
    // in this directory, so file writes land in the right place (mirrors the
    // Chat CEO capability the user asked to migrate here).
    // Resolve the project cwd — session-bound project → globally-active
    // project → knowledge-base workspace. Single shared resolver; legacy
    // `projectCwd` is no longer consulted so "无项目" can't leak into a
    // stale project dir.
    const { resolveSessionCwd } = await import('../../services/project/resolveSessionCwd');
    const cwd = await resolveSessionCwd({ sessionCwd: sessionMeta.projects[sessionId], sessionId, projectId: draftProjectId || undefined });

    // Bug 004-006: resolve the character-bound LLM up front so we can
    // pin the model into the sidecar request. The sidecar otherwise
    // walks the empty-auth.json fallback chain and 500s with
    // "No API key found for the selected model".
    const llm = resolveCharacterLLM(character, modelEntries);

    // ⭐ v1.0.34 / plan 100 —— 员工 SSE 正文的写合并器。
    //   在 `try` 之外声明，是为了让 `catch` 里的**所有**提前返回都能 dispose：
    //   否则一个悬挂的定时器会在「失败文案」落地之后又把半截正文 dispatch 回去。
    let streamThrottle: StreamDispatchThrottle | null = null;

    // Primary path: route through the agent-server so the character gets native
    // multi-turn tool calling (bash/read/write/edit) with the project cwd —
    // the same machinery as Chat CEO's `createCeoSessionViaAgentServer`.
    try {
      const { createEmployeeSessionViaAgentServer } = await import('../../services/adapters/agent-server');
      // ⭐⭐⭐ v1.0.33 / fix-53 —— 任务级会话（派工一单一会话）。
      //
      // 当前会话的 id 若是 `clawdao:employee:<id>:<sid>`（sidecar 派的活儿），
      // 就必须把 `<sid>` 透传下去 ⇒ topic + POST body 都落在**这个**会话上。
      // 否则会写回员工的历史会话（用户 2026-10-31：「还是在旧会话里执行」）。
      //
      // 前端自建会话（裸 uuid）⇒ `null` ⇒ 行为一字不变。
      const employeeSessionRef = employeeSessionRefOf(sessionId);
      const employeeSession = await createEmployeeSessionViaAgentServer({
        employeeId: employeeSessionRef?.employeeId ?? character.id,
        // ⭐ fix-53 —— 只对「任务级会话」生效（历史 1:1 会话不传）。
        ...(employeeSessionRef ? { sessionId: employeeSessionRef.sessionId } : {}),
        systemPrompt: systemPromptWithMemory,
        tools: [],
        cwd,
        // Bug 004-006: pin the character-bound model so the sidecar
        // doesn't fall into findInitialModel() with an empty auth.json.
        // Map the renderer-side ModelEntry id (e.g.
        // `api-llm-deepseek-1782206811858`) to the SDK's builtin
        // pi-ai provider id (e.g. `deepseek`) keyed off the entry
        // name — that's what auth.json actually stores under.
        //
        // ⚠️⚠️ 2026-10-10：同 `ceo-chat-service.ts` 的那个缺陷。
        //   `name.toLowerCase().replace(/\s+/g,'')` **只去空格、不删非 ASCII**，
        //   于是 "亿检链官方算力" 会原样变成 `"亿检链官方算力"` ——
        //   既匹配不上 sidecar 的 provider 目录，也过不了
        //   `agent-server.ts:417` 的 `=== 'ddn-official'` 判定 ⇒ 令牌同样不注入。
        //   ⇒ 一律优先取条目的显式 `providerId`，与 `providerSync.ts:93`、
        //     `client.ts:114`、`ceo-chat-service.ts` 同规则。
        ...(llm
          ? {
              modelProvider: llm.provider.providerId
                || providerIdFromDisplayName(llm.provider.name),
              modelName: llm.model,
            }
          : {}),
        // v1.0.27-pi follow-up — per-turn runtime prefs (能力/思考/授权/浏览器).
        capabilityIds: prefs?.capabilityIds,
        thinkingLevel: prefs?.thinkingLevel,
        allowBrowser: prefs?.allowBrowser,
        allowComputerUse: prefs?.allowComputerUse,
        alwaysApprove: prefs?.alwaysApprove,
      });
      // ponytail: register the abort handle so stopChat can actually
      // cancel the in-flight gateway fetch (closes the SSE stream and
      // rejects the pending prompt promise). Without this, click-stop
      // would only flip the placeholder to "已停止" while the model
      // kept generating server-side and the late reply still arrived.
      // v1.0.25 bug 006 — create the session shell immediately so the
      // session key exists in chatSession.sessions before any tool event
      // arrives. Without this, addSession only fires inside the tool event
      // handler below; if no tools are executed, the session is never created
      // and useSessionMetaForBubble can never find it after reload.
      const shellSkey = sessionId.startsWith('clawdao:') ? sessionId : 'clawdao:' + sessionId;
      dispatch(addSession({ sessionKey: shellSkey, role: 'employee' }));

      // v1.0.28 — replace the placeholder entry's aborter with the
      // real `employeeSession.abort()` handle. `register()` aborts the old
      // entry first, which is fine because that was the noop we
      // installed just above.
      //
      // ⭐⭐⭐ plan 105 —— 改用 `beginTurn()`：**同一个 moduleKey** ⇒ 只是把
      // 这一轮的占位/中止句柄**更新**成真的，**不动**同会话的其它轮。
      chatTaskRegistry.beginTurn({
        sessionId,
        moduleKey: charModuleKey,
        msgId: placeholderId,
        aborter: () => employeeSession.abort(),
        ...(sendFingerprint ? { fingerprint: sendFingerprint } : {}),
        // plan 065 Δ237 决定 ⑥：登记本次实际路由，供 stopChat 判定要不要告知计费
        viaEntryId: llm?.provider?.id,
      });
      // plan 25 — subscribe to gateway SSE tool events and forward to bus
      // so the SessionPanel can render ExecBlock folds for this character
      // session. Mirrors the Pi adapter's execute() path (pi.ts:349).
      // Without this, chatWithCharacter sessions silently drop all tool
      // events from the SSE stream — the Pi gateway emits them, the
      // gateway client forwards them to subscribers, but nobody subscribes.
      const _toolCallIds = new Map<string, string>();
      let textBuffer = "";
      // ⭐ plan 100 —— `textBuffer` 仍然**逐字精确累积**（TTS / 工具解析 /
      //   失败文案都读它）；只有「写 store」被节流到 ≤20 次/秒。
      //   `getText()` 在真正 dispatch 的那一刻才读 ⇒ 发出去的永远是最新全文。
      streamThrottle = createStreamDispatchThrottle({
        intervalMs: STREAM_DISPATCH_INTERVAL_MS,
        getText: () => textBuffer,
        isAborted: () => chatTaskRegistry.isPlaceholderCancelled(sessionId, charModuleKey),
        dispatch: (text) => {
          dispatch(updateMessage({ sessionId, messageId: placeholderId, content: text, status: 'thinking' }));
        },
      });
      const streamThrottleHandle = streamThrottle;
      employeeSession.subscribe(async (event: any) => {
        const eType = event.type;
        const p = event.payload;
        // Handle streaming text events — update placeholder in real-time
        if (eType === 'text') {
          const txt = p?.text || '';
          if (txt) {
            textBuffer += txt;
            streamThrottleHandle.push();
          }
          return;
        }
        // Handle task_output events (fallback for non-streaming text)
        if (eType === 'task_output') {
          const txt = p?.text || '';
          if (txt) {
            textBuffer = textBuffer || txt;
            streamThrottleHandle.push();
          }
          return;
        }
        // Handle tool events — real-time ExecBlock rendering via direct Redux dispatch
        if (eType !== 'tool_event') return;
        console.log("[SessionPanel:diag] tool_event arrived", { eType, rawType: (p as any)?.data?.updatePayload?.type, toolName: (p as any)?.data?.toolName, sessionId });
        const data = (p as { data?: any })?.data;
        if (!data?.toolName && !data?.name) return;
        const name = String(data.toolName || data.name || 'unknown_tool');
        const params = data.input || data.parameters || data.args;
        // ⭐⭐ v1.0.34 / plan 110 —— **载荷不能 `String()`**。
        //
        // 真机（`~/.clawdao/agent-server.db` 的 `bus_events`）里**所有**工具的
        // `result` 都是**对象**：`{content:[{type:'text',text:'…'}],details:{…}}`
        // ⇒ 旧代码 `String(data.result)` ⇒ `"[object Object]"`
        // ⇒ ① 计划回执解析不出来 ⇒ 胶囊永远是「计划 -」（用户 2026-11-12 报）；
        //    ② 执行步骤的「原始输出」折叠里也只剩 `[object Object]`。
        //
        // ⇒ `result` 改成 JSON 字符串（`flattenContentBlocks` 本就期待这个形状）。
        const result = stringifyToolPayload(
          data.output !== undefined ? data.output : data.result,
        );
        const isError = data.isError === true;
        // Plan 044 (W1/W2) — mirror `update_plan` tool results into
        // planSlice (员工路径消费点) + count tool starts for the
        // no-plan guardrail. `update_plan` 结果落地后由
        // planBridge.emitPlanUpdated 自动重置护栏计数。
        if (name === 'update_plan') {
          // ⭐⭐ plan 110 —— **两帧都要试**（args 与 result 互补，真机实测）。
          // 规则本体在 `planBridge.mirrorUpdatePlanFromToolEvent`（**唯一实现**，
          // employeeAdapter 那条路径也走它）⇒ 不写第二套解析。
          // ⚠️ 都认不出来 ⇒ 打 warn（**可见降级**），**绝不编造** `计划 0/0`。
          if (!mirrorUpdatePlanFromToolEvent(sessionId, data)) {
            console.warn('[SessionPanel] update_plan payload not mirrored into planSlice', {
              sessionId,
              hasResult: data.output !== undefined || data.result !== undefined,
              hasArgs: params !== undefined,
              resultPreview: typeof result === 'string' ? result.slice(0, 120) : undefined,
            });
          }
        }
        // Determine the raw SDK event type from updatePayload
        const updatePayload = data.updatePayload;
        const rawEventType = updatePayload?.type;
        // Plan 044 (W2) — 护栏计数：只统计一次「工具调用开始」（含无
        // start/update/end 分级的合并事件），避免 update 事件重复计数。
        if (
          name !== 'update_plan' &&
          (rawEventType === 'tool_execution_start' ||
            rawEventType === undefined ||
            rawEventType === null)
        ) {
          recordToolCall(sessionId);
        }
        const stepSkey = sessionId.startsWith('clawdao:') ? sessionId : 'clawdao:' + sessionId;
        // Use toolExecutionId for a stable callId across start/update/end events
        const toolExecutionId = updatePayload?.toolExecutionId;
        // bug 003 — use Map to ensure stable callId across start/update/end
        // (without this, Date.now() fallback produces a different callId per event)
        const toolKey = `${sessionId}:${name}`;
        const callId = toolExecutionId
          ? `pi-${sessionId}-${toolExecutionId}`
          : (_toolCallIds.get(toolKey) || `pi-${sessionId}-${name}-${Date.now()}`);
        _toolCallIds.set(toolKey, callId);
        // ⭐⭐ v1.0.34 / plan 107 —— **按 `toolCallId` 精确配对**（唯一正确的配对键）。
        //
        // 旧实现对 update / end 都直接用「本事件自己算出来的 `callId`」，
        // 而那个 callId 是按 `sessionId:name` 的 Map 推出来的 ⇒
        // **同名工具的两条并行调用会共用一把钥匙**；更要命的是
        // `update_plan` 与 `bash` 并行时（真机 JSONL 里同一条 assistant
        // 消息带两个 toolCall）二者的回执会被**交叉分配**
        // ⇒ `consumeUpdatePlanToolResult` 收到的是命令行输出 ⇒ 解析失败
        // ⇒ 计划胶囊永远不出现（用户 2026-11-10 截图问的就是这个）。
        //
        // 规则本体在纯函数 `pairToolEventToStep`（与重载路径
        // `hydrateFromSidecar` 的 `message.toolCallId` 配对**同源**）。
        const pairEventToOwnStep = (): { callId: string } => {
          const execSteps = store.getState().chatSession?.sessions?.[stepSkey]?.meta?.execSteps ?? [];
          const paired = pairToolEventToStep(execSteps, {
            toolCallId: typeof data.toolCallId === 'string' ? data.toolCallId : undefined,
          });
          if (!paired.degraded) {
            return { callId: paired.step!.callId || callId };
          }
          // ⚠️ 降级是**可见**的：老事件形状没有 toolCallId ⇒ 只能猜「最后一条 running」。
          if (paired.step) {
            console.warn('[SessionPanel] tool event without toolCallId — degraded pairing', {
              name,
              guessedCallId: paired.step.callId,
            });
          }
          return { callId: paired.step?.callId || callId };
        };

        if (rawEventType === 'tool_execution_start') {
          // Tool just started — running step immediately (bypass agentRouter round-trip)
          dispatch(addSession({ sessionKey: stepSkey, role: 'employee' }));
          dispatch(pushExecStep({
            sessionKey: stepSkey,
            step: {
              id: callId,
              callId,
              kind: deriveExecStepKind(name),
              command: name,
              messageId: placeholderId,
              argsPreview: params !== undefined
                ? (typeof params === 'string' ? params : JSON.stringify(params))
                : undefined,
              status: 'running',
              startedAt: new Date().toISOString(),
            },
          }));
          return;
        }

        if (rawEventType === 'tool_execution_update') {
          // Tool in progress — update output incrementally without changing status
          if (result) {
            dispatch(updateExecStepOutput({
              sessionKey: stepSkey,
              callId: pairEventToOwnStep().callId,
              output: result,
            }));
          }
          return;
        }


        // v1.0.23+ bug 003 — complete the step DIRECTLY instead of relying on
        // the EVENT_TOOL_CALL module bus round-trip, which may not arrive
        // (e.g. the agentRouter event listener is not registered for this session).
        if (rawEventType === 'tool_execution_end') {
          const own = pairEventToOwnStep();
          dispatch(completeExecStep({
            sessionKey: stepSkey,
            callId: own.callId,
            status: isError ? 'failed' : 'completed',
            finishedAt: new Date().toISOString(),
            output: result,
          }));
        }

        // Fallback: when rawEventType is undefined (Pi gateway sends combined events
        // without start/update/end stages), treat the event as a self-contained
        // completed step. Prevents exec steps being silently dropped when the
        // The module bus is disconnected (agentRouter.sendEvent would also fail).
        // Use a unique per-event callId (not _toolCallIds Map which reuses
        // the same callId for start/update/end grouping).
        if (rawEventType === undefined || rawEventType === null) {
          const fallbackCallId = `pi-${sessionId}-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          dispatch(addSession({ sessionKey: stepSkey, role: 'employee' }));
          dispatch(pushExecStep({
            sessionKey: stepSkey,
            step: {
              id: fallbackCallId,
              callId: fallbackCallId,
              kind: deriveExecStepKind(name),
              command: name,
              messageId: placeholderId,
              argsPreview: params !== undefined
                ? (typeof params === 'string' ? params : JSON.stringify(params))
                : undefined,
              output: result,
              status: isError ? 'failed' : 'completed',
              startedAt: new Date().toISOString(),
              finishedAt: new Date().toISOString(),
            },
          }));
        }


        // For tool_execution_end or unknown tool events, forward to
        // emitToolCallEvent (Plan 25 unified entry) which dispatches
        // directly to ceoChat (post ADR-034 Stage 3a — was: module bus
        // round-trip, which never reached ceoChat because Rust has no
        // `dao:bus:event` bridge). The `agentRouter.isConnected()` gate
        // is no longer needed — Redux dispatch is always reachable.
        emitToolCallEvent({
          sessionId,
          timestamp: new Date().toISOString(),
          sourceModule: `pi-${character.id}`,
          agentType: 'pi',
          toolCall: {
            name,
            parameters: params !== undefined
              ? (typeof params === 'string' ? params : JSON.stringify(params))
              : undefined,
            result,
            success: isError ? false : (result !== undefined ? true : undefined),
          },
        });
      });
      // v1.0.27-pi bug 022 — same cancel-then-retry race as the CEO
      // chat path. If the previous turn for this character is still
      // settling (cancel-then-resend, or a prior chatWithCharacter
      // call is still in flight), the SDK rejects plain `prompt()`
      // with "Agent is already processing". Catch the typed error
      // and retry with `streamingBehavior: 'followUp'` so the SDK
      // queues the message and the user sees "⏸ 已加入队列" instead
      // of a raw gateway-error toast.
      // Plan 044 (W2) — per-turn steering：多步骤作业进行中注入共享的
      // plan 进度锚点；无 plan 且上一轮连跑工具调用 ≥3 次时注入一次
      // 幂等的「请先 update_plan」护栏提醒（其余情况返回 null）。
      const planSteerNote = takeTurnSteering(sessionId, getPlanSnapshot(sessionId));
      // ⭐⭐ v1.0.33 / fix-41 —— **按需层（命中技能的完整说明）不再由前端注入**。
      //   它已收敛到 sidecar 侧唯一注入点（`server/pi-runtime.ts`）：
      //   · 前端注入 ⇒ 那一大坨「本轮相关技能详解」会混进**用户气泡**
      //     （重启重载后尤其明显 —— 用户截图报的就是这个）；
      //   · 前端注入 ⇒ 与 sidecar 那份是**两份镜像实现**（两套漂移的算法）。
      //   ⇒ 前端只保留恒定层（system prompt 的 id 清单，逐轮不变）。
      let effectiveMessage = planSteerNote ? `${planSteerNote}\n\n${message}` : message;
      // v1.0.30 — onion:Attachment[] → ContentBlock[]，由 `agent-server`
      // adapter 内部拆 text+image 喂 `session.prompt(text, { images })`。
      // 之前是写盘 + read 工具 side channel,vision 模型（如 MiniMax-M3）
      // 必须主动调 read 工具才能看到图,UX 不稳；现在直接传图。
      const contentBlocks = attachmentsToContentBlocks(attachments);
      const promptOpts = {
        ...(contentBlocks.length > 0 ? { content: contentBlocks } : {}),
      };
      let promptResult: Awaited<ReturnType<typeof employeeSession.prompt>>;
      try {
        promptResult = await employeeSession.prompt(effectiveMessage, promptOpts);
      } catch (busyErr) {
        // Dynamic require-style check so the bundle stays clean when
        // the busy path is never exercised.
        const { GatewayBusyError } = await import('../../services/adapters/agent-server');
        if (busyErr instanceof GatewayBusyError) {
          console.warn('[SessionPanel:chatWithCharacter] session busy — retrying with streamingBehavior=followUp');
          dispatch(updateMessage({
            sessionId,
            messageId: placeholderId,
            content: '⏸ 已加入队列 — 当前正在处理之前的消息，完成后自动发送',
            status: 'thinking',
          }));
          promptResult = await employeeSession.prompt(effectiveMessage, {
            streamingBehavior: 'followUp',
            ...promptOpts,
          });
        } else {
          throw busyErr;
        }
      }
      const finalText = promptResult.reply;
      const execSteps = promptResult.execSteps;
      console.log("[SessionPanel:diag] promptResult execSteps", { count: execSteps?.length ?? 0, sessionId });
      // v1.0.23+ bug 003 — dispatch persistent exec steps from Pi SDK session messages
      // Always dispatch exec steps from Pi SDK messages (complements live tool events)
      if (execSteps && execSteps.length > 0) {
        const stepSkey = sessionId.startsWith('clawdao:') ? sessionId : 'clawdao:' + sessionId;
        dispatch(addSession({ sessionKey: stepSkey, role: 'employee' }));
        for (const step of execSteps) {
          const callId = sessionId + '-' + step.command + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
          dispatch(pushExecStep({
            sessionKey: stepSkey,
            step: {
              id: callId,
              callId,
              kind: (step.kind || 'other') as import('../../services/chat/types').ExecStepKind,
              command: step.command,
              messageId: placeholderId,
              output: step.output,
              status: step.status === 'failed' ? 'failed' : 'completed',
              startedAt: step.startedAt || new Date().toISOString(),
              finishedAt: new Date().toISOString(),
            },
          }));
          dispatch(completeExecStep({
            sessionKey: stepSkey,
            callId,
            status: step.status === 'failed' ? 'failed' : 'completed',
            finishedAt: new Date().toISOString(),
            output: step.output,
          }));
        }
      }
      // ⭐ plan 100 —— 终态这条 `completed` 是**权威全文**：
      //   先丢掉节流器里可能还挂着的中间态（不再多写一次），再落终态。
      streamThrottleHandle.dispose();
      // Use finalText only (textBuffer was already streamed via text events)
      const displayText = finalText;
      dispatch(updateMessage({ sessionId, messageId: placeholderId, content: displayText, status: "completed" }));
      dispatch(persistMessage({ sessionId, message: {
          id: placeholderId,
          role: 'agent' as const,
          agentId: character.id,
          agentName: character.name,
          content: finalText,
          timestamp: placeholderMsg.timestamp,
          status: 'completed' as const,
          } }));
      if (voiceSettings?.autoTTS) tts.speak(finalText);
      // ponytail: 2026-07-18 — gate-processing complete, the in-flight
      // request is done. Single helper clears abort ref, drops the
      // placeholder handle, and (if nothing else is in flight) flips
      // the input button back to send. Without this the placeholder
      // stayed registered → isChatProcessing stuck true → StopIcon
      // never went away (user reported "运行中..." badge stuck).
      releaseChatHandle(charModuleKey);
      return;
    } catch (gatewayErr) {
      // ⭐ plan 100 —— 所有提前返回（abort / 配置错误 / sidecar 不可达）与
      //   后面的 `streamChat` fallback 都不能留着这个定时器：它会在错误文案
      //   落地之后把半截正文写回去。
      streamThrottle?.dispose();
      // ponytail: 2026-07-18 — root cause of "停止按钮不生效".
      // The previous version swallowed EVERY error and fell through
      // to `streamChat` below, which then re-rendered the placeholder
      // from scratch and overrode the `⏹ 已停止` footnote that
      // `stopChat` had just painted on. Distinguish abort (user
      // clicked 停止) from real connectivity errors so the abort
      // path bails out cleanly instead of silently re-invoking the
      // plain streaming fallback.
      // Δ56-c：提取逻辑必须走共享的 `extractGatewayErrorText`，不能内联
      // 抄一份（内联副本改共享表时它不跟着变 —— Δ56 变异⑧已踩过一次）。
      const gMessage = extractGatewayErrorText(gatewayErr);
      const gName = String((gatewayErr as any)?.name ?? '');
      // v1.0.27-pi bug 022 — match the useCeoChat abort detector.
      // Chrome 100+ sometimes throws `TypeError: Fetch is aborted`
      // when the user clicks 停止 before the response stream is
      // attached; the previous detector only matched
      // `Failed to fetch` / `NetworkError`, so a "TypeError: Fetch
      // is aborted" was misclassified as a real error and the user
      // saw a red ⏹ footnote alongside a hidden "处理失败" text.
      const isAbort =
        (gatewayErr as any)?.name === 'AbortError' ||
        (gatewayErr as any)?.code === 'ABORT_ERR' ||
        (gatewayErr as any)?.cause?.name === 'AbortError' ||
        /\babort(ed)?\b/i.test(gMessage) ||
        /\babort(ed)?\b/i.test(gName) ||
        // ponytail: Chrome's user-abort fetch failure — see LlmHandler
        // and useCeoChat for the matching family of checks.
        ((gatewayErr as any)?.name === 'TypeError' &&
          /\b(failed to fetch|networkerror|fetch is aborted)\b/i.test(gMessage)) ||
        // v1.0.28 — replaced `activeAbortRef.current != null` with a
        // registry check. The old ref was a per-component pointer; the
        // registry is the singleton, so this detector now also covers
        // aborts fired by other mounts (e.g. a previous SessionPanel
        // mount that called stopChat, then unmounted, then the user
        // came back to a new mount and the new mount catches the
        // still-cancelled promise).
        (chatTaskRegistry.isPlaceholderCancelled(sessionId, charModuleKey));
      if (isAbort) {
        // Release the placeholder + reset the gate; stopChat already
        // marked `stoppedAt` for the visual ⏹ footnote. The fallback
        // streamChat below would otherwise overwrite it.
        releaseChatHandle(charModuleKey);
        return;
      }
      // v1.0.24+ bug 004 — detect configuration errors (API key missing, 500, etc.)
      // and show a friendly message instead of falling through to streamChat
      // with a raw "Gateway error" text that confuses users.
      //
      // Δ177：分类**与归因**都收进 `resolveChatFailure`，本调用点不再自己
      // 判一次。归因**按真实 provider**：这里的模型在 `try` 之前就解析完了
      // （`llm.modelEntry` 就是那条 `ModelEntry`），身份就在作用域里 ——
      // 写死 `'other-provider'` 会让官方网关的真实失败全部退成中性文案。
      const failure = resolveChatFailure(
        gMessage,
        isOfficialGatewayEntry(llm?.modelEntry) ? 'official-gateway' : 'other-provider',
      );
      if (failure.isGuided) {
        // Open the shared first-run setup modal (login / newcomer token
        // grant, docs, or the embedded provider form). The chat bubble
        // stays short so the raw gateway error never reaches the user.
        promptLlmSetup({ reason: failure.reason });
        dispatch(updateMessage({
          sessionId,
          messageId: placeholderId,
          content: failure.copy,
          status: 'failed',
        }));
        releaseChatHandle(charModuleKey);
        return;
      }

      // Δ179：把「有没有送到 sidecar」与「该不该给用户一句话」**拆成两个
      // 判据**。上面答的是后者；这里答的是前者 —— 判据必须是结构性的
      // （`request failed` 是 Rust 侧唯一「根本没发出去」的出口），
      // 不能用「长得像传输失败」来猜：`read body failed` 看着像传输失败，
      // 其实证明 sidecar 在线（状态码已到手），把它算成不可达就会重发。
      //
      // ⚠️ 代价是重发整个 prompt：若第一轮已流式吐了若干 token 才断，
      // 那一段**已经计费**，重发即**双倍计费**（D5/D6），且本轮工具能力
      // 整个丢掉。所以「认不出来」绝不等于「可以重试」。
      if (!isSidecarUnreachable(gatewayErr)) {
        // 认不出来的失败照常显示，但不重发 —— 否则下面会再跑一遍
        // streamChat，把用户已经付费的那一段重来一次。
        dispatch(updateMessage({
          sessionId,
          messageId: placeholderId,
          content: failure.copy,
          status: 'failed',
        }));
        releaseChatHandle(charModuleKey);
        return;
      }

      // Sidecar unreachable (e.g. dev without the Pi gateway) — fall back to
      // plain streaming chat below. File tools won't be available in that mode.
      console.warn('[chatWithCharacter] Pi gateway failed, falling back to plain chat:', gatewayErr);
    }

    // `llm` was resolved earlier (Bug 004-006: pin the model into the
    // sidecar request). Re-check here so the fallback path also bails
    // out cleanly when the character has no LLM bound.
    if (!llm) {
      // ⚠️ 2026-10-11：同 `llm-handler` —— 原来写死「已为你打开配置引导」，
      //   即使用户**当前就是登录态**。改走统一状态机，给出具体缺什么。
      const diagnosis = diagnoseNoUsableModel({
        entries: modelEntries,
        activeModelIds: modelActiveIds as any,
        // 登录态走真实会话读取（`useDdnHubSession`）。
        // ⚠️ `unknown`（还没读完）时**必须当未登录**，否则首帧会把
        //   「我其实已登录」说成「请去登录」—— 那正是本轮要消灭的那种误导。
        loggedIn: ddnHubLoggedIn,
        balance: gatewayBalance,
        gatewaySyncReason: gatewaySyncReason as any,
      });
      promptLlmSetup({ reason: diagnosis.reason });
      dispatch(updateMessage({
        sessionId,
        messageId: placeholderId,
        content: diagnosis.copy,
        status: 'failed',
      }));
      // ponytail: 2026-07-18 — early-return path also has to clear the
      // gate. Without this the input stays on StopIcon forever.
      releaseChatHandle(charModuleKey);
      return;
    }

    // ⭐ plan 100 —— fallback 节流器同样在 `try` 外留一个引用，
    //   让 catch 能 dispose（`streamChat` 抛错时不能让定时器把半截正文写回去）。
    let fallbackThrottle: StreamDispatchThrottle | null = null;
    try {
      const { EXEC_BLOCK_INSTRUCTION: execBlockInstruction } = await import('../../services/agentRouter/toolCallBus');
      const history = sessionMessages || [];
      const messages = [
        { role: 'system' as const, content: `${systemPromptWithMemory}\n\n${execBlockInstruction}` },
        ...history.slice(-20).map((m: any) =>({
          role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
          content: m.content,
        })),
        { role: 'user' as const, content: message },
      ];

      // ponytail: streamChat has no built-in abort — flip a flag in the
      // callback instead. The fetch underneath keeps reading chunks
      // until the server closes the stream, but we drop them at the
      // boundary, so the user's "已停止" placeholder is no longer
      // overwritten by late chunks.
      //
      // v1.0.28 — the flag is captured by the registry's `aborter`
      // closure. Re-register the task so the placeholder entry's
      // aborter points at this fallback's flag instead of the
      // earlier noop / employeeSession.abort().
      let fallbackAborted = false;
      chatTaskRegistry.beginTurn({
        sessionId,
        moduleKey: charModuleKey,
        msgId: placeholderId,
        aborter: () => { fallbackAborted = true; },
        ...(sendFingerprint ? { fingerprint: sendFingerprint } : {}),
        // plan 065 Δ237 决定 ⑥：同上，fallback 路径也要能判归属
        viaEntryId: llm?.provider?.id,
      });

      let fullText = '';
      // ⭐ plan 100 —— fallback 同样逐 token 累积文本，必须节流写 store。
      //   ⚠️ 这条路径**没有**终态 `updateMessage`：`onChunk` 的最后一发就是
      //   用户看到的最终正文 ⇒ 流结束后必须 `flush()`（见下方 `await streamChat` 之后）。
      fallbackThrottle = createStreamDispatchThrottle({
        intervalMs: STREAM_DISPATCH_INTERVAL_MS,
        getText: () => fullText,
        isAborted: () => fallbackAborted,
        dispatch: (text) => {
          dispatch(updateMessage({ sessionId, messageId: placeholderId, content: text, status: 'thinking' }));
        },
      });
      const fallbackThrottleHandle = fallbackThrottle;
      // v1.0.25 fix-llm-chat-params — route per-character LLM params
      // through the 3-layer merge (per-call > user > model defaults)
      // instead of stuffing them into legacy top-level fields. The
      // legacy `temperature` / `maxTokens` are still passed (top-level
      // ChatOptions fields), but the merge layer's userOverrides is
      // where the new chatParams container is consumed.
      // v1.0.26 — Goal System：turn 起点（计费用，见 streamChat 之后的 accountGoalTurnUsage）
      const turnStartedAt = Date.now();
      const chatResult = await streamChat({
        provider: llm.provider,
        model: llm.model,
        messages,
        // Per-call (highest priority) — keep these in the legacy
        // fields so existing call-site behavior is preserved exactly
        // when a character has no chatParams override.
        temperature: llm.temperature,
        maxTokens: llm.maxTokens,
        // ModelEntry (lowest priority) — per-model safety defaults
        // (e.g. Kimi Coding → temperature: 1).
        modelEntry: llm.modelEntry,
        // User-setting layer (middle priority) — per-character
        // chatParams (top_p / reasoning.* / thinking.* / vendor-private).
        // The 3-layer merge: perCall (top-level fields) > userOverrides
        // (chatParams here) > entry.chatParams (lowest).
        chatParams: llm.chatParams,
        userOverrides: llm.chatParams,
        onChunk: (chunk) => {
          if (fallbackAborted) return;
          fullText += chunk;
          fallbackThrottleHandle.push();
        },
        onFinish: (text) => {
          if (fallbackAborted) return;
          if (voiceSettings?.autoTTS) {
            tts.speak(text);
          }
        },
        onError: (err) => {
          if (fallbackAborted) return;
          // ⭐ plan 100 —— 错误文案是终态：先丢掉待发的半截正文，
          //   否则下面 `flush()` 会把「❌ …」覆盖回去。
          fallbackThrottleHandle.dispose();
          dispatch(updateMessage({ sessionId, messageId: placeholderId, content: `❌ ${err.message}`, status: 'failed' }));
        },
      });
      // ⭐ plan 100 —— 这条路径没有终态 `updateMessage`：最后一次 dispatch
      //   就是用户看到的最终正文 ⇒ 必须 flush（不 flush 会静默丢尾巴）。
      //   错误 / 中止时上面已 dispose，这里是无害的空操作。
      fallbackThrottleHandle.flush();
      fallbackThrottleHandle.dispose();
      // v1.0.26 — Goal System：turn 完成后计费（无 active goal 时 no-op，失败不阻塞聊天）
      void accountGoalTurnUsage(sessionId, chatResult.usage, Date.now() - turnStartedAt);
      // v1.0.28 — Goal 延续循环：turn idle 后若仍有 active goal 且未 defer，
      // 注入 steering 自动继续（最多 MAX_GOAL_CONTINUATION_ROUNDS 轮）。
      void maybeContinueGoal(sessionId);
      // plan 25 — parse fallback text output for tool call patterns and emit unified events
      // so the SessionPanel can render ExecBlock folds even when the Pi gateway is unavailable.
      // The streamChat fallback bypasses sendOutputToBus (which has centralized parsing),
      // so we parse directly here.
      if (fullText) {
        try {
          const { parseExecBlock, parseTextToExecSteps } = await import('../../services/agentRouter/toolCallBus');
          // Step 1: Try structured exec block first (most reliable -- LLM was instructed to output this)
          const execBlockSteps = parseExecBlock(fullText);
          // Step 2: Fall back to text pattern matching (regex-based, less reliable)
          const steps = execBlockSteps.length > 0 ? execBlockSteps : parseTextToExecSteps(fullText);

          if (steps.length > 0) {
            // Direct dispatch to chatSession.slice (bypass Rust IPC -> module bus round-trip).
            // emitToolCallEvent requires a healthy module bus WebSocket, which may be
            // unavailable when the Pi gateway returns 500 (primary failure mode).
            const stepSkey = sessionId.startsWith('clawdao:') ? sessionId : "clawdao:" + sessionId;
            dispatch(addSession({ sessionKey: stepSkey, role: 'employee' }));
            for (const step of steps) {
              const callId = sessionId + '-' + step.command + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
              const execStep: ExecStep = {
                id: callId,
                callId,
                // 2026-07-24 — bug 018: bind step to the current placeholder
                // message id (this fallback path runs after the streaming
                // placeholder is established in the SSE-handler branch
                // above; placeholderId is a `let` in the sibling if block
                // and not visible here, so re-resolve via the same Map).
                messageId: placeholderId ?? activeSessionId,
                kind: deriveExecStepKind(step.command),
                command: step.command,
                argsPreview: step.output ? step.output.slice(0, 120) : undefined,
                output: step.output,
                status: (step.status === 'failed' ? ('failed' as const) : ('completed' as const)),
                startedAt: new Date().toISOString(),
                finishedAt: new Date().toISOString(),
                durationMs: (step as any).durationMs,
              };
              dispatch(pushExecStep({ sessionKey: stepSkey, step: execStep }));
              dispatch(completeExecStep({
                sessionKey: stepSkey,
                callId,
                status: execStep.status,
                finishedAt: execStep.finishedAt ?? new Date().toISOString(),
                output: execStep.output,
                durationMs: execStep.durationMs,
              }));
            }
          } else {
            console.log('[chatWithCharacter] no exec steps parsed from fallback text (summary-only reply)');
          }
        } catch (e) {
          console.warn('[chatWithCharacter] parseFallbackExecSteps failed:', e);
        }
      }
      // ponytail: 2026-07-18 — clear the abort handle once the stream
      // settles. releaseChatHandle replaces the inline `activeAbortRef
      // = null` so the gate-state stays in sync (size===0 → idle).
      releaseChatHandle(charModuleKey);
    } catch (err) {
      // ⭐ plan 100 —— `streamChat` 抛错时丢掉待发的半截正文，
      //   否则定时器会在「❌ …」之后把它写回去。
      fallbackThrottle?.dispose();
      const errMsg = err instanceof Error ? err.message : String(err);
      dispatch(updateMessage({ sessionId, messageId: placeholderId, content: `❌ ${errMsg}`, status: 'failed' }));
      // ponytail: 2026-07-18 — same gate-state fix on the error path.
      releaseChatHandle(charModuleKey);
    }
  };

  // v1.0.28-pi plan 20 stage 3 — extract the delete flow so the
  // keyboard shortcut (Ctrl+D) can call the same path as the
  // sidebar's per-row delete button.
  const handleDeleteSession = async (session: { id: string; title: string }) => {
    const confirmed = await safeConfirm(
      t('session.confirmDelete', { title: stripAllInjectedBlocks(session.title) || session.title }),
      { title: t('session.deleteTitle'), kind: 'danger' },
    );
    if (confirmed) dispatch(deleteSession(session.id));
  };

  // v1.0.28-pi plan 20 follow-up — Codex-style message-hover affordances
  // (time / copy / edit). Copy uses the navigator clipboard with the
  // existing `copiedId` flag; edit switches the bubble to a controlled
  // textarea, save dispatches `updateMessage` (in-memory + IndexedDB).
  // v1.0.32（2026-09-29 输入法卡顿修复）— 必须是 useCallback。它进
  // `footerByMessageId` 的依赖数组，普通函数每次渲染都是新引用 → memo
  // 每次都失效，等于没包。函数体只用到稳定的 setCopiedId，依赖为空数组。
  const handleCopyMessage = useCallback((msgId: string, content: string) => {
    void navigator.clipboard.writeText(content).catch(() => {});
    setCopiedId(msgId);
    setTimeout(() => setCopiedId((prev) => (prev === msgId ? null : prev)), 2000);
  }, []);

  // 2026-09-29 输入法卡顿修复 — footer 元素引用稳定化，详见
  // ceo-chat.tsx 同名注释（同一处缺陷的两个宿主）。
  //
  // 位置在本文件靠后是有意的：依赖的 `tts`（useTTS）与
  // `handleCopyMessage` 声明在后面，放前面会撞 const 的 TDZ。
  // 依赖全是原始值或稳定引用（store 的 `instances`、useTTS 句柄、
  // useCallback 出来的 handleCopyMessage），输入框每敲一个字都不会让
  // 这个 memo 失效。
  const footerByMessageId = useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    for (const m of visibleMessagesList) {
      if (m.role !== 'agent') continue;
      map.set(
        m.id,
        <MessageActions
          messageId={m.id}
          text={m.content}
          agentName={m.agentName ?? undefined}
          agentId={m.agentId ?? undefined}
          instances={instances}
          tts={{
            isSpeaking: tts.isSpeaking,
            currentText: tts.currentText,
            // v1.0.28+ bug 028 — pass the id of the message currently
            // being read aloud so duplicate bodies don't all flash the
            // "停止" state in lockstep.
            currentMessageId: tts.currentMessageId,
          }}
          onSpeak={(text, messageId) => tts.speak(text, messageId)}
          onStopSpeak={() => tts.stop()}
          copied={copiedId === m.id}
          onCopy={handleCopyMessage}
        />,
      );
    }
    return map;
  }, [
    visibleMessagesList,
    instances,
    tts.isSpeaking,
    tts.currentText,
    tts.currentMessageId,
    copiedId,
    handleCopyMessage,
  ]);

  const handleStartEdit = (msgId: string, content: string) => {
    setEditingId(msgId);
    setEditDraft(content);
  };
  const handleCancelEdit = () => {
    setEditingId(null);
    setEditDraft('');
  };
  const handleSaveEdit = (msgId: string) => {
    if (!activeSessionId) return;
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    dispatch(updateMessage({ sessionId: activeSessionId, messageId: msgId, content: trimmed }));
    setEditingId(null);
    setEditDraft('');
  };

  const handleCreateSession = () => {
    const projectId = selectedProjectId;
    const charId = selectedCharacter?.id || null;
    draftTitleRef.current = newSessionTitle.trim();
    if (projectId === null) {
      // 无项目：直接创建（草稿模式需要项目关联才能工作）
      const title = draftTitleRef.current || generateDefaultTitle([]);
      const char = selectedCharacter;
      dispatch(createSession({
        title,
        agentIds: [],
        characterId: char?.id || null,
        avatarType: char?.avatarType || null,
        avatarModelUrl: char?.avatarModelUrl || null,
        projectId: null,
      }));
      // ⚠️ 没走 draft ⇒ 不能留下 pending，否则下次从侧栏进 draft 会带出旧选择
      pendingDraftCharacterRef.current = null;
    } else {
      // ⭐ fix-52：走 draft 时主员工由 pending ref 中转，进入 draft 后落成 state
      pendingDraftCharacterRef.current = charId;
      store.dispatch(setDraftProjectId(projectId));
    }
    setNewSessionTitle('');
    setSelectedCharacter(null);
    setSelectedProjectId(null);
    setShowCreateModal(false);

  };
  // NOTE: Agent event subscription via agentRuntime is deprecated.
  // All agent output now flows through the Module Bus and is handled by the
  // agentRouter.onEvent listener above (output:gen-ai:chat:message).
  // Kept as comment for reference during migration.

  // ── v1.0.28 — Goal 延续循环（plan 29 §6.2 接线）──────────────
  // 目标创建后 LLM 只执行一轮是不够的：Codex 的 Goal 系统在 thread idle 时
  // 自动注入 continuation 提示词让模型继续推进，直到 complete / blocked /
  // deferral / budget 耗尽。此前 GoalContinuation 类只写了但从未接线，
  // 加上目标模式 Enter 不发送，导致「目标从未执行成功」。
  //
  // 接线方式：chatWithCharacter 的 streamChat 完成（turn idle）后调
  // maybeContinueGoal(sessionId)，它检查 goal 状态 + deferral，然后
  // 把 steering 提示词作为新一轮消息发送（复用 handleSendMessage 全链路）。
  // 安全守卫：inflight 防重入 + 每 session 最大自动延续轮次，防止
  // 无预算目标无限循环烧 token；用户手动发消息会重置轮次计数。
  const goalContinuationInflight = useRef<Set<string>>(new Set());
  const goalContinuationRounds = useRef<Map<string, number>>(new Map());
  const MAX_GOAL_CONTINUATION_ROUNDS = 8;

  const maybeContinueGoal = async (sessionId: string): Promise<void> => {
    if (!sessionId || goalContinuationInflight.current.has(sessionId)) return;
    const rounds = goalContinuationRounds.current.get(sessionId) ?? 0;
    if (rounds >= MAX_GOAL_CONTINUATION_ROUNDS) {
      console.warn(
        `[GoalContinuation] session ${sessionId} 达到自动延续上限 ${MAX_GOAL_CONTINUATION_ROUNDS} 轮，停止（可手动发送消息或重新 /goal 继续）`,
      );
      return;
    }
    goalContinuationInflight.current.add(sessionId);
    try {
      const goal = await goalService.getGoal(sessionId);
      if (!goal || goal.status !== 'active') return;
      if (await goalService.hasDeferral(sessionId)) return;
      const { GoalSteering } = await import('../../services/goal/GoalSteering');
      const { getPlanSnapshot } = await import('../../services/plan/planBridge');
      let steering = GoalSteering.continuationPrompt(goal, getPlanSnapshot(sessionId));
      if (goal.tokenBudget != null && goal.tokenBudget > 0 && goal.tokensUsed / goal.tokenBudget >= 0.8) {
        steering = `${steering}\n\n${GoalSteering.budgetLimitPrompt(goal)}`;
      }
      goalContinuationRounds.current.set(sessionId, rounds + 1);
      await handleSendMessage(steering);
    } catch (error) {
      // 延续失败不能拖垮 session —— 记录后静默（goal 仍在，下一轮 turn 重试）
      console.warn('[GoalContinuation] continue failed:', error);
    } finally {
      goalContinuationInflight.current.delete(sessionId);
    }
  };

  /**
   * ⭐⭐⭐ v1.0.34 / plan 105 —— 发送入口。
   *
   * ## 为什么要拆成「壳 + 流水线」
   *
   * 真机 2026-11-10 10:22（用户截图 + 侧写日志）：
   * 点一次发送 ⇒ **9ms 内 7 条逐字相同的回合**被派发出去 ⇒ sidecar 与
   * 渲染进程一起卡死（用户只能重启客户端）。
   *
   * 两个病根都在**这个函数的时序**上：
   *
   * ① **没有幂等闸门** —— 一次用户意图 ⇒ 一次派发，这件事没有任何地方保证；
   * ② **UI 状态登记得太晚** —— 清空输入框 / 把箭头变成 STOP 都排在
   *    「知识库召回 + 记忆注入 + 图片落盘」这串 await **之后**
   *    ⇒ 用户看到的是「点了没反应」⇒ 自然再点一次。
   *
   * ⇒ 现在：**壳**负责「判重 + 立刻翻转 UI」，**流水线**（原来的函数体）
   *   只管把消息发出去；两者的清理由 `finally` 兜住（异常也不会漏）。
   *
   * ⚠️ **返回值**：返回那条流水线 Promise（不是 `void`）⇒
   *   `maybeContinueGoal` 里的 `await handleSendMessage(steering)` 仍然
   *   等得到「派发完成」⇒ 它的 inflight 闸门（防目标延续自旋）不被破坏。
   *   （`onSubmit` 的签名是 `() => void` ⇒ 返回 Promise 不影响调用方。）
   */
  const handleSendMessage = (overrideText?: string): Promise<void> => {
    // v1.0.28 — 支持直接传文本发送（目标模式 / 延续循环用）。
    // 旧写法 setMessageInput + setTimeout(handleSendMessage) 读的是
    // 当前 render 的 stale messageInput（如 `/goal xxx` 原文），导致发送内容错误。
    const text = (overrideText ?? messageInput).trim();
    if (!text) return Promise.resolve();
    // 用户手动发送时重置目标延续轮次计数（自动延续不重置，防止无限循环烧 token）
    if (!overrideText && activeSessionId) {
      goalContinuationRounds.current.delete(activeSessionId);
    }
    // v1.0.29-pi visual review 2026-07-19 — sidebar `+` enters DRAFT
    // mode (no session record yet) instead of pre-creating a phantom
    // one. We allow send in draft mode here and materialize the session
    // below on first message; title is derived from the first line of
    // input. The local `sessionId` closure var then carries the fresh
    // id so the rest of the function works even though `activeSessionId`
    // (captured at render time) is still null in draft mode.
    if (!activeSessionId && !draftProjectId) return Promise.resolve();

    // ⭐ plan 105 —— 草稿态的**两个早退**必须发生在「清空输入框」**之前**
    //   （否则用户因为没选员工 / 员工数据缺失，就会白白丢掉刚打的一段话）。
    if (!activeSessionId && draftProjectId) {
      if (draftSelectedIds.length === 0) return Promise.resolve();
      if (sessionEmployeeMissing) {
        console.warn('[SessionPanel] Historical session has no employee data, blocking send');
        return Promise.resolve();
      }
    }

    // ⭐⭐⭐ plan 105 —— 内容指纹（文本 + 附件 id 集合）。
    //   两道判重防线共用它：
    //   ① `sendGuard`：覆盖「**派发之前**」的窗口（双击 / 重入）；
    //   ② `chatTaskRegistry.hasLiveTurnWithFingerprint`：覆盖「**回合已经在跑**」。
    const fingerprint = fingerprintOf(text, pendingAttachments.map((a) => a.id));

    // ⭐⭐⭐ plan 105 —— 判重防线 ②：同会话里**同样的内容**已经在跑 ⇒ 不再发。
    //   （真机那条 9ms 内 7 条逐字相同的回合，就是这条防线要拦的东西。）
    if (activeSessionId && chatTaskRegistry.hasLiveTurnWithFingerprint(activeSessionId, fingerprint)) {
      console.warn('[SessionPanel] duplicate turn suppressed — same content already running', {
        sessionId: activeSessionId,
        fingerprint,
      });
      setSlashError('同样的消息正在处理中 —— 已跳过重复发送');
      return Promise.resolve();
    }

    // ⭐⭐⭐ plan 105 —— 判重防线 ①：幂等闸门（派发之前的窗口）。
    const guardKey = activeSessionId ?? '__draft__';
    const guardDecision = sendGuard.begin(guardKey, fingerprint);
    if (!guardDecision.proceed) {
      console.warn('[SessionPanel] duplicate send suppressed', { guardKey, fingerprint });
      setSlashError('这条消息已经在发送中了 —— 已跳过重复发送');
      return Promise.resolve();
    }

    // ⭐⭐⭐ plan 105 —— **立刻翻转 UI**（这是「箭头不变」的直接修复点）：
    //   输入框当场清空 + 箭头当场变红色 STOP（`isProcessing` 含 `isSending`）。
    //
    // ⚠️ **只对「用户手动发送」清输入框**（`overrideText` 为空的那条）：
    //   程序性发送（目标延续 / `/goal` 续跑）如果也清，就会把用户**正在打的
    //   下一句**抹掉 —— 旧实现是在 await 之后清（同样会抹，只是晚几秒）。
    const userInitiated = overrideText === undefined;
    sendCancelledRef.current = false;
    isSendingRef.current = true;
    setIsSending(true);
    if (userInitiated) {
      setMessageInput('');
      if (pendingAttachments.length > 0) clearAttachments();
    }

    return (async () => {
    let sessionId = activeSessionId;
    // ponytail: 2026-07-19 — `activeSession` is captured at render time
    // and is `undefined` in draft mode (no record yet). After we
    // materialise the session below, downstream lookups
    // (chatWithCharacter, sendMessagesViaBus, KB resolution) still see
    // the old `undefined` if they read the closure var directly. We
    // shadow it with `effectiveSession` and reassign on the draft
    // branch so the rest of the function reads the freshly-created
    // session — without waiting for React to re-render.
    let effectiveSession: typeof activeSession = activeSession;
    if (!sessionId && draftProjectId) {
      const firstLine = text.split('\n')[0]?.trim() ?? '';
      const title = draftTitleRef.current || firstLine.slice(0, 30) || '新会话';

      // ponytail: 2026-07-19 — refuse to materialise a session that
      // has no agent. Without an agentId the LLM has nothing to route
      // to and the message silently disappears into the bus. Surface
      // the requirement via the chip — the picker turns red when
      // empty in draft mode — and bail out early if the user tries to
      // submit anyway (defence in depth).
      if (draftSelectedIds.length === 0) {
        return;
      }
      // v1.0.23+ bug 003 — block send when historical session employee data is missing/invalid
      if (sessionEmployeeMissing) {
        console.warn('[SessionPanel] Historical session has no employee data, blocking send');
        return;
      }
      // ponytail: 2026-07-19 — bind the first picked employee as the
      // session's `characterId` (the chat-input's main "face", routed
      // via `chatWithCharacter`). Any extras become `agentIds` so they
      // route through the multi-agent bus. Mirrors the legacy
      // quick-start button flow (`ensureDefaultSession({characterId})`)
      // — picking a single employee still produces a char-bound session.
      const draftCharId = draftCharacterId;
      const primaryEmployeeId = draftCharId || (boundAgentIds.length > 0 ? boundAgentIds[0] : null);
      const extraAgentIds = draftCharId ? boundAgentIds.filter(id => id !== draftCharId) : boundAgentIds.slice(1);
      const result = await store.dispatch(createSession({
        title,
        agentIds: extraAgentIds,
        characterId: primaryEmployeeId,
        avatarType: null,
        avatarModelUrl: null,
        projectId: draftProjectId,
      }));
      sessionId = (result.payload as { id: string }).id;
      // Persist project association to Tauri Store so it survives reload
      store.dispatch(updateSessionProjectId({ sessionId, projectId: draftProjectId }));
      store.dispatch(clearDraftProjectId());
      // Clear draft refs after materialization（员工选择由 draftProjectId effect 清）
      draftTitleRef.current = '';
      // Adopt the freshly-created session as the effective one for the
      // rest of the function so `effectiveSession.characterId` /
      // `effectiveSession.agentIds` resolve correctly.
      effectiveSession = result.payload as typeof activeSession;
    }
    if (!sessionId) return;

    // ⭐⭐⭐ plan 105 —— 用户消息**立刻**上屏（不等召回 / 记忆 / 落盘）。
    //
    // 为什么要提前：这三段 await 加起来可能是好几秒（真机那次还叠了一张
    // 578KB 的图）⇒ 用户在这段时间里看到的是「**什么都没发生**」⇒ 再点一次。
    // ⇒ 现在点下去的第一帧就有反馈（气泡出现 + 箭头变 STOP）。
    const userMsg = {
      id: crypto.randomUUID(),
      role: 'user' as const,
      content: text,
      timestamp: new Date().toISOString(),
      // v1.0.28-pi plan 20 stage 6 — first time the SessionPanel
      // carries attachments. Persisted in Redux + IndexedDB only
      // (see `sessionSlice.appendSessionMessage`); the SDK JSONL
      // does not include them — same trade-off as the CEO chat.
      ...(pendingAttachments.length > 0 ? { attachments: pendingAttachments } : {}),
    };
    dispatch(addMessage({ sessionId, message: userMsg as any }));
    dispatch(persistMessage({ sessionId, message: userMsg as any }));

    // ⭐⭐⭐ plan 105 —— 预派发窗口里用户点了「停止」⇒ 这一条**不发**。
    //   （注册表这时还没有这一轮 ⇒ `stopChat` 停不到它 ⇒ 用这个标记。）
    if (sendCancelledRef.current) {
      console.warn('[SessionPanel] send cancelled before dispatch');
      setSlashError('已取消发送');
      return;
    }

    // Barge-in: stop any ongoing TTS when user sends a new message
    if (tts.isSpeaking) {
      tts.stop();
    }

    // v1.0.10 round 6 — preExecuteInvocations removed. Pi's native
    // multi-turn tool loop now handles `@skill:` / `@mcp:` invocations
    // directly when the user prompt hits the session.
    let message = text;

    // RAG enhancement: retrieve from knowledge bases if bound
    const kbIds = effectiveSession?.knowledgeBaseIds || [];
    console.log('[RAG] Session KB IDs:', kbIds, 'sessionId:', sessionId);
    if (kbIds.length > 0) {
      console.log('[RAG] Starting retrieval for', kbIds.length, 'knowledge base(s)');
      setRagStatus('正在检索知识库...');
      try {
        // 038 P1.1：不再做 embedding 预检。retrieveWithThreshold → embedText
        // → llmEmbed 在未配置时抛 noEmbedEntryError，错误文案直接指向
        // 「设置 → 模型管理」并报告 activeModelByCapability 绑定状态。

        // Verify knowledge bases have indexed chunks before attempting retrieval
        console.log('[RAG] Checking chunk counts for', kbIds.length, 'knowledge base(s)');

        // Check if PGlite vector store is available
        let pgliteAvailable = false;
        try {
          pgliteAvailable = await isVectorStoreAvailable();
        } catch {
          console.warn('[RAG] isVectorStoreAvailable() threw — PGlite not accessible');
        }
        console.log('[RAG] PGlite available:', pgliteAvailable);

        if (!pgliteAvailable) {
          console.error('[RAG] PGlite vector store is NOT available. Vector search cannot run.');
          dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
          setRagStatus('向量数据库未就绪。请检查浏览器是否支持 IndexedDB，或尝试重新加载页面。');
          setTimeout(() => setRagStatus(null), 5000);
        } else {
          let totalChunks = 0;
          let failedKbCount = 0;
          let sqliteChunkTotal = 0;

          for (const kbId of kbIds) {
            try {
              const count = await getChunkCount(kbId);
              console.log(`[RAG] KB ${kbId}: PGlite=${count} chunks`);
              totalChunks += count;
            } catch (e) {
              failedKbCount++;
              console.error(`[RAG] Failed to get chunk count for KB ${kbId}:`, e);
            }
            // Also check SQLite metadata from Redux store
            const kbMeta = knowledgeBases.find(k => k.id === kbId);
            if (kbMeta) {
              console.log(`[RAG] KB ${kbId}: SQLite status=${kbMeta.status}, docCount=${kbMeta.documentCount}, chunkCount=${kbMeta.chunkCount}`);
              sqliteChunkTotal += kbMeta.chunkCount;
            }
          }
          console.log(`[RAG] Total: PGlite=${totalChunks}, SQLite=${sqliteChunkTotal}, failed queries=${failedKbCount}/${kbIds.length}`);

          // If PGlite returns 0 but SQLite says chunks exist, PGlite read may be broken — try retrieval anyway
          const shouldSkipRetrieval = totalChunks === 0 && sqliteChunkTotal === 0;

          if (totalChunks === 0 && failedKbCount > 0 && sqliteChunkTotal === 0) {
            console.warn('[RAG] All chunk count queries failed and SQLite shows 0 chunks. PGlite may be corrupted.');
            dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
            setRagStatus('向量数据库查询失败。请尝试重新索引知识库（知识库列表 → 🔄 重新索引）。');
            setTimeout(() => setRagStatus(null), 5000);
          } else if (shouldSkipRetrieval) {
            console.warn('[RAG] PGlite and SQLite both report 0 chunks. Skipping retrieval.');
            dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
            setRagStatus('知识库中无已索引内容。请先在知识库页面添加文档并等待索引完成，或点击 🔄 重新索引。');
            setTimeout(() => setRagStatus(null), 5000);
          } else {
            if (totalChunks === 0 && sqliteChunkTotal > 0) {
              console.warn(`[RAG] ⚠️ PGlite returns 0 but SQLite reports ${sqliteChunkTotal} chunks. Attempting retrieval anyway (PGlite read may be stale).`);
            }
            let retrieved = await retrieveDefault(message, kbIds);
            console.log('[RAG] Retrieved chunks (threshold=0.5):', retrieved.length, retrieved.map(r => ({ score: r.score.toFixed(3), source: r.chunk.metadata.sourceDoc, preview: r.chunk.content.slice(0, 80) })));

            // If no results with default threshold, try a lower threshold as fallback
            if (retrieved.length === 0) {
              console.log('[RAG] No results with default threshold (0.5), trying threshold 0.3...');
              retrieved = await retrieveWithThreshold(message, kbIds, 0.3);
              console.log('[RAG] Fallback retrieved chunks (threshold=0.3):', retrieved.length);
            }

            if (retrieved.length > 0) {
              message = buildContextString(text, retrieved);
              const chunkMeta: RetrievedChunkMeta[] = retrieved.map((r, i) => ({
                index: i + 1,
                source: r.chunk.metadata.sourceDoc,
                content: r.chunk.content,
              }));
              console.log('[RAG] SUCCESS: Built RAG context with', chunkMeta.length, 'chunks. Setting session citations.');
              dispatch(setSessionRetrievedChunks({ sessionId, chunks: chunkMeta }));
              setRagStatus(`已引用 ${retrieved.length} 条知识库资料`);
              setTimeout(() => setRagStatus(null), 3000);
            } else {
              console.log('[RAG] No chunks found after all retrieval attempts (thresholds: 0.5, 0.3)');
              dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
              setRagStatus('知识库中未检索到相关内容');
              setTimeout(() => setRagStatus(null), 3000);
            }
          }
        }
      } catch (e) {
        console.warn('[RAG] Retrieval FAILED:', e instanceof Error ? e.message : String(e), e);
        dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
        setRagStatus(`知识库检索失败: ${e instanceof Error ? e.message : String(e)}`);
        setTimeout(() => setRagStatus(null), 5000);
      }
    } else {
      console.log('[RAG] No knowledge bases bound to session. Clearing citations.');
      dispatch(setSessionRetrievedChunks({ sessionId, chunks: [] }));
    }

    // ── Memory v2 injection (Phase 2 M2.1) ──────────────────────────────
    // Unified retrieval — pulls semantic memories (FTS) + episodes scoped to
    // this session/agent. The fragment is consumed in two places:
    //   (a) bus path: prepended to the outgoing user message (OpenClaw /
    //       OpenCode CLI agents have no system-prompt slot, so this is the
    //       best we can do for them — and we've already wired the
    //       runMemoryFallback safety net in case they ignore it).
    //   (b) character path: injected into the system prompt (authoritative
    //       position), see `chatWithCharacter` below.
    //
    // KB chunks already injected above are independent; this layer adds the
    // second recall channel the redesign calls for.
    let memoryFragment = '';
    try {
      const agentId = (effectiveSession?.agentIds?.[0]) ?? null;
      const { getMemoryContext } = await import('../../services/memory/contextInjection');
      memoryFragment = await getMemoryContext(text, {
        agentId,
        sessionId,
        knowledgeBaseIds: [], // KB already handled by the RAG block above; skip duplicate hits
        source: 'session',
      });
      if (memoryFragment) {
        message = `${memoryFragment}\n\n${message}`;
      }
    } catch (e) {
      console.warn('[Memory] retrieval failed (non-fatal):', e);
    }

    // ponytail: plan 20 follow-up — fold uploaded attachments into the
    // outgoing message body so every downstream path (bus → adapter,
    // sendMessagesViaBus → execute, chatWithCharacter → Pi gateway)
    // sees the uploaded content. Single fold here fixes all three
    // dispatch sites below; previously each one dropped attachments
    // on the floor and the LLM reported "没看到文档".
    //
    // v1.0.29 fix: 图片先写到 project cwd 的 `.clawdao-uploads/`,
    // prompt 里给 LLM 文件路径 + read 工具提示。Pi SDK read 工具
    // 原生多模态,会自己读图回灌到 LLM context —— 不依赖 LLM 端
    // markdown data URL → vision 的隐式解析(很多模型只看成长噪音忽略)。
    const sessionCwd = effectiveSession?.cwd
      || (await import('../../services/project/resolveSessionCwd').then((m) => m.resolveSessionCwd()));
    const savedImagePaths = await saveImageAttachmentsToProject(pendingAttachments, sessionCwd);
    message = withAttachmentPromptSuffix(message, pendingAttachments, savedImagePaths);

    // ⭐⭐⭐ plan 105 —— 用户消息**已经在流水线开头就上屏了**（见上方「立刻上屏」）。
    // ⇒ 这里不再重复 dispatch（重复 dispatch 会让会话里出现两条一模一样的用户消息）。

    // ponytail: ChatInput owns its own height reset via useEffect on
    // `value` change, so the rAF-then-height trick previously needed
    // here is now redundant — clearing the value auto-collapses it.
    // ⭐ plan 105 —— 输入框/附件**在流水线开头就清空了**（见「立刻翻转 UI」）
    // ⇒ 这里不再重复清（重复清会把用户在等待期间新打的内容也抹掉）。

    // Build conversation history for agent context (last 20 messages)
    const history = effectiveSession?.messages.slice(-20).map((m: any) =>({
      role: m.role,
      content: m.content,
      agentName: m.agentName,
    })) || [];

    // 2. Send to bus for character system (if enabled)
    if (settings?.useCharacterSystem) {
      // ── Memory v2 write-side safety net (v2.16-003-audit) ─────────────
      // If the user typed "记住 X" / "remember X" in a session, the
      // downstream adapter (OpenClaw / OpenCode / Pi) will see it as
      // ordinary task input. We classify the intent via a tiny LLM
      // call, write to v2 ourselves, and *skip* the bus send so the
      // memory write doesn't get re-routed into a non-Pi employee's
      // own workspace (~/.daoclaw/.../MEMORY.md, etc.).
      //
      // The confirmation is rendered into the active session as an
      // assistant message so the user sees it in the same place they
      // typed the request.
      try {
        const { runMemoryFallback } = await import('../../stage/services/ceo-chat-service');
        const { store } = await import('../../store');
        const modelState = (store.getState() as any).model;
        const mem = await runMemoryFallback({
          text,
          employees,
          modelState,
          channel: 'session-panel-bus',
          onWritten: (intent, id) => {
            const summary = `✅ 已记录到系统长期记忆（${intent.type}）：\n\n${intent.content}\n\n— id: ${id}`;
            // ponytail: outer `sessionId` closure var carries the
            // (possibly just-materialized) draft id; no need to
            // re-read activeSessionId from render-time state.
            if (sessionId) {
              dispatch(addMessage({
                sessionId,
                message: {
                  id: crypto.randomUUID(),
                  role: 'agent' as const,
                  content: summary,
                  timestamp: new Date().toISOString(),
                },
              }));
            }
          },
        });
        if (mem.handled) {
          // Short-circuit: skip the bus send entirely.
          return;
        }
      } catch (e) {
        // Non-fatal: proceed with the normal bus send.
        console.warn('[SessionPanel] memory-fallback precheck failed (non-fatal):', e);
      }

      agentRouter.sendEvent('input:text', {
        text: message,
        source: 'clawdao-user',
        history,
      }).catch(console.warn);
    }

    // 3. Parse @agent mentions
    // v1.0.32 — `@` 还兼做文件引用（`@docs/guide.md`）。这里加一个
    // 「后面不能跟 / 或词字符」的界，免得路径里的第一段被当成员工 id
    // 匹配上；裸 `@dev 帮我看下` / `@dev。` 的既有用法不受影响。
    const mentionRegex = /@(\w+)(?![\w/])/g;
    const mentions = [...message.matchAll(mentionRegex)].map((m: any) =>m[1]);
    const mentionedAgents = mentions
      .map((name) =>
        registry.find(
          (a) =>
            a.id === name ||
            a.displayName?.toLowerCase() === name.toLowerCase()
        )
      )
      .filter(Boolean);
    const mentionAgentIds = mentionedAgents.map((a: any) =>a!.id);
    const targetAgentIds = [...new Set([...(effectiveSession?.agentIds || []), ...mentionAgentIds])];

    // 4. Route message to each agent in the session (fire-and-forget, non-blocking)
    if (targetAgentIds.length > 0) {
      sendMessagesViaBus(message, targetAgentIds, history);
    }

    // 5. If no agents and session has a character, chat directly with the character via LLM.
    // ponytail: 2026-07-19 — resolve `character` from `characters`
    // (not `activeCharacter` closure) and pass sessionId + messages
    // explicitly. Without this the draft-mode first message falls
    // through the closure and chatWithCharacter bails out on the
    // first guard.
    if (targetAgentIds.length === 0 && effectiveSession?.characterId) {
      const character = characters.find((c) => c.id === effectiveSession.characterId);
      if (character) {
        // v1.0.27-pi follow-up — thread the chat-input prefs (能力/思考/
        // 授权/浏览器) into the employee session request. Read from the
        // freshly-materialised session so draft-mode first messages carry
        // the right values.
        const effThinkingLevel = (effectiveSession?.thinkingLevel as 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined)
          ?? (effectiveSession?.reasoningOn ? 'medium' : 'off');
        // ⭐ plan 105 —— 带上本轮的**内容指纹**（注册表靠它判「同内容重发」）。
        chatWithCharacter(message, memoryFragment, character, sessionId, effectiveSession.messages, {
          capabilityIds: selectedSkillIds.length > 0 ? selectedSkillIds : undefined,
          thinkingLevel: effThinkingLevel,
          allowBrowser: effectiveSession?.allowBrowser ?? true,
          allowComputerUse: effectiveSession?.allowComputerUse ?? false,
          alwaysApprove: effectiveSession?.alwaysApprove ?? false,
        }, pendingAttachments, fingerprint);
      }
    }
    })()
      .catch((err) => {
        // ⭐ plan 105 —— 异常**不许**把「正在发送」卡死（箭头会永远停在 STOP）。
        console.error('[SessionPanel] send pipeline failed:', err);
        setSlashError(`发送失败：${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        // ⭐⭐⭐ plan 105 —— 收尾（异常路径也会走到）：
        //   ① 「正在发送」归零 ⇒ 箭头交回注册表（真回合）或变回 SEND；
        //   ② 释放幂等闸门 ⇒ 用户之后**可以**再发同样的内容。
        isSendingRef.current = false;
        setIsSending(false);
        sendGuard.end(guardKey, fingerprint);
      });
  };

  return (
    <div ref={rootRef} className="h-full flex flex-col">
      {/* Header */}
      <div className="p-4 border-b border-claude-border">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {useCharacterSystem && (
              <div className="w-10 h-10 rounded-full flex items-center justify-center text-lg border-2 border-claude-accent/30 overflow-hidden shrink-0 bg-claude-accent/10">
                <span>🎭</span>
              </div>
            )}
            <div>
              {/* 2026-12-12 —— 用户批注：「改成「员工」+小标题吧」。 */}
              {/* 批注（2026-12-13 三次）—— 原副标题整行删除；标题「员工」后面
                  **同一行**加小字：放心，每一个智能员工都跟人一样忠诚。 */}
              <h1 className="flex items-baseline gap-2 whitespace-nowrap">
                <span className="text-xl font-bold text-claude-text">员工</span>
                <span className="text-xs text-claude-textSecondary">
                  放心，每一个智能员工都跟人一样忠诚
                </span>
              </h1>
            </div>
          </div>
          {/* 2026-09-10 — 右栏开关跟着页面级操作走。
              批注（2026-12-13 二次）——「新建会话」按钮已**移到会话列表上方**
              （见下面侧栏列顶部），与「老板」页的会话区域一致；页头右侧
              只保留引导入口与右栏开关。 */}
          <div className="flex items-center gap-2">
            {/* v1.0.32 — 页签引导入口。走 window bus → OnboardingGuideHost。 */}
            <GuideHelpButton featureKey="sessions" />
            <span data-guide-id="sessions.dock" className="inline-flex">
              <DockToggleButton />
            </span>
          </div>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden min-w-0">
        {/* Session List + Character Panel
            批注（2026-12-13 三次）—— 列外壳换**共享** SessionColumnShell：
            ① 分割线可左右拖拽（原来固定 w-64）；② 可折叠进左侧边沿；
            宽度 / 折叠状态持久化。内容（角色卡 / 列表 / 底栏）原样保留。 */}
        <SessionColumnShell
          storageKey="clawdao:sessions:employeeSidebar"
          defaultWidth={256}
          min={220}
          max={560}
          resetTo={256}
          guideId="sessions.list"
          testId="employee-session-column"
          resizerTestId="employee-session-column-resizer"
        >
          {/* Character Card */}
          {useCharacterSystem && (
            <div className="px-3 py-2 border-b border-claude-border bg-claude-surface">
              <div className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-claude-accent animate-pulse" />
                <span className="text-xs text-claude-accent">通过 module bus 同步角色、形象、语音</span>
              </div>
            </div>
          )}

          {/* 批注（2026-12-13 二次）——「把右上角的『新建会话』按钮移到
              会话列表的上方，与『老板』页的会话区域类似」。
              批注（2026-12-13 三次）—— 头部换**共享** SessionListHeader
              （与老板页同一份实现）；仍走「新建会话」弹窗（选员工 / 应用）。 */}
          <SessionListHeader
            onNewSession={() => setShowCreateModal(true)}
            newSessionGuideId="sessions.newSession"
            search={sidebarSearch}
            onSearchChange={setSidebarSearch}
            searchBoxTestId="employee-session-search-box"
            searchInputTestId="employee-session-search"
            searchClearTestId="employee-session-search-clear"
          />

          {/* Session List — `min-h-0` 让这个 flex 子项可以真正收缩到
              `flex-1` 算出的高度（默认 `min-height:auto` 会被内容顶高，
              底栏就可能被挤出可视区）。 */}
          <div ref={sessionListScrollRef} className="flex-1 min-h-0 overflow-auto" data-testid="employee-session-scroll">
            {trimmedSidebarSearch && filteredSidebarSessions.length === 0 ? (
              // 批注（2026-12-13）—— 搜索无结果时给出明确提示，
              // 而不是落到 SessionSidebar 的「暂无会话」误导用户。
              <div className="p-4 text-center text-sm text-claude-textSecondary" data-testid="employee-session-search-empty">
                未找到匹配的会话
              </div>
            ) : (
              <SessionSidebar
                sessions={filteredSidebarSessions}
              activeSessionId={activeSessionId}
              pins={sessionMeta.pins}
              projectPins={sessionMeta.projectPins}
              projects={sessionMeta.projects}
              togglePin={sessionMeta.togglePin}
              onAssignProject={async (id) => {
                // 读当前活跃项目 ID
                const s = store.getState() as { project: { activeProjectId: string | null } };
                const pid = s.project?.activeProjectId;
                if (pid) {
                  dispatch(updateSessionProjectId({ sessionId: id, projectId: pid }));
                }
                await sessionMeta.assignActiveProject(id);
              }}
              onRemoveProject={(id) => {
                dispatch(updateSessionProjectId({ sessionId: id, projectId: null }));
                sessionMeta.removeProject(id);
              }}
              // v1.0.28 bug 026 — 归档区行的「恢复」动作：把 archived
              // 标记关掉，session 自动回到主分组（如果 projectId 还能
              // 解析到 active project，就进应用组；否则进任务组）。
              onRestoreArchived={(id) => dispatch(setSessionArchived({ sessionId: id, archived: false }))}
              // 批注（2026-12-13 五次）——「归档会话」：会话立刻落进下面的
              // 「已归档」区（可恢复），不再是应用级菜单里的「归档任务」。
              onArchive={(id) => dispatch(setSessionArchived({ sessionId: id, archived: true }))}
              onSectionsChange={setSidebarSections}
              onSelect={(id) => dispatch(switchActiveSession(id))}
              onRename={(id, title) => dispatch(updateSessionTitle({ sessionId: id, title }))}
              onDelete={handleDeleteSession}
              />
            )}
          </div>

          {/* ⭐ 批注（2026-12-13 十一次）—— 类别导航条放在**下面一行**，
              且只列「此刻被隐藏的类别」；与老板页共享同一份实现。
              搜索把列表清空时没东西可跳 ⇒ 一并收起（避免死锚点）。 */}
          <SessionSectionIndex
            sections={filteredSidebarSessions.length > 0 ? sidebarSections : []}
            scrollRef={sessionListScrollRef}
            testId="employee-section-index"
          />

          {/* v1.0.27 组件，2026-10-13 改为**固定底栏**。
              以前它在 `SessionSidebar` 尾部（也就是上面这个
              `overflow-auto` 容器内部），会话一多就被滚出可视区 ——
              用户想「展开组织 / 拖员工进会话」必须先滚回底部。
              现在它是滚动列表的兄弟节点：`shrink-0` 让它不参与
              flex 伸缩，列表吃掉剩余空间（`flex-1 min-h-0`），底栏
              恒驻可见。副作用修复：0 会话时列表走 SessionSidebar 的
              「暂无会话」早返回，这个区块现在也照样显示。 */}
          <div
            className="shrink-0 border-t border-claude-border bg-claude-surface px-2 py-1.5"
            data-testid="session-sidebar-org-footer"
          >
            <OrgMemberCollapsible />
          </div>
        </SessionColumnShell>

        {/* Chat Area */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* v1.0.29-pi visual review 2026-07-19 — gating widened to
              draft mode. Previously this only entered the chat branch
              when `activeSession` existed, so clicking sidebar 项目 `+`
              (which clears activeSessionId and sets draftProjectId)
              dropped the user into the empty state with quick-start
              character buttons. Clicking one of those called
              `ensureDefaultSession({characterName})`, which created a
              session titled after the character with `projectId=null`,
              sending the new conversation to the 任务 group instead of
              under the project. The fix is to render the ChatInput
              branch whenever the user has any active context (real
              session OR draft) — only true blanks fall through to the
              empty state. */}
          {activeSession || draftProjectId ? (
            <>
              {/* Session Header (active) OR Draft Header (project-bound, no record yet) */}
              <div className="p-3 border-b border-claude-border bg-claude-surface shrink-0">
                {activeSession ? (
                  <>
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="font-medium text-claude-text truncate flex-1 min-w-0" title={activeSession.title}>
                        {activeSession.title}
                      </h3>
                    </div>
                    {activeSession.agentIds.length > 0 && (
                      <div className="flex gap-1 mt-1 flex-wrap">
                        {activeSession.agentIds.map((agentId) => {
                          const agent = registry.find((a) => a.id === agentId);
                          return (
                            <span
                              key={agentId}
                              className="text-xs px-2 py-0.5 bg-claude-accent/10 text-claude-accent rounded-full"
                            >
                              @{agent?.displayName || agentId}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  // ponytail: draftProjectId is set but activeSession
                  // doesn't exist yet — render a placeholder header
                  // showing which project this draft belongs to. The
                  // session is materialized in handleSendMessage on the
                  // first user message; title will be derived from that
                  // message's first line.
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs text-claude-textTertiary">{t('session.project.selectorLabel', '应用')}</span>
                    <h3 className="font-medium text-claude-text truncate flex-1 min-w-0">
                      {draftProjectName ?? '...'} · 新会话草稿
                    </h3>
                  </div>
                )}
              </div>

              {/* v1.0.26 — Goal System：session 内 goal 进度条（无 goal 时自动隐藏） */}
              {activeSession && <GoalProgress sessionId={activeSession.id} />}

              {/* v1.0.29+ visual review 2026-08-19 (round 2) — messages 区域包一层
                  水平 flex 容器（原为让 messages 和 SessionSidePanel 平分 chat area 宽度）。
                  ⭐ plan 108 — 右侧栏整条删除后，这层 wrapper 只剩 messages 一个子节点；
                  保留它是为了不动下面 400 行消息渲染的缩进（布局等价：wrapper 的
                  flex-1 / min-w-0 / overflow-hidden 语义与 messages 容器自带的一致）。 */}
              <div className="flex-1 flex min-w-0 overflow-hidden">
                {/* Messages */}
                <div className="flex-1 overflow-auto p-4 space-y-4 min-w-0">
                {totalMessages > visibleMessages && (
                  <div className="w-full flex justify-center">
                    <button
                      type="button"
                      onClick={() => setVisibleMessageCount((v) => v + LOAD_EARLIER_STEP)}
                      className="text-xs text-claude-textSecondary hover:text-claude-accent transition-colors py-1"
                      data-testid="load-earlier-messages"
                    >
                      {t('session.loadEarlier', {
                        count: totalMessages - visibleMessages,
                        defaultValue: '显示更早 {{count}} 条消息',
                      })}
                    </button>
                  </div>
                )}
                {visibleMessagesList.map((msg, msgIdx) => (
                  msg.role === 'tool' ? (
                    // v2.16 — tool-call chip (rendered for the agent's tool
                    // invocations). Shows the tool name, parameters, and
                    // result status. Persisted in the session log so the
                    // user can see what the agent did.
                    //
                    // ⭐⭐ v1.0.34 / plan 110 —— `update_plan` **不再**在这里
                    // 单独画一张计划卡：计划卡由**执行步骤**渲染
                    // （`ExecSummary` → `PlanBlock`，实时/重载都在）。
                    // 旧实现两条路径都画 ⇒ 同一份事实画两遍（且那条合成消息
                    // 从不落盘 ⇒ 实时两张卡、重载一张卡 ⇒ 两个面不一致）。
                    <div key={msg.id} className="flex justify-start">
                      <div className="max-w-[80%] min-w-0 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-xs text-blue-800 flex items-start gap-2 shadow-sm break-words">
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 mt-0.5 flex-shrink-0 text-blue-500">
                          <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
                        </svg>
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold text-blue-700 flex items-center gap-1.5 flex-wrap">
                            <span>🔧 {msg.toolCall?.name || msg.content}</span>
                            {msg.toolCall?.success === true && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700">成功</span>
                            )}
                            {msg.toolCall?.success === false && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700">失败</span>
                            )}
                            {msg.toolCall?.result === undefined && msg.toolCall?.success === undefined && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">执行中</span>
                            )}
                            {msg.toolCall?.durationMs !== undefined && (
                              <span className="text-[10px] text-blue-500 font-normal">{msg.toolCall.durationMs}ms</span>
                            )}
                          </div>
                          {msg.toolCall?.parameters && (
                            <div className="mt-1 font-mono text-[10px] text-blue-700 break-all whitespace-pre-wrap">
                              {(() => {
                                try {
                                  return JSON.stringify(JSON.parse(msg.toolCall.parameters), null, 2);
                                } catch {
                                  return msg.toolCall.parameters;
                                }
                              })()}
                            </div>
                          )}
                          {msg.toolCall?.result !== undefined && (
                            <details className="mt-1">
                              <summary className="text-[10px] text-blue-600 cursor-pointer hover:underline">查看结果</summary>
                              <pre className="mt-1 font-mono text-[10px] text-blue-700 whitespace-pre-wrap break-all max-h-32 overflow-auto">
                                {msg.toolCall.result.slice(0, 500)}{msg.toolCall.result.length > 500 ? '...' : ''}
                              </pre>
                            </details>
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    {/* Column wrapper keeps `group/message` on a box WITHOUT
                        overflow-hidden so the absolutely-positioned hover
                        bar isn't clipped by the bubble's rounded corners.
                        Matches ceo-chat's hover-affordance layout. */}
                    <div
                      // v1.0.29+ visual review 2026-08-19 round 3 — 完全去掉外层
                      // `max-w-[min(95%, 1100px)]` 上限，让外层 wrap 占满 messages
                      // area 100%。内层气泡容器仍然是 `max-w-full` + width auto：
                      //   - 短消息：fit-content，按内容收缩（不会硬撑到全宽）
                      //   - 长消息：自然换行到 messages area 100% 宽，不再被 95% 卡住
                      // 之前 round 2 留的 `min(95%, 1100px)` 在窄视口（dev tools 占空间时
                      // messages area 只有 700px）下视觉上跟 80% 差异很小（665 vs 560），
                      // 用户反馈「始终没有变化」。直接去掉上限，messages area 100% 是上限。
                      className={`flex flex-col w-full min-w-0 group/message ${
                        msg.role === 'user' ? 'items-end' : 'items-start'
                      }`}
                    >
                    <div
                      className={`relative max-w-full min-w-0 px-4 py-2.5 rounded-xl text-sm break-words overflow-hidden ${
                        msg.role === 'user'
                          // v1.0.27 v7.9.3 — user 消息使用 surfaceInset 作为浅色背景
                          //（跟 chat-bg 区分但不抢眼）。与 ceo-chat 对齐。
                          // 之前 bg-claude-accent/40 在 Tailwind var() 调色板
                          // 下被某些 Safari 渲染为接近背景的灰色，user 反馈
                          // "输入信息没有背景"。
                          ? 'bg-claude-surfaceInset text-claude-text'
                          : // v1.0.27 v7.9.3 — user 去掉 agent 响应外边框。
                          // 保留 rounded card + 极轻 shadow 维持视觉层次。
                          'bg-white text-gray-900 shadow-sm'
                      }`}
                    >
                      {msg.role === 'agent' && (
                        <div className="text-xs font-semibold text-claude-accent mb-1.5 flex items-center gap-1.5">
                          {msg.agentName}
                          {msg.status === 'thinking' && (
                            <span className="inline-flex items-center gap-1 text-gray-400 font-normal">
                              <span className="relative flex h-2 w-2">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-claude-accent opacity-75"></span>
                                <span className="relative inline-flex rounded-full h-2 w-2 bg-claude-accent"></span>
                              </span>
                              处理中...
                            </span>
                          )}
                        </div>
                      )}
                      {/*
                        v1.0.31 — IM-originated user message: show a
                        "🟢 来自：企业微信" label above the bubble so
                        the operator can tell a remote IM message from
                        a local-typed one. `msg.source` is set by
                        `imRouter` when the message comes in via an
                        IM sidecar; regular typed input leaves it
                        undefined and we render nothing. `icon` is
                        optional so older sessions recorded before
                        v1.0.31 fall back to a neutral text-only
                        label.

                        Styling is intentionally subdued
                        (claude-textTertiary) and pinned to the user
                        bubble's right edge (justify-end) so it
                        doesn't fight with the message body — the
                        goal is "operator can identify the source at
                        a glance", not "make it look like a badge".
                      */}
                      {msg.role === 'user' && msg.source && (
                        <div className="text-[10px] text-claude-textTertiary mb-1 flex items-center justify-end gap-1">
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
                      {/*
                        v1.0.28-pi plan 20 stage 2b — body render via
                        <ChatBubble /> (the unified 4-unit renderer: text /
                        thinking / tool_call / tool_result + StopFootnote).
                        Replaces the legacy <ReactMarkdown> + <StepList>
                        inline timeline path. `isLive` is driven by
                        `msg.status === 'thinking'` so the bubble shows its
                        own spinner while the SDK streams.
                      */}
                      {(() => {
                        // ponytail: when this user message is being edited
                        // we replace the ChatBubble with a controlled
                        // textarea + save/cancel row. No replay — the
                        // edited text lands in Redux only.
                        if (msg.role === 'user' && editingId === msg.id) {
                          return (
                            <div className="flex flex-col gap-2 -m-1">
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
                                className="w-full bg-white border border-claude-border rounded px-2 py-1 text-sm text-claude-text focus:outline-none focus:ring-2 focus:ring-claude-accent/30 resize-y"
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
                          );
                        }
                        return (
                          <div className={msg.role === 'user' ? 'prose-invert text-sm' : 'text-sm'}>
                            <MemoChatBubble
                              id={msg.id}
                              role={msg.role}
                              content={msg.content}
                              timestamp={msg.timestamp}
                              status={msg.status}
                              stoppedAt={msg.stoppedAt}
                              // plan 065 Δ237 决定 ⑥：只有这条消息**确实**走官方
                              // 网关时才告知计费。⚠️ `stoppedViaEntryId` 缺失
                              // （老消息）⇒ false —— 宁可不说，不能对自有 Key 谎报。
                              stopChargedNote={
                                !!msg.stoppedViaEntryId
                                && msg.stoppedViaEntryId === OFFICIAL_GATEWAY_ENTRY_ID
                              }
                              attachments={msg.attachments}
                              isLive={msg.status === 'thinking'}
                              // 2026-07-24 — bug 015: pass the session-level
                              // meta to every ChatBubble, not just agent
                              // messages. `sessionMetaForBubble` is the
                              // session's full exec-step timeline — it's
                              // a session property, not a per-message
                              // property, so filtering by `msg.role` was
                              // both incorrect (user messages can show
                              // steps that ran in earlier agent turns)
                              // and the wrong abstraction. The hook
                              // returns null for missing meta, so user
                              // bubbles still render cleanly.
                              //
                              // v1.0.33 / plan 077 —— 拆成两个通道：
                              //   `meta`      → 会话级徽章（压缩/标签/模型变更）
                              //                 只在**最后一条**渲染一次
                              //                 （之前每条都挂 ⇒ 整屏重复出现）
                              //   `execSteps` → 步骤全集，**每条**气泡都传，
                              //                 由 <ChatBubble /> 按 msg.id 过滤
                              meta={
                                msgIdx === visibleMessagesList.length - 1
                                  ? sessionMetaForBubble
                                  : undefined
                              }
                              execSteps={sessionMetaForBubble?.execSteps}
                              // 2026-09-01 — bug 027 follow-up: the
                              // footer action row (复制 / 下载 / 浏览 /
                              // 朗读) used to be inlined here, AFTER
                              // </MemoChatBubble>. It only applied to
                              // agent messages because user bubbles
                              // already had their own hover-actions
                              // (time / copy / edit) further below. Move
                              // the row into ChatBubble via the `footer`
                              // slot so the same renderer powers both
                              // this surface and the CEO chat — single
                              // source of truth, no per-host duplicate.
                              //
                              // v1.0.32 — 引用取自 `footerByMessageId`
                              // （按 messageId memo 住）。这里**绝不能**
                              // 再写内联 JSX：`React.memo` 浅比较会因
                              // footer 换引用而失败，按一次键就重跑全部
                              // 可见气泡的 ReactMarkdown → 输入法卡顿。
                              // 回归证据见
                              // components/__tests__/ChatBubbleMemo.perf.test.tsx
                              footer={footerByMessageId.get(msg.id)}
                            />
                            {/* v1.0.33 / plan 074 W4 — 停滞提示：回合长时间没有
                                任何输出时，sidecar 看门狗发 `session.stalled`
                                ⇒ 这里显示「已等待 N 分钟」。⭐ 只提示、**不打断**。 */}
                            {msg.status === 'thinking' && charStallHint && (
                              <div
                                className="mt-1 text-[11px] text-claude-textSecondary"
                                data-testid="session-stall-hint"
                              >
                                模型仍在思考，已等待 {Math.max(1, Math.round(charStallHint.waitedMs / 60000))} 分钟
                                {charStallHint.alertCount > 1 ? `（第 ${charStallHint.alertCount} 次提醒）` : ''}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      {msg.role === 'agent' && lastRetrievedChunks.length > 0 && !msg.content.includes(t('session.thinking')) && !msg.content.startsWith('❌') && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {lastRetrievedChunks.map(chunk => (
                            <button
                              key={chunk.index}
                              onClick={() => setActiveCitation(activeCitation === chunk.index ? null : chunk.index)}
                              className={`text-[10px] px-1.5 py-0.5 rounded transition ${
                                activeCitation === chunk.index
                                  ? 'bg-blue-100 text-blue-700'
                                  : 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                              }`}
                            >
                              [{chunk.index}] {chunk.source.split('/').pop() || chunk.source}
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.role === 'agent' && activeCitation !== null && lastRetrievedChunks.find(c => c.index === activeCitation) && (
                        <div className="mt-1.5 p-2 bg-blue-50 border border-blue-100 rounded text-xs text-gray-700">
                          <div className="font-medium text-blue-700 mb-0.5">
                            引用 [{activeCitation}] {lastRetrievedChunks.find(c => c.index === activeCitation)?.source}
                          </div>
                          {lastRetrievedChunks.find(c => c.index === activeCitation)?.content}
                        </div>
                      )}
                      {/* 2026-09-01 — bug 027 follow-up: AI-message
                          footer actions (复制 / 下载 / 浏览 / 朗读) used
                          to live here. They were duplicated inline for
                          every chat surface, which is how the CEO chat
                          surface ended up without any row at all (no
                          caller ever passed the row to ChatBubble). The
                          row is now a shared <MessageActions /> passed
                          via ChatBubble's `footer` slot — single source
                          of truth, both surfaces stay in lockstep. */}
                    </div>
                      {/* User-message hover affordance (Codex pattern).
                          Sits below the bubble so the bubble's rounded
                          corners (overflow-hidden) don't clip the bar.
                          Skipped during edit so the save/cancel row
                          stays unobstructed. */}
                      {msg.role === 'user' && editingId !== msg.id && (
                        <div className="opacity-0 group-hover/message:opacity-100 transition-opacity mt-1 flex items-center gap-2 text-[10px] text-claude-textTertiary">
                          <span className="tabular-nums">
                            {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleCopyMessage(msg.id, msg.content); }}
                            title={copiedId === msg.id ? '已复制' : '复制'}
                            className="hover:text-claude-text transition-colors"
                          >
                            {copiedId === msg.id ? '已复制 ✓' : '复制'}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); handleStartEdit(msg.id, msg.content); }}
                            title="编辑"
                            className="hover:text-claude-text transition-colors"
                          >
                            编辑
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                  )
                ))}
                {/* 系统任务执行中指示：任务会话只有首条 user 消息，
                    执行期间在下方显示员工正在执行的状态，避免界面看起来像卡死。 */}
                {runningTask && (
                  <div className="flex justify-start">
                    <div className="max-w-[80%] px-4 py-2.5 rounded-xl bg-white border border-claude-border shadow-sm">
                      <div className="text-xs font-semibold text-claude-accent mb-1">{runningTaskEmpName}</div>
                      <div className="flex items-center gap-2 text-sm text-claude-textSecondary">
                        <ArrowPathIcon className="w-4 h-4 animate-spin text-claude-accent" />
                        <span>正在执行…</span>
                      </div>
                    </div>
                  </div>
                )}
                {/* ⭐ v1.0.33 / fix-52 —— 被 CEO 派工、正在 backlog 里跑的会话。
                    旧实现只有 taskQueue 的 runningTask ⇒ 派工会话看起来像卡死。
                    ⭐ v1.0.34 / plan 089 —— 卡片内嵌**详细的执行步骤**
                    （与老板页同一个 ExecSummary ⇒ 默认收成一行、可展开/收起）。 */}
                {!runningTask && runningDispatch && (
                  <DispatchExecCard
                    dispatch={runningDispatch}
                    steps={runningDispatchSteps}
                  />
                )}
                {/* Empty-state hint: differs for draft (no record yet)
                    vs active session with no messages. Draft-mode hint
                    tells the user the first message will materialize
                    the session bound to this project. */}
                {/* v1.0.23+ bug 003 — historical session with missing employee data: warning bar */}
                {sessionEmployeeMissing && (
                  <div className="mx-4 mt-3 px-3 py-2 bg-red-500/10 border border-red-400/30 rounded-lg flex items-center gap-2 text-xs text-red-600">
                    <XCircleIcon className="w-4 h-4 shrink-0" />
                    <span>该会话的员工数据缺失，无法发送消息。请创建一个新会话。</span>
                  </div>
                )}
                {!activeSession && draftProjectId && (
                  <div className="text-center text-claude-textSecondary text-sm py-8">
                    {t('session.project.firstMsgHint', { name: draftProjectName ?? '...', defaultValue: '发送首条消息以创建会话（将归属到「{{name}}」应用）' })}
                  </div>
                )}
                {activeSession?.messages?.length === 0 && (
                  <div className="text-center text-claude-textSecondary text-sm py-8">
                    {t('session.startChat')}
                  </div>
                )}
                {/* 滚动到底部按钮 — 用户上翻历史时出现 */}
                {showScrollButton && (
                  <div className="w-full flex justify-center mb-2">
                    <button
                      onClick={() => scrollToBottom(true)}
                      className="px-4 py-1.5 rounded-full bg-blue-500 text-white text-xs shadow-lg hover:bg-blue-600 transition-colors flex items-center gap-1"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                      </svg>
                      最新消息
                    </button>
                  </div>
                )}
                <div ref={scrollAnchorRef} />
                </div>
                {/* ⭐ plan 108 — 原 `<SessionSidePanel />` 整段删除（见 plan 108 §1~§3）。 */}
              </div>


              {/* v1.0.28-pi plan 20 stage 6 — selector row 项目/KB/能力
                  moved into <ChatInput centerToolbar> (no more duplicate
                  strip above the input card). */}

              {/* TTS Subtitle */}
              {tts.isSpeaking && tts.currentText && (
                <div className="px-3 pt-2">
                  <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-claude-accent/10 border border-claude-accent/20">
                    <span className="w-2 h-2 rounded-full bg-claude-accent animate-pulse shrink-0" />
                    <span className="text-sm text-claude-text line-clamp-2">{tts.currentText}</span>
                  </div>
                </div>
              )}

              {/* RAG Status Bar */}
              {ragStatus && (
                <div className={`px-3 ${tts.isSpeaking && tts.currentText ? 'pt-0' : 'pt-1'} pb-0`}>
                  <div className={`px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 ${
                    ragStatus.includes('失败') || ragStatus.includes('未检索')
                      ? 'bg-amber-50 border border-amber-200 text-amber-700'
                      : ragStatus.includes('正在')
                        ? 'bg-blue-50 border border-blue-200 text-blue-600'
                        : 'bg-green-50 border border-green-200 text-green-700'
                  }`}>
                    <span>{
                      ragStatus.includes('失败') ? '⚠️' :
                      ragStatus.includes('未检索') ? '📭' :
                      ragStatus.includes('正在') ? '🔍' : '✅'
                    }</span>
                    <span>{ragStatus}</span>
                  </div>
                </div>
              )}


              {/* v1.0.27 slash command error toast (click x to dismiss, 4s auto) */}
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
              {/* v1.0.28-pi plan 20 stage 6 — Codex-style input card.
                  2026-07-19: KB selector + ModelPicker deleted; mic
                  and paperclip collapsed into <ChatInputActions />
                  in rightToolbar (mirrors ceo-chat). */}
              <div
                data-guide-id="sessions.composer"
                className="p-3 border-t border-claude-border shrink-0 relative"
                onDragOver={(e) => {
                  // v1.0.27 — 接受拖拽员工到 chat input
                  if (e.dataTransfer.types.includes('application/x-clawdao-employee')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                  }
                }}
                onDrop={(e) => {
                  // v1.0.27 — 处理员工拖拽：加到 active session 的 agentIds
                  const employeeId = e.dataTransfer.getData('application/x-clawdao-employee');
                  if (employeeId && activeSessionId) {
                    e.preventDefault();
                    const cur = activeSession?.agentIds ?? [];
                    if (cur.includes(employeeId)) {
                      // 已存在：no-op
                    } else {
                      dispatch(
                        setSessionAgentIds({
                          sessionId: activeSessionId,
                          agentIds: [...cur, employeeId],
                        }),
                      );
                    }
                  }
                }}
              >
                {/* v1.0.27 v7.4 — codex 风格 footer status line：当前 active goal */}
                <ActiveGoalStatusLine sessionId={activeSessionId} onEdit={handleOpenGoalMode} />
                {/* v1.0.32 — Plan 小条 + token pill 并排居中一行（宽度对齐，用户要求）：
                    Plan 044 (W3) 输入框上方常驻计划进度条 + Plan 048 (W4) token pill。 */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <PlanStrip sessionId={activeSessionId} />
                  {/* v1.0.30 — CEO sessions need the BE key `clawdao:ceo:<id>`
                   *  (the disk file is `sessions/ceo/<id>.jsonl`, and the FE id
                   *  `ceo-<ts>-<n>` is the filename stem, so the canonical key is
                   *  `clawdao:ceo:ceo-<ts>-<n>`). Employee sessions already carry
                   *  their own `clawdao:employee:<id>` key — do NOT prefix those,
                   *  that is why the conversion is gated on `isCeoSessionId`. */}
                  <TokenUsageStrip
                    sessionKey={isCeoSessionId(activeSessionId) ? toCeoSessionKey(activeSessionId ?? '') : activeSessionId}
                  />
                  {/* v1.0.32（2026-09-29）— 会话体积预警药丸。按会话正文字符数
                      触发（不是上下文占用率），只有一颗「新建会话」，长度用颜色
                      表达。位置：token 药丸与产物药丸**之间**，同行居中。 */}
                  <SessionVolumePill
                    sessionKey={isCeoSessionId(activeSessionId) ? toCeoSessionKey(activeSessionId ?? '') : activeSessionId}
                    onNewSession={handleInheritNewSession}
                  />
                  {/* v1.0.32 / plan 065 Δ9 (E-2) — 官方算力余量药丸。
                      只在「全部使用官方算力」开启时出现；关闭时返回 null，
                      不占空间。与上面三颗 pill 同行居中，不另造顶栏。 */}
                  <OfficialQuotaPill />
                </div>
                <ChatInput
                  // v1.0.33-fix — 语音识别文字**实时显示在输入框里**（而不是
                  // 之前那样挂在框外面、或要等停止录音才进框）。见 useVoiceDraft。
                  value={voiceDraft.displayValue}
                  onChange={setMessageInput}
                  // 聆听中：输入框只读 + 发送按钮禁用（避免与语音增量打架）。
                  voiceActive={voiceDraft.isVoiceActive}
                  // ⭐ v1.0.37 / plan 153 —— 录音条（✕ 取消 / 🎙 / 波形 / 计时 / ✓ 完成）。
                  voiceRecording={voiceRecording}
                  // v1.0.27 v7.5 — 目标模式下 Enter 调 /goal 命令（不真发消息）
                  onSubmit={
                    goalModeActive
                      ? () => {
                          const arg = messageInput.replace(/^\/goal\s*/, '').trim();
                          if (!arg) {
                            setSlashError('目标内容不能为空');
                            return;
                          }
                          // 直接调 runSlashCommand，避免再次走 slash menu 过滤
                          (async () => {
                            try {
                              const { runSlashCommand } = await import('../../services/chat/runSlashCommand');
                              const result = await runSlashCommand('goal', `/goal ${arg}`, {
                                sessionKey: activeSessionId,
                                flavor: 'employee',
                              });
                              if (result.ok) {
                                setMessageInput('');
                                setGoalModeActive(false);
                                // v1.0.28 — 目标模式 Enter 也必须把目标发给 LLM 真正执行
                                //（v7.8 只处理了 slash menu 路径；目标模式走 runSlashCommand
                                //  后只弹 toast 不清输入，目标从未进入执行链路 → 「从未执行成功」）
                                if (result.sideEffect.kind === 'pursueGoal') {
                                  setSlashError(
                                    `目标已更新并已发送给 LLM：${arg.slice(0, 30)}${arg.length > 30 ? '…' : ''}`,
                                  );
                                  // 新目标 → 延续轮次重新计数
                                  if (activeSessionId) {
                                    goalContinuationRounds.current.delete(activeSessionId);
                                  }
                                  void handleSendMessage(result.sideEffect.objective);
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
                      : handleSendMessage
                  }
                  onStop={stopChat}
                  goalMode={goalModeActive}
                  onGoalModeClose={handleCloseGoalMode}
                  onCommand={async (cmd, rawText) => {
                    try {
                      const { runSlashCommand } = await import('../../services/chat/runSlashCommand');
                      // v1.0.27 修 / 命令 bug：rawText 保留完整 /cmd arg 文本
                      //（如 "/model sonnet-4"），runSlashCommand.extractArg 自己取 arg
                      const result = await runSlashCommand(cmd.id, rawText, {
                        sessionKey: activeSessionId ?? null,
                        flavor: 'employee',
                      });
                      if (!result.ok) {
                        console.warn('[SessionPanel] slash command failed:', result.sideEffect);
                        // 弹个 toast / 写状态给用户看，别静默失败
                        setSlashError(
                          result.sideEffect.kind === 'error'
                            ? result.sideEffect.message
                            : `/${cmd.id} 执行失败`,
                        );
                        // 失败时输入框保留原文字供用户修改（不 clear）
                        return;
                      }
                      // 成功：清空输入框（之前会残留 /model anthropic/... 之类的命令文字）
                      setMessageInput('');
                      if (result.sideEffect.kind === 'showTree') {
                        setShowTreeView(result.sideEffect.sessionKey);
                      } else if (result.sideEffect.kind === 'showResume') {
                        // ponytail: the SessionSidebar already exposes a
                        // search box that doubles as the resume picker —
                        // focus it instead of building a second modal.
                        const search = document.querySelector<HTMLInputElement>(
                          'aside input[placeholder*="搜索"], aside input[type="search"]',
                        );
                        search?.focus();
                      } else if (result.sideEffect.kind === 'showStatus') {
                        // v1.0.27 v7 — /status 命令：弹状态 toast
                        // ⭐ plan 108 — 原注释写的「点开跳到抽屉『目标』tab」失效：
                        //   右侧抽屉已整条删除 ⇒ 这里只保留 toast 本身
                        //   （目标状态另有落点：输入框 footer 的 ActiveGoalStatusLine）。
                        const goalObj = (store.getState() as any).goal?.bySession?.[
                          result.sideEffect.sessionKey
                        ];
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
                        // v1.0.28 修复 — 旧写法 setMessageInput + setTimeout(handleSendMessage)
                        // 读的是当前 render 的 stale messageInput（`/goal xxx` 原文），
                        // 导致发送内容错误。改为直接传参调用（handleSendMessage 已支持 overrideText）。
                        setMessageInput('');
                        // 新目标 → 延续轮次重新计数
                        if (activeSessionId) {
                          goalContinuationRounds.current.delete(activeSessionId);
                        }
                        void handleSendMessage(result.sideEffect.objective);
                      }
                    } catch (err) {
                      console.warn('[SessionPanel] slash command threw:', err);
                      setSlashError(`/${cmd.id} 异常：${err instanceof Error ? err.message : String(err)}`);
                    }
                  }}
                  // ⭐⭐⭐ plan 105 —— 「在跑」= 注册表的真回合 **或**「正在派发」。
                  //   后者覆盖「点了发送但还没 POST 出去」那段窗口 ——
                  //   没有它，箭头会一直是橙色 ↑（用户看到的正是这个）。
                  isProcessing={isChatProcessing || isSending}
                  placeholder={
                    stt.isListening
                      ? t('session.listening')
                      : t('session.mentionAgent')
                  }
                  processingPlaceholder={t('session.running')}
                  attachments={pendingAttachments}
                  onAttachmentRemove={removeAttachment}
                  onDropFiles={addAttachments}
                  // 同 ceo-chat:W3 内部拖拽的入口 prop,之前没人传
                  onDropInternalEntries={addInternalAttachments}
                  // v1.0.32 — `@` 资源选择器（见 ceo-chat 同名字段）。
                  // projectId 取 effectiveProjectId：草稿态还没 session 时
                  // 靠 draftProjectId 也能定位到当前应用目录。
                  sessionId={activeSessionId}
                  projectId={effectiveProjectId}
                  onPickFiles={pickFiles}
                  onPickFolder={pickFolder}
                  centerToolbar={
                    <div className="flex items-center gap-2 flex-wrap">
                      {/* v1.0.29-pi plan 23 stage 4 — switch to
                          read-only `<ProjectChip locked />` once the user
                          has sent at least one message. Until then,
                          `<ProjectDirSelector />` lets the user pick a
                          project (or none). The chip positions itself
                          above the textarea, not inside this toolbar
                          row, by plan spec. */}
                      {/* v1.0.29-pi visual review 2026-07-19 — ChatInput
                          no longer renders a project chip when the
                          session is bound to a project (sidebar row
                          already shows the project name). Loose
                          sessions keep `<ProjectDirSelector />` so the
                          user can still pick one from the input pane. */}
                      {effectiveProjectId ? null : <ProjectDirSelector />}
                      {/* v1.0.29-pi visual review 2026-07-19 — picking
                          an employee is the prerequisite for a session
                          to route to an LLM. In draft mode (effective
                          projectId set, no active session yet) the chip
                          goes red until at least one is chosen; once a
                          session is materialised the chip stays out of
                          the way (locked). Source = employees (NOT
                          `registry`, which is the LLM-provider catalog
                          — OpenCode/OpenClaw — not the org roster). */}
                      <div className="relative">
                        <AgentPickerChip
                          agents={employees}
                          // ponytail: 2026-07-19 — chip display source
                          // depends on which flow landed us here. Draft
                          // mode (sidebar 项目 `+` clicked) → boundAgentIds
                          // (local state, user picks). Active-session mode
                          // (e.g. legacy quick-start role button created
                          // an ensureDefaultSession with a characterId) →
                          // derive from the session itself so the chip
                          // reflects what's already bound.
                          selectedIds={
                            draftProjectId
                              ? draftSelectedIds
                              : activeSession?.characterId
                                ? [
                                    activeSession.characterId,
                                    ...(activeSession.agentIds ?? []),
                                  ]
                                : []
                          }
                          onChange={(ids) => {
                            if (!draftProjectId) return;
                            // ⭐ fix-52：chip 里也包含主员工 ⇒ 去掉主员工时要一起清
                            if (draftCharacterId && !ids.includes(draftCharacterId)) {
                              setDraftCharacterId(null);
                            }
                            setBoundAgentIds(ids.filter((id) => id !== draftCharacterId));
                            // ponytail: active-session mode doesn't let
                            // users swap employees on the fly — that's a
                            // bigger design call (do we re-bind the
                            // conversation? spawn a new draft?) and the
                            // session header's `<ProjectChip />` already
                            // covers the existing-assignee display.
                          }}
                          required={!!draftProjectId && draftSelectedIds.length === 0}
                          disabled={isChatProcessing || !draftProjectId}
                        />
                        {/* v1.0.23+ bug 003 — draft mode: show hint when no employee selected */}
                        {!!draftProjectId && draftSelectedIds.length === 0 && (
                          <div className="text-[11px] text-claude-textTertiary mt-1 flex items-center gap-1">
                            <ExclamationTriangleIcon className="w-3 h-3 text-amber-500" />
                            请先选择员工
                          </div>
                        )}
                        {/* v1.0.23+ bug 003 — historical session: show warning when employee data missing */}
                        {sessionEmployeeMissing && (
                          <div className="text-[11px] text-red-500 mt-1 flex items-center gap-1">
                            <ExclamationTriangleIcon className="w-3 h-3" />
                            员工数据缺失
                          </div>
                        )}
                      </div>
                      <CapabilityDropdown
                        selectedIds={selectedSkillIds}
                        onChange={setSelectedSkillIds}
                        scope="chat-input"
                        disabled={isChatProcessing}
                        browserDisabled={!allowBrowser}
                      />
                      {/* ⭐ v1.0.35 / plan 133 —— 「思考」芯片（只开 effort 区）。
                          思考档位统一在「模型选择」里调（与老板页的模型 chip 同一弹窗），
                          员工会话没有模型 chip ⇒ 这里挂一个只开 effort 的入口。 */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setThinkPickerOpen((v) => !v)}
                          disabled={isChatProcessing}
                          className="min-w-[80px] flex items-center justify-between px-2.5 py-1.5 bg-claude-surface border border-claude-border rounded-lg text-sm transition-colors hover:border-claude-accent/50 disabled:opacity-50"
                          aria-haspopup="dialog"
                          aria-expanded={thinkPickerOpen}
                          data-testid="session-think-chip"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <svg
                              className="w-4 h-4 text-claude-accent shrink-0"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M9 21h6M10 17h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z" />
                            </svg>
                            <span className="text-claude-text truncate">{thinkLevelLabel}</span>
                          </div>
                        </button>
                        {thinkPickerOpen && (
                          <ModelPickerPopover
                            title="思考深度"
                            entries={[]}
                            effortOnly
                            effort={thinkingLevel}
                            onEffortChange={(level) => {
                              handleChangeThinkingLevel(level);
                              setThinkPickerOpen(false);
                            }}
                            onClose={() => setThinkPickerOpen(false)}
                          />
                        )}
                      </div>
                    </div>
                  }
                  rightToolbar={
                    // ponytail: 2026-07-19 — match ceo-chat layout:
                    // KB selector and ModelPicker deleted (model
                    // lives on the employee); paperclip + mic
                    // collapsed into the shared <ChatInputActions />.
                    <div className="flex items-center gap-2">
                      <ChatInputActions
                        onPickFiles={pickFiles}
                        onPickFolder={pickFolder}
                        disabled={isChatProcessing}
                        stt={stt}
                        // ⭐ v1.0.35 / plan 133 —— 「思考」不再进「＋更多」
                        //   （思考档位由 centerToolbar 的「思考」芯片承担 ⇒ 只有一个落点）。
                        alwaysApproveOn={alwaysApprove}
                        onToggleAlwaysApprove={handleToggleAlwaysApprove}
                        goalOn={!!sessionGoalId}
                        onOpenGoalMode={handleOpenGoalMode}
                        onClearGoal={
                          sessionGoal?.objective
                            ? async () => {
                                const ok = await safeConfirm(
                                  `确定要清除目标「${sessionGoal.objective}」？\n清除后会话将不再绑定此目标。`,
                                  { title: '清除目标', kind: 'warning' },
                                );
                                if (!ok || !activeSessionId) return;
                                void dispatch(clearGoal({ sessionId: activeSessionId }));
                              }
                            : undefined
                        }
                        browserOn={allowBrowser}
                        onToggleBrowser={handleToggleBrowser}
                        computerOn={allowComputerUse}
                        onToggleComputer={handleToggleComputer}
                        computerHint={computerHint}
                        labels={{
                          upload: t('session.uploadFile', '上传文件 / 图片'),
                          startVoice: t('session.voiceInput'),
                          stopVoice: t('session.stopRecording'),
                        }}
                      />
                    </div>
                  }
                  labels={{ submit: t('session.send'), stop: t('session.stop') }}
                />
                {/* v1.0.33-fix — 原来这里渲染了一行框外的斜体临时识别文字。
                    现在识别文字直接显示在输入框内部（value={voiceDraft.displayValue}），
                    框外再挂一份只会让人以为「框里没字」。 */}
                {stt.error && (
                  <div className="mt-1 text-xs text-red-400">{stt.error}</div>
                )}
                {/* Web-mode file input — useAttachmentPicker owns ref + change. */}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={accept}
                  onChange={handleBrowserChange}
                  className="hidden"
                />

                {/* v1.0.27 v7 — 删 4 个 popover：工具+/模型/目标/MCP 全部由 centerToolbar
                    （能力 / 员工 / 模型）+ 新的右侧抽屉（任务/目标/审计）承载。 */}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-claude-textSecondary">
              <div className="text-center">
                <div className="text-4xl mb-3">💬</div>
                <p className="mb-4">{t('session.selectOrCreate')}</p>
                {/* Quick start: create a default session for any character */}
                {characters.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs text-claude-textSecondary mb-2">选择一个角色快速开始对话</p>
                    <div className="flex flex-wrap justify-center gap-2">
                      {characters.map((char) => (
                        <button
                          key={char.id}
                          onClick={() => {
                            pendingDraftCharacterRef.current = char.id;
                            draftTitleRef.current = char.name || '默认角色';
                            if (activeProjectId) {
                              store.dispatch(setDraftProjectId(activeProjectId));
                            } else {
                              setSelectedCharacter(char);
                              setShowCreateModal(true);
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg bg-claude-surface border border-claude-border text-sm text-claude-text hover:border-claude-accent hover:text-claude-accent transition-colors"
                        >
                          {char.name || '默认角色'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Create Session Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-claude-surface rounded-xl shadow-modal p-6 w-96">
            <h3 className="text-lg font-semibold text-claude-text mb-4">新建会话</h3>
            <input
              type="text"
              value={newSessionTitle}
              onChange={(e) => setNewSessionTitle(e.target.value)}
              placeholder="输入会话标题..."
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm mb-4 focus:outline-none focus:ring-2 focus:ring-claude-accent/30"
            />
            <div className="mb-4">
              <label className="text-sm font-medium text-claude-text mb-2 block">
                选择角色（可选）
              </label>
              <div className="space-y-2 max-h-40 overflow-auto">
                <button
                  onClick={() => setSelectedCharacter(null)}
                  className={`w-full p-2 rounded-lg border text-sm flex items-center gap-2 transition-colors ${
                    selectedCharacter === null
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                      : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary hover:border-claude-accent/50'
                  }`}
                >
                  <span>🚫</span>
                  <span>无角色</span>
                </button>
                {characters.map((char) => {
                  return (
                    <button
                      key={char.id}
                      onClick={() => setSelectedCharacter(char)}
                      className={`w-full p-2 rounded-lg border overflow-hidden transition-colors flex items-center gap-2 ${
                        selectedCharacter?.id === char.id
                          ? 'border-claude-accent ring-2 ring-claude-accent/30'
                          : 'border-claude-border hover:border-claude-accent/50'
                      }`}
                      title={char.name}
                    >
                      <div className="w-8 h-8 rounded bg-claude-surfaceInset flex items-center justify-center text-xs">🎭</div>
                      <div className="text-left">
                        <div className="text-sm text-claude-text">{char.name}</div>
                        <div className="text-xs text-claude-textSecondary">{{ none: '无形象', real: '真人形象', image: '图片形象' }[normalizeAvatarType(char.avatarType)]}</div>
                      </div>
                    </button>
                  );
                })}
                {characters.length === 0 && (
                  <p className="text-xs text-claude-textSecondary">暂无角色，请先前往角色页面创建</p>
                )}
              </div>
            </div>
            <div className="mb-4">
              <label className="text-sm font-medium text-claude-text mb-2 block">
                {t('session.project.bindLabel', '选择应用（可选）')}
              </label>
              <div className="space-y-2 max-h-40 overflow-auto">
                <button
                  onClick={() => setSelectedProjectId(null)}
                  className={`w-full p-2 rounded-lg border text-sm flex items-center gap-2 transition-colors ${
                    selectedProjectId === null
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                      : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary hover:border-claude-accent/50'
                  }`}
                >
                  <span>📁</span>
                  <span>{t('session.project.unbind', '不绑定应用')}</span>
                </button>
                {projects.map((proj) => {
                  return (
                    <button
                      key={proj.id}
                      onClick={() => setSelectedProjectId(proj.id)}
                      className={`w-full p-2 rounded-lg border overflow-hidden transition-colors flex items-center gap-2 ${
                        selectedProjectId === proj.id
                          ? 'border-claude-accent ring-2 ring-claude-accent/30'
                          : 'border-claude-border hover:border-claude-accent/50'
                      }`}
                    >
                      <div className="w-8 h-8 rounded bg-claude-surfaceInset flex items-center justify-center text-xs">📂</div>
                      <div className="text-left flex-1">
                        <div className="text-sm text-claude-text">{proj.name}</div>
                      </div>
                      {activeProjectId === proj.id && (
                        <span className="text-xs px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent">活跃</span>
                      )}
                    </button>
                  );
                })}
                {projects.length === 0 && (
                  <p className="text-xs text-claude-textSecondary">{t('session.project.emptyHint', '暂无应用，请先前往应用页面创建')}</p>
                )}
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => { setShowCreateModal(false); setNewSessionTitle(''); setSelectedCharacter(null); setSelectedProjectId(null); }}
                className="flex-1 px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors"
              >
                取消
              </button>
              <button
                onClick={handleCreateSession}
                className="flex-1 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm hover:bg-claude-accentHover transition-colors"
              >
                创建
              </button>
            </div>
          </div>
        </div>
      )}
      {/* v1.0.28-pi plan 20 stage 3 — `/tree` opens the TreeView modal.
          Reading-only sidecar round-trip via TreeView's own fetch. */}
      {showTreeView && (
        <TreeView
          sessionKey={showTreeView}
          activeLeafId={null}
          onClose={() => setShowTreeView(null)}
        />
      )}
    </div>
  );
};

/**
 * AgentPickerChip — v1.0.29-pi visual review 2026-07-19
 *
 * Inline multi-select chip for picking **employees** (org roster,
 * e.g. Alex/Luna) that the next session will be bound to. Lives in
 * `SessionPanel/index.tsx` for now because there's only one callsite
 * (the chat-input toolbar); extract to a separate file when a second
 * consumer shows up.
 *
 * NOTE: not to be confused with `state.agentHub.registry` which is
 * the LLM-provider catalog (OpenCode/OpenClaw). Employees are the
 * people/roles; registry entries are the runtimes. Chat-input picks
 * people, not runtimes.
 *
 * `required` flips the chip border red when nothing is selected —
 * the chat-input handleSendMessage treats an empty selection in
 * draft mode as "do nothing" (defence in depth on top of the visual
 * cue). The chip itself never blocks input; users can still type and
 * submit, but the submit will be a no-op until they pick one.
 */
interface AgentPickerChipProps {
  agents: Array<{ id: string; name: string; title?: string; role?: string }>;
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  required?: boolean;
  disabled?: boolean;
}

const AgentPickerChip: React.FC<AgentPickerChipProps> = ({
  agents,
  selectedIds,
  onChange,
  required = false,
  disabled = false,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // 2026-07-24 — bug 016: single-select. Clicking a selected agent
  // keeps the selection (no toggle-off) so the chat always has
  // exactly one bound employee. Picking a different agent replaces
  // the selection. Set `aria-multiselectable="false"` on the listbox
  // below to keep screen readers in sync with the new behaviour.
  const select = (id: string) => onChange([id]);

  const triggerLabel =
    selectedIds.length === 0
      ? '选择员工'
      : selectedIds
          .map((id) => agents.find((a) => a.id === id)?.name ?? id)
          .join(', ');
  const isEmpty = selectedIds.length === 0;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => !disabled && setOpen((v) => !v)}
        disabled={disabled}
        data-testid="agent-picker-trigger"
        title={disabled ? '该会话已绑定员工，不可更换' : undefined}
        className={`min-w-[120px] flex items-center justify-between gap-1.5 px-2.5 py-1.5 bg-claude-surface border rounded-lg text-sm transition-colors ${
          disabled
            ? 'opacity-50 cursor-not-allowed border-claude-border'
            : required && isEmpty
              ? 'border-red-400 hover:border-red-500 cursor-pointer'
              : 'border-claude-border hover:border-claude-accent/50 cursor-pointer'
        }`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {disabled ? (
            <LockClosedIcon className="w-3.5 h-3.5 shrink-0 text-claude-textTertiary" />
          ) : (
            <UserCircleIcon className={`w-4 h-4 shrink-0 ${required && isEmpty ? 'text-red-500' : 'text-claude-accent'}`} />
          )}
          <span className="text-claude-text truncate">{triggerLabel}</span>
        </div>
        {!disabled && (
          <ChevronDownIcon
            className={`w-4 h-4 text-claude-textSecondary transition-transform shrink-0 ${open ? 'rotate-180' : ''}`}
          />
        )}
      </button>
      {open && (
        <div
          role="listbox"
          aria-multiselectable="false"
          className="absolute z-50 bottom-full left-0 mb-1 w-72 max-h-64 overflow-auto bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1"
          data-testid="agent-picker-popover"
        >
          {agents.length === 0 && (
            <div className="px-3 py-2 text-xs text-claude-textSecondary">
              暂无可用员工
            </div>
          )}
          {agents.map((agent) => {
            const checked = selectedIds.includes(agent.id);
            const subtitle = agent.title || agent.role;
            return (
              <button
                key={agent.id}
                type="button"
                role="option"
                aria-selected={checked}
                onClick={() => select(agent.id)}
                className={`w-full text-left px-3 py-1.5 text-sm flex items-center gap-2 hover:bg-claude-surfaceInset ${
                  checked ? 'text-claude-accent' : 'text-claude-text'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                    checked ? 'bg-claude-accent border-claude-accent' : 'border-claude-border'
                  }`}
                >
                  {checked && <CheckIcon className="w-3 h-3 text-white" />}
                </span>
                <div className="min-w-0">
                  <div className="truncate">{agent.name}</div>
                  {subtitle && (
                    <div className="text-[10px] text-claude-textTertiary truncate">{subtitle}</div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
/**
 * v1.0.27 v7.4 — 当前 active goal 状态行（codex 风格 footer status line）。
 * 渲染在 ChatInput 卡片上方，session 有 active goal 时显示「🎯 当前目标：...」+ status + usage。
 *
 * v1.0.27 v7.7 — click 改为弹 popover 菜单（不再直接 onEdit，避免误触）：
 *   - 「编辑目标」= onEdit（复用输入框进目标模式）
 *   - 「暂停 / 恢复 / 完成 / 清除」= 直接调 goalSlice thunks
 *   - 用户反馈：进行中的目标无法停止 / 删除 / 暂停，状态机被锁死
 * 没有 goal 时不渲染。
 */
const ActiveGoalStatusLine: React.FC<{
  sessionId: string | null;
  onEdit: () => void;
}> = ({ sessionId, onEdit }) => {
  const goal = useSelector((s: any) =>
    sessionId ? s.goal?.bySession?.[sessionId] ?? null : null,
  );
  const dispatch = useDispatch<AppDispatch>();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 菜单外点击关闭
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);
  // v1.0.27 v7.8 — fix 'Rendered fewer hooks than expected'：
  //   useCallback 不能放在 early return 之后；goal 之前存在 → 调 4 次 useCallback，
  //   goal 清除后 early return → 0 次 useCallback，hooks 数量不一致。
  //   把所有 useCallback 移到 early return 之前，函数体里用 `goal?.` 可选链。
  const status = goal?.status ?? 'active';
  const handlePause = useCallback(() => {
    if (!sessionId) return;
    void dispatch(pauseGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId]);
  const handleResume = useCallback(() => {
    if (!sessionId) return;
    void dispatch(resumeGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId]);
  const handleComplete = useCallback(() => {
    if (!sessionId || !goal?.goalId) return;
    void dispatch(
      updateGoalStatus({
        sessionId,
        payload: { status: 'complete', expectedGoalId: goal.goalId },
      }),
    );
    setMenuOpen(false);
  }, [dispatch, sessionId, goal?.goalId]);
  const handleClear = useCallback(async () => {
    if (!sessionId) return;
    const ok = await safeConfirm(
      `确定要清除目标「${goal?.objective ?? ''}」？\n清除后会话将不再绑定此目标。`,
      { title: '清除目标', kind: 'warning' },
    );
    if (!ok) {
      setMenuOpen(false);
      return;
    }
    void dispatch(clearGoal({ sessionId }));
    setMenuOpen(false);
  }, [dispatch, sessionId, goal?.objective]);
  // v1.0.27 v7.8 — early return 必须在所有 hooks 之后（避免 hook 数量不一致）
  if (!sessionId || !goal) return null;
  const statusColor: Record<string, string> = {
    active: 'bg-claude-accent/15 text-claude-accent',
    paused: 'bg-yellow-500/15 text-yellow-700',
    blocked: 'bg-red-500/15 text-red-700',
    usage_limited: 'bg-orange-500/15 text-orange-700',
    budget_limited: 'bg-orange-500/15 text-orange-700',
    complete: 'bg-green-500/15 text-green-700',
  };
  const statusLabel: Record<string, string> = {
    active: '进行中',
    paused: '已暂停',
    blocked: '已阻塞',
    usage_limited: '用量受限',
    budget_limited: '预算受限',
    complete: '已完成',
  };
  const usage =
    goal.tokenBudget && goal.tokensUsed !== undefined
      ? `${formatCompact(goal.tokensUsed)} / ${formatCompact(goal.tokenBudget)} tokens`
      : null;
  // 动作可见性
  const canPause = ['active', 'blocked', 'usage_limited', 'budget_limited'].includes(status);
  const canResume = status === 'paused';
  const canComplete = ['active', 'paused', 'blocked', 'usage_limited', 'budget_limited'].includes(status);
  return (
    <div
      className="relative w-full mb-1.5"
      data-testid="active-goal-status-line"
    >
      <button
        type="button"
        onClick={() => setMenuOpen((s) => !s)}
        className="w-full flex items-center gap-2 px-3 py-2 text-xs bg-claude-surfaceInset border border-claude-border/40 rounded-lg text-left hover:border-claude-accent transition-colors"
        title="点击展开目标操作菜单（编辑 / 暂停 / 完成 / 清除）"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
      >
        <span className="text-claude-accent shrink-0">🎯</span>
        <span className="flex-1 min-w-0 text-claude-text truncate">
          当前目标：<span className="font-medium">{goal.objective}</span>
        </span>
        {usage && (
          <span className="text-[10px] font-mono text-claude-textTertiary shrink-0">
            {usage}
          </span>
        )}
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${statusColor[status] ?? 'bg-claude-border text-claude-text'}`}
        >
          {statusLabel[status] ?? status}
        </span>
        <span className="text-claude-textTertiary shrink-0" aria-hidden>
          ▾
        </span>
      </button>
      {menuOpen && (
        <div
          ref={menuRef}
          role="menu"
          className="absolute top-full left-0 right-0 mt-1 z-30 bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1 text-sm"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              onEdit();
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-claude-surfaceInset text-left"
          >
            <span className="w-4 inline-block text-center">✎</span>
            <span>编辑目标</span>
            <span className="ml-auto text-[10px] text-claude-textTertiary">在输入框</span>
          </button>
          {canPause && (
            <button
              type="button"
              role="menuitem"
              onClick={handlePause}
              data-testid="active-goal-pause"
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-claude-surfaceInset text-left"
            >
              <span className="w-4 inline-block text-center">⏸</span>
              <span>暂停</span>
            </button>
          )}
          {canResume && (
            <button
              type="button"
              role="menuitem"
              onClick={handleResume}
              data-testid="active-goal-resume"
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-claude-surfaceInset text-left"
            >
              <span className="w-4 inline-block text-center">▶</span>
              <span>恢复</span>
            </button>
          )}
          {canComplete && (
            <button
              type="button"
              role="menuitem"
              onClick={handleComplete}
              data-testid="active-goal-complete"
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-claude-surfaceInset text-left"
            >
              <span className="w-4 inline-block text-center">✓</span>
              <span>标记完成</span>
            </button>
          )}
          <div className="my-1 border-t border-claude-border/40" />
          <button
            type="button"
            role="menuitem"
            onClick={handleClear}
            data-testid="active-goal-clear"
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-red-500/10 text-red-600 text-left"
          >
            <span className="w-4 inline-block text-center">✕</span>
            <span>清除目标</span>
            <span className="ml-auto text-[10px] text-claude-textTertiary">不可逆</span>
          </button>
        </div>
      )}
    </div>
  );
};

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/**
 * v1.0.29+ visual review 2026-08-19 round 5 — 整段删掉：
 *   SessionTopIcons 组件 + SheetIconButton 组件 + openSheet callback
 *   之前承载 chat header 右上角「审计」按钮；用户反馈这是冗余入口
 *   （审计已在 SessionSidePanel 折叠态 3 个 tab 图标里），删除避免重复。
 *   任务/目标/审计全部走 SessionSidePanel 侧边图标栏，
 *   chat header 不再放任何 session sheet 入口。
 *
 * ⭐ plan 108（2026-11-10）追记：SessionSidePanel 本身也已整条删除，
 *   会话页不再有「任务 / 目标 / 审计」抽屉入口；审计改看
 *   `components/SecurityDialog/AuditLogPanel.tsx`（最近 50 条）
 *   与 `components/settings/AuditLogTab.tsx`（设置页全量）。
 */
