import { configureStore, type Middleware } from '@reduxjs/toolkit';
import agentHubReducer from './agentHubSlice';
import agentRuntimeReducer from './agentRuntimeSlice';
import settingsReducer from './settingsSlice';
import sessionReducer from './sessionSlice';

// Unified daoBus slice (replaces both airiBus and airiBusIntegration)
import daoBusReducer from './slices/unified/daoBusSlice';

import modelReducer from './modelSlice';
// v1.0.32 / plan 065 Δ9 — official-gateway UI state (balance only)
import officialGatewayReducer from './officialGatewaySlice';
import { registerBalanceErrorSink } from './officialGatewayThunks';
import { balanceErrorRecorded } from './officialGatewaySlice';
import aigcReducer from './aigcSlice';
import marketplaceReducer from './marketplaceSlice';
import taskReducer from './taskSlice';
import realAvatarReducer from './realAvatarSlice';
import knowledgeBaseReducer from './knowledgeBaseSlice';

// v2 slices
import employeeReducer from './slices/employee.slice';
import orgReducer from './slices/org.slice';
import stageRuntimeReducer from './slices/stage.slice';
import turnReducer from './slices/turn.slice';
import capabilityReducer from './slices/capability.slice';
import ceoChatReducer from './slices/ceoChat.slice';
// plan 039 (v1.0.29) — caches `GET /api/employee/:id/tools` per
// employee so the CEO 老板页's "extension tools" badge renders
// without an HTTP round-trip per mount. See
// `slices/sessionToolsSlice.ts` for the cache contract.
import sessionToolsReducer from './slices/sessionToolsSlice';
// v1.0.28-pi plan 20 stage 1 — unified session slice. Gated behind
// `CLAWDAO_CHAT_UNIFIED=1`; legacy slices (ceoChat / session / turn)
// remain the source of truth until stage 5 retires them.
import chatSessionReducer, {
  compactPersistedChatSessionStorage,
  persistChatSession,
  type ChatSessionStateData,
} from './slices/chatSession.slice';
// v1.0.33 / fix-35 —— chatSession 持久化的调度器（脏检查 + 防抖 + flush）。
// 单独成模块是为了**可测**：store/index.ts 一 import 就会建整棵 store。
import { createChatSessionPersistScheduler } from './chatSessionPersistence';
// v1.0.37 / plan 150 —— **系统设置落盘的唯一调度处**（脏检查 + 防抖 + flush）。
// ⭐ 为什么必须有它：`updateSettings` 只改 redux，落盘全靠各页面自己记得调
//   `saveSettings` ⇒ 实测漏了 15 个页面（本机 `app_settings.voice` 至今是 `{}`）。
//   ⇒ 收敛成「谁改设置谁自动落盘」，页面不再需要（也不应该）各自落盘。
import {
  createSettingsPersistScheduler,
  emitSettingsSaved,
  isSettingsWriterWindow,
} from './settingsPersistence';
import { saveSettings } from '../services/settings';
import taskQueueReducer, { taskQueueMiddleware } from './slices/taskQueue.slice';
// ⭐ v1.0.33 / fix-52 —— 派工列表（sidecar 事件投影，只展示不执行）
import { dispatchReducer } from './slices/dispatch.slice';
// ⭐ v1.0.34 / plan 112 —— 待唤醒的派工回报（+ 自动续跑链深）。
import { dispatchWakeReducer } from './slices/dispatchWake.slice';
import taskHistoryReducer, { taskHistoryMiddleware } from './slices/taskHistory.slice';
import sceneReducer from './slices/scene.slice';
import stageEntityReducer from './slices/stageEntity.slice';
import fileReducer from './slices/file.slice';
import artifactReducer from './slices/artifact.slice';
import ttsHistoryReducer from './slices/ttsHistory.slice';
import imGatewayReducer from './imGatewaySlice';
import agentPresetReducer from './slices/agentPreset.slice';
import orgEditorReducer from './slices/orgEditor.slice';
import teamRuntimeReducer from './slices/teamRuntime.slice';
import teamRuntimeMiddleware from './middleware/teamRuntime.middleware';
import voiceLibraryReducer from './slices/voiceLibrary.slice';
import delegationChainReducer from '../features/delegation-chain/store/delegationSlice';
import presetLibraryReducer from '../features/preset-library/store/presetLibrarySlice';
import taskCenterReducer from '../features/task-center/taskCenter.slice';
import providerReducer, { hydrateProvider, persistProviderSelection } from './slices/providerSlice';
import projectReducer from './slices/project.slice';
import goalReducer, { ensureGoalServiceListener } from './slices/goalSlice';
import planReducer from './slices/planSlice';
import askQuestionReducer from './slices/askQuestion.slice';
import { selectOrgReducer } from './slices/selectOrg.slice';
import tokenUsageReducer from './slices/tokenUsage.slice';
// v1.0.33 / plan 074 W4 — 停滞看门狗的前端状态（按会话）
import stallHintReducer from './slices/stallHint.slice';
import securityReducer from './slices/securitySlice';
import approvalReducer from './slices/approvalSlice';
import { closeConfirmationReducer } from './slices/closeConfirmation.slice';
// v1.0.29 (fix-01 / ADR-039) — App Right Dock state machine. Drives
// the 4-tab dock column shared by stage and session-panel routes.
// See store/slices/appDock.slice.ts and
// docs/adr/039-boss-app-right-dock.md.
import { appDockReducer } from './slices/appDock.slice';
// v1.0.29 (plan 045) Day 4 P1 — per-topic "last seen event"
// mirror. The agent-events singleton records every dispatched
// event here so SessionStatusBadge can render the `thinking`
// 5th state (purple breathing dot) without each badge hooking
// the singleton directly.
import { agentEventsReducer } from './slices/agentEvents.slice';
import { auditLog } from '../services/security/audit-log';
import {
  CEO_CHAT_PERSIST_KEY,
  migrateCeoChatArchive,
} from './slices/ceoChat.archive';
import type { SecurityMode } from '@clawdao/shared-types';

