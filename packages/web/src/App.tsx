// file-length-exempt: App.tsx: v1.0.3 计划拆为 app/ 子目录（6 子文件 + types），单次会话风险高，留 v1.0.3 后续批处理。
//   当前为应用入口，所有视图 + 17 useState 紧耦合；Context 重构需要单独 PR

import React, { useState, useEffect, Suspense, useCallback, useRef, useMemo } from 'react';
import { listen, emitTo, type UnlistenFn } from '@/services/tauri';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  ComputerDesktopIcon,
  Squares2X2Icon,
  PuzzlePieceIcon,
  ChatBubbleLeftRightIcon,
  Cog6ToothIcon,
  UserIcon,
  UsersIcon,
  ArrowDownTrayIcon,
  ArrowPathIcon,
  BookOpenIcon,
  FolderOpenIcon,
  ChatBubbleLeftEllipsisIcon,
  InformationCircleIcon,
  QueueListIcon,
  GlobeAltIcon,
  // ⭐ v1.0.37 / plan 157 —— 账号菜单「快捷键」入口的图标（⌘ 语义）。
  CommandLineIcon,
  // ⭐ v1.0.37 / plan 157 —— 侧栏收起后的「展开」按钮。
  Bars3BottomLeftIcon,
} from '@heroicons/react/24/solid';
import { normalizeAvatarType } from '@clawdao/shared-types';
import { ArrowRightIcon } from '@heroicons/react/24/outline';
import { open } from '@tauri-apps/plugin-shell';
import { invoke, invokeNative, isTauriMode } from './services/tauri';
import { fetchAppVersion } from './services/appVersion';

// Import from app/ sub-modules
import type { ViewType, ScreenshotMode } from './app/types';

import { SessionPanel } from './components/SessionPanel';
// v1.0.29 (fix-01 / ADR-039) — App Right Dock. The dock is shared
// by the boss stage (`activeView === 'stage'`) and the session
// panel (`activeView === 'sessions'`); see docs/adr/039.
import { AppDockLayout } from './components/app-dock/AppDockLayout';
import { agentRouter } from './services/agentRouter';
import { safeUnlisten, safeUnlistenAll } from './services/tauriUnlisten';
import { loadAgentRegistry } from './store/agentHubSlice';
import { loadSessions, switchActiveSession } from './store/sessionSlice';
import { restoreWorkspace } from './store/slices/file.slice';
import { agentRuntime } from './services/piRuntimeManager';
// ponytail: v1.0.32 — left-rail 「老板」「会话」Tab 的红点指示器
// 数据源。`subscribeAll` 是 chatTaskRegistry 加的 global subscribe，
// 注册一次，回调覆盖所有 session 的 register / finish / abort。
import { chatTaskRegistry } from './services/chat/chatTaskRegistry';
import { addOrUpdateInstance } from './store/agentRuntimeSlice';
import { useNativeBridge, type ScreenshotResult } from './hooks/useNativeBridge';
import { usePerformance } from './hooks/usePerformance';
import { useBehaviorEvents } from './hooks/useBehaviorEvents';
import { useCrashSignals } from './hooks/useCrashSignals';
// ⭐ v1.0.35 / plan 131 —— 崩溃报告的「操作位置」（当前视图）。
import { setCrashView } from './services/telemetry/crashContext';
import { useDispatchFeed } from './hooks/useDispatchFeed';
// ⭐ v1.0.37 / plan 147 —— 全局待答问题清单（弹窗兜底 + 三级「有问题需要回答」提示）
import { usePendingQuestions } from './hooks/usePendingQuestions';
// ponytail: v1.0.30+ — task processor moved out of MainStage's
// useEffect so scheduled tasks fire regardless of which view the
// user is on. App-scoped (lifetime = App lifetime).
import { ensureTaskProcessorStarted } from './stage/services/task-processor';
// ⭐ plan 076 W6 / A12 —— IPC 自检探针（页面主动向 Rust 回报「IPC 通不通 + ACL 放不放行」）。

import ScreenshotOverlay from './components/Screenshot/ScreenshotOverlay';
import VisionAnalysisModal from './components/Screenshot/VisionAnalysisModal';
import { addMessage } from './store/sessionSlice';
import { store } from './store';
import { refreshModelStatus, syncAllInstances } from './store/aigcSlice';
// ⭐ v1.0.37 / plan 151 —— 本地语音服务的自动拉起 / 启停。
import { useLocalSttService } from './hooks/useLocalSttService';
import { generateId } from '@clawdao/shared-utils';
// v1.0.29 (plan 045) — graceful close handshake listener. The
// Tauri Rust layer intercepts the OS X button and emits
// `app://close-requested`; this module shows the 3-option
// confirmation dialog when in-flight chat tasks are detected.
import { installCloseHandler, setOnboardingCloseBypass } from './lifecycle/window-close';
import { CloseConfirmationDialog } from './lifecycle/CloseConfirmationDialog';
// v1.0.29 (plan 045) Day 5 P1 — boot-time restore of durable
// active-session snapshots. The renderer's `chatTaskRegistry`
// is process-local, so an app restart would otherwise forget
// every in-flight task. `restoreActiveSessions` re-registers
// ghost entries from the sidecar's `active_session_state`
// table; the agent-events singleton then resumes each
// EventSource with `?since=<lastSeq>` to fill the gap.
import { restoreActiveSessions } from './lifecycle/active-session-sync';
import { employeeToCharacterCard } from './services/characterEmployee';
import { modelRunner } from './services/modelRunner';
import { addUserMessage, addCeoMessage, selectCeoChatSessions } from './store/slices/ceoChat.slice';
// ⭐ v1.0.38 —— 左栏「员工」Tab 角标的唯一实现（在跑会话数 + 在途派工**单数**）
//   + 「在途」的唯一判据（`running` / `queued`）。
import {
  computeEmployeeTabBadgeCount,
  isRunningDispatch,
} from './store/slices/dispatch.slice';
import { clearBalance } from './store/officialGatewaySlice';
// 2026-10-11：弹窗里「一键开启官方算力」要**就地**派发同一条 thunk，
// 不跳转到设置页 —— 余额与开关状态客户端都读得到，没必要让用户自己找。
import { setOfficialGatewayEnabled } from './store/officialGatewayThunks';
import { OFFICIAL_GATEWAY_ENTRY_ID } from './services/llm/officialGateway';
import { formatQuota, formatExpiryDate } from './utils/quotaFormat';
import { subtitleUpdated } from './store/slices/stage.slice';
import { getCeoEmployee, runMemoryFallback } from './stage/services/ceo-chat-service';
import { classifyIntent } from './stage/services/intent-classifier';
import type { HandlerContext } from './stage/services/intent-classifier';
import type { Session } from './store/sessionSlice';
import type { CharacterCard } from './services/character';

import AccountAvatar from './components/account/AccountAvatar';
import AccountSessionModal from './components/account/AccountSessionModal';
import AccountFeedbackModal from './components/account/AccountFeedbackModal';
import AboutModal from './components/about/About';
import AppUpdateDialog from './components/update/AppUpdateDialog';
// v1.0.37 / plan 157 — 右键菜单宿主（ContextMenuHost）moved to main.tsx
// （Provider-sibling of App）；菜单内容由各页面注册 ⇒ 宿主不认识任何页面。
// import { ContextMenuHost } from './features/contextMenu/ContextMenuHost';
import UpdateIndicator from './components/update/UpdateIndicator';
import UpdateToast from './components/update/UpdateToast';
import { ApprovalDialog } from './components/SecurityDialog/ApprovalDialog';
// ponytail: Plan 047 W10 — ask_user_question 工具的 Modal 挂在 App 根，
// 这样无论 CEO / 员工 session 哪个 surface 触发都会弹。组件内部用
// createPortal 渲染到 document.body，read Redux `selectActiveQuestion`
// 监听；bridge 负责接 sidecar `kind: 'ask:user-question'` event 入栈。
import { AskUserQuestionModal } from './stage/components/AskUserQuestionModal';
import { SelectOrgModal } from './stage/components/SelectOrgModal';
import MarketplaceInstallHandler from './components/Marketplace/MarketplaceInstallHandler';
import MarketplaceImportHandler from './components/Marketplace/MarketplaceImportHandler';
import MemberBenefitsModal from './components/account/MemberBenefitsModal';
import DesktopAuthCallbackHandler from './components/account/DesktopAuthCallbackHandler';
import AppToastHost from './components/common/AppToastHost';
// ⭐ v1.0.39 / P0-3 —— **首启同意弹窗**（取代 plan 164 的「可忽略披露横幅」）：
//   遥测已改成默认关闭（opt-in），必须先拿到同意才可能上报。
// ⭐ v1.0.34 / plan 083 —— 崩溃通知条宿主（右上角常驻，可关闭，不抢决策点层级）。
import CrashNoticeHost from './components/common/CrashNoticeHost';
// ⭐ v1.0.35 / plan 131 —— 应用内确认弹窗（原生对话框不可用时的兜底）。
import ConfirmDialog from './components/common/ConfirmDialog';
// ⭐ 2026-11-03 —— 屏幕录制（TCC）权限提示条：把 macOS 的授权弹窗
//   从「任务跑到一半突然出现」挪到「用户自己点一下」。
import ScreenRecordingNoticeHost from './components/common/ScreenRecordingNoticeHost';
import DirectoryPickerHost from './components/common/DirectoryPickerHost';
import { beginWebLogin } from './services/accountWebLogin';
import { getAccountBaseUrl } from './services/ddnHubConfig';
import LegacyDataMigrationDialog from './components/LegacyDataMigrationDialog';
import SplashScreen from './components/SplashScreen';
import { accountBridgeService, type DdnHubAccountSession } from './services/accountBridge';
import {
  AUTO_CHECK_INTERVAL_MS,
  checkForAppUpdate as checkForAppUpdateRust,
  checkForAppUpdateSafe,
  classifyUpdateCheck,
  formatUpdateErrorMessage,
  downloadAppUpdate,
  installAppUpdate,
  getUpdateSettings,
  onUpdateEvent,
  setUpdateSettings,
  type AppUpdateInfo,
  type UpdateSettings,
  type UpdateStatus,
} from './services/appUpdate';
// ⭐ v1.0.37 / plan 161 —— **控制面策略**（「这台设备现在该跑哪个版本？」）。
import { planUpdateCheck, resolveUpdatePolicy } from './services/updatePolicy';
// ⭐ v1.0.37 / plan 161 §7.7 —— 登录成功后关联本机 CID ↔ 账号（失败不影响登录）。
import { linkClientIdToAccount } from './services/clientLink';
// ⭐ v1.0.37 / plan 161 §7.6 —— 账号菜单底部的 CID 行。
import AccountClientIdRow from './components/account/AccountClientIdRow';
// ⭐ 更新状态机的**纯规则**（在途下载优先 / 菜单项呈现）—— 唯一真相源。
import {
  applyUpdateCheckOutcome,
  beginDownload,
  isUpdateDownloadActive,
  updateMenuPresentation,
} from './services/appUpdateState';
import { submitOfficialSiteFeedback } from './services/officialSiteBridge';

// onboarding (plan TBD) — data-driven step-by-step guide host +
// first-run "LLM not configured" modal. Both the modal and the tour are
// shared by every chat surface (SessionPanel / CEO chat / overlay voice)
// through the `llmSetupPrompt` event bus, so the raw
// `Gateway error: 500 — No API key found for ...` bubble never reaches
// the user on a fresh install.
import LLMRequiredModal from './components/onboarding/LLMRequiredModal';
import GuideHelpButton from './components/onboarding/GuideHelpButton';
import OnboardingGuideHost from './onboarding/OnboardingGuideHost';
import { requestGuide } from './onboarding/guideEvents';
import { markOnboardingCompleted } from './onboarding/guideStorage';
import {
  LLM_REQUIRED_EVENT,
  LLM_SETUP_DOC_URL,
  promptLlmSetup,
  resolveChatFailure,
} from './services/llm/llmSetupPrompt';
import type { LlmSetupReason } from './services/llm/llmSetupPrompt';
// ⭐ v1.0.36 / plan 143 —— 「打开设置 → 某 tab」的跨视图请求。
//   `activeView` 是 App.tsx 的**本地 state**（只有这里能切视图），
//   而设置页内部的 tab 是 **Redux**（`settings.activeTab`）——
//   两者分家 ⇒ 只 dispatch `setActiveTab` 的话，设置页压根不会打开（plan 143 取证）。
import { applyNavigateToSettings, subscribeNavigateToSettings } from './services/navigation';
import { registerWindowNavigation } from './app/windowNavigation';
import { setActiveTab } from './store/settingsSlice';
// ⭐ v1.0.37 / plan 157 —— 快捷键：速查弹窗 + 导航类快捷键的动作实现。
import { ShortcutGuideModal } from './features/keyboard/ShortcutGuideModal';
import { useShortcutActions } from './features/keyboard/useShortcutAction';


// Lazy load heavy panels to reduce initial bundle size

const SettingsPanel = React.lazy(() => import('./components/SettingsPanel'));
const Overlay = React.lazy(() => import('./components/Overlay'));
const MainStage = React.lazy(() => import('./stage/components/main-stage').then(m => ({ default: m.MainStage })));
const CapabilitiesPage = React.lazy(() => import('./apps/capabilities/capabilities-page'));
// ⭐ v1.0.41 / plan 204 —— 统一发布页（`/publish` 独立路由页面）
const UnifiedPublishPage = React.lazy(() => import('./apps/publish/UnifiedPublishPage'));
const AppsPage = React.lazy(() => import('./apps/apps-page'));
const DiscoverTab = React.lazy(() => import('./apps/project/components/DiscoverTab').then(m => ({ default: m.DiscoverTab })));
import { ProjectSettingsHostProvider } from './apps/project';
import { updateProject } from './store/slices/project.slice';
import { AppBrowserTabs } from './components/Apps/AppBrowserTabs';
const OnboardingWizard = React.lazy(() => import('./components/OnboardingWizard').then(m => ({ default: m.OnboardingWizard })));
// v1.0.33 / fix-29 —— 首启判定的结果类型（判定逻辑在 onboarding/firstRunGate）。
import type { FirstRunOrg, FirstRunDecision } from './onboarding/firstRunGate';
// v1.0.33 / fix-33 —— 本地服务状态类型（启动闸门在 onboarding/serviceGate）。
import type { LocalServiceStatus } from './onboarding/serviceGate';
const FireworksGame = React.lazy(() => import('./components/FireworksGame').then(m => ({ default: m.FireworksGame })));
const FileManager = React.lazy(() => import('./components/FileManager'));
const EmployeeTab = React.lazy(() => import('./features/employee-tab/components/EmployeeTab').then(m => ({ default: m.EmployeeTab })));
// ⭐ v1.0.33 / fix-53 —— 「任务中心」页抽到 features/task-center（同时渲染 taskQueue + 派工）。
import { TaskCenterPanel } from './features/task-center/TaskCenterPanel';
// ⭐ 2026-12-11 —— 左栏「任务」角标 = 任务中心「运行中」同源口径（三层合并后数 `running`）。
import { useManagedIssues } from './features/task-center/useManagedIssues';
import {
  mergeUnifiedTasks,
  selectExecutionsSafe,
  selectQueueItemsSafe,
  selectScheduledTasksSafe,
} from './features/task-center/unifiedTask';
import { countRunningTasks } from './features/task-center/taskStats';
// ⭐ v1.0.35 / plan 127 —— ddn-hub 通知铃铛（左侧轨道底部，账号按钮之上）。
import { NotificationBell } from './features/notifications/NotificationBell';

const PanelLoadingFallback: React.FC<{ label: string }> = ({ label }) => (
  <div className="h-full flex items-center justify-center text-claude-textSecondary">
    <div className="text-center">
      <div className="animate-spin text-2xl mb-2">⏳</div>
      <p className="text-sm">{label}</p>
    </div>
  </div>
);

/** Module-level guard: prevents StrictMode double-mount from calling gateway_start twice. */
let gatewayStartTriggered = false;