/**
 * 循环依赖兜底：store ← taskQueue.slice ← piRuntimeManager ← pi.ts → skillRegistry
 * 会在模块加载期让某些 middleware 还是 undefined。
 *
 * ⚠️ plan 065 Δ100：**只在建 store 时被调用一次**，不是「每次 dispatch 重新解析」。
 *   （原注释写的是 "Re-read on each dispatch"，代码并没有那样做。）
 *   ⇒ 兜底**只对"建 store 那一刻恰好还没解析好"有效**；
 *   如果那一刻真的没解析好，那个中间件会**永久静默变成 no-op**：
 *   任务队列整个不再执行。
 *
 * ⚠️ plan 065 Δ101：兜底**不再是无声的**。原来它只 `return` 一个 no-op，
 *   症状是「任务全都不执行、零报错」—— 最难排查的一类故障。
 *   现在打一条 `console.warn`，**带中间件名字**，让人能直接定位。
 *
 *   为什么是 `console.warn` 而不是 `throw`：
 *   `throw` 更彻底，但**会让当前能启动的应用起不来** ——
 *   而这条兜底存在的意义恰恰是「容忍这一刻还没解析好」。
 *   改行为属于产品取舍（待拍板）；**加可见性不是**，所以本轮只做后者。
 *
 * 提成具名导出是为了**可测**：`storeMiddlewareWiring.test.ts` 直接断言
 * 「一个真中间件原样穿过、不被替换」，否则这条兜底本身就成了盲区。
 */
export const resolveMiddleware = (mw: unknown, label = 'unknown'): Middleware => {
  if (typeof mw === 'function') return mw as Middleware;
  // ⚠️ 不抛错（见上），但**必须留痕**。
  //   `label` 只进文案，不含任何凭证/用户数据。
  console.warn(
    `[store] ⚠️ 中间件「${label}」在 store 创建时尚未解析（typeof=${typeof mw}），`
    + '已降级为 no-op。若它本该生效，对应功能会**静默失效**'
    + '（典型症状：任务不再执行、无任何报错）。',
  );
  return (() => (next) => (action) => next(action)) as Middleware;
};

export const store = configureStore({
  reducer: {
    agentHub: agentHubReducer,
    agentRuntime: agentRuntimeReducer,
    settings: settingsReducer,
    session: sessionReducer,
    daoBus: daoBusReducer,

    model: modelReducer,
    officialGateway: officialGatewayReducer,
    aigc: aigcReducer,
    marketplace: marketplaceReducer,
    task: taskReducer,
    realAvatar: realAvatarReducer,
    knowledgeBase: knowledgeBaseReducer,

    // v2 reducers
    employee: employeeReducer,
    org: orgReducer,
    agentPreset: agentPresetReducer,
    orgEditor: orgEditorReducer,
    teamRuntime: teamRuntimeReducer,
    stageRuntime: stageRuntimeReducer,
    scene: sceneReducer,
    stageEntity: stageEntityReducer,
    turn: turnReducer,
    capability: capabilityReducer,
    ceoChat: ceoChatReducer,
    // plan 039 — `GET /api/employee/:id/tools` cache, keyed by
    // employeeId. See `slices/sessionToolsSlice.ts`.
    sessionTools: sessionToolsReducer,
    taskQueue: taskQueueReducer,
    dispatch: dispatchReducer,
    // ⭐ v1.0.34 / plan 112 —— 待唤醒的派工回报（+ 自动续跑链深）。
    //   派工是异步的 ⇒ 回报到达时没有回合在跑 ⇒ 由它驱动「自动续跑」。
    dispatchWake: dispatchWakeReducer,
    imGateway: imGatewayReducer,
    file: fileReducer,
    artifact: artifactReducer,
    voiceLibrary: voiceLibraryReducer,
    ttsHistory: ttsHistoryReducer,
    delegationChain: delegationChainReducer,
    presetLibrary: presetLibraryReducer,
    taskCenter: taskCenterReducer,
    taskHistory: taskHistoryReducer,
    project: projectReducer,
    provider: providerReducer,
    // v1.0.26 — Goal System（plan 29）：镜像 Rust session_goals 状态
    goal: goalReducer,
    // v1.0.26 — Todo List（plan 30）：随消息流存在，不持久化（TDL-2）
    plan: planReducer,
    // v1.0.29.47 (plan 047 W9) — ask_user_question Modal 队列;
    // 不持久化（队列是 in-flight 状态，reload 后清空即可；sidecar
    // 端 5min 超时兜底，丢问题不破坏 turn）。
    askQuestion: askQuestionReducer,
    selectOrg: selectOrgReducer,
    tokenUsage: tokenUsageReducer,
    // v1.0.33 / plan 074 W4 — 停滞提示（不持久化：reload 后本来就该重新判定）
    stallHint: stallHintReducer,
    // v1.0.26 — 安全管控（plan 32）：三档模式 + 自定义规则，localStorage 持久化
    security: securityReducer,
    // v1.0.26 — 安全管控 — 审批弹窗状态（plan 32 §6.2）
    approval: approvalReducer,
    // v1.0.29 (plan 045) — graceful-close 弹窗状态。Rust
    // `lifecycle::confirm_close_window` 配合：用户在主窗口点 X
    // → Rust 拦截 + emit `app://close-requested` → 前端查
    // chatTaskRegistry.activeCount() → 弹 3 选项确认。
    closeConfirmation: closeConfirmationReducer,
    // v1.0.29 (fix-01 / ADR-039) — App Right Dock. `open` is always
    // false on app start (plan §4.2); `width` is persisted to
    // localStorage below.
    appDock: appDockReducer,
    // v1.0.29 (plan 045) Day 4 P1 — per-topic "last seen event"
    // mirror. See store/slices/agentEvents.slice.ts.
    agentEvents: agentEventsReducer,
    // v1.0.28-pi plan 20 stage 1 — unified session slice. Always
    // registered (zero-cost when unused); the `CLAWDAO_CHAT_UNIFIED`
    // flag in chatSession.slice controls whether consumers read from
    // it. The legacy `ceoChat` / `session` / `turn` slices remain
    // until stage 5 retires them.
    chatSession: chatSessionReducer,
  },
  middleware: (getDefaultMiddleware) => {
    // 见 `resolveMiddleware` 的注释：这是循环依赖兜底，且**只在建 store 时跑一次**。
    return getDefaultMiddleware().concat(
      resolveMiddleware(taskQueueMiddleware, 'taskQueueMiddleware'),
      resolveMiddleware(teamRuntimeMiddleware, 'teamRuntimeMiddleware'),
      resolveMiddleware(taskHistoryMiddleware, 'taskHistoryMiddleware'),
    );
  },


});