const App: React.FC = () => {
  const { t } = useTranslation();
  const [activeView, setActiveView] = useState<ViewType>('stage');
  // ⭐ v1.0.33 plan 061 W1：行为埋点（session / page / app 切换）⇒ 写进审计日志。
  //   ⭐ 只订阅 `activeView` 一个值 ⇒ 20 多处 `setActiveView` 调用点**自动全覆盖**
  //   （逐个埋点必然漏；项目也没有 react-router ⇒ 见 plan 061 §1.5 P-7）。
  useBehaviorEvents(activeView);
  // ⭐ v1.0.35 / plan 131 —— **崩溃报告的「操作位置」**：当前视图。
  //   只订阅 `activeView` 一个值 ⇒ 20 多处 `setActiveView` 调用点**自动全覆盖**
  //   （逐个埋点必然漏 —— 与 `useBehaviorEvents` 同款纪律）。
  useEffect(() => {
    setCrashView(activeView);
  }, [activeView]);
  // ⭐ v1.0.34 / plan 083 W6-1 —— **崩溃信号采集**（全局异常监听 + 本地服务状态轮询）。
  //   落盘走 sidecar 的 `audit_record` ⇒ 同一份审计 JSONL ⇒ AuditLogTab 已能看。
  useCrashSignals();
  // ⭐ v1.0.33 / fix-52 —— 派工列表全局刷新（任务 Tab / 员工会话「执行中」徽章）
  useDispatchFeed();
  // ⭐ v1.0.37 / plan 147 —— 拉「全局待答问题清单」：弹窗事件只发到**提问所在
  //   会话**的 topic ⇒ 用户不在那个员工任务会话时收不到 ⇒ 这里兜底把问题补回
  //   队列（弹窗自动弹出）+ 挂上员工 Tab / 应用分组 / 会话标题的三级提示。
  usePendingQuestions();
  // ⭐ v1.0.37 / plan 151 —— 配置选了「本地语音识别」⇒ **自动把它拉起来**。
  //
  // 为什么必须自动：本地 STT 服务是**进程**（sidecar 起的 python 桥接），
  // 应用重启 ⇒ sidecar 重启 ⇒ 进程没了 ⇒ 实例表空了
  // ⇒ 前端拿不到端口 ⇒ 降级到浏览器默认
  // ⇒ 而配置是**持久化**的 ⇒ 于是出现用户截图里那副自相矛盾的样子：
  //    列表写「当前使用中」，下面写「实际生效：浏览器语音识别」。
  //
  // ⭐ 挂在这里（App 根组件）而不是设置页 ⇒ 不管用户开没开设置页都会拉起来。
  useLocalSttService();
  // 多标签应用浏览器状态
  const [appTabs, setAppTabs] = useState<Array<{ id: string; url: string; name: string }>>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [screenshotMode, setScreenshotMode] = useState<ScreenshotMode>('idle');
  const [screenshotResult, setScreenshotResult] = useState<ScreenshotResult | null>(null);
  const { logMetrics } = usePerformance();

  // Account / 觉知岛 state
  const [accountSession, setAccountSession] = useState<DdnHubAccountSession | null>(null);
  /**
   * 会话读取是否**已完成**（2026-10-11）。
   *
   * ⚠️ `accountSession === null` 现在有两种含义：「确认未登录」与「还没读到」。
   *   只靠二值时，一次瞬时读失败会把已登录用户弹成登录表单
   *   （实测截图：点「打开账号中心」出来的是登录页而不是用户中心）。
   *   ⇒ 这个 flag 让下游能区分三态，「还没读到」时不谎称未登录（Δ70）。
   */
  const [accountSessionLoaded, setAccountSessionLoaded] = useState(false);
  /** 「一键开启官方算力」进行中（按钮 loading / 禁用）。 */
  const [enablingOfficialGateway, setEnablingOfficialGateway] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);
  const [aboutModalOpen, setAboutModalOpen] = useState(false);

  // ponytail: v1.0.30+ — start the task processor polling loop at
  // App mount, not at MainStage mount. Idempotent so React 18
  // StrictMode's double-effect-invocation is harmless. Bound to
  // App lifetime so scheduled tasks fire regardless of which view
  // the user is currently on (stage / task-center / app / 发现).
  useEffect(() => {
    ensureTaskProcessorStarted(3000);
  }, []);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [memberBenefitsOpen, setMemberBenefitsOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  // ⭐ v1.0.37 / plan 157 —— 快捷键速查弹窗（账号菜单「快捷键」入口打开）。
  const [shortcutGuideOpen, setShortcutGuideOpen] = useState(false);
  // ⭐ v1.0.37 / plan 157 —— 左侧导航折叠（⌘/Ctrl+B）。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // ⭐ v1.0.37 / plan 157 —— 导航类快捷键的**动作实现**。
  //   派发器在 `features/keyboard/useGlobalShortcuts.ts`（挂在 main.tsx），
  //   这里只负责「这个动作具体做什么」⇒ 派发器不认识 App，App 也不认识派发器。
  useShortcutActions({
    'nav.shortcutGuide': () => setShortcutGuideOpen(true),
    'nav.settings': () => setActiveView('settings'),
    'nav.toggleSidebar': () => setSidebarCollapsed((current) => !current),
    'nav.view.stage': () => setActiveView('stage'),
    'nav.view.sessions': () => setActiveView('sessions'),
    'nav.view.taskCenter': () => setActiveView('taskCenter'),
    'nav.view.files': () => setActiveView('files'),
    'nav.view.capabilities': () => setActiveView('capabilities'),
    'nav.view.apps': () => setActiveView('apps'),
    'nav.view.discover': () => setActiveView('discover'),
  });
  const [showOnboarding, setShowOnboarding] = useState(false);
  // v1.0.33 / fix-33 —— **启动闸门**（取代 fix-29 的「本地服务未就绪」错误页）。
  //
  // ⭐ 用户实测（2026-10-26）：启动时弹出一整页红色报错，看着像应用坏了 ——
  //   而真相只是 **sidecar 还在启动**（Rust 在后台线程 spawn，窗口不等它）。
  // ⇒ 现在：**欢迎加载页一直等到本地服务真的 ready，再放行到主界面**。
  //   不再有任何「服务没起来」的独立页面。
  //
  // · serviceReady   —— 本地服务已确认 running（原生 IPC 问出来的，不是 HTTP）
  // · firstRunResolved —— 首启判定出结果了（ready / onboarding）
  // · serviceError   —— 最后一次已知的服务侧真因（显示在欢迎页上，不藏）
  const [serviceReady, setServiceReady] = useState(false);
  const [firstRunResolved, setFirstRunResolved] = useState(false);
  const [serviceError, setServiceError] = useState<string | null>(null);
  // First-run LLM setup guidance modal — opened by the cross-surface
  // `clawdao:llm-required` event whenever a chat surface hits
  // "no model / no API key". See services/llm/llmSetupPrompt.ts.
  const [llmRequiredOpen, setLlmRequiredOpen] = useState(false);
  // v1.0.32 / plan 065 Δ20 — why the guidance modal opened.
  const [llmRequiredReason, setLlmRequiredReason] = useState<LlmSetupReason>('unknown');

  // v1.0.25 Plan 29 — banner reminds users to configure a LLM provider
  // when none is enabled. Selector covers both "zero providers added" and
  // "added but all disabled" cases. Banner auto-hides as soon as any
  // api-category entry flips to enabled=true.
  const showModelSetupBanner = useSelector(
    (state: Record<string, any>) => {
      const entries: Array<{ category?: string; enabled?: boolean }> =
        state.model?.entries ?? [];
      return !entries.some((e) => e.category === 'api' && e.enabled === true);
    }
  );

  // Plan 28 Stage 6 — one-time legacy data migration prompt. Set on
  // mount when `detect_legacy_data` finds user data in `~/.clawdao/`
  // AND the new `~/workspace/` is empty / missing. The user can
  // migrate, skip, or cancel; once resolved the dialog stays closed
  // for the session.
  interface LegacyReport {
    legacy_dir: string;
    target_dir: string;
    user_data_entries: string[];
    system_config_entries: string[];
    needs_migration: boolean;
  }
  const [legacyReport, setLegacyReport] = useState<LegacyReport | null>(null);
  useEffect(() => {
    let cancelled = false;
    invoke<LegacyReport>('detect_legacy_data')
      .then((r) => {
        if (cancelled) return;
        if (r.needs_migration) setLegacyReport(r);
      })
      .catch((e) => console.warn('[App] detect_legacy_data failed:', e));
    return () => {
      cancelled = true;
    };
  }, []);

  // App version — fetched at mount so the About dialog and update-check
  // always show the real build version (1.2.3 etc.), not a hand-maintained
  // constant that can drift from the Tauri bundle.
  //
  // ⭐ v1.0.33 fix-28：读法统一走 `services/appVersion.ts`（**原生 IPC 优先**）。
  //   旧实现直接 `invoke('get_app_version')` ⇒ 那条命令在 sidecar 里有实现 ⇒
  //   路由表把它改道到 gateway（HTTP）⇒ 桌面端 mount 时 sidecar 还没起来 ⇒
  //   fetch 连不上 ⇒ 版本号永远停在 `'0.0.0'`（而且**不重试**）。
  //   而更新检查的闸门恰恰是那个哨兵值 ⇒ 「检测更新」从来没跑过。
  //
  // `appVersionResolved` = **「这次尝试结束了」**（成功或失败都算）。
  // ⭐ 它取代了旧的 `appVersion === '0.0.0'` 闸门：**读不到版本号不等于
  //   「不该检查更新」** —— 更新检查是 Tauri 原生能力，与版本号无关。
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [appVersionError, setAppVersionError] = useState<string | null>(null);
  const [appVersionResolved, setAppVersionResolved] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void fetchAppVersion().then((result) => {
      if (cancelled) return;
      setAppVersion(result.version);
      setAppVersionError(result.error);
      setAppVersionResolved(true);
      if (result.version) {
        console.info(
          `[App] App version: ${result.version} (source: ${result.source})`,
        );
      } else {
        console.error('[App] Failed to read app version:', result.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // onboarding (plan TBD) — chat surfaces announce "LLM not configured"
  // through a CustomEvent instead of printing the raw gateway error.
  // The listener is registered once at App lifetime so the modal works
  // regardless of which panel raised the error.
  useEffect(() => {
    // v1.0.32 / plan 065 Δ20 — carry the reason through. The modal used to
    // throw it away, so a user who ran out of official quota was told
    // "还差一步，配置大模型" — their model was configured fine.
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: LlmSetupReason }>).detail;
      setLlmRequiredReason(detail?.reason ?? 'unknown');
      setLlmRequiredOpen(true);
    };
    window.addEventListener(LLM_REQUIRED_EVENT, handler);
    return () => window.removeEventListener(LLM_REQUIRED_EVENT, handler);
  }, []);

  // ── Splash / startup progress ────────────────────────────────────
  // ponytail: 单一 source of truth，setStartupProgress(p, step) 在关键节点
  // 推进；isReady 由 App.tsx 在主内容可渲染时置 true。React 18 + StrictMode
  // 会双调用 effect，但 setState 用函数式更新保证单调推进，不回退。
  const [isReady, setIsReady] = useState(false);
  const [progress, setProgress] = useState<number | null>(5);
  const [step, setStep] = useState<string>('正在初始化…');
  const setStartupProgress = useCallback((next: number, label: string) => {
    setProgress((prev) => {
      if (prev === null) return next;
      return Math.max(prev, Math.min(100, next));
    });
    setStep(label);
  }, []);

  // ── 启动闸门的派生状态（v1.0.33 fix-33）────────────────────────────
  //
  // · bootReady    —— 本地服务已就绪 **且** 首启判定出结果了
  //                  ⇒ 可以挂主壳层、可以开始拉数据了
  // · bootComplete —— 欢迎加载页可以淡出了（还要等 isReady 的最短展示时间）
  const bootReady = serviceReady && firstRunResolved;
  const bootComplete = isReady && bootReady;

  // splash 的兜底定时器在 mount 时创建 ⇒ 闭包里拿不到后来的 serviceReady
  // ⇒ 用一个 ref 把「服务是否已就绪」透给它（v1.0.33 fix-33）。
  const serviceReadyRef = useRef(false);
  serviceReadyRef.current = serviceReady;

  // ── Update state machine ────────────────────────────────────────────
  // Drives `AppUpdateDialog`. The dialog is purely presentational; all
  // state transitions live here so the dialog can be opened/closed
  // without losing progress (e.g. user dismisses during download).
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>({ state: 'idle' });
  // ⭐ 菜单项的呈现（下载中也要有提示，否则用户以为没在下载 ⇒ 又点一次）。
  //   判定只有一份 ⇒ `services/appUpdateState.ts` 的 `updateMenuPresentation`。
  const updateMenu = updateMenuPresentation(updateStatus);
  const [updateSettings, setUpdateSettingsState] = useState<UpdateSettings>({
    autoCheck: true,
    autoDownload: false,
    skippedVersion: null,
    // ⭐ v1.0.37 / plan 161 —— 更新通道默认「稳定」。
    channel: 'stable',
  });
  // Whether the user dismissed the toast for the current error.
  // Cleared automatically when the status transitions out of `error`.
  const [updateToastDismissed, setUpdateToastDismissed] = useState(false);

  // Snapshot for the About modal.
  //
  // ⭐ v1.0.33 fix-28：这里从「两个布尔量」改成**一个四态**，
  // 因为旧写法把「还没查」「在查」「查完了」混成两个 flag ⇒ 弹窗里
  // 「最新版本」那一行会永远停在「获取中…」（既没结论也没错误）。
  //
  //   idle     —— 还没发起过检查（弹窗刚打开 / 检查从未被触发）
  //   checking —— 正在检查（这才是真正的「获取中…」）
  //   done     —— 检查完了（upToDate / skipped / available / downloading / downloaded）
  //   error    —— 检查失败（要显示「检查失败」而不是继续装 loading）
  //   unavailable —— ⭐ 2026-11-03：更新服务器**连不上**。这不是错误
  //     （换域名/传产物是服务端的事，用户无能为力）⇒ 安静显示
  //     「暂时无法检查更新」，**不弹错误框、不画红点**。
  const latestCheckState: 'idle' | 'checking' | 'done' | 'error' | 'unavailable' =
    updateStatus.state === 'idle'
      ? 'idle'
      : updateStatus.state === 'checking'
        ? 'checking'
        : updateStatus.state === 'unavailable'
          ? 'unavailable'
          : updateStatus.state === 'error'
            ? 'error'
          : 'done';
  const latestVersion = (
    updateStatus.state === 'available'
    || updateStatus.state === 'downloading'
    || updateStatus.state === 'downloaded'
  ) ? updateStatus.version : null;
  const updateCheckError =
    updateStatus.state === 'error' || updateStatus.state === 'unavailable'
      ? updateStatus.message
      : null;
  // Show the transient toast only for silent-check failures, and only
  // if the user hasn't already dismissed it. Non-silent checks already
  // open the dialog so they don't need a toast.
  const showUpdateToast =
    updateStatus.state === 'error'
    && !updateToastDismissed;

  // Settings are persisted in Rust via `tauri-plugin-store`. Load on
  // mount so the auto-check on startup uses the user's preference.
  useEffect(() => {
    getUpdateSettings()
      .then(setUpdateSettingsState)
      .catch((e) => console.warn('[App] Failed to read update settings:', e));
  }, []);

  // Reset the toast dismissal whenever we leave the error state, so
  // a new error after a previous one shows the toast again.
  useEffect(() => {
    if (updateStatus.state !== 'error') {
      setUpdateToastDismissed(false);
    }
  }, [updateStatus.state]);

  // Subscribe to progress / done / error events emitted by Rust.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    onUpdateEvent((event) => {
      setUpdateStatus((prev) => {
        switch (event.type) {
          case 'progress':
            if (prev.state === 'downloading') {
              return { ...prev, percent: event.payload.percent };
            }
            return prev;
          case 'downloaded':
            if (prev.state === 'downloading') {
              return { state: 'downloaded', version: event.payload.version };
            }
            return prev;
          case 'error':
            // Download-phase errors (signature/network). The Rust
            // event carries just the message; the kind is unknown until
            // we re-classify. We default to "other" — the user can hit
            // Retry and `runCheck` will produce a typed `kind` if the
            // re-check also fails.
            return { state: 'error', kind: 'other', message: event.payload.message };
        }
      });
      // Always surface the dialog when the download finishes or errors,
      // so the user can decide whether to restart or retry.
      if (event.type === 'downloaded' || event.type === 'error') {
        // ⭐ 这一轮更新**结束**了 ⇒ 释放单飞闸门（用户可以再点「立即更新」）。
        //   ⚠️ 放在这里而不是 `downloadAppUpdate()` 的 finally ——
        //     那个 promise 在**下载完成时**就 resolve 了，
        //     而「已下载待重启」阶段仍应算「这一轮没完」。
        updateDownloadInFlightRef.current = false;
        setUpdateDialogOpen(true);
      }
    }).then((u) => {
      unlisten = u;
    }).catch((e) => {
      console.error('[App] Failed to subscribe to update events:', e);
    });
    return () => {
      safeUnlisten(unlisten);
    };
  }, []);

  // v1.0.29 (plan 045) — graceful close handshake. Wires the
  // Rust-side `app://close-requested` event to
  // `lifecycle/window-close.ts`, which reads
  // `chatTaskRegistry.activeCount()` and either lets the close
  // through (count === 0) or surfaces the 3-option confirmation
  // dialog (count > 0). The dialog itself is rendered by a sibling
  // component that subscribes to `closeConfirmation.activeCount`.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void installCloseHandler()
      .then((u) => { unlisten = u; })
      .catch((e) => {
        console.error('[App] Failed to install close handler:', e);
      });
    return () => {
      safeUnlisten(unlisten);
    };
  }, []);

  // v1.0.32 (fix-06) — 首启向导期间点 X 直接关闭，不弹确认框。
  //
  // 必须挂在**所有早返回分支之前**（这里是安全的：Hooks 规则要求 effect
  // 写在 return 之前，而 `showOnboarding` 的 return 在组件末尾）。
  // 首启时没有任何 chat task / cron / 员工循环在跑，正是确认框要保护的那份
  // 工作为空的场景，弹框纯属噪音；而 Rust 侧无条件 prevent_close()，
  // 不回答就永远关不掉。详见 lifecycle/window-close.ts 的注释。
  //
  // ⭐ v1.0.33 / fix-33：**合并**了 fix-29 那条「服务未就绪」的旁路 effect。
  //   原因：两个 effect 各自 `setOnboardingCloseBypass(...)` + cleanup 复位
  //   ⇒ 谁后跑谁说了算 ⇒ 「向导期间」和「闸门等待期」两个 true 会互相
  //   踩（其中一个 cleanup 把另一个刚设的 true 冲成 false）。
  // ⇒ 现在只有一个真相源：`showOnboarding || !bootComplete`。
  //   · bootComplete = 欢迎加载页已经放行（本地服务 ready + 首启判定完成）
  //   · 等待期同样没有 chat task / cron / 员工循环在跑 ⇒ 同样旁路。
  useEffect(() => {
    setOnboardingCloseBypass(showOnboarding || !bootComplete);
    return () => setOnboardingCloseBypass(false);
  }, [showOnboarding, bootComplete]);

  // ─────────────────────────────────────────────────────────────────
  // v1.0.33 / fix-29 —— 首启判定（**唯一判定点** = onboarding/firstRunGate）
  // ─────────────────────────────────────────────────────────────────
  //
  // 旧实现在下面的 init effect 里直接判 `orgs.length === 0` ⇒ 弹向导。
  // ⭐ 它的病根是**把「后端没答上来」当成了「没有组织」**：
  //   · `org_list` 走 gateway HTTP；Rust 在**后台线程**spawn sidecar，
  //     窗口不等它（`apps/desktop/src-tauri/src/lib.rs:553`）
  //     ⇒ 渲染层 mount 时 sidecar 常常还没 bind ⇒ 请求被拒
  //     ⇒ thunk rejected ⇒ `organizations` 仍是 `[]`
  //   · 而 RTK 的 `dispatch(thunk())` 在 rejected 时**也会 resolve**
  //     ⇒ 旧代码的 `.then()` 分不出「没有」与「没问到」。
  // ⇒ 重装后第一次启动必然弹「创建组织」向导（用户以为数据丢了）。
  //
  // 现在：判定逻辑收敛到 `probeFirstRun`（纯函数 + DI ⇒ 可行为级单测），
  // 这里只负责「取依赖 → 执行 → 按结果切 UI 状态」。
  //
  // ⭐ v1.0.33 / fix-33：**返回判定结果**，不再自己塞错误状态 ——
  //   「服务没起来」这件事由**启动闸门**（serviceGate）负责等，
  //   这里只负责把「读不到」如实报上去（调用方决定重试还是放行）。
  const runFirstRunProbe = useCallback(async (): Promise<FirstRunDecision | null> => {
    try {
      const [{ store }, { selectSavedOrgs }, orgSlice, { probeFirstRun }] =
        await Promise.all([
          import('./store'),
          import('./store/slices/orgEditor.slice'),
          import('./store/slices/org.slice'),
          import('./onboarding/firstRunGate'),
        ]);
      const { fetchOrganizations, setOrganizations, setCurrentOrg } = orgSlice;

      const decision = await probeFirstRun({
        // ⚠️ 浏览器形态**必须跳过等待**：那边没有原生 IPC 可问。
        //   浏览器形态的页面本来就是 gateway 发出来的 ⇒ 它必然在跑。
        //
        // ⭐ v1.0.33 / fix-33：**改走原生 IPC**（`gateway_get_status`）。
        //   旧实现走 `ensureGateway()` ⇒ 它内部问的是 `gateway_status`
        //   ⇒ 那条命令被路由表改道成 **HTTP** ⇒ 服务没起来时必然抛错
        //   ⇒ 「等 15s」其实**一次都没跑满**（第一轮就抛了）。
        //   ⇒ 现在问的是 Rust 内存里的真状态（服务没起来也答得出来）。
        waitForService: async () => {
          if (!isTauriMode()) return true;
          try {
            const info = await invokeNative<{ status?: string }>('gateway_get_status');
            return info?.status === 'running';
          } catch {
            return false;
          }
        },
        // ⭐ 用 `unwrap()`：rejected 会在这里抛出去 ⇒ 判定能区分「没问到」。
        //   （不 unwrap 的话 rejected 也会 resolve ⇒ 又回到旧 bug。）
        fetchOrgs: async () =>
          (await store.dispatch(fetchOrganizations()).unwrap()) as unknown as FirstRunOrg[],
        localOrgs: () =>
          (selectSavedOrgs(store.getState() as any) as unknown as FirstRunOrg[]) ?? [],
      });

      if (decision.kind === 'ready') {
        if (decision.source === 'local') {
          // 后端空但本地有 ⇒ 恢复本地组织（**修旧实现的快照缺陷**：
          // 旧代码同步完之后仍然拿同步前的快照去判空 ⇒ 向导照样弹）。
          const orgList = decision.orgs.map((o) => ({
            id: o.id,
            name: o.name,
            description: o.description,
            logoUrl: o.logoUrl,
          }));
          store.dispatch(setOrganizations(orgList as any));
          store.dispatch(setCurrentOrg(orgList[0] as any));
        }
      } else if (decision.kind === 'onboarding') {
        // ⭐ 只有后端**明确**答复「没有组织」才走到这里。
        setShowOnboarding(true);
      }
      // ⭐ `unavailable`（读不到）**什么都不做** ——
      //   绝不弹向导（fix-29 的核心不变），也绝不显示错误页（fix-33）：
      //   由调用方重试。

      // ── Always load employees after orgs resolve ─────────────────
      // 过去这段挂在 settings.characters 的迁移分支里（line ~790）。
      // 干净安装或迁移跑过一次之后 `oldCharacters` 是 `[]` ⇒ 整段被跳过
      // ⇒ fetchEmployees 从没触发 ⇒ 舞台面板显示「暂无员工」，哪怕 DB 里有行。
      // 迁移到「组织解析完成之后」无条件加载，行为零变化。
      const resolvedOrgs = store.getState().org.organizations;
      if (resolvedOrgs.length > 0 && store.getState().employee.items.length === 0) {
        const orgId = resolvedOrgs[0].id;
        import('./store/slices/employee.slice').then(({ fetchEmployees }) => {
          store.dispatch(fetchEmployees(orgId)).catch((err: unknown) =>
            console.warn('[Init] fetchEmployees failed:', err),
          );
        });
      }

      return decision;
    } catch (err) {
      console.warn('[Init] first-run probe failed:', err);
      // ⭐ 抛错也**不算「没有组织」** ⇒ 报成 unavailable（调用方重试）。
      return {
        kind: 'unavailable',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, []);

  // ─────────────────────────────────────────────────────────────────
  // v1.0.33 / fix-33 —— **启动闸门**：本地服务没真正起来，就不放行
  // ─────────────────────────────────────────────────────────────────
  //
  // ⭐⭐⭐ 关键：**问状态必须走原生 IPC**。
  //
  //   旧路径（HTTP）有个致命的先有鸡还是先有蛋问题：
  //     `invoke('gateway_status')` 在路由表里是「gateway 托管」
  //     ⇒ 被改道成 HTTP → 127.0.0.1:5291
  //     ⇒ **服务没起来 ⇒ 这条 HTTP 必然连不上**
  //   ⇒ 于是「判断服务起来没有」这件事**只在服务已经起来时才成立**。
  //
  //   新路径（原生）：`gateway_get_status` 是 Rust 内存里的状态
  //   （路由表登记为 native-only ⇒ 不会被改道）
  //   ⇒ 服务没起来时它照样答「stopped / starting / error + 真因」。
  //
  // ⇒ 闸门还会**主动拉起**一次服务（过宽限期且状态明确失败时），
  //   不再只能干等 Rust 的自动启动。
  useEffect(() => {
    // 浏览器形态：页面本身就是 gateway 发出来的 ⇒ 服务必然在跑。
    // ⚠️ 那边的 `gateway_get_status` 是原生能力 ⇒ 浏览器里没有 ⇒ 不能问。
    if (!isTauriMode()) {
      setServiceReady(true);
      return;
    }

    let cancelled = false;
    void (async () => {
      const [{ waitForLocalService }, { invokeNative: native }] = await Promise.all([
        import('./onboarding/serviceGate'),
        import('./services/tauri'),
      ]);

      const result = await waitForLocalService({
        getStatus: async () => {
          const info = await native<{
            status?: string;
            error?: string | null;
            port?: number | null;
          }>('gateway_get_status');
          return {
            status: (info?.status as LocalServiceStatus) ?? 'unknown',
            error: info?.error ?? null,
            port: info?.port ?? null,
          };
        },
        start: async () => {
          // ⭐ 原生 `gateway_restart`（stop + start）——
          //   路由表登记为 native-only ⇒ 走 IPC，不会被改道成 HTTP。
          //   ⚠️ Rust 侧 `start()` 已加并发锁 ⇒ 与 setup() 的自动启动串行，
          //     不会双开 sidecar（见 serviceGate.ts 文件头）。
          const res = await native<{ success?: boolean; error?: string | null }>(
            'gateway_restart',
          );
          // ⭐ 重启 ⇒ sidecar 拿到的是**新 token**（Rust 的 stop() 删了持久化 token）
          //   ⇒ 必须作废渲染层缓存的那份 ⇒ 否则之后每个请求都 403。
          if (res?.success) {
            const { invalidateGatewayToken } = await import('./services/http/gatewayService');
            invalidateGatewayToken();
          }
          return { success: !!res?.success, error: res?.error ?? null };
        },
        onUpdate: (update) => {
          if (cancelled) return;
          setServiceError(update.error ?? null);
          setStartupProgress(update.progress, update.label);
        },
        isCancelled: () => cancelled,
      });

      if (!cancelled && result.ready) {
        setServiceReady(true);
        // 服务起来了 ⇒ 把上一轮的失败真因清掉（欢迎页不该再挂着旧错误）。
        setServiceError(null);
        setStartupProgress(60, '正在加载组织数据…');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [setStartupProgress]);

  // 首启判定：**服务就绪之后**才跑。
  //
  // ⭐ 读不到组织（unavailable）⇒ **绝不弹向导**（fix-29 的核心），
  //   也**不再显示错误页**（fix-33）⇒ 继续在欢迎加载页上等 + 重试。
  useEffect(() => {
    if (!serviceReady) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const attempt = async (round: number) => {
      const decision = await runFirstRunProbe();
      if (cancelled) return;

      if (!decision || decision.kind === 'unavailable') {
        // 服务起来了但组织还是读不到 ⇒ 如实显示真因，继续等。
        const why = decision?.kind === 'unavailable' ? decision.error : null;
        setServiceError(why);
        setStartupProgress(80, '正在等待本地服务响应…');
        timer = setTimeout(() => void attempt(round + 1), 1200);
        return;
      }

      setFirstRunResolved(true);
      setStartupProgress(100, '准备就绪');
    };

    void attempt(1);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [serviceReady, runFirstRunProbe, setStartupProgress]);

  // v1.0.29 (plan 045) Day 5 P1 — boot-time ghost restore. Runs
  // once on App mount; subsequent updates flow through
  // `lifecycle/active-session-sync.notifyRegistered` /
  // `notifyFinished` from `chatTaskRegistry` directly. A failed
  // fetch is logged but not surfaced — the user sees an empty
  // sidebar session list instead of an error toast, and the next
  // prompt creates a fresh row.
  //
  // ⭐ v1.0.33 / fix-33：**闸门放行之后**才跑 ——
  //   服务还没起来就拉会话 ⇒ 必然失败 ⇒ 而它**不重试**
  //   ⇒ 用户的会话列表会一直是空的。
  useEffect(() => {
    if (!bootReady) return;
    void restoreActiveSessions().catch((e) => {
      console.warn('[App] restoreActiveSessions failed:', e);
    });
  }, [bootReady]);

  // ── ⭐⭐⭐ 下载单飞（前端那一半） ──────────────────────────────────────
  //
  //   现场（2026-11-13，用户实测）：弹窗被点空白关掉 ⇒ 下载仍在后台跑，
  //   界面毫无提示 ⇒ 用户再点「检查更新」⇒ **第二个下载** ⇒ 两个下载流
  //   抢同一个进度条 ⇒ 百分比与进度条乱跳。
  //
  //   ⚠️ 这道闩锁防的是「连点」与「自动下载 + 手动下载」这种竞态；
  //     **真正兜底的是 Rust 侧**（`commands/updater.rs` 的 `DOWNLOAD_IN_FLIGHT`
  //     物理闩锁）—— 前端这道能被 `setState` 的异步性绕过。
  //   ⇒ 两道都要有，但**职责不同**：前端保证「不重复发起」，Rust 保证
  //     「物理上只有一个下载」。
  const updateDownloadInFlightRef = useRef(false);

  // ⭐⭐⭐ v1.0.39 / plan 192 §8 —— 「**查到哪份清单，就从哪份清单下载**」。
  //
  //   灰度命中的设备，`runCheck` 用的是控制面给的 **per-version 清单**
  //   （`plan.manifestUrl`）；而下载命令如果自己再查一遍配置里的**根清单**，
  //   就会拿到「没有更新」⇒ 弹窗永远停在「下载中 0%」
  //   （2026-12-14 真机截图：版本更新 v1.0.39、0%、控制台
  //    `[Update] download request failed: no update available`）。
  //
  //   ⇒ 把「本次检查实际用的清单 URL」记在这里，下载时**原样**带上。
  const updateManifestUrlRef = useRef<string | undefined>(undefined);

  const startUpdateDownload = useCallback(async () => {
    // ⭐ 单飞闸门（**同步**置位 ⇒ 连点两下也只有一次能进来）。
    if (updateDownloadInFlightRef.current) return;
    updateDownloadInFlightRef.current = true;
    try {
      // ⭐ 必须带上检查用的那份清单（否则灰度版本下载不下来）—— 见上方 ref 注释。
      await downloadAppUpdate(updateManifestUrlRef.current);
    } catch (e) {
      // ⚠️ 这里的 Err 有两种：
      //   ① Rust 侧并发拒绝（第一个下载还在跑）⇒ **静默** ——
      //      不改状态、不弹错，因为进度事件会继续来，第一个下载仍在推进；
      //   ② 真失败（网络/签名/解包）⇒ Rust 会**另外**发 `app-update://error`
      //      事件，由事件监听器转成 `error` 态 ⇒ 这里只记日志。
      console.warn('[Update] download request failed:', e);
      updateDownloadInFlightRef.current = false;
    }
  }, []);

  // Trigger a manifest check. Wraps the Rust command with the local
  // state machine: transitions to `checking`, then `upToDate` /
  // `available` / `error` / `skipped`. The dialog is NEVER auto-opened
  // on detection. The sidebar's account-avatar badge
  // (UpdateIndicator) reflects whatever state we land in, and the user
  // clicks the badge to open the dialog. Honors `skippedVersion`
  // (so a dismissed version doesn't re-notify) and `autoDownload`
  // (so a new-found version with auto-download ON kicks off the
  // download immediately — the badge flips to a spinner).
  const runCheck = useCallback(async () => {
    // ⭐⭐⭐ v1.0.34 / plan 120 —— **dev 构建根本不查更新**。
    //
    //   `apps/desktop/src-tauri/src/lib.rs` 只在 **release 构建**里注册
    //   `tauri_plugin_updater`（dev 必须跳过：`install_inner` 会去重命名
    //   `target/debug/`，且 dev 二进制版本号会让更新弹窗反复触发）。
    //   而 `UpdaterExt::updater()` 内部是 `self.state::<UpdaterState>()`
    //   ⇒ 插件没注册时**直接 panic**：
    //   `state() called before manage() for tauri_plugin_updater::UpdaterState`
    //   ⭐ 真机 2026-11-14 09:43:43 审计日志里的 `kind=rust_panic` 就是它。
    //
    //   Rust 侧已经加了「哨兵探测 ⇒ 返回 unavailable 而不 panic」的兜底，
    //   这里再挡一层：**dev 模式压根不查** ⇒ 既不产生无谓的网络请求，
    //   也不会走到那条 panic 路径（前端这一层是**第一道**防线）。
    if (import.meta.env.DEV) return;
    // ⭐⭐⭐ 每一处状态写入都走 `applyUpdateCheckOutcome` ——
    //   「在途下载不被任何检查结果覆盖」是**一条**规则、一个**纯函数**。
    //   ⚠️ 原来这里只保护了下面这**一句**，后面几处无条件的
    //     `setUpdateStatus` 照样把状态冲掉 ⇒ 保护形同虚设
    //     ⇒ 「立即更新」按钮又出现 ⇒ 用户又点一次 ⇒ 两个下载流
    //     ⇒ 同一个进度条被两个流轮流踩（数字乱跳）。
    setUpdateStatus((prev) => applyUpdateCheckOutcome(prev, { type: 'checking' }));

    // ⭐⭐⭐ v1.0.37 / plan 161 —— **先问控制面**：「这台设备现在该跑哪个版本？」
    //
    //   · 控制面不可达 ⇒ `policy = null` ⇒ **回落根清单**（= 上次全量推广的
    //     稳定版本）⇒ 稳定通道不受影响；
    //   · 控制面说 `action=none` ⇒ 这台设备现在不用更新（官网没发版 / 灰度
    //     未命中 / 通道不匹配）⇒ **静默**按「已是最新版本」处理
    //     （⚠️ 对用户**不暴露灰度**，plan 161 §5.4）；
    //   · 控制面说 `action=update` ⇒ 带着它给的 **per-version 清单 URL** 去查
    //     （Rust 那边查不到会**自动回落**根清单）。
    //
    // ⭐ 「怎么走」由 `planUpdateCheck`（**纯函数**）判定 ⇒ 可单测；
    //   这里只负责**执行**（状态机一律走 `applyUpdateCheckOutcome`）。
    const plan = planUpdateCheck(await resolveUpdatePolicy());
    const gated = plan.kind === 'gated';

    let info: AppUpdateInfo;
    if (gated) {
      // 控制面说「不用更新」⇒ 不查清单，直接按「已是最新版本」收口。
      info = { available: false };
    } else {
      const result = await checkForAppUpdateSafe(plan.manifestUrl);
      // ⭐⭐ 2026-11-03 —— **网络不可达不是错误**。
      //   用户截图反馈：「链接的网络不可访问，不应该弹出错误，提示不可用即可」。
      //   ⇒ 连不上更新服务器时，进入 `unavailable` 态：
      //     · **不**弹「更新出错」对话框（那是 `app-update://error` 事件路径，
      //       只在**下载**阶段才该弹）；
      //     · **不**弹错误 toast（`showUpdateToast` 只认 `state === 'error'`）；
      //     · **不**画红色角标（`UpdateIndicator` 的 default 分支渲染 null）。
      //   只有「连上了但内容不对」才继续走 `error` 态。
      //
      // ⭐ 判定本身放在 `classifyUpdateCheck` 里（**纯函数**）——
      //   「网络不可达」有两条来源路径（Rust 降级成 `Ok(unavailable)` /
      //   老后端抛 `Err(kind='network')`）⇒ 必须归到同一处判定，
      //   否则迟早只改一条 ⇒ 又一次「同一份真相源被漏掉一处」。
      const classified = classifyUpdateCheck(result);
      if (classified.outcome === 'unavailable') {
        setUpdateStatus((prev) =>
          applyUpdateCheckOutcome(prev, { type: 'unavailable', message: classified.message }),
        );
        return;
      }
      if (classified.outcome === 'error') {
        console.error('[Update] Check failed:', classified.error);
        setUpdateStatus((prev) =>
          applyUpdateCheckOutcome(prev, {
            type: 'error',
            kind: classified.error.kind,
            message: classified.error.message,
          }),
        );
        // For silent checks we DON'T open the dialog (would steal focus);
        // the toast + badge are the surfacing path.
        return;
      }
      info = classified.info;
    }

    if (!info.available || !info.version) {
      // ⭐ `gated`（控制面说不用更新）与 `upToDate`（查过了，确实最新）
      //   **界面文案相同**（「已是最新版本」）⇒ 只有状态机分得开。
      setUpdateStatus((prev) =>
        applyUpdateCheckOutcome(prev, gated ? { type: 'gated' } : { type: 'upToDate' }),
      );
      return;
    }

    // If the user previously dismissed this exact version, treat it
    // as "up to date" (silently). A newer version will still notify.
    if (updateSettings.skippedVersion && updateSettings.skippedVersion === info.version) {
      setUpdateStatus((prev) =>
        applyUpdateCheckOutcome(prev, { type: 'skipped', version: info.version }),
      );
      return;
    }

    // Always set the available state first so the badge appears.
    //
    // ⭐ v1.0.39 / plan 192 §8 —— 同时记住「这个版本是从**哪份清单**查到的」：
    //   下载必须用同一份（灰度命中的 per-version 清单），否则弹窗会停在 0%。
    updateManifestUrlRef.current = plan.manifestUrl;
    setUpdateStatus((prev) =>
      applyUpdateCheckOutcome(prev, {
        type: 'available',
        version: info.version,
        notes: info.notes,
        pubDate: info.pubDate,
      }),
    );

    // If the user opted into silent downloads, kick off the download
    // without waiting for a click on the badge. The state machine
    // transitions `available` → `downloading` so the badge switches
    // from a red dot to a spinner; the dialog still opens only when
    // the user clicks the badge, or when the download finishes/errors
    // (see the `downloaded` / `error` event handlers further down).
    //
    // ⭐ 走**共享的** `startUpdateDownload` ⇒ 自动下载与手动下载共用
    //   **同一个**单飞闸门 ⇒ 两者同时发生时也只有**一个**下载。
    if (updateSettings.autoDownload) {
      setUpdateStatus(beginDownload);
      await startUpdateDownload();
    }
  }, [updateSettings.skippedVersion, updateSettings.autoDownload, startUpdateDownload]);

  // ── Auto-check on mount + periodic re-check ────────────────────────
  // Fires once after the app version has been **resolved** (success *or*
  // failure — the old gate only let a successful read through), then
  // every `AUTO_CHECK_INTERVAL_MS` (12h) while the app is running.
  //
  // ⭐ v1.0.33 fix-28：闸门从 `appVersion === '0.0.0'` 换成 `appVersionResolved`。
  //   旧闸门把「**版本号读不到**」当成「**不许检查更新**」⇒ 桌面端启动竞态
  //   （mount 时 sidecar 还没起来 ⇒ 版本号读不到）⇒ **更新检查从来没跑过**。
  //   而更新检查走的是 Tauri 原生 updater 插件（`check_app_update` 是
  //   native-only 命令）⇒ **与版本号读不读得到毫无关系** ⇒ 不该被它挡。
  //
  // Note: previously gated on `updateSettings.autoCheck` so disabling
  // the toggle also disabled the badge. The product decision (v1.0.28)
  // is that the check should ALWAYS run, and a new version should
  // ALWAYS surface as a red-dot badge on the account avatar — even if
  // the user has disabled the "auto-check" toggle. The user can still
  // opt out of the *download* via `autoDownload` (which is independent
  // and is the only meaningful per-user override for the update flow).
  // The `autoCheck` field is kept in the persisted settings for
  // backward compat but is no longer consulted here.
  useEffect(() => {
    if (!appVersionResolved) return;
    void runCheck();
    const timer = setInterval(() => {
      void runCheck();
    }, AUTO_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [appVersionResolved, runCheck]);

  // Persist a new "skip this version" — called from the dialog's
  // "Skip this version" button. The next `runCheck` will short-circuit
  // the same version.
  const handleSkipVersion = useCallback(async (version: string) => {
    const next: UpdateSettings = {
      ...updateSettings,
      skippedVersion: version,
    };
    setUpdateSettingsState(next);
    try {
      await setUpdateSettings(next);
    } catch (e) {
      console.error('[Update] Failed to persist skippedVersion:', e);
    }
    setUpdateStatus({ state: 'skipped', version });
    setUpdateDialogOpen(false);
  }, [updateSettings]);

  // ── Update action callbacks ────────────────────────────────────────
  const handleCheckUpdate = useCallback(() => {
    setUpdateDialogOpen(true);
    // ⭐⭐⭐ 下载中（或已下载待重启）⇒ **只打开弹窗看进度**，
    //   **不**发起新的检查。
    //
    //   ⚠️ 这一条就是用户报的那个坑（2026-11-13 实测）：
    //     下载中再点「检查更新」⇒ 若仍然发起检查 ⇒ 状态被冲回 `available`
    //     ⇒ 弹窗里又出现「立即更新」⇒ 用户再点 ⇒ **第二个下载**
    //     ⇒ 两个下载流抢同一个进度条 ⇒ 百分比与进度条乱跳。
    if (isUpdateDownloadActive(updateStatus)) return;
    void runCheck();
  }, [runCheck, updateStatus]);

  const handleDownloadUpdate = useCallback(async () => {
    // ⭐ 只在 `available` 态才真的下载（错误态的重试走 `handleRetryUpdate`，
    //   那条会重新跑一次检查 ⇒ 再路由回 `available`）。
    //   ⚠️ 原来这里**无条件**调用 `downloadAppUpdate()` ——
    //     即使状态早已不是 `available` ⇒ 于是能发起第二个下载。
    //   ⚠️ 判断用 `updateStatus`（本轮渲染快照）而不是 `setState` 的
    //     updater 局部变量 —— React 的 updater **可能延后执行** ⇒
    //     局部变量在下一行读到的可能还是旧值。
    //     而弹窗的「立即更新」按钮**只**在 `available` 态渲染 ⇒ 走到这里必然是它。
    if (updateStatus.state !== 'available') return;
    setUpdateStatus(beginDownload);
    await startUpdateDownload();
  }, [updateStatus, startUpdateDownload]);

  const handleInstallUpdate = useCallback(async () => {
    try {
      await installAppUpdate();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setUpdateStatus({ state: 'error', kind: 'other', message });
    }
    // On success the process exits, so no further state transition.
  }, []);

  const handleRetryUpdate = useCallback(() => {
    void runCheck();
  }, [runCheck]);

  // ── About-modal auto-fetch ─────────────────────────────────────────
  // The About dialog shows a snapshot of the latest known version. If
  // the user opens it before any check has run, trigger a silent one
  // (skipped if a check is already in flight from the mount effect).
  //
  // ⭐ v1.0.33 fix-28：删掉 `if (appVersion === '0.0.0') return;`。
  //   那道闸门让「版本号读不到」⇒ 「弹窗里永远不检查」⇒ 「获取中…」永不结束。
  //   现在改成**只看更新检查自己的状态**：
  //   - `idle` ⇒ 还没查过 ⇒ 发起一次（弹窗打开时）
  //   - `checking` ⇒ 正在查 ⇒ 别重复发起
  //   - `done` / `error` ⇒ 已有结论 ⇒ 用现成的
  useEffect(() => {
    if (!aboutModalOpen) return;
    if (latestCheckState !== 'idle') return;
    void runCheck();
  }, [aboutModalOpen, runCheck, latestCheckState]);

  // Global task tracking: running task count (for sidebar badge)
  //
  // ⭐ 2026-12-11 —— 口径改为**与任务中心「运行中」统计卡同源**：
  //   旧实现只数 `state.taskQueue.items`（running + queued）⇒ 漏掉**托管承接单**里
  //   正在跑的那几条（真机截图：任务中心「运行中 1」而左栏「任务」没有角标）。
  //   现在吃 `mergeUnifiedTasks` 的合并结果再数 canonical `running`
  //   ⇒ 定义层 / 运行时队列 / 托管承接单三层都在，且队列覆盖定义层时**不重复计数**。
  //   ⚠️ 仍然**不含派工**（派工是会话里的临时子回合，可见面是老板页右栏 + 员工 Tab）。
  //
  // ⚠️⚠️ 2026-11-03 —— **不许在 selector 里现算数组**（React #185 的根因之一）。
  //   `.filter()` 每次调用都**新建一个数组** ⇒ 引用必变 ⇒ react-redux 的
  //   `useSyncExternalStore` 用 `Object.is` 比较快照 ⇒ **永远**判定「快照变了」⇒
  //   任何 store 变化（哪怕是 `agentEvents` 这种**完全无关**的 slice）都会把
  //   **根组件**拽进重渲染 ⇒ 嵌套更新超过 50 层 ⇒ React #185
  //   （Maximum update depth exceeded）。
  //   👉 所以这里只取**稳定引用**（scheduled / queue / executions），合并与计数
  //      全部放在 `useMemo` 里做，角标拿到的只是一个原始数字。
  const scheduledTasksForBadge = useSelector(selectScheduledTasksSafe);
  const queueItemsForBadge = useSelector(selectQueueItemsSafe);
  const executionsForBadge = useSelector(selectExecutionsSafe);
  const managedIssuesForBadge = useManagedIssues();
  const runningTasksCount = useMemo(
    () =>
      countRunningTasks(
        mergeUnifiedTasks({
          scheduledTasks: scheduledTasksForBadge,
          executions: executionsForBadge,
          queueItems: queueItemsForBadge,
          managedIssues: managedIssuesForBadge.items,
        }),
      ),
    [
      scheduledTasksForBadge,
      executionsForBadge,
      queueItemsForBadge,
      managedIssuesForBadge.items,
    ],
  );
  // ⭐ v1.0.33 / fix-52 —— 派工进行中：**全局角标**的唯一数据源（sidecar 投影）。
  //   fix-39 之后派工不再进 taskQueue ⇒ 所有只看 taskQueue 的红点/数字都不会亮。
  //
  // ⚠️⚠️ 2026-11-03 —— **不许在 selector 里现算数组**（React #185 的根因之一）。
  //   `.filter()` 每次调用都**新建一个数组** ⇒ 引用必变 ⇒ react-redux 的
  //   `useSyncExternalStore` 用 `Object.is` 比较快照 ⇒ **永远**判定「快照变了」⇒
  //   任何 store 变化（哪怕是 `agentEvents` 这种**完全无关**的 slice）都会把
  //   **根组件**拽进重渲染 ⇒ 嵌套更新超过 50 层 ⇒ React #185
  //   （Maximum update depth exceeded）。
  //   👉 上面「任务」角标那段就是这个写法：selector 只取稳定引用，合并/计数放 `useMemo`。
  //   ⇒ 这里只取**稳定引用**，过滤挪到渲染期用 useMemo 做。
  const dispatchItems = useSelector((state: Record<string, any>) => state.dispatch?.items);
  const runningDispatchItems = useMemo(
    () => (dispatchItems ?? []).filter(isRunningDispatch),
    [dispatchItems],
  );
  const runningDispatchCount = runningDispatchItems.length;

  // plan 065 Δ280 收尾：头像菜单「我的权益」行的唯一真值来源。
  // 与顶栏药丸 / 「我的权益」弹窗同源（`GET /v1/balance` 的账本），
  // `available` 刻意**不**兜底成 0 —— 读不到就是读不到（Δ70）。
  const officialQuotaAvailable = useSelector(
    (state: Record<string, any>) => state.officialGateway?.balance?.available ?? null,
  );
  const officialQuotaExpiry = useSelector(
    (state: Record<string, any>) => state.officialGateway?.balance?.nextExpiry ?? null,
  );
  // 2026-10-11 —— 「没有可用模型」引导要用到的两个网关事实（各自单一真值源）。
  const officialGatewayBalance = useSelector(
    (state: Record<string, any>) => state.officialGateway?.balance ?? null,
  );
  const officialGatewaySyncReason = useSelector(
    (state: Record<string, any>) => state.officialGateway?.syncReason ?? null,
  );
  /** 官方算力总开关是否已开启（判据与 `OfficialGatewaySwitch` 同源，§10）。 */
  const officialGatewayEnabled = useSelector(
    (state: Record<string, any>) =>
      state.model?.activeModelIds?.llm === OFFICIAL_GATEWAY_ENTRY_ID,
  );
  /** 余额读取失败的具体原因（null = 最近一次是成功的 / 还没读过）。 */
  const officialGatewayBalanceError = useSelector(
    (state: Record<string, any>) => state.officialGateway?.balanceError ?? null,
  );

  // ponytail: v1.0.32 — left-rail red dots. Two distinct counters
  // because the two tabs mean different things:
  //
  //   • `runningCeoCount` — CEO-only (cross-filtered against
  //     `selectCeoChatSessions`). Drives the 「老板」tab dot. A
  //     SessionPanel task stuck because its `finish()` was missed
  //     must NOT light up the CEO rail (figure 1 in the 2026-09-07
  //     review).
  //
  //   • `runningSessionPanelCount` — SessionPanel-only (registry
  //     active set MINUS CEO session ids). Drives the 「会话」tab
  //     dot. The 「会话」tab is the SessionPanel entry, so a
  //     SessionPanel turn that's mid-turn lights it up; a CEO
  //     turn does NOT (CEO has its own tab + right-panel badge).
  //     This is the inverse cross-filter of `runningCeoCount`.
  const ceoSessionsList = useSelector(selectCeoChatSessions);
  const computeRunningCeoCount = useCallback(
    () => {
      const activeIds = new Set(chatTaskRegistry.listActiveSessions());
      let n = 0;
      for (const s of ceoSessionsList) {
        if (activeIds.has(s.id)) n += 1;
      }
      return n;
    },
    [ceoSessionsList],
  );
  const [runningCeoCount, setRunningCeoCount] = useState(computeRunningCeoCount);
  useEffect(() => {
    setRunningCeoCount(computeRunningCeoCount());
    return chatTaskRegistry.subscribeAll(() => {
      setRunningCeoCount(computeRunningCeoCount());
    });
  }, [computeRunningCeoCount]);
  const computeRunningSessionPanelCount = useCallback(
    () => {
      const activeIds = chatTaskRegistry.listActiveSessions();
      const ceoIds = new Set(ceoSessionsList.map((s: { id: string }) => s.id));
      let n = 0;
      for (const id of activeIds) {
        if (!ceoIds.has(id)) n += 1;
      }
      return n;
    },
    [ceoSessionsList],
  );
  const [runningSessionPanelCount, setRunningSessionPanelCount] = useState(
    computeRunningSessionPanelCount,
  );
  useEffect(() => {
    setRunningSessionPanelCount(computeRunningSessionPanelCount());
    return chatTaskRegistry.subscribeAll(() => {
      setRunningSessionPanelCount(computeRunningSessionPanelCount());
    });
  }, [computeRunningSessionPanelCount]);
  // ⭐ v1.0.38 —— 左栏「员工」Tab 角标 = 在跑的会话数 + **在途派工单数**。
  //   ⚠️ 旧实现把派工那一半按 `employeeSessionKey` **去重**（还丢掉了没有 key
  //   的条目）⇒ 同一员工身上 2 单在途也只是 1，而列表那侧按单数是 2
  //   （真机 2026-12-08 截图：「明明 2 个任务，怎么显示 1？」）。
  //   口径现在收敛到 `computeEmployeeTabBadgeCount`（单一实现，可单测）。
  const employeeTabBadgeCount = useMemo(
    () =>
      computeEmployeeTabBadgeCount({
        runningSessionCount: runningSessionPanelCount,
        dispatchItems,
      }),
    [runningSessionPanelCount, dispatchItems],
  );

  // Shared across overlay event listeners to prevent duplicate processing from
  // React StrictMode leaked listeners (async listen() + mounted flag pattern).
  const processingRef = useRef(false);
  const lastProcessedTextRef = useRef('');
  // Request ID dedup Set: prevents any duplicate processing regardless of listener leaks.
  // Entries are removed in the `finally` block after processing completes.
  const processedRequestIdsRef = useRef(new Set<string>());
  // Monotonic sequence number for overlay voice events (dedup + ordering)
  const voiceSeqRef = useRef(0);

  // Sync tray menu with login state
  useEffect(() => {
    invoke('update_tray_menu', { loggedIn: !!accountSession }).catch((e) => {
      console.error('[Tray] Failed to update menu:', e);
    });
  }, [accountSession]);

  /**
   * 读取当前会话；**读失败重试一次**，仍失败才按「未登录」处理。
   *
   * ⚠️⚠️ 2026-10-11：原来这里是
   *     `getSession().then(set).catch(() => set(null))`
   *   一次瞬时读失败（store.bin 尚未可读、IPC 抖动）就把 `accountSession`
   *   打成 `null`，**而令牌其实还在磁盘上、用户确实已登录**。
   *   后果：点「打开账号中心」时 `session=null` ⇒ `AccountSessionModal`
   *   走 `!session` 分支渲染**登录表单**，已登录用户看到的是「请登录」
   *   —— 用户实测截图确认过这个现象。
   *
   * ⭐ 「读不到」**不等于**「没登录」（Δ70）。所以：
   *   · 读失败先重试一次（间隔 300ms，覆盖 store 尚未就绪的窗口）；
   *   · 仍失败才置 null，且**打日志**（静默清空是最难查的一种）。
   */
  const loadAccountSession = useCallback(async (): Promise<DdnHubAccountSession | null> => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const session = await accountBridgeService.getSession();
        setAccountSession(session);
        // 「读到了 null」= **确认未登录**，也是一种读毕。
        setAccountSessionLoaded(true);
        return session;
      } catch (err) {
        console.warn(
          `[accountSession] 第 ${attempt + 1} 次读取会话失败`,
          err,
        );
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    }
    setAccountSession(null);
    return null;
  }, []);

  // Load account session on mount
  useEffect(() => {
    void loadAccountSession();
  }, [loadAccountSession]);

  // Mark splash ready once first paint of main shell is possible.
  // ponytail: 不等所有数据加载完（有的需要几秒/可能失败），主 shell 出现即可
  // 淡出 splash；后台数据继续加载由各 panel 自己的 Suspense fallback 兜底。
  // ── DEV DEMO ──────────────────────────────────────────────────────
  // 开发环境下人为拉长启动时间到 10s + 平滑推进各阶段进度条，便于肉眼查看
  // splash 动画效果。生产构建 import.meta.env.DEV === false，自动走 250ms。
  // 修改方法：调整 SPLASH_DEMO_TOTAL_MS 或下方 stages 数组。
  // 代码位置：[App.tsx:455-484](src/App.tsx#L455-L484)
  const SPLASH_DEMO_ENABLED = import.meta.env.DEV;
  const SPLASH_DEMO_TOTAL_MS = 250; // 本地测试改用 10_000;

  useEffect(() => {
    console.log('[Splash] useEffect mount, DEMO=' + SPLASH_DEMO_ENABLED + ' total=' + SPLASH_DEMO_TOTAL_MS + 'ms');
    if (SPLASH_DEMO_ENABLED) {
      // 模拟阶段推进：覆盖实际 init 的快速进度，让 10s 里能看到完整动画
      const stages: Array<{ at: number; p: number; t: string }> = [
        { at: 500, p: 15, t: '正在准备本地工作区…' },
        { at: 1800, p: 28, t: '正在启动 AI 服务…' },
        { at: 3800, p: 48, t: '正在加载模型配置…' },
        { at: 5500, p: 68, t: '正在加载组织数据…' },
        { at: 7200, p: 85, t: '正在加载数字员工…' },
        { at: 8800, p: 95, t: '正在构建工作区…' },
        { at: 9700, p: 100, t: '准备就绪' },
      ];
      const timers = stages.map((s) =>
        setTimeout(() => setStartupProgress(s.p, s.t), s.at),
      );
      const finalT = setTimeout(() => {
        console.log('[Splash] finalT fired → setIsReady(true)');
        setIsReady(true);
      }, SPLASH_DEMO_TOTAL_MS);
      // 硬兜底：5s 后无论 setIsReady 是否生效，DOM 直接 .hidden
      const hardHide = setTimeout(() => {
        const s = document.getElementById('clawdao-splash');
        if (s && !s.classList.contains('hidden')) {
          console.warn('[Splash] 5s 硬兜底触发 — setIsReady 路径失效，DOM 直接 hide');
          s.classList.add('hidden');
          setIsReady(true);
        }
      }, 5000);
      return () => {
        timers.forEach(clearTimeout);
        clearTimeout(finalT);
        clearTimeout(hardHide);
      };
    }
    // 生产：1.5s 后淡出，保证 splash 有时间被肉眼看到
    // （原 250ms 太短，entrance 动画还没跑完就被淡出，用户看到的是空白）
    //
    // ⭐ v1.0.33 / fix-33：**不再在这里把进度推到 100**。
    //   进度由**启动闸门**推进（服务就绪 → 60，判定完成 → 100）——
    //   否则欢迎页会显示「100% 准备就绪」却还在等本地服务（骗人）。
    const t = setTimeout(() => setIsReady(true), 1500);
    // 兜底：8s 后如果还没 ready，强制 dismiss（防止 1500ms timer 被静默吞掉）
    // 同时把状态写进 DOM 方便排查
    //
    // ⚠️ v1.0.33 / fix-33：**本地服务还没就绪时不许强制 dismiss**。
    //   原来这里无条件 `setIsReady(true)` + 直接 .hidden
    //   ⇒ 会把「正在等 sidecar」的欢迎页提前掀掉 ⇒ 用户看到半拉子界面。
    //   ⇒ 现在：服务没就绪就**继续等**（闸门自己会放行）。
    const fallback = setTimeout(() => {
      // ponytail: `#clawdao-splash` 是 index.html 的静态节点，永远不会从 DOM
      // 移除（SplashScreen 只加 class）。原来的「元素存在就报警」判断恒为真，
      // 于是每次正常启动都会打这条 warning，让排查真的卡死时无从下手。
      // 跟上面 dev 分支的 5s 硬兜底用同一个判据：还没 .hidden 才算失效。
      const s = document.getElementById('clawdao-splash');
      if (!s || s.classList.contains('hidden')) return;
      if (!serviceReadyRef.current) {
        console.warn('[Splash] 8s 兜底触发 — 本地服务仍未就绪，继续等待（不放行）');
        return;
      }
      console.warn('[Splash] 8s 兜底触发 — 强制 dismiss，setIsReady(1500ms) 路径疑似失效');
      setIsReady(true);
    }, 8000);
    return () => {
      clearTimeout(t);
      clearTimeout(fallback);
    };
  }, [setStartupProgress]);

  // Enable ModelRunner auto-sync so that scanned model packages are
  // automatically registered and can be started / invoked by capability.
  useEffect(() => {
    modelRunner.enableAutoSync();
    return () => { modelRunner.destroy(); };
  }, []);

  // 2026-09-10 — 抽 core：老板页「浏览器」面板启动/打开应用也要加 tab，
  // 但**不**能切走当前视图（要留在老板页对话里）。event 入口保留切到
  // appBrowser 全页的旧行为；面板入口走 switchView=false 的 inline 版本。
  const openAppTabCore = useCallback(
    (url: string, name: string, switchView: boolean) => {
      if (!url) return;
      // 检查是否已有相同 URL 的标签页
      const existing = appTabs.find((t) => t.url === url);
      if (existing) {
        setActiveTabId(existing.id);
      } else {
        const newTab = {
          id: url + ':' + Date.now(),
          url,
          name,
        };
        setAppTabs((prev) => [...prev, newTab]);
        setActiveTabId(newTab.id);
      }
      if (switchView) setActiveView('appBrowser');
    },
    [appTabs]
  );

  // 监听跳转事件：员工 Tab → 组织画布
  const handleOpenApp = useCallback(
    (e: CustomEvent) => openAppTabCore(e.detail?.url, e.detail?.name || '应用', true),
    [openAppTabCore]
  );

  /** 老板页右侧面板内打开 app —— 只加/激活 tab，不切视图 */
  const handleOpenAppInline = useCallback(
    (url: string, name: string) => openAppTabCore(url, name, false),
    [openAppTabCore]
  );

  /**
   * 2026-09-10 (hotfix-2) — 在原 tab 上替换 URL（URL bar
   * 提交 / pending 把默认 about:blank 替换为真实主页时用）。
   * 不开新 tab，不切视图。`activeTabId` 缺失时退化到
   * `handleOpenAppInline`（开新 tab）。
   */
  const handleReplaceCurrentTab = useCallback(
    (url: string, name: string) => {
      if (!activeTabId) {
        handleOpenAppInline(url, name);
        return;
      }
      setAppTabs((prev) =>
        prev.map((t) => (t.id === activeTabId ? { ...t, url, name } : t)),
      );
    },
    [activeTabId, handleOpenAppInline],
  );

  /** 关闭应用标签（不停止后台进程，仅关闭页面） */
  const handleCloseAppTab = useCallback(
    (tabId: string) => {
      setAppTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx === -1) return prev;
        const next = prev.filter((t) => t.id !== tabId);
        // 如果关闭的是当前活跃标签，切换到相邻标签；无标签时回到 apps 视图
        if (tabId === activeTabId) {
          if (next.length > 0) {
            const newIdx = Math.min(idx, next.length - 1);
            setActiveTabId(next[newIdx].id);
          } else {
            setActiveTabId(null);
            // 2026-09-10 — 老板页「浏览」面板共享同一份 tab 状态，关掉
            // 最后一个 tab 不能无条件跳「应用」视图（会把用户从老板对话
            // 拽走）。只有 appBrowser 全页标签栏里关才回退 apps 网格。
            if (activeView === 'appBrowser') setActiveView('apps');
          }
        }
        return next;
      });
    },
    [activeTabId, activeView]
  );

  // ⚠️ v1.0.36 / plan 144 —— 必须是 `useCallback`：
  //   它在下面那个 effect 的依赖里 ⇒ 普通函数（每次渲染都是新引用）
  //   ⇒ effect **每次渲染都重跑** ⇒ 监听反复挂载/卸载
  //   （过去卸载还没摘干净 ⇒ 监听越积越多）。
  const handleNavigateToEmployees = useCallback((event: Event) => {
    const customEvent = event as CustomEvent<{ subView?: string }>;
    setActiveView('employees');
    // 如果需要切换到特定子视图，可以通过 URL 参数或其他方式传递
    // 这里通过 sessionStorage 传递目标子视图
    if (customEvent.detail?.subView) {
      sessionStorage.setItem('targetEmployeeSubView', customEvent.detail.subView);
    }
  }, []);

  // ⭐ v1.0.36 / plan 144 —— 窗口级导航监听的**唯一注册点**
  //   （`app/windowNavigation.ts`）。原先在本文件里就地注册，卸载时
  //   `removeEventListener` 传的是**新箭头函数** ⇒ 移除无效 ⇒ 监听随渲染次数堆积。
  useEffect(
    () =>
      registerWindowNavigation({
        setActiveView,
        onOpenApp: handleOpenApp as EventListener,
        onNavigateToEmployees: handleNavigateToEmployees,
      }),
    [handleOpenApp, handleNavigateToEmployees],
  );

  // ⭐ v1.0.36 / plan 143 —— 「打开设置 → 某 tab」的**唯一**响应点。
  //   发起方（模型弹窗底部的「管理模型…（设置 → 模型）」等）只发请求，
  //   这里负责：① 把设置页**显示出来**（`activeView`）② 切到目标 tab（Redux）。
  //   ⚠️ 只做 ② 不做 ① ⇒ 用户看到的就是「点了没反应」（plan 143 的原始 bug）。
  //   两条动作被 `applyNavigateToSettings` 钉成一条契约（不可拆）。
  useEffect(
    () =>
      subscribeNavigateToSettings((tab) =>
        applyNavigateToSettings(
          tab,
          (view) => setActiveView(view),
          (t) => store.dispatch(setActiveTab(t)),
        ),
      ),
    [],
  );

  // Initialize workspace on app start (ensures voices/videos/images dirs exist)
  useEffect(() => {
    setStartupProgress(15, '正在准备本地工作区…');
    store.dispatch(restoreWorkspace());
  }, [setStartupProgress]);

  // ponytail: 直接动 splash DOM — 不依赖 SplashScreen 那个 useEffect。
  // v1.0.25 prod build 里 minify 之后的逗号 + ASI 陷阱，让 .hidden 那个分支
  // 在 production 路径上被 return undefined 跳过（dev mode 走 HMR 不暴露）。
  // 这里监听 bootComplete，true 时直接 classList.add('hidden')，绕开组件。
  // 同时 setTimeout 加 .fade-done → display:none 兜底 WKWebView opacity transition
  // 偶发的「hidden 但还可见」盲区（详见 index.html #clawdao-splash.hidden.fade-done）。
  //
  // ⭐ v1.0.33 / fix-33：判据从 `isReady` 换成 `bootComplete`
  //   （= 最短展示时间到了 **且** 启动闸门放行了）。
  //   ⇒ 本地服务没起来时，欢迎加载页**不会**被提前掀掉。
  useEffect(() => {
    if (!bootComplete) return;
    const splash = document.getElementById('clawdao-splash');
    if (splash && !splash.classList.contains('hidden')) {
      splash.classList.add('hidden');
    }
    const fadeDone = setTimeout(() => {
      splash?.classList.add('fade-done');
    }, 700);
    return () => clearTimeout(fadeDone);
  }, [bootComplete]);

  // ⭐ v1.0.33 / fix-33 —— **模型目录同步**（原来挂在「启动 sidecar」那个 effect 里）。
  //
  // 原来那个 effect 干两件事：① 启动 sidecar ② sidecar 起来后同步一次模型目录。
  //   ① 已经由**启动闸门**接管（而且走的是原生通道，见上面的 serviceGate 注释）
  //      ⇒ 这里只剩 ②。
  //
  // Plan 037-B §3.1 — full providers sync once the sidecar is up.
  // Covers drift from failed pushes and renderer/sidecar restarts;
  // models.json is durable so this is a steady-state refresh only.
  //
  // ⚠️ v1.0.33 / fix-13：**必须等模型条目加载完再推**。
  //
  // 过去这里直接推 `store.getState().model.entries`，而
  // `loadModelsThunk` 是 fire-and-forget ⇒
  // sidecar 就绪那一刻 entries 常常还是空的 ⇒ **推了空集** ⇒
  // sidecar 的 `syncModelsJson` 把 models.json 里已同步的 provider
  // 全删了 ⇒ 用户自己配的端点/协议从目录里消失 ⇒ 老板窗口 404。
  //
  // ⇒ 「配置必须打开模型管理页才生效」的根因就在这两行。
  useEffect(() => {
    if (!serviceReady) return;
    import('./services/llm').then(({ syncProvidersWhenReady }) => {
      void syncProvidersWhenReady(() => store.getState().model);
    }).catch((err: unknown) => console.warn('[App] provider sync failed:', err));
  }, [serviceReady]);

  // Apply accent color CSS variable
  useEffect(() => {
    const applyAccentColor = () => {
      import('./store').then(({ store }) => {
        const state = store.getState();
        const accent = state.settings.settings?.accentColor || '#6366f1';
        void import('./utils/accentColor').then(({ applyAccentColor: apply }) => apply(accent));
      });
    };

    applyAccentColor();
    const interval = setInterval(applyAccentColor, 5000);
    return () => clearInterval(interval);
  }, []);

  // Sync Overlay avatar when active session changes (v1.0.4)
  // Supports multiple overlay windows — one per character
  useEffect(() => {
    const syncOverlay = () => {
      const state = store.getState();
      const activeSessionId = state.session.activeSessionId;
      const activeSession = state.session.sessions.find((s: Session) => s.id === activeSessionId);
      // Unified data source: employee.slice (v2) — replaces settingsSlice.characters
      const characters = state.employee.items.map(employeeToCharacterCard);

      // Sync avatar for the active session's character
      if (activeSession?.characterId) {
        const character = characters.find((c: CharacterCard) => c.id === activeSession.characterId);
        if (character) {
          const avatarType = normalizeAvatarType(character.avatarType);
          const modelUrl = character.avatarModelFilePath || character.avatarModelUrl || '';

          // Update per-character Rust state
          invoke('set_character_avatar_state', {
            charId: character.id,
            avatarType,
            modelUrl,
            backgroundUrl: '',
          }).catch((e) => console.error('[App] Failed to set avatar state:', e));

          // Emit to the character's overlay window
          emitTo({ kind: 'WebviewWindow', label: `overlay-${character.id}` }, 'avatar:state', {
            avatarType,
            modelUrl,
            backgroundUrl: '',
            avatarParams: character.avatarParams,
            charId: character.id,
          }).catch((e) => console.error('[App] Failed to emit avatar state:', e));
        }
      }

    };

    // Subscribe to store changes
    const unsubscribe = store.subscribe(syncOverlay);
    syncOverlay(); // Initial sync

    return () => unsubscribe();
  }, []);

  // Log performance metrics after mount
  useEffect(() => {
    const timer = setTimeout(() => {
      logMetrics();
    }, 3000);
    return () => clearTimeout(timer);
  }, [logMetrics]);

  const handleScreenshot = useCallback(() => {
    setScreenshotMode('selecting');
  }, []);

  const handleAreaCaptured = useCallback((result: ScreenshotResult) => {
    setScreenshotResult(result);
    setScreenshotMode('analyzing');
  }, []);

  const handleCancelScreenshot = useCallback(() => {
    setScreenshotMode('idle');
    setScreenshotResult(null);
  }, []);

  const openExternal = useCallback(async (url: string) => {
    try {
      await open(url);
    } catch (e) {
      console.error('[openExternal] Failed:', e);
      window.open(url, '_blank');
    }
  }, []);

  // ponytail: v1.x Plan 063 — 唯一登录入口是「网页登录」按钮。
  //
  // v1.0.32 plan 065 Δ21 — 实现已抽到 `services/accountWebLogin.ts`。
  // 首启向导要再放一个「登录领 100 万算力」的按钮，复制这段认证流程
  // 等于埋第二套 state 生成 / loopback 端口探测 / 兜底逻辑（§10 单一机制），
  // 所以两边共用同一个函数。
  const handleLoginWeb = useCallback(async () => {
    await beginWebLogin();
  }, []);

  const handleAuthCallbackLoggedIn = useCallback((session: DdnHubAccountSession) => {
    setAccountSession(session);
    setAccountSessionLoaded(true);
    // ⭐ v1.0.37 / plan 161 §7.7 —— 登录成功后把本机 CID 关联到账号
    //   （服务端 `client_installations.userId` 从此有写入路径 ⇒
    //   灰度白名单可以按账号/邮箱定向）。
    // ⚠️ **fire-and-forget**：失败**绝不能**影响登录流程（`linkClientIdToAccount`
    //   自己吞掉所有错误）。
    void linkClientIdToAccount(session);
  }, []);

  // 稳定引用，修 effect 反复重挂。
  // DesktopAuthCallbackHandler 的 useEffect 依赖是
  // [onLoggedIn, onCloseLoginModal]。原来这里传内联箭头函数
  // `() => setLoginModalOpen(false)`，每次 App render 都是新引用
  // → 依赖每帧变化 → effect 反复 unmount/mount：每次都重新读
  // localStore、重新 listen 2 个事件、重新 getCurrentDeepLink()。
  // 叠加 deep-link ACL 缺权限（每次必 warn），一条 CEO 流式日志就能
  // 刷出几百条 warn 并把 DevTools 顶成 "280 console messages are
  // not shown"，真正的错误反而被埋掉。
  const handleCloseLoginModal = useCallback(() => {
    setLoginModalOpen(false);
  }, []);

  const handleClearAccount = useCallback(async () => {
    await accountBridgeService.clearSession();
    setAccountSession(null);
    setAccountSessionLoaded(true);
    // ⚠️ plan 065 Δ164：清掉官方算力的余额/额度缓存。
    //
    //   为什么必须**在这里**清，而不是靠某个组件去监听会话变更：
    //     · `OfficialQuotaPill` 只挂在 `SessionPanel`（聊天视图）里 ——
    //       用户在**设置页**（「我的权益」就显示在那儿）登出时它**根本没挂载**；
    //     · 而 `officialGatewaySlice` 对 `null` 的处理是**刻意**保留旧值的
    //       （「读不到时旧数字比没数字有用」），所以那次重取拿回 `null`
    //       并**不会**覆盖掉旧值 ⇒ 上一个账号的算力与额度明细会一直留在屏幕上，
    //       直到用户切到聊天视图或重启应用。
    //
    //   `handleClearAccount` 是**唯一**的登出入口（托盘菜单与账号菜单都走它），
    //   且 App 根组件**永远挂载** ⇒ 放在这里是唯一能保证「与当前视图无关」的位置。
    //
    //   `clearBalance` 这个 reducer 早就存在（`officialGatewaySlice.ts:66`），
    //   但在接上这一行之前它是**零派发点的死 action** ——
    //   能力写好了、接线漏了，于是登出清理一直没发生过。
    store.dispatch(clearBalance());
  }, []);

  const handleRefreshSession = useCallback(async () => {
    const session = await accountBridgeService.refreshSession();
    setAccountSession(session);
  }, []);

  const handleSwitchDao = useCallback(async (daoId: string) => {
    const session = await accountBridgeService.switchCurrentDao(daoId);
    setAccountSession(session);
  }, []);

  const handleSubmitFeedback = useCallback(async (payload: Parameters<typeof submitOfficialSiteFeedback>[0]) => {
    await submitOfficialSiteFeedback(payload);
  }, []);



  // Overlay window → Main window event listeners
  // NOTE: Use mounted flag + synchronous unlisten array to prevent StrictMode
  // from leaking listeners when async setup hasn't completed before cleanup.
  useEffect(() => {
    let mounted = true;
    const unlisteners: UnlistenFn[] = [];

    const setup = async () => {
      const u1 = await listen('overlay:open-settings', () => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('settings');
      });
      if (mounted) unlisteners.push(u1);

      const u2 = await listen<{ charId?: string }>('overlay:open-character-settings', (event) => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        if (event.payload?.charId) {
          (window as any).__REQUESTED_CHARACTER_ID__ = event.payload.charId;
        }
        setActiveView('stage');
      });
      if (mounted) unlisteners.push(u2);

      const u3 = await listen('overlay:open-chat', () => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('sessions');
      });
      if (mounted) unlisteners.push(u3);

      const u3b = await listen('overlay:open-stage', () => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('stage');
      });
      if (mounted) unlisteners.push(u3b);

      const u4 = await listen('overlay:voice-input', () => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('sessions');
      });
      if (mounted) unlisteners.push(u4);

      const u5 = await listen<{ sessionId: string }>('overlay:activate-session', (ev) => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('sessions');
        store.dispatch(switchActiveSession(ev.payload.sessionId));
      });
      if (mounted) unlisteners.push(u5);

      const u5b = await listen<{ sessionId: string }>('session:activated', (ev) => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('sessions');
        store.dispatch(switchActiveSession(ev.payload.sessionId));
      });
      if (mounted) unlisteners.push(u5b);

      // ponytail: 2026-08-20 — Plan 36 follow-up, marketplace install
      // MarketplaceInstallHandler 已经 enqueueTask（CEO 委派给员工，
      // taskQueue middleware 自动 dispatch 给员工 → LLM 执行）。
      // 这里只负责切到 任务中心 视图，让用户看到新派的任务。
      const u5c = await listen<{ taskId?: string }>('marketplace-install-task', (ev) => {
        if (!mounted) return;
        invoke('show_main_window').catch(() => { });
        setActiveView('taskCenter');
        console.log('[App] marketplace install task queued:', ev.payload?.taskId);
      });
      if (mounted) unlisteners.push(u5c);

      // Handle voice input from overlay → route to CEO LLM
      const u6 = await listen<{ text: string; charId: string; requestId?: string; seq?: number }>('overlay:voice-to-ceo', async (ev) => {
        if (!mounted) return;
        const { text, charId, requestId, seq } = ev.payload;
        const traceId = requestId || `${Date.now()}-unknown`;
        // Only accept events with seq >= current (ignore out-of-order / stale events)
        if (seq !== undefined && seq < voiceSeqRef.current) {
          console.log('[App] overlay:voice-to-ceo ignored — stale seq:', seq, '<', voiceSeqRef.current);
          return;
        }
        if (seq !== undefined) {
          voiceSeqRef.current = seq;
        }

        // Dedup by requestId (most robust — catches ALL duplicate event deliveries)
        if (requestId && processedRequestIdsRef.current.has(requestId)) {
          console.log('[App] overlay:voice-to-ceo ignored — duplicate requestId:', traceId);
          return;
        }
        if (requestId) processedRequestIdsRef.current.add(requestId);
        // Prevent memory leak: trim if over 100 entries
        if (processedRequestIdsRef.current.size > 100) {
          processedRequestIdsRef.current.clear();
        }

        // Deduplicate: ignore if already processing a voice input
        if (processingRef.current) {
          console.log('[App] overlay:voice-to-ceo ignored — already processing, requestId:', traceId);
          return;
        }
        if (!text || !charId || charId === 'default') return;

        // Deduplicate by text: skip if same transcript was just processed
        if (lastProcessedTextRef.current === text) {
          console.log('[App] overlay:voice-to-ceo ignored — duplicate transcript, requestId:', traceId);
          return;
        }
        lastProcessedTextRef.current = text;

        console.log('[App] overlay:voice-to-ceo START processing, requestId:', traceId, 'text:', text.slice(0, 40));

        processingRef.current = true;
        try {
          // 1. Wait for employee data to be ready (async load from DB/settings migration)
          // If employees is empty, delay and retry once to avoid "empty team" wrong answers.
          let state = store.getState();
          let employees = state.employee.items;
          if (employees.length === 0) {
            console.log('[App] employees empty — waiting 300ms for data load, requestId:', traceId);
            await new Promise((r) => setTimeout(r, 300));
            state = store.getState();
            employees = state.employee.items;
            console.log('[App] employees after delay:', employees.length, 'requestId:', traceId);
          }

          // 2. Add user message to main CEO chat store
          store.dispatch(addUserMessage(text));

          // 3. Gather CEO context and classify intent
          const modelState = state.model;

          const ceo = getCeoEmployee(employees);
          const ceoName = ceo?.name || 'CEO';

          const context: HandlerContext = {
            text,
            employees,
            messages: state.ceoChat.messages.slice(-10).map((m: any) => ({
              role: m.role === 'user' ? 'user' as const : 'assistant' as const,
              content: m.content,
            })),
            ceo: ceo ?? null,
            modelState,
            // 2026-10-11 —— 让「没有可用模型」的引导能说清**到底缺什么**。
            // 这三个值全部取自各自的单一真值源，不在这里另存一份。
            loggedIn: Boolean(accountSession),
            gatewayBalance: officialGatewayBalance,
            gatewaySyncReason: officialGatewaySyncReason,
          };

          // ── Memory-write fallback (overlay window → CEO) ────────
          // The overlay window feeds a transcript straight into the
          // CEO LLM. Catch memory-write intents here so they bypass
          // the LLM entirely.
          const memFallback = await runMemoryFallback({
            text,
            employees,
            modelState,
            channel: 'overlay',
            onWritten: (intent, id) => {
              const summary = `✅ 已记录到系统长期记忆（${intent.type}）：\n\n${intent.content}\n\n— id: ${id}`;
              store.dispatch(addCeoMessage(summary));
            },
          });
          if (memFallback.handled) {
            console.log('[App] overlay:voice-to-ceo memory-fallback wrote, requestId:', traceId, 'id:', memFallback.id);
            return;
          }

          const result = await classifyIntent(text, context);

          console.log('[App] overlay:voice-to-ceo SUCCESS, requestId:', traceId, 'reply:', result.reply?.slice(0, 60));

          // Dispatch to main CEO chat store
          if (result.reply) store.dispatch(addCeoMessage(result.reply));

          // Add subtitle for stage display
          store.dispatch(subtitleUpdated({
            id: `sub-${Date.now()}`,
            employeeId: 'ceo-director',
            employeeName: ceoName,
            text: result.reply ?? '',
            timestamp: Date.now(),
          }));

          // Emit CEO reply back to overlay (Redux sync + TTS/subtitle)
          await emitTo({ kind: 'WebviewWindow', label: `overlay-${charId}` }, 'overlay:ceo-reply', {
            text: result.reply ?? '',
            requestId: traceId,
            seq: voiceSeqRef.current,
          }).catch(() => { });
        } catch (err: any) {
          // v1.0.32 / plan 065 Δ65：这条语音 → CEO 的链路此前**只**用
          // `isLlmConfigError`（它只认「没 api key」），完全不做网关分类：
          //   · 网关 5xx / 额度用尽 / 被限流 / 不是该组织成员 —— 一律落到
          //     `处理失败: <原始报错>`，用户看到一串技术文本
          //   · 即便判成配置错，reason 也硬编码 `'no-model'`，于是
          //     「没有 API Key」被说成「尚未配置可用的大模型」
          //   · 气泡文案还是本地抄的一份副本，改共享表时它不跟着变
          // 四个聊天入口曾各写一份判定，这是第四份。现在统一走真相源。
          //
          // ⚠️ Δ177：归因取**保守向** `'other-provider'`，理由同 `useCeoChat`：
          //   能逃到这里的错误**已经绕过** LLM 层的判定（`LlmHandler` 会把它
          //   自己那次调用的失败吞成 `reply`，并按真实归因写过文案），
          //   所以这里无从核实 provider 身份。没核实就不声称。
          const failure = resolveChatFailure(err?.message, 'other-provider');
          if (failure.isGuided) promptLlmSetup({ reason: failure.reason });
          const errorReply = failure.copy;
          console.log('[App] overlay:voice-to-ceo ERROR, requestId:', traceId, 'error:', err?.message);
          store.dispatch(addCeoMessage(errorReply));
          await emitTo({ kind: 'WebviewWindow', label: `overlay-${charId}` }, 'overlay:ceo-reply', {
            text: errorReply,
            requestId: traceId,
            seq: voiceSeqRef.current,
          }).catch(() => { });
        } finally {
          processingRef.current = false;
        }
      });
      if (mounted) unlisteners.push(u6);
    };

    setup();

    return () => {
      mounted = false;
      safeUnlistenAll(unlisteners);
    };
  }, []);

  useNativeBridge({
    onVoiceInput: () => {
      setActiveView('sessions');
      console.log('[NativeBridge] Voice input triggered');
    },
    onScreenshot: handleScreenshot,
    onToggleOverlay: () => {
      console.log('[NativeBridge] Overlay toggled');
    },
    onOpenSettings: () => setActiveView('settings'),
    onOpenChat: () => setActiveView('sessions'),
    onTrayLogin: () => {
      if (accountSession) {
        handleClearAccount();
      } else {
        setLoginModalOpen(true);
      }
    },
    onTrayUpdate: () => handleCheckUpdate(),
    onTrayTutorial: () => openExternal('https://limschain.com/helps'),
    onTrayFeedback: () => setFeedbackModalOpen(true),
    onTrayAbout: () => setAboutModalOpen(true),
    onTrayMemberBenefits: () => setMemberBenefitsOpen(true),
  });

  // ── Global model status sync ─────────────────────────────────────
  // Listens for Rust model:service:status events and polls statuses
  // every 3 seconds. This runs regardless of which page/panel is active,
  // so model status updates work everywhere (not just in ModelTab).
  useEffect(() => {
    // ponytail: race fix — `listen()` is async; if App unmounts before the
    // listener registers, `unlisten` is still undefined at cleanup time and
    // the listener leaks on the Rust side. `cancelled` flag + post-await
    // release handles the unmount-during-IPC round-trip case.
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;

    const setupListener = async () => {
      const u = await listen('model:service:status', (event) => {
        const payload = event.payload as { modelKey: string; status: string };
        store.dispatch(refreshModelStatus(payload.modelKey) as any);
      });
      if (cancelled) {
        // Already unmounted — release the handle instead of stashing
        // a dead reference into the closure.
        safeUnlisten(u);
        return;
      }
      unlisten = u;
    };
    setupListener();

    // Poll every 3 seconds: refresh status for every known instance
    const pollInterval = setInterval(() => {
      const state = store.getState() as any;
      const instances = state.aigc?.instances ?? [];
      for (const inst of instances) {
        store.dispatch(refreshModelStatus(inst.id) as any);
      }
    }, 3000);

    // Periodic full sync every 30 seconds as safety net
    //
    // ⚠️ v1.0.33 / fix-12：**web 模式不要轮询**。
    // `aigc_list_instances` 是 Rust 专属命令；web 模式下它必然失败
    // （无 Tauri IPC ⇒ 走 sidecar 代理 ⇒ 401）⇒ 每 30 秒刷一条错误日志。
    // ⇒ 这里在 web 模式下**根本不起这个定时器**（不是「调了再吞异常」——
    // 那样 sidecar 那边照样会被刷屏）。
    const syncInterval = isTauriMode()
      ? setInterval(() => {
          store.dispatch(syncAllInstances() as any);
        }, 30_000)
      : undefined;

    return () => {
      cancelled = true;
      safeUnlisten(unlisten);
      clearInterval(pollInterval);
      clearInterval(syncInterval);
    };
  }, []);

  // ─────────────────────────────────────────────────────────────────
  // v1.0.33 / fix-33 —— **数据初始化**（闸门放行之后才跑）
  // ─────────────────────────────────────────────────────────────────
  //
  // ⭐ 为什么必须等闸门：这一整段（模型目录 / 设置 / 员工 / 舞台 / 场景 …）
  //   全都打 gateway HTTP。服务还没起来就跑 ⇒ **全部失败**，
  //   而这些 thunk **不重试** ⇒ 闸门放行后界面依然是一份空数据
  //   （「暂无员工」「空舞台」—— 而数据其实在库里）。
  //
  // ⇒ 现在：闸门放行（bootReady）之后才初始化 ⇒ 请求一定打在活着的服务上。
  useEffect(() => {
    if (!bootReady) return;
    agentRouter.init();
    import('./store').then(({ store }) => {
      store.dispatch(loadAgentRegistry());
      // Restore sessions from database so they survive app restarts
      store.dispatch(loadSessions());

      // P0 #1 + P0 #2 review follow-up: subscribe to Pi Gateway memory-cron
      // bus events. The gateway runs internal crons (daily consolidate,
      // evict expired, session-extract sweep) and emits triggers via SSE;
      // this bridge dispatches the work into the renderer's memory services.
      // Fire-and-forget — gracefully no-ops when the gateway isn't running.
      void (async () => {
        try {
          const { startMemoryCronBridge } = await import('./services/memory/cronBridge');
          const { markSessionExtracted } = await import('./store/sessionSlice');
          const { resolveLlmCredentials } = await import('./services/memory/llmCredentials');
          // ⭐ v1.0.34 / plan 080 —— sweep **成功提取一单后必须记账**。
          //
          //   旧实现把「记账」寄托在一句 `void markSessionExtracted;` 上
          //   （只为了消 lint），于是 `lastExtractedAt` 永远不更新 ⇒
          //   每个 tick 把所有 idle 会话**重复提取一遍** ⇒ 真机
          //   ENOENT ×744 / LLM 调用白烧。现在把 dispatch 真正接上。
          startMemoryCronBridge(
            () => store.getState().session.sessions,
            // LLM credentials for the extraction/consolidation scripts —
            // resolved lazily per event so provider config changes are picked
            // up without restarting the bridge.
            () => resolveLlmCredentials(store.getState().model),
            (sessionId) =>
              store.dispatch(
                markSessionExtracted({ sessionId, at: new Date().toISOString() }),
              ),
          );
        } catch (err) {
          console.warn('[App] memory cron bridge failed to start:', err);
        }
      })();

      // Dev-only: expose memory seeder helpers on `window` so the Memory tab
      // and consolidator can be exercised end-to-end without a working LLM
      // or the Pi Gateway. See devSeed.ts.
      void (async () => {
        try {
          const { installDevSeedHooks } = await import('./services/memory/devSeed');
          installDevSeedHooks();
        } catch (err) {
          // Loud error — the user is hitting this in a Tauri devtools
          // console where the seed helpers are missing. Make the failure
          // visible so they can paste the import path below.
          console.error('[App] dev seed hooks failed to install:', err);
        }
      })();

      // Migration v2 is handled inside loadModelsThunk (category-based unified schema)
      // See apps/desktop/src/store/modelSlice.ts
      // Sync running agents from adapter cache into Redux store
      // (agentRouter only sees bus modules; adapter cache tracks actual processes)
      const registry = store.getState().agentHub.registry;
      const installed = store.getState().agentHub.installed;
      for (const agent of registry) {
        if (!installed.includes(agent.id)) continue;
        const instance = agentRuntime.getInstance(agent.id);
        if (instance && instance.status === 'running') {
          const existing = store.getState().agentRuntime.instances.find(
            (i: any) => i.id === agent.id || i.agentType === agent.id
          );
          if (!existing) {
            store.dispatch(addOrUpdateInstance(instance));
          }
        }
      }
    });
    // Load persisted models (System Settings → Model Management)
    import('./store').then(({ store }) => {
      import('./store/modelSlice').then(({ loadModelsThunk }) => {
        store.dispatch(loadModelsThunk());
      }).catch((err: unknown) => console.warn('[Init] Failed to load modelSlice:', err));

      // v1.0.32 / plan 065 Δ9 — 官方算力（DDN 网关）接入启动流程。
      // 两步，顺序不能反：
      //   1) ensureOfficialGatewayEntry —— 把只读条目补进 store。
      //      必须先于目录同步，否则 sync 找不到可更新的条目。
      //   2) syncOfficialGatewayCatalog —— 拉 /v1/models 白名单。
      //      失败不重试、不阻塞启动：条目以空模型列表先在，用户在
      //      设置页仍能看到开关，只是模型下拉暂时是空的。
      // 两者都必须在 loadModelsThunk 之后 —— 它们要往 model slice 里
      // 写，提前跑会被 loadModelsThunk.fulfilled 整体覆盖掉。
      import('./store/officialGatewayThunks').then(async ({
        ensureOfficialGatewayEntry,
        syncOfficialGatewayCatalog,
      }) => {
        try {
          await store.dispatch(ensureOfficialGatewayEntry()).unwrap();
          await store.dispatch(syncOfficialGatewayCatalog()).unwrap();
        } catch (err) {
          console.warn('[Init] Official gateway bootstrap deferred:', err);
        }
      }).catch((err: unknown) => console.warn('[Init] Failed to load officialGatewayThunks:', err));
    }).catch((err: unknown) => console.warn('[Init] Failed to load store:', err));

    // Sync running model instances from Rust backend.
    // On app reload, Redux state is lost but Rust EasyServerRuntime keeps running
    // processes. This re-discovers them so the UI shows correct start/stop buttons.
    //
    // ⚠️ v1.0.33 / fix-12：**web 模式不要调**。
    // `aigc_*` 是 Rust（EasyServerRuntime）专属命令；web 模式下渲染层没有
    // Tauri IPC，只能走 sidecar 的 `/api/tauri/:cmd` 代理，而那条链路今天
    // 既拿不到令牌（401 Missing Authorization header）也桥不到 Rust
    // （plan 076 W0 断链）⇒ 每次调用都必然失败。
    // ⇒ 在 web 模式下调它 = 每 30 秒往 sidecar 打一条注定 401 的请求
    // （用户实测「日志反复刷 aigc_list_instances 401」）。
    if (isTauriMode()) {
      import('./store').then(({ store }) => {
        import('./store/aigcSlice').then(({ syncAllInstances }) => {
          store.dispatch(syncAllInstances());
        }).catch((err: unknown) => console.warn('[Init] Failed to sync model instances:', err));
      }).catch((err: unknown) => console.warn('[Init] Failed to load store for instance sync:', err));
    }

    // Initialize Pi Model Registry for LLM configuration
    // Must wait for the Pi Gateway sidecar to be ready first, otherwise
    // GET /api/auth/list fails with "Could not connect" (sidecar not up yet).
    import('./services/llm').then(async ({ initProviderAuth }) => {
      // Wait for the gateway to be reachable before querying auth state.
      //
      // ⭐ v1.0.33 / fix-33：这段整块已经跑在**启动闸门放行之后**
      //   （init effect 现在 gate 在 `bootReady` 上）⇒ 服务必然在跑。
      // ⇒ 旧的 `ensureGateway()` 等待可以去掉了 ——
      //   而且**必须**去掉：它内部问的是 `gateway_status`
      //   ⇒ 路由表把它改道成 HTTP ⇒ 一旦抖一下就抛错
      //   （虽然这里 catch 了，但语义上是「用错通道问状态」）。
      await initProviderAuth();
    }).catch((err: unknown) => console.warn('[Init] Failed to init providerAuth:', err));

    // Migrate old settingsSlice.characters to employee.slice (v2) and auto-create defaults
    import('./store').then(({ store }) => {
      import('./store/settingsSlice').then(({ fetchSettings, updateSettings: updateSettingsAction }) => {
        import('./services/character').then(() => {
          import('./store/slices/employee.slice').then(({ createEmployee, fetchEmployees }) => {
            import('./services/characterEmployee').then(({ characterCardToCreateInput }) => {
              store.dispatch(fetchSettings()).then(async (action: any) => {
                const settings = (action.payload as any) || store.getState().settings.settings;
                const oldCharacters = (settings?.characters || []) as any[];
                let providerMigrated = false;

                // ── 1. Migrate old character provider configs (providerId -> engineId) ──
                const modelEntries = store.getState().model.entries;
                for (const char of oldCharacters) {
                  if (char.provider?.providerId && !char.provider?.engineId) {
                    const oldId = char.provider.providerId;
                    const entry = modelEntries.find((e: any) =>
                      e.name.toLowerCase() === oldId.toLowerCase() ||
                      e.id.toLowerCase() === oldId.toLowerCase() ||
                      e.id === `migrated-${oldId}`
                    );
                    if (entry) {
                      char.provider = {
                        engineId: entry.id,
                        model: char.provider.model || entry.defaultModel || entry.models[0] || '',
                        temperature: char.provider.temperature,
                        maxTokens: char.provider.maxTokens,
                      };
                      providerMigrated = true;
                      console.log('[Migration] Character', char.id, 'provider migrated from', oldId, 'to engine', entry.id);
                    }
                  }
                  // Migrate old visionModel to visionEngineId
                  const oldVision = char.modules?.visionModel;
                  if (oldVision && oldVision !== 'default' && !char.modules?.visionEngineId) {
                    const visionMap: Record<string, string> = {
                      'gpt-4o': 'openai vision',
                      'claude-3': 'anthropic vision',
                      'gemini': 'gemini vision',
                    };
                    const mappedName = visionMap[oldVision];
                    if (mappedName) {
                      const entry = modelEntries.find((e: any) =>
                        e.type === 'vision' && e.name.toLowerCase() === mappedName
                      );
                      if (entry) {
                        char.modules = {
                          ...char.modules,
                          visionEngineId: entry.id,
                          visionModel: entry.defaultModel || entry.models[0] || oldVision,
                        };
                        providerMigrated = true;
                        console.log('[Migration] Character', char.id, 'visionModel migrated from', oldVision, 'to engine', entry.id);
                      }
                    }
                  }
                }

                if (providerMigrated) {
                  // ⭐ v1.0.37 / plan 150：走 `updateSettings` 而不是 `persistSettings` ——
                  //   `updateSettings` 改 redux（UI 立刻反映）**并**触发自动落盘；
                  //   `persistSettings` 只写盘、不改 redux ⇒ 内存与磁盘会分叉。
                  store.dispatch(updateSettingsAction({ characters: [...oldCharacters] }));
                }

                // ── 2. Migrate settingsSlice.characters -> employee.slice (one-time migration) ──
                const orgs = store.getState().org.organizations;

                if (oldCharacters.length > 0 && orgs.length > 0) {
                  const orgId = orgs[0].id;
                  // Check if employees already exist in DB (Redux state is empty at init)
                  const empResult = await store.dispatch(fetchEmployees(orgId));
                  const existingEmployees = empResult.meta.requestStatus === 'fulfilled' && Array.isArray(empResult.payload)
                    ? empResult.payload
                    : [];

                  if (existingEmployees.length === 0) {
                    for (const char of oldCharacters) {
                      store.dispatch(createEmployee(characterCardToCreateInput(char, orgId)));
                    }
                    console.log('[Migration] Migrated', oldCharacters.length, 'old characters to employee.slice');
                  }

                  // Clear settings.characters after migration to prevent re-run on next reload
                  // ⭐ v1.0.37 / plan 150：同上 —— 必须同时更新 redux，
                  //   否则 300ms 后的自动落盘会把**旧的 characters 写回去**
                  //   ⇒ 迁移每次启动都重跑。
                  store.dispatch(updateSettingsAction({ characters: [] }));
                }

              }).catch((err: unknown) => console.warn('[Init] fetchSettings failed:', err));
            }).catch((err: unknown) => console.warn('[Init] Failed to load characterEmployee:', err));
          }).catch((err: unknown) => console.warn('[Init] Failed to load employee.slice:', err));
        }).catch((err: unknown) => console.warn('[Init] Failed to load character service:', err));
      }).catch((err: unknown) => console.warn('[Init] Failed to load settingsSlice:', err));
    }).catch((err: unknown) => console.warn('[Init] Failed to load store for character init:', err));

    // v1.0.33 / fix-29 —— 首启判定**已移出**这个 init effect。
    //
    // 旧实现在这里直接判 `orgs.length === 0` ⇒ 弹「创建组织」向导，
    // 而「后端没答上来」（sidecar 还没起来）也会让 `organizations` 保持 `[]`
    // ⇒ 重装后第一次启动必然误弹向导（用户以为数据丢了）。
    //
    // 现在判定收敛到 `runFirstRunProbe()`（onboarding/firstRunGate），
    // 由它自己那个 effect 触发（`[runFirstRunProbe, firstRunProbeNonce]`），
    // ⇒ 重试也能重跑。

    // Initialize Stage + Scene entities
    import('./store/slices/stageEntity.slice').then(({ fetchStage }) => {
      store.dispatch(fetchStage()).then(() => {
        const state = store.getState();
        const activeSceneId = state.stageEntity?.stage?.activeSceneId;
        import('./store/slices/scene.slice').then(({ fetchScene, fetchScenes }) => {
          if (activeSceneId) {
            store.dispatch(fetchScene(activeSceneId));
          } else {
            store.dispatch(fetchScenes());
          }
        }).catch((err: unknown) => console.warn('[Init] Failed to load scene:', err));
      }).catch((err: unknown) => console.warn('[Init] Failed to load stageEntity:', err));
    }).catch((err: unknown) => console.warn('[Init] Failed to load stageEntity.slice:', err));

    return () => {
      agentRouter.destroy();
    };
  }, [bootReady]);

  // Overlay window renders its own view
  if (window.location.pathname === '/overlay') {
    return (
      <Suspense fallback={<PanelLoadingFallback label="Loading Overlay..." />}>
        <Overlay />
      </Suspense>
    );
  }

  // ─────────────────────────────────────────────────────────────────
  // v1.0.33 / fix-33 —— **启动闸门分支**（取代 fix-29 的「服务未就绪」错误页）
  // ─────────────────────────────────────────────────────────────────
  //
  // ⭐ 用户实测（2026-10-26）：启动时弹出一整页红色报错，看着像应用坏了。
  //   而真相只是 **sidecar 还在启动**（Rust 在后台线程 spawn，窗口不等它）。
  //
  // ⇒ 现在：**只显示欢迎加载页，一直等到本地服务真的起来再放行**。
  //   · 没有「错误页」这个东西了；
  //   · 主壳层不挂（⇒ 一个请求都不发 ⇒ 不会有一堆失败日志）；
  //   · 服务侧真因（端口被占之类）显示在欢迎页的小字提示上，不藏。
  //
  // ⚠️ 必须排在 `if (showOnboarding)` **之前**：
  //   「闸门没过」⇒ 永远到不了向导分支（fix-29 的核心不变：
  //   「读不到」绝不能被当成「没有」⇒ 绝不误弹「创建组织」向导）。
  if (!bootReady) {
    return (
      <Suspense fallback={null}>
        {/* 兜底：万一 close bypass 被漏设，用户看到的应该是一个能点的弹窗，
            而不是「点右上角 X 完全没反应」（fix-06 踩过的坑）。
            注：正常路径走 setOnboardingCloseBypass(true) 直接关闭。 */}
        <CloseConfirmationDialog />
        <SplashScreen
          visible
          progress={progress}
          step={step}
          version={appVersion ?? undefined}
          hint={serviceError ?? undefined}
        />
      </Suspense>
    );
  }

  // Onboarding wizard for first launch
  if (showOnboarding) {
    return (
      <Suspense fallback={<PanelLoadingFallback label="Loading..." />}>
        {/* v1.0.32 plan 065 Δ21 — 回调 handler 必须在这条早返回分支里也挂。
            它原来只挂在下面的主壳层，于是首启向导期间登录 = 打开浏览器后
            token 永远回不来（loopback 事件没人监听），表现为「点了没反应」。
            向导里的「登录 / 注册」按钮依赖它把 token 落盘并广播
            `clawdao:account-session-changed`。 */}
        <DesktopAuthCallbackHandler
          onLoggedIn={handleAuthCallbackLoggedIn}
          onCloseLoginModal={handleCloseLoginModal}
        />
        <AppToastHost />
        <CrashNoticeHost />
        <ConfirmDialog />
        {/* 屏幕录制权限提示条（macOS 才有意义；其它平台自动隐藏）*/}
        <ScreenRecordingNoticeHost />
        {/* v1.0.33 fix-15 — 浏览器形态的目录浏览器宿主（首启向导分支也要挂，
            否则向导期间点「使用现有文件夹」永远没人回话）。 */}
        <DirectoryPickerHost />
        {/* v1.0.32 (fix-06) — 关闭确认弹窗**必须**在向导分支也挂。
            它原来只挂在下面的主壳层返回分支（:2418 附近），而这里是早返回
            分支 —— 于是首启期间 Rust 侧无条件 prevent_close() 拦下的关闭
            没有任何 UI 去回答，表现为「点右上角 X 完全没反应」，且因为
            closeConfirmation.activeCount 一直非 null，重复点会一直重复。
            弹窗走 AntD Modal portal（挂 document.body，z-index 天然高于
            页面），和这个分支里的向导不存在层级冲突。
            注：首启期间实际走的是 setOnboardingCloseBypass 直接关闭，
            挂它是为了兜底 —— 万一 bypass 被漏设，用户看到的也应该是
            一个能点的弹窗，而不是一个点了没反应的窗口。 */}
        <CloseConfirmationDialog />
        <OnboardingWizard
          onComplete={() => {
            // Mark first-run complete so the data-driven welcome tour
            // (audience.newUser) can fire once the main shell mounts.
            markOnboardingCompleted();
            setShowOnboarding(false);
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen bg-claude-bg">
      {/* ⭐ 批注（2026-12-13 十五次）—— **不再弹首启同意弹窗**（用户决定：与多数
          桌面客户端一致，装好即用；《用户协议》《隐私政策》全文在「关于」里随时可查，
          使用即视为同意）。遥测仍**默认关闭**（sidecar `telemetry/settings.ts`），
          只有你在设置 →「隐私与数据」主动打开开关才会采集与上传。 */}
      {/* v1.0.32 — 应用设置弹窗全局唯一 host。ChatInput 下拉齿轮 / ProjectsPage
         / Boss 页所有入口都通过 useProjectSettings() hook 打开这一个实例。 */}
      <ProjectSettingsHostProvider
        onSave={(input) => {
          // 保存行为跨入口统一：仅 dispatch Redux（避免与硬编码协议写
          // 蛮然出双口）。
          store.dispatch(updateProject(input));
        }}
      >
      {/* Splash / startup welcome — covers everything until first paint is ready.
          Stays mounted but hidden (opacity:0 + pointer-events:none) after fade-out.
          ⭐ v1.0.33 / fix-33：放行条件从 `isReady` 改成 `bootComplete`
          （= 本地服务已就绪 + 首启判定完成）⇒ 欢迎页不会提前掀开。 */}
      <SplashScreen
        visible={!bootComplete}
        progress={progress}
        step={step}
        version={appVersion ?? undefined}
        hint={serviceError ?? undefined}
      />

      {/* Screenshot overlay — area selection */}
      {screenshotMode === 'selecting' && (
        <ScreenshotOverlay
          onCapture={handleAreaCaptured}
          onCancel={handleCancelScreenshot}
        />
      )}

      {/* Vision analysis modal */}
      {screenshotMode === 'analyzing' && screenshotResult && (
        <VisionAnalysisModal
          screenshot={screenshotResult}
          onClose={handleCancelScreenshot}
          onSendToChat={(text) => {
            const state = store.getState();
            const activeSessionId = state.session.activeSessionId;
            if (activeSessionId) {
              store.dispatch(
                addMessage({
                  sessionId: activeSessionId,
                  message: {
                    id: generateId('msg-'),
                    role: 'user',
                    content: `[Screenshot Analysis]\n${text}`,
                    timestamp: new Date().toISOString(),
                  },
                })
              );
              setActiveView('sessions');
              handleCancelScreenshot();
            }
          }}
        />
      )}

      {/* Login Modal */}
      {loginModalOpen && (
        <AccountSessionModal
          session={accountSession}
          sessionResolved={accountSessionLoaded}
          onClose={() => setLoginModalOpen(false)}
          onOpenWebsite={() => openExternal('https://limschain.com')}
          onLoginWeb={handleLoginWeb}
          onRefresh={handleRefreshSession}
          onSwitchDao={handleSwitchDao}
        />
      )}
      {/* ponytail: 全屏挂在 App 根，自身无 UI，只监听 deep-link 事件。 */}
      <DesktopAuthCallbackHandler
        onLoggedIn={handleAuthCallbackLoggedIn}
        onCloseLoginModal={handleCloseLoginModal}
      />
      {/* ponytail 2026-10-10: `app:showToast` 的唯一消费者。登录成功/失败的
          提示全走这条事件，而它之前全仓没有监听方 —— 失败会被完全静默掉。 */}
      <AppToastHost />
      <CrashNoticeHost />
      <ConfirmDialog />
      {/* 屏幕录制权限提示条（macOS 才有意义；其它平台自动隐藏）*/}
      <ScreenRecordingNoticeHost />
      {/* v1.0.33 fix-15 — 浏览器形态的目录浏览器宿主。
          「选文件夹」在 web 形态没有原生 dialog，只能由这个宿主提供
          （走 gateway 的 list_directory 逐级浏览本机目录）。 */}
      <DirectoryPickerHost />

      {/* Feedback Modal */}
      {feedbackModalOpen && (
        <AccountFeedbackModal
          accountSession={accountSession}
          onClose={() => setFeedbackModalOpen(false)}
          onSubmit={handleSubmitFeedback}
        />
      )}

      {/* About Modal */}
      {aboutModalOpen && (
        <AboutModal
          currentVersion={appVersion}
          currentVersionError={appVersionError}
          isVersionLoading={!appVersionResolved}
          latestVersion={latestVersion}
          latestCheckState={latestCheckState}
          updateCheckError={updateCheckError}
          onCheckUpdate={handleRetryUpdate}
          onClose={() => setAboutModalOpen(false)}
          onOpenLink={openExternal}
        />
      )}

      {/* Update Dialog — driven by updateStatus state machine */}
      <AppUpdateDialog
        open={updateDialogOpen}
        onOpenChange={setUpdateDialogOpen}
        status={updateStatus}
        currentVersion={appVersion}
        onCheck={handleCheckUpdate}
        onDownload={handleDownloadUpdate}
        onInstall={handleInstallUpdate}
        onRetry={handleRetryUpdate}
        onSkip={handleSkipVersion}
        onOpenExternal={openExternal}
      />

      {/* Transient toast for silent-check failures. */}
      <UpdateToast
        open={showUpdateToast}
        message={
          updateStatus.state === 'error'
            ? formatUpdateErrorMessage(updateStatus.kind, updateStatus.message)
            : ''
        }
        onOpen={() => setUpdateDialogOpen(true)}
        onRetry={() => {
          setUpdateToastDismissed(true);
          void handleRetryUpdate();
        }}
        onDismiss={() => setUpdateToastDismissed(true)}
      />

      {/* 用户中心 / 我的权益 popup — replaces legacy 工作区交接 modal。
          Δ280：登录态改由弹窗自己读共享 hook（App 那份只在挂载/回调/切 DAO 时更新），
          登出走 App 唯一的出口 `handleClearAccount`（它同时清余额缓存，Δ164）。 */}
      {memberBenefitsOpen && (
        <MemberBenefitsModal
          onClose={() => setMemberBenefitsOpen(false)}
          onLogout={handleClearAccount}
        />
      )}

      {/* onboarding (plan TBD) — first-run "LLM not configured" guidance modal.
          Opened by the `clawdao:llm-required` event from any chat surface.
          Offers 登录/注册领 100 万 Token + 自带 API Key（复用同一个
          ApiProviderConfigForm）两条路径，另附文档 / 分步引导入口。 */}
      <LLMRequiredModal
        open={llmRequiredOpen}
        reason={llmRequiredReason}
        onClose={() => setLlmRequiredOpen(false)}
        // ⚠️ 未登录这一支：打开账号桥接弹窗（登录 / 注册入口）。
        //   先确保会话读到 —— 否则一个瞬时读取失败会让已登录用户在这里
        //   看到登录表单（实测截图就是这个现象）。
        onLogin={() => {
          setLlmRequiredOpen(false);
          void loadAccountSession().finally(() => setLoginModalOpen(true));
        }}
        // ⚠️ 已登录这一支：**必须走用户中心**（MemberBenefitsModal：
        //   剩余算力 / 额度明细 / 用量明细 / 会员版），
        //   而不是账号桥接弹窗（那是登录入口，里面是「退出 / 切 DAO / 网页登录」）。
        //   上一版把两者混用一个回调，已登录用户点「打开账号中心」拿到的是
        //   账号桥接弹窗 —— 组件就选错了，不是文案问题。
        onOpenUserCenter={() => {
          setLlmRequiredOpen(false);
          setMemberBenefitsOpen(true);
        }}
        // 2026-10-11：弹窗的推荐卡也必须登录感知，
        // 否则已登录用户仍被引导去「登录 / 注册领取 100 万 Token」（实测截图）。
        loggedIn={Boolean(accountSession)}
        // 余额 / 开关态**就地**交给弹窗，让它直接给出可执行动作，
        // 而不是把用户送去看一眼再自己决定。
        gatewayAvailable={officialQuotaAvailable}
        gatewayBalanceError={officialGatewayBalanceError}
        gatewayEnabled={officialGatewayEnabled}
        enablingGateway={enablingOfficialGateway}
        onEnableGateway={async () => {
          setEnablingOfficialGateway(true);
          try {
            await store.dispatch(setOfficialGatewayEnabled(true)).unwrap();
          } catch (err) {
            console.warn('[LLMRequiredModal] 开启官方算力失败', err);
          } finally {
            setEnablingOfficialGateway(false);
          }
        }}
        onOpenDocs={() => void openExternal(LLM_SETUP_DOC_URL)}
        onConfigured={() => {
          setLlmRequiredOpen(false);
          // The chat surface that emitted clawdao:llm-required will
          // re-poll on its own; nothing else to do here.
        }}
        onOpenGuide={() => {
          setLlmRequiredOpen(false);
          requestGuide('llm-setup');
        }}
      />

      {/* Plan 28 Stage 6 — one-time legacy ~/.clawdao/ data migration prompt.
          Modal backdrop is non-dismissable on click; the user must pick
          Migrate, Skip, or Retry so we don't accidentally nuke state. */}
      {legacyReport && (
        <LegacyDataMigrationDialog
          report={legacyReport}
          onResolve={(res) => {
            if (res.error) {
              console.warn('[App] legacy migration:', res.error);
            }
            setLegacyReport(null);
            // Re-detect to clear the cached Rust `clawdao_home()` if
            // migration succeeded — actually clawdao_home() re-evaluates
            // env + dirs every call, so no refresh needed; the next
            // `get_clawdao_home` invoke returns the new path.
          }}
        />
      )}

      {/* Sidebar */}
      <div
        data-testid="app-sidebar"
        className={`fixed left-0 top-0 bottom-0 bg-claude-surface border-r-[0.5px] border-claude-border/30 flex flex-col items-center py-4 z-10 transition-[width] ${
          sidebarCollapsed ? 'w-0 overflow-hidden border-r-0' : 'w-[72px]'
        }`}
      >
        <img src="/logo.svg" alt="亿检智能体" className="w-14 h-14 mb-4" />
        <nav className="flex flex-col gap-1">
          {[
            { key: 'stage' as ViewType, label: '老板', icon: ComputerDesktopIcon },
            // { key: 'employees' as ViewType, label: '员工', icon: UsersIcon },
            { key: 'sessions' as ViewType, label: '员工', icon: ChatBubbleLeftRightIcon },
            { key: 'taskCenter' as ViewType, label: '任务', icon: QueueListIcon },
            { key: 'files' as ViewType, label: '空间', icon: FolderOpenIcon },
            { key: 'capabilities' as ViewType, label: '能力', icon: Squares2X2Icon },
            { key: 'apps' as ViewType, label: t('app.tabApps'), icon: PuzzlePieceIcon },
            { key: 'discover' as ViewType, label: t('app.tabDiscover'), icon: GlobeAltIcon },
          ].map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.key;
            return (
              <button
                key={item.key}
                data-guide-id={`nav.${item.key}`}
                onClick={() => setActiveView(item.key)}
                className={`w-[60px] py-1.5 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors relative ${isActive
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
                  }`}
                title={item.label}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] leading-tight">{item.label}</span>
                {/* Running task badge —— ⭐ 2026-12-11：口径 = 任务中心「运行中」统计卡 */}
                {/* ⭐ fix-53 §8 —— 「任务」角标**不含派工**（派工是临时子回合，
                    混进来又会出现「角标有、列表空」）；派工的可见面是**老板页右栏任务 Tab**
                    与**员工 Tab 的对应任务会话**（后者的角标见下一段）。
                    ⭐ 但**托管承接单**算（它在任务中心列表里，本就属于执行任务）。 */}
                {item.key === 'taskCenter' && runningTasksCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface"
                    title={`${runningTasksCount} 个任务正在执行`}
                    data-testid="task-center-running-badge"
                  >
                    {runningTasksCount > 9 ? '9+' : runningTasksCount}
                  </span>
                )}
                {/* ponytail: v1.0.32 — two distinct red dots. The
                    「老板」tab dot is CEO-only (runningCeoCount);
                    the 「会话」tab dot is any-chat (runningAnyChatCount)
                    because that tab is the unified chat entry. See
                    the comment block above the counters for the full
                    cross-filter rationale. */}
                {/* ⭐ fix-52：从「小圆点」升级成「红色数字」—— 用户要求
                    「Tab 标签右上角红色数字」在所有进行中状态可见。 */}
                {item.key === 'stage' && runningCeoCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface"
                    title={`${runningCeoCount} 个 CEO 会话正在运行`}
                    data-testid="ceo-running-dot"
                  >
                    {runningCeoCount > 9 ? '9+' : runningCeoCount}
                  </span>
                )}
                {item.key === 'sessions' && employeeTabBadgeCount > 0 && (
                  <span
                    className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center shadow-lg ring-2 ring-claude-surface"
                    title={`${runningSessionPanelCount} 个会话 + ${runningDispatchCount} 个派工正在运行`}
                    data-testid="session-panel-running-dot"
                  >
                    {employeeTabBadgeCount > 9 ? '9+' : employeeTabBadgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="mt-auto px-1 py-2 flex flex-col gap-2">
          {/* ⭐ v1.0.35 / plan 127 —— ddn-hub 通知铃铛。
              位置 = 轨道底部、账号按钮之上（用户 2026-11-17 图2 标注处）；
              外链复用本文件已有的 `openExternal`（组件不碰 tauri plugin）。 */}
          <NotificationBell onOpenLink={openExternal} />
          {/* Account Menu */}
          <div className="relative">
            <button
              data-guide-id="account.menu"
              onClick={() => setAccountMenuOpen(!accountMenuOpen)}
              className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors overflow-hidden ${accountMenuOpen
                ? 'bg-claude-accent/10 text-claude-accent'
                : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
                }`}
              title="觉知岛"
            >
              {accountSession ? (
                <AccountAvatar
                  avatarUrl={accountSession.avatarUrl}
                  name={accountSession.displayName}
                  size="xl"
                />
              ) : (
                <UserIcon className="w-5 h-5" />
              )}
            </button>
            {/* v1.0.28 — passive update indicator on the account avatar.
                Click opens the update dialog AND closes the account menu
                if it's currently open, so the user lands on the dialog
                instead of seeing the dropdown obscure it. */}
            <UpdateIndicator
              status={updateStatus}
              onClick={() => {
                if (accountMenuOpen) setAccountMenuOpen(false);
                setUpdateDialogOpen(true);
              }}
            />
            {accountMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setAccountMenuOpen(false)}
                />
                <div className="absolute left-full bottom-0 ml-2 w-64 bg-claude-surface border border-claude-border rounded-lg shadow-xl z-50 py-1">
                  {accountSession ? (
                    // ponytail: v1.0.31+ Plan 063 — 登录态头部改为「身份信息 · 退出」并列，
                    // 而不是「退出登录」独占一行。displayName / daoName / roleLabel 三段
                    // 拼接，跟 AppAccountMenu 的 connectedContextSummary 同源；空段
                    // 自动 .filter(Boolean) 跳过（v1.0.31 之前 daoName 可能为空）。
                    <div className="w-full px-3 py-2 flex items-center justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <UserIcon className="w-4 h-4 shrink-0 text-claude-textSecondary" />
                        <span className="truncate text-claude-text" title={
                          [accountSession.displayName, accountSession.daoName, accountSession.roleLabel]
                            .filter(Boolean).join(' · ')
                        }>
                          {[accountSession.displayName, accountSession.daoName, accountSession.roleLabel]
                            .filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <button
                        onClick={() => { setAccountMenuOpen(false); handleClearAccount(); }}
                        className="shrink-0 px-2 py-0.5 rounded text-xs text-claude-textTertiary hover:bg-red-500/10 hover:text-red-600 transition-colors"
                        title="退出登录"
                      >
                        退出
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setAccountMenuOpen(false); setLoginModalOpen(true); }}
                      className="w-full px-3 py-2 flex items-center gap-2 text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
                    >
                      <UserIcon className="w-4 h-4" />
                      <span>登录账号</span>
                    </button>
                  )}
                  {/* 我的权益 entry — only shown when logged in (per brief
                      image 1: 未登录状态下隐藏整行；image 2: 登录态出现)。
                      `whitespace-nowrap` + `shrink-0` 防止额度标签 / arrow-link
                      文字竖排到 208px 宽的下拉框。

                      ⚠️ plan 065 Δ280 收尾（2026-10-10）：这里原来写死着
                      「终身版」+「剩 3516 天」。Δ280 把 `membershipService.ts`
                      里的那份假数据源删掉了，**却漏了这一份 JSX 副本** ——
                      而守卫 `membershipNumbersMustNotBeMocked.test.ts` 只钉了
                      service 与弹窗两个文件，从没扫过 App.tsx。
                      ⇒ 结果是：任何登录用户（含今天刚注册的用户）都在头像菜单里
                      看到一模一样的「终身版 / 剩 3516 天」，与他的真实状态**完全无关**。
                      这正是 Δ280 判定为「最坏形式」的那类谎报 —— 不是「读不到」，
                      是「假装读到了」，而且比它要删的那份还靠前一步（点自己头像即可见）。

                      现在这一格显示**唯一真实的那个数**：官方网关账本的剩余算力
                      （`/v1/balance`，与顶栏药丸、「我的权益」弹窗同源）。
                      读不到（`available === null`）时**整格不渲染** ——
                      按 Δ70「读不到 ≠ 0」，这里既不写 0 也不写 0 天，
                      留一个空的占位只会让人以为页面坏了。 */}
                  {accountSession && (
                    <button
                      onClick={() => { setAccountMenuOpen(false); setMemberBenefitsOpen(true); }}
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-sm hover:bg-claude-surfaceInset transition-colors"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                        {officialQuotaAvailable != null && (
                          <>
                            <span className="inline-flex shrink-0 items-center rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                              剩余算力 {formatQuota(officialQuotaAvailable)}
                            </span>
                            {officialQuotaExpiry && (
                              <span className="text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                                {formatExpiryDate(officialQuotaExpiry)} 到期
                              </span>
                            )}
                          </>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        <span className="text-[11px]">我的权益</span>
                        <ArrowRightIcon className="h-3.5 w-3.5" />
                      </span>
                    </button>
                  )}
                  <button
                    onClick={() => { setAccountMenuOpen(false); handleCheckUpdate(); }}
                    className={`w-full px-3 py-2 flex items-center gap-2 text-sm transition-colors ${
                      updateMenu.hasUpdate
                        ? 'bg-red-500/10 text-red-600 hover:bg-red-500/15 font-medium'
                        : 'text-claude-text hover:bg-claude-surfaceInset'
                    }`}
                  >
                    {updateMenu.hasUpdate ? (
                      <ArrowDownTrayIcon className="w-4 h-4" />
                    ) : (
                      // ⭐ 下载中 ⇒ 转圈 + 「正在下载 N%」——
                      //   让用户知道**后台还在下载**（用户实测：弹窗被点空白关掉后
                      //   界面毫无提示 ⇒ 他以为没在下载 ⇒ 又点一次「检查更新」
                      //   ⇒ 第二个下载 ⇒ 进度条乱跳）。
                      <ArrowPathIcon className={`w-4 h-4 ${updateMenu.busy ? 'animate-spin' : ''}`} />
                    )}
                    <span>{updateMenu.label}</span>
                    {updateMenu.hasUpdate && (
                      <span className="ml-auto w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                    )}
                  </button>
                  {/* ⭐ v1.0.37 / plan 157 —— 「快捷键」入口。
                      位置按用户 2026-11-27 截图 2 的标注：在「检查更新」之下、
                      「教程」之上。作用 = **方便查阅**（打开速查弹窗），
                      改键在「系统设置 › 快捷键」。 */}
                  <button
                    data-testid="account-menu-shortcuts"
                    onClick={() => { setAccountMenuOpen(false); setShortcutGuideOpen(true); }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
                  >
                    <CommandLineIcon className="w-4 h-4" />
                    <span>快捷键</span>
                  </button>
                  <button
                    onClick={() => { setAccountMenuOpen(false); openExternal('https://limschain.com/helps'); }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
                  >
                    <BookOpenIcon className="w-4 h-4" />
                    <span>教程</span>
                  </button>                  <button
                    onClick={() => { setAccountMenuOpen(false); setFeedbackModalOpen(true); }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
                  >
                    <ChatBubbleLeftEllipsisIcon className="w-4 h-4" />
                    <span>反馈</span>
                  </button>
                  <button
                    onClick={() => { setAccountMenuOpen(false); setAboutModalOpen(true); }}
                    className="w-full px-3 py-2 flex items-center gap-2 text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors"
                  >
                    <InformationCircleIcon className="w-4 h-4" />
                    <span>关于</span>
                  </button>
                  <div className="border-t border-claude-border my-1" />
                  {/* ⭐ v1.0.37 / plan 161 §7.6 —— 账号菜单**最底部**的 CID 行
                      （用户指定位置）。⛔ 不加解释性文案；⛔ 不放进「设置 → 更新」。 */}
                  <AccountClientIdRow />
                </div>
              </>
            )}
          </div>

          <button
            data-guide-id="nav.settings"
            onClick={() => setActiveView('settings')}
            className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors ${activeView === 'settings'
              ? 'bg-claude-accent/10 text-claude-accent'
              : 'hover:bg-claude-surfaceInset text-claude-textSecondary'
              }`}
            title="设置"
          >
            <Cog6ToothIcon className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className={`h-screen transition-[margin] ${sidebarCollapsed ? 'ml-0' : 'ml-16'}`}>
        {/* ⭐ v1.0.37 / plan 157 —— 侧栏收起后的「展开」入口
            （收起后侧栏本身看不见了 ⇒ 必须留一个能把它叫回来的按钮）。 */}
        {sidebarCollapsed && (
          <button
            data-testid="sidebar-expand"
            onClick={() => setSidebarCollapsed(false)}
            title="展开侧栏"
            aria-label="展开侧栏"
            className="fixed left-2 top-4 z-20 w-8 h-8 rounded-lg flex items-center justify-center text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
          >
            <Bars3BottomLeftIcon className="w-5 h-5" />
          </button>
        )}
        {/* v1.0.25 Plan 29 — light banner reminding user to configure a LLM
            provider. Replaces itself as soon as any api-category entry is
            enabled (selector above). Clicking 立即配置 jumps to settings
            where the user can open the "模型" tab to add a provider. */}
        {showModelSetupBanner && (
          <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-2 flex items-center gap-3 text-sm">
            <span className="text-amber-600 font-medium">⚠ 还没配置大模型</span>
            <span className="text-claude-textSecondary">员工无法响应你的消息</span>
            <button
              onClick={() => setActiveView('settings')}
              className="ml-auto px-3 py-1 bg-amber-500 text-white rounded text-xs font-medium hover:opacity-90"
            >
              立即配置 →
            </button>
            <span className="text-claude-textTertiary text-xs">（设置 → 模型管理）</span>
          </div>
        )}
        {activeView === 'stage' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Stage..." />}>
            <AppDockLayout
              route="stage"
              appTabs={appTabs}
              activeAppTabId={activeTabId}
              onSwitchAppTab={setActiveTabId}
              onCloseAppTab={handleCloseAppTab}
              onOpenAppTab={handleOpenAppInline}
              onReplaceCurrentTab={handleReplaceCurrentTab}
              onNavigateApps={() => window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'))}
            >
              <MainStage
                appTabs={appTabs}
                activeAppTabId={activeTabId}
                onSwitchAppTab={setActiveTabId}
                onCloseAppTab={handleCloseAppTab}
                onOpenAppTab={handleOpenAppInline}
              />
            </AppDockLayout>
          </Suspense>
        )}
        {/* ponytail: 'taskCenter' was missing — sidebar button set activeView but no branch rendered, hence blank page */}
        {activeView === 'taskCenter' && <TaskCenterPanel />}
        {activeView === 'employees' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Employees..." />}>
            <EmployeeTab />
          </Suspense>
        )}
        {activeView === 'sessions' && (
          <AppDockLayout
            route="sessions"
            appTabs={appTabs}
            activeAppTabId={activeTabId}
            onSwitchAppTab={setActiveTabId}
            onCloseAppTab={handleCloseAppTab}
            onOpenAppTab={handleOpenAppInline}
            onReplaceCurrentTab={handleReplaceCurrentTab}
            onNavigateApps={() => window.dispatchEvent(new CustomEvent('clawdao-navigate-apps'))}
          >
            <SessionPanel />
          </AppDockLayout>
        )}

        {activeView === 'capabilities' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Capabilities..." />}>
            <CapabilitiesPage />
          </Suspense>
        )}

        {/* ⭐ v1.0.41 / plan 204 —— 「去发布」独立页面（非弹窗、非 iframe） */}
        {activeView === 'publish' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Publish..." />}>
            <UnifiedPublishPage onBack={() => setActiveView('capabilities')} />
          </Suspense>
        )}

        {activeView === 'files' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Files..." />}>
            <FileManager />
          </Suspense>
        )}
        {activeView === 'apps' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Apps..." />}>
            <AppsPage />
          </Suspense>
        )}
        {activeView === 'discover' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Discover..." />}>
            <DiscoverTab onInstall={() => { /* ponytail: PR-D 安装在 DDN-Hub 内部完成，桌面侧不再处理 */ }} />
          </Suspense>
        )}
        {activeView === 'appBrowser' && (
          <AppBrowserTabs
            tabs={appTabs}
            activeTabId={activeTabId}
            onSwitchTab={setActiveTabId}
            onCloseTab={handleCloseAppTab}
          />
        )}
        {activeView === 'settings' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Settings..." />}>
            <SettingsPanel />
          </Suspense>
        )}
        {activeView === 'fireworks' && (
          <Suspense fallback={<PanelLoadingFallback label="Loading Fireworks..." />}>
            <FireworksGame />
          </Suspense>
        )}
      </div>

      {/* v1.0.37 / plan 157 — 右键菜单宿主（ContextMenuHost）提到 main.tsx
          （Provider 内、App 外）这里不再挂（避免 double-mount）。
          菜单内容由各页面注册 ⇒ 每个 Tab 都有自己的右键菜单。 */}
      {/* ⭐ v1.0.37 / plan 157 —— 快捷键速查弹窗（账号菜单「快捷键」入口）。 */}
      <ShortcutGuideModal open={shortcutGuideOpen} onClose={() => setShortcutGuideOpen(false)} />
      {/* v1.0.26 — 安全审批弹窗（plan 32 §6.2）：订阅 approvalSlice。 */}
      <ApprovalDialog />
      {/* v1.0.29 (plan 045) — graceful close 3-option dialog. Subscribes
          to `closeConfirmation` slice; renders only when there are
          in-flight chat tasks. See lifecycle/window-close.ts for the
          handshake + lifecycle/CloseConfirmationDialog.tsx for the UI. */}
      <CloseConfirmationDialog />
      {/* v1.0.27 — Plan 36: clawdao:// deep link 全局监听（ddn-hub 应用市场唤起） */}
      <MarketplaceInstallHandler />
      {/* v1.0.32 / plan 069: 市场 → 本地里**非应用**那 5 类（提示词/数字员工/
          组织模板/技能/MCP）的落地通道。与上面那个互不重叠 ——
          上面只管 app（下载目录 + 注册为应用），这里管「不是目录」的那些。 */}
      <MarketplaceImportHandler />
      {/* onboarding (plan TBD) — data-driven step-by-step guide host.
          Reads src/onboarding/tours/*.json (ddn-hub shape). Auto mode
          runs the first-run welcome tour once (audience.newUser);
          manual mode is triggered by requestGuide('llm-setup') from the
          LLM setup modal. antd Tour is already bundled via antd 6 — no
          new runtime dependency. */}
      <OnboardingGuideHost
        pagePath={`/${activeView}`}
        appVersion={appVersion}
        ready={isReady}
        loggedIn={Boolean(accountSession)}
        onNavigate={(path) => {
          // Tour-driven navigation between routes / settings tabs.
          if (path.startsWith('/settings/')) {
            setActiveView('settings');
            store.dispatch(setActiveTab(path.replace('/settings/', '') as never));
          } else if (path === '/sessions' || path === '/stage' || path === '/tools') {
            setActiveView(path.replace('/', '') as never);
          }
        }}
      />
      {/* Plan 047 W10 — ask_user_question 决策点 Modal。挂在 App 根，
          内部用 createPortal 到 body + 监听 askQuestion slice，无副作用，
          不影响 layout。 */}
      <AskUserQuestionModal />
      <SelectOrgModal />
      </ProjectSettingsHostProvider>
    </div>
  );
};

export default App;