/**
 * 把「余额读取失败的具体原因」接进 store（2026-11）。
 *
 * 为什么放在 store 这里：thunk 里不能直接 dispatch（它自己就是这个 action），
 * 而 slice 的 `fulfilled`/`rejected` 只看得到 `null`/异常，看不到
 * 「HTTP 503」「JSON 解析失败」这类**具体**原因 ——
 * 那些是在 thunk 内部按分支记下来的，只能经由一个 sink 回流。
 */
registerBalanceErrorSink((reason) => {
  store.dispatch(balanceErrorRecorded(reason));
});

// v1.0.27 v7.4 — GoalService → Redux 同步监听（startup 一次性注册）
ensureGoalServiceListener(store.dispatch);

// ── CEO chat boot-time auto-archive (v1.0.30, plan 048 W7) ────────────────
// Plan 048 W6 retired the PERSIST_KEY writer, but the legacy blob is still
// in localStorage from every pre-W6 user. The 26 MB worst case is a CEO
// session with a single ~1.2 MB screenshot (base64 inflates to ~1.6 MB and
// the slice serializes every message verbatim) — that alone tips the 5 MB
// macOS WebKit quota. Once the quota is full, every subsequent setItem
// (project store on create/update, audit log, etc.) throws
// QuotaExceededError and the *sync* write stalls the main thread for
// several seconds, blocking the splash `setIsReady(1500ms)` path. The
// 8s fallback dismisses the splash but the user is left staring at a
// half-rendered shell with no error surface.
//
// The fix: on first store init, if the legacy PERSIST_KEY payload is
// bigger than 1 MB (a single screenshot already clears that), call the
// existing migrateCeoChatArchive() to slim it into ARCHIVE_KEY and
// drop PERSIST_KEY. The archive write uses the same Settings → Data
// "Archive CEO history" flow, so the user can still recover the slim
// history via "Restore from archive" if they want. New ceoChat code
// does not read PERSIST_KEY, so dropping it is non-destructive from
// the live app's perspective.
//
// Run as a `setTimeout(0)` so this happens AFTER the React tree's first
// render commits — we don't want to fight the splash 1500ms path. The
// main goal is just to free the quota before any user action triggers
// a setItem (open a project, toggle pin, etc.).
if (typeof window !== 'undefined' && window.localStorage) {
  setTimeout(() => {
    try {
      const raw = window.localStorage.getItem(CEO_CHAT_PERSIST_KEY);
      if (!raw) return;
      const sizeBytes = raw.length;
      // 1 MB threshold: a single 700 KB base64 screenshot already
      // clears it. Anything below the threshold is left alone — small
      // sessions are harmless and the user might still be using the
      // legacy "Restore from archive" flow.
      if (sizeBytes < 1_000_000) return;
      console.log(
        `[store.boot] auto-archive ceoChat PERSIST_KEY (${(sizeBytes / 1024 / 1024).toFixed(1)} MB)`,
      );
      const r = migrateCeoChatArchive(window.localStorage);
      if (r) {
        console.log(
          `[store.boot] ceoChat archive: ${r.sessionCount} sessions, ` +
            `${(r.originalBytes / 1024 / 1024).toFixed(1)} MB → ` +
            `${(r.archivedBytes / 1024 / 1024).toFixed(1)} MB ` +
            `(saved ${(r.savedBytes / 1024 / 1024).toFixed(1)} MB)`,
        );
      }
    } catch (err) {
      // Best-effort. If even the read throws (Safari private mode),
      // we silently degrade — the user will just hit the quota error
      // again on their first setItem and the existing try/catch
      // wrappers will still swallow it.
      console.warn('[store.boot] ceoChat auto-archive failed:', err);
    }
  }, 0);
}

// ── CEO chat persistence ─────────────────────────────────────────────────
// v2.16 — keep CEO chat history across reloads. We subscribe to the store
// and write the ceoChat slice to localStorage on every change. The slice
// Plan 048 W6 — CEO localStorage persistence removed. The 26MB poll was
// caused by this subscribe writing the full state on every dispatch.
// CEO now reads from the unified chatSession slice (which has its own
// debounced persistence below) and from the sidecar JSONL (W3 auto-
// compact). localStorage is no longer touched for ceoChat.

// ── chatSession persistence ──────────────────────────────────────────────
// v1.0.24+ bug 004/005 fix — keep unified session data across reloads.
//
// v1.0.33 / fix-35 —— 这里原来有两条**互相矛盾**的规则：
//   · 「有 execSteps ⇒ 每次 dispatch 立即写整包」（bug 020 修数据丢失）
//   · 「否则 1s 防抖」
// 前者是现场卡死的直接原因：安装版 localStorage 里那条值 **3.6 MB**，
// 每个 Redux action（一个 CEO 回合几十上百个）都同步 stringify + setItem
// ⇒ 主线程被占满 ⇒ 「发消息就卡死 / 点按钮长时间无响应」。
//
// 现在把调度拆到 `store/chatSessionPersistence.ts`：
//   ① 脏检查（切片引用未变 ⇒ 一次序列化都不做；CEO 回合因此零写盘）
//   ② 300 ms 尾部防抖（真有变化也只写一次）
//   ③ pagehide / beforeunload / 页面隐藏时**立即 flush** ⇒ 不丢 execSteps
// 体积由 `persistChatSession` 内部的投影兜底（每会话 ≤ 200 步、全局 ≤ 400 步、
// 单条 output ≤ 1 KB），现场量级 1.8 MB → ~0.3 MB。
const chatSessionPersistence = createChatSessionPersistScheduler<ChatSessionStateData>({
  getState: () => (store.getState() as any).chatSession as ChatSessionStateData | undefined,
  persist: (state) => persistChatSession(state),
});

store.subscribe(chatSessionPersistence.notify);

if (typeof window !== 'undefined') {
  // 关窗 / 刷新 / 切后台都要把尾部变更落盘 —— 这是「不丢 execSteps」的兜底，
  // 也是为什么防抖窗口可以安全地收到 300 ms。
  window.addEventListener('pagehide', chatSessionPersistence.flush);
  window.addEventListener('beforeunload', chatSessionPersistence.flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') chatSessionPersistence.flush();
  });

  // 启动一次性压缩：历史版本写下的 1.8 MB 大包不会自己消失，而它会占着
  // ~5 MB 配额（同一 origin 的 audit log / projects / 草稿都会跟着写失败）。
  setTimeout(() => {
    try {
      const result = compactPersistedChatSessionStorage((store.getState() as any).chatSession);
      if (result) {
        console.log(
          `[chatSession] compacted persisted cache: ` +
            `${(result.before / 1024).toFixed(0)} KB → ${(result.after / 1024).toFixed(0)} KB`,
        );
      }
    } catch (err) {
      console.warn('[chatSession] boot compaction failed:', err);
    }
  }, 1500);
}

// ── settings persistence ──────────────────────────────────────────────────
// v1.0.37 / plan 150 —— **系统设置的唯一落盘出口**。
//
// 现场：设置页改完离开就丢（本机 `app_settings.voice` 实测就是 `{}`）。
// 根因：`updateSettings` 只改 redux；落盘要各页面自己记得调 `saveSettings`
// ⇒ 实测漏了 15 个页面。⇒ 这里收敛成**一个机制**：
//   谁改了设置 ⇒ 脏检查命中 ⇒ 300ms 防抖 ⇒ 落盘整个**合并后**的设置对象。
//
// ⭐ 落的是 `getState()` 出来的**最新合并对象**，绝不用 action payload
//   （payload 是 `Partial` ⇒ 落下去会把其它字段清空）。
//
// ⚠️ **只有主窗口落盘**：浮窗（`/overlay`）是独立 webview ⇒ 独立 Redux store
//   ⇒ 它的设置是**启动时的旧快照** ⇒ 它落盘会把主窗口的新设置覆盖回去。
if (typeof window !== 'undefined' && isSettingsWriterWindow(window.location.pathname)) {
  const settingsPersistence = createSettingsPersistScheduler({
    getState: () => (store.getState() as any).settings?.settings,
    persist: (state) => {
      void saveSettings(state);
    },
    onSaved: () => emitSettingsSaved(),
  });

  store.subscribe(settingsPersistence.notify);

  // 关窗 / 刷新 / 切后台都要把尾部变更落盘 —— 这是「改完立刻关窗也不丢」的兜底，
  // 也是为什么防抖窗口可以安全地收到 300 ms。
  window.addEventListener('pagehide', settingsPersistence.flush);
  window.addEventListener('beforeunload', settingsPersistence.flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') settingsPersistence.flush();
  });
}

// v1.0.26 — Security mode change audit (plan 32 §12)
if (typeof window !== 'undefined') {
  let lastMode: SecurityMode | null = null;
  store.subscribe(() => {
    const mode = (store.getState() as { security?: { mode?: SecurityMode } }).security?.mode;
    if (mode && lastMode !== null && mode !== lastMode) {
      auditLog.record({
        type: 'mode_change',
        subject: lastMode + ' -> ' + mode,
        decision: 'changed',
        justification: 'user switched mode in security settings',
      });
    }
    lastMode = mode ?? null;
  });
}

// v1.0.29 (fix-01 / ADR-039) — App Right Dock width persistence.
// `open` deliberately NOT persisted (plan §4.2: app always starts
// collapsed). Width is debounced to avoid hammering localStorage
// during drag-resize (the user can drag continuously for seconds).
const APP_DOCK_WIDTH_KEY = 'clawdao:appDock:width';
if (typeof window !== 'undefined') {
  // Hydrate width on boot (always force `open=false` so a previous
  // session's expanded state never bleeds into a fresh launch).
  try {
    const raw = window.localStorage.getItem(APP_DOCK_WIDTH_KEY);
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    if (Number.isFinite(parsed)) {
      const width = Math.max(280, Math.min(720, parsed));
      if ((store.getState() as any).appDock?.width !== width) {
        store.dispatch({ type: 'appDock/setWidth', payload: width });
      }
    }
  } catch {
    /* localStorage may be disabled (private mode); fall back to default. */
  }

  let _appDockWidthTimer: ReturnType<typeof setTimeout> | null = null;
  let _lastPersistedDockWidth: number | null = null;
  store.subscribe(() => {
    const dock = (store.getState() as any).appDock;
    if (!dock) return;
    const width: number = dock.width;
    if (width === _lastPersistedDockWidth) return;
    if (_appDockWidthTimer) clearTimeout(_appDockWidthTimer);
    _appDockWidthTimer = setTimeout(() => {
      _appDockWidthTimer = null;
      try {
        window.localStorage.setItem(APP_DOCK_WIDTH_KEY, String(width));
        _lastPersistedDockWidth = width;
      } catch {
        /* swallow */
      }
    }, 200);
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RootState = { [key: string]: any };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AppDispatch = any;
