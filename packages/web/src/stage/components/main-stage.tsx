import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectIsRecording,
  selectIsLive,
  selectIsExpanded,
  selectIsChatExpanded,
  selectIsStageOpen,
} from '../../store/slices/stage.slice';
import {
  selectStageMode,
  setStageMode,
} from '../../store/slices/stageEntity.slice';
import { CeoChat } from './ceo-chat';
import { SpotlightArea } from './spotlight-area';
import { RightPanel } from './right-panel';
import { ControlBar } from './control-bar';
import { LiveControlBar } from './live-control-bar';
import { SubtitleBar } from './subtitle-bar';
import { OrgSwitcher } from './OrgSwitcher';
import { CharacterSettingsModal } from './CharacterSettingsModal';
// AppTab type is shared with App.tsx's appTabs state.
import { StageVoiceProvider } from '../context/StageVoiceContext';
// ponytail: v1.0.34 — startTaskProcessor/stopTaskProcessor moved
// to App.tsx (App-scoped, not view-scoped). Removing the import +
// the lifecycle useEffect below so the polling loop keeps running
// when the user navigates away from the stage view.
import { selectSpotlightEmployee } from '../../store/slices/employee.slice';
import {
  listenToGatewayEvents,
  listGatewayStatuses,
  stopListeningToGatewayEvents,
} from '../../store/imGatewaySlice';
// (W1 — previewMode / project path resolution moved into the
// App Right Dock's `useBoundAppForDock` hook in W2. The legacy
// "auto-set rootPath / currentPath on the boss folder button"
// side effect was removed; it polluted the file-scope state
// shared with the dedicated files view, see ADR-039 §C3.)
import { IM_PLATFORM_CONFIGS } from './ImSettingsTab';
// v1.0.29 (fix-01 / ADR-039) — App Right Dock toggle. Replaces
// the legacy "浏览器 / 文件夹" two-button bar (R2).
import { DockToggleButton } from '../../components/app-dock/DockToggleButton';
import { SessionColumnShell } from '../../components/SessionListShell/SessionColumnShell';
import GuideHelpButton from '../../components/onboarding/GuideHelpButton';
import type { AppTab } from './BossPreviewPanel';
import type { StageMode, IMChannel, IMChannelType } from '@clawdao/shared-types';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../features/contextMenu/editOps';

const SCENE_OPTIONS: { value: StageMode; label: string }[] = [
  { value: 'chat', label: 'Chat' },
  { value: 'live', label: 'Live' },
  { value: 'dev', label: 'Dev' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'focus', label: 'Focus' },
];

/**
 * plan 098 W5 —— 老板页顶部 IM 状态徽标。
 *
 * 旧实现只是文字 `<span>`：用户看得到「飞书」，却点不开、改不了。
 * 现在每个徽标都是按钮 ⇒ 直接打开该员工的「员工设置 → IM」并定位平台。
 */
const ImStatusBar: React.FC<{
  onOpenIm: (employeeId: string, platform?: IMChannelType) => void;
}> = ({ onOpenIm }) => {
  const dispatch = useAppDispatch();
  useEffect(() => {
    // plan 098 W5 — 徽标要显示**运行时**状态（不是持久化的旧 status）。
    void listenToGatewayEvents(dispatch);
    dispatch(listGatewayStatuses());
    return () => stopListeningToGatewayEvents();
  }, [dispatch]);

  const gatewayStatuses = useAppSelector(
    (state: { imGateway?: { statuses?: Record<string, { status?: string }> } }) =>
      state.imGateway?.statuses,
  );
  const spotlightEmployee = useAppSelector(selectSpotlightEmployee);
  const activeEmployee = useAppSelector((state: { employee: { activeEmployeeId: string | null; items: Array<EmployeeLike> } }) => {
    const id = state.employee.activeEmployeeId;
    return id ? state.employee.items.find((e: EmployeeLike) => e.id === id) : undefined;
  });
  const allEmployees = useAppSelector((state: { employee: { items: EmployeeLike[] } }) => state.employee.items);

  type EmployeeLike = { id: string; name?: string; role?: string; channels?: IMChannel[] };
  const boss =
    allEmployees.find((e) => e.role === 'director') ??
    (activeEmployee as EmployeeLike | undefined) ??
    (spotlightEmployee as EmployeeLike | undefined) ??
    null;

  // 优先级与旧实现一致：spotlight > active > 任意员工；同时保留**归属员工**，
  // 否则点徽标会打开错误员工的设置。
  const entries: Array<{ channel: IMChannel; employee: EmployeeLike }> = [];
  const push = (emp: EmployeeLike | null | undefined) => {
    if (!emp?.channels) return;
    for (const channel of emp.channels) {
      if (channel.enabled) entries.push({ channel, employee: emp });
    }
  };
  push(spotlightEmployee as EmployeeLike | undefined);
  push(activeEmployee as EmployeeLike | undefined);
  for (const emp of allEmployees) push(emp);

  const unique = entries.filter(
    (entry, index) =>
      entries.findIndex((other) => other.channel.type === entry.channel.type) === index,
  );

  return (
    <div className="flex items-center gap-2 ml-4" data-testid="im-status-bar">
      {unique.length === 0 ? (
        <button
          type="button"
          onClick={() => boss && onOpenIm(boss.id)}
          disabled={!boss}
          title="打开 IM 设置，链接微信 / 飞书 / 钉钉等"
          className="text-xs text-claude-textSecondary hover:text-claude-accent transition-colors disabled:opacity-50"
        >
          未配置 IM 频道 · 去连接
        </button>
      ) : (
        unique.map(({ channel, employee }) => {
          const config = IM_PLATFORM_CONFIGS.find((p) => p.type === channel.type);
          // 运行时状态优先；没有运行时快照时才回落到持久化 status。
          const runtime =
            gatewayStatuses?.[`${employee.id}-${channel.type}`] ??
            gatewayStatuses?.[channel.type];
          const isConnected = runtime
            ? runtime.status === 'running'
            : channel.status === 'connected';
          return (
            <button
              type="button"
              key={`${employee.id}-${channel.type}`}
              onClick={() => onOpenIm(employee.id, channel.type)}
              title={`打开${config?.name || channel.type}连接设置（链接 / 修改 / 启动停止）`}
              className="flex items-center gap-1 text-xs px-1.5 py-0.5 rounded hover:bg-claude-surfaceInset transition-colors"
            >
              <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-green-500' : 'bg-yellow-500'}`} />
              {config?.name || channel.type}
            </button>
          );
        })
      )}
    </div>
  );
};

const StageInner: React.FC<{
  appTabs: AppTab[];
  activeAppTabId: string | null;
  onSwitchAppTab: (id: string) => void;
  onCloseAppTab: (id: string) => void;
  /** 面板内新开 app tab（不切走老板页视图） */
  onOpenAppTab: (url: string, name: string) => void;
}> = ({ appTabs, activeAppTabId, onSwitchAppTab, onCloseAppTab, onOpenAppTab }) => {
  const dispatch = useAppDispatch();
  const currentStageMode = useAppSelector(selectStageMode);
  const isRecording = useAppSelector(selectIsRecording);
  const isLive = useAppSelector(selectIsLive);
  const isExpanded = useAppSelector(selectIsExpanded);
  const isChatExpanded = useAppSelector(selectIsChatExpanded);
  // v1.0.27 v7.9.1 — 重新订阅 isStageOpen（之前注释 "isStageOpen removed
  //  — see docs §bug 009"，但 v7.9 把 toggleStageOpen 改成真 toggle 后
  //  main-stage 不消费这个 state → 「右栏↔」按钮按了不响应）
  const isStageOpen = useAppSelector(selectIsStageOpen);
  // (isStageOpen removed — see docs §bug 009)

  // v1.0.29 (fix-01 / ADR-039) — `previewMode` state removed. The
  // boss stage no longer hosts a "preview / folder" right panel;
  // that responsibility moves to the new App Right Dock, which is
  // mounted one level up by `AppDockLayout` in App.tsx. The dock
  // is the single source of truth for right-column content; the
  // legacy 浏览器 / 文件夹 two-button bar is replaced with a
  // single Dock toggle (R2). The legacy "open browser mode on
  // first app tab" auto-effect is also removed — opening a new
  // app no longer auto-expands the dock; the user is in control.

  // v1.0.27-pi UX follow-up — left column (CEO chat) width.
  // The previous fixed widths (`flex-1` when chat-expanded,
  // `w-[280px]` otherwise) made the chat too narrow when the
  // stage was expanded (the user's 2026-08-24 ask). The state
  // here is purely local; the divider below persists its
  // value to localStorage so the user's preferred width
  // survives reloads.
  // plan 098 W5 — 老板页 IM 快捷入口：打开指定员工 + 平台的 IM 设置。
  const [imSettingsTarget, setImSettingsTarget] = useState<{
    employeeId: string;
    platform?: IMChannelType;
  } | null>(null);
  const handleOpenImSettings = useCallback(
    (employeeId: string, platform?: IMChannelType) => {
      setImSettingsTarget({ employeeId, platform });
    },
    [],
  );

  const [ceoWidth, setCeoWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 320;
    const raw = window.localStorage.getItem('clawdao:stage:ceoWidth');
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(parsed) ? Math.max(280, Math.min(720, parsed)) : 320;
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('clawdao:stage:ceoWidth', String(ceoWidth));
  }, [ceoWidth]);

  // UI 改版 —— 会话列外壳改用共享 `SessionColumnShell`（批注 2026-12-13 三次：
  // 「会话列表栏可以折叠进左侧边沿」）。宽度 / 折叠状态的持久化由外壳自己
  // 管理（storageKey 见下方 JSX），本组件不再持有 sessionListWidth state。

  const handleSceneChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      dispatch(setStageMode({ mode: e.target.value as StageMode }));
    },
    [dispatch]
  );

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'stage',
    items: [
      {
        id: 'stage.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  return (
    <div ref={rootRef} className="h-full flex flex-col bg-claude-bg">
      {/* Top Bar */}
      <div data-guide-id="stage.header" className="flex items-center justify-between px-4 py-2 border-b border-claude-border bg-claude-surface">
       <div className="flex items-center gap-3">
          {/* UI 改版 —— 顶栏左上加文字标题「老板」（批注4）；
              模式下拉框已按批注3移到顶栏右侧，逻辑不变。 */}
          {/* 批注（2026-12-13 三次）—— 「老板」字体变大，与其他页面标题保持一致；
              后面**同一行**加小字：指挥一切 运行一切 创建一切（不另起一行）。 */}
          <h1 className="flex items-baseline gap-2 whitespace-nowrap">
            <span className="text-xl font-bold text-claude-text">老板</span>
            <span className="text-xs text-claude-textSecondary">
              指挥一切 运行一切 创建一切
            </span>
          </h1>

          {/* IM Status Indicators */}
          <ImStatusBar onOpenIm={handleOpenImSettings} />
        </div>

        {/* Live Control Bar — shows when stage mode is 'live' */}
        <LiveControlBar />

        <div className="flex items-center gap-3">
          {/* UI 改版 —— 批注3：当前模式下拉框从左上移到顶栏右侧红框位置，
              value / onChange / 选项全部沿用，逻辑不变。 */}
          <select
            value={currentStageMode}
            onChange={handleSceneChange}
            className="bg-claude-surfaceInset border border-claude-border rounded px-2 py-1 text-sm text-claude-text focus:outline-none focus:ring-1 focus:ring-claude-accent"
            data-testid="stage-mode-select"
          >
            {SCENE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          {/* UI 改版 —— 「直播组织」按钮已从顶栏移到会话列顶部，
              改成员工页同款抽屉横条（见下方会话列头部），弹窗内容不变。 */}

          {/* ③ 页签引导入口（?）。走 window bus → OnboardingGuideHost。 */}
          <GuideHelpButton featureKey="stage" />

          {/* ④ 侧栏按钮 —— App Right Dock toggle（侧栏 icon 已与员工页统一）。 */}
          <span data-guide-id="stage.dock" className="inline-flex">
            <DockToggleButton />
          </span>

         <div className="flex items-center gap-2">
            {isRecording && (
              <span className="flex items-center gap-1 text-xs text-red-500">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                REC
              </span>
            )}
            {isLive && (
              <span className="flex items-center gap-1 text-xs text-red-500">
                <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                LIVE
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3-Column Layout — see docs/solutions/bug-007 §bug 013 for why
          `min-w-0` is required on the Left wrapper (default flex
          item `min-width: auto` = max-content → RightPanel pushed
          off-screen by long message bubbles).
          v1.0.27-pi UX follow-up — chat width has TWO modes:
            • isChatExpanded=true  (default) → chat fills the
              space via `flex-1`, no gap before the right panel.
            • isChatExpanded=false (user toggled stage on) →
              chat snaps to a persisted pixel width (280–720px,
              set by the resizer) and the drag handle appears.
          This matches the user's 2026-08-24 asks: "默认要保持
          全屏" + "右侧边框可以自由拖动". The previous single-mode
          design (`flex-1` always, or fixed 280px always) made
          one of the two states always look wrong. */}
      <div className="flex-1 flex overflow-hidden">
        {/* UI 改版 v4 —— 会话列表整块移到主区左侧（原右栏「会话」+「任务/派工」），
            与 CEO 聊天组成 IM 双栏；右侧栏整块删除。RightPanel 内部 state/handler
            一行未改，仅用 variant 切换渲染形态。 */}
        {!isExpanded && (
          <SessionColumnShell
            storageKey="clawdao:stage:sessionListWidth"
            defaultWidth={300}
            min={220}
            max={560}
            resetTo={300}
            testId="boss-session-list-column"
            resizerTestId="boss-session-list-resizer"
            resizerLabel="拖动调整会话列表宽度"
            collapsedLabel="会话"
          >
            {/* UI 改版 —— 「直播组织」抽屉横条（照员工页会话列底部抽屉样式），
                挂在会话列顶部；触发弹窗内容/行为与顶栏时完全一致。 */}
            <div className="shrink-0 px-2 pt-2" data-guide-id="stage.orgSwitcher">
              <OrgSwitcher variant="drawer" />
            </div>
            <div className="flex-1 min-h-0 flex">
              <RightPanel variant="session-list" />
            </div>
          </SessionColumnShell>
        )}

        {!isExpanded && <CeoChatColumn width={ceoWidth} onResize={setCeoWidth} isChatExpanded={isChatExpanded} />}

        {!isChatExpanded && (
          <div className="flex-1 flex flex-col relative">
            <div className="flex-1">
              <SpotlightArea />
            </div>
            <div className="absolute bottom-4 left-4 right-4 pointer-events-none">
              <SubtitleBar />
            </div>
          </div>
        )}
      </div>

      {/* Bottom Control Bar */}
      <div data-guide-id="stage.composer">
        <ControlBar />
      </div>

      {/* plan 098 W5 — 老板页 IM 快捷入口的弹窗 */}
      {imSettingsTarget && (
        <CharacterSettingsModal
          mode="edit"
          employeeId={imSettingsTarget.employeeId}
          initialTab="im"
          initialImPlatform={imSettingsTarget.platform}
          onClose={() => setImSettingsTarget(null)}
        />
      )}
    </div>
  );
};

// v1.0.27-pi UX follow-up — wrapper around <CeoChat /> that
// lets the user drag the right border to resize the column
// when the stage is visible (the user's 2026-08-24 ask:
// "让它的右侧边框可以自由拖动"). When the chat is fullscreen
// (isChatExpanded=true, the default), the column fills the
// remaining space (`flex-1`) so there's no gap between the
// chat's right edge and the right panel — the user's
// 2026-08-24 follow-up: "默认要保持全屏，占满空间，不要让
// 右侧空余那么多". Only when the user explicitly toggles the
// stage on (isChatExpanded=false) does the column snap to
// the persisted pixel width and the resizer appear.
const CeoChatColumn: React.FC<{
  width: number;
  onResize: (w: number) => void;
  isChatExpanded: boolean;
}> = ({ width, onResize, isChatExpanded }) => {
  return (
    <div
      className={
        // 2026-09-10 hotfix-8: the internal column borders on
        // the boss stage match the global sidebar's
        // "secondary divider" treatment (`border-r-[0.5px]
        // border-claude-border/30`) so the layout reads as one
        // consistent "light interior / heavy dock" pattern.
        // Previously each internal column used `border-r
        // border-claude-border` (1px solid) which clashed
        // with the global sidebar and made the boss page feel
        // busier than the sessions page. The dock's heavy
        // `border-l-2` (AppRightDock) remains the only
        // prominent divider on the page.
        isChatExpanded
          ? 'flex-1 border-r-[0.5px] border-claude-border/30 relative flex flex-col bg-claude-surface min-w-0'
          : 'shrink-0 border-r-[0.5px] border-claude-border/30 relative flex flex-col bg-claude-surface'
      }
      style={isChatExpanded ? undefined : { width: `${width}px` }}
      data-testid="ceo-chat-column"
      data-chat-expanded={isChatExpanded ? 'true' : 'false'}
    >
      <CeoChat />
      {!isChatExpanded && (
        <ChatResizer width={width} onWidthChange={onResize} />
      )}
    </div>
  );
};

// v1.0.27-pi UX follow-up — draggable right-border that
// resizes the CEO chat column. Width is clamped to
// 280–720px (280 = minimum readable, 720 = leaves the
// center stage and right panel usable on a 1440px
// display). The pattern was originally borrowed from
// SessionSidePanel.tsx (the right-side
// tasks/goals/audit panel) but flipped: that panel
// had a left-side handle because it sat on the
// right; here the chat is on the LEFT of the
// center stage, so the handle sits on its right
// edge.
//
// ⭐ plan 108（2026-11-10）：SessionSidePanel 已整条删除
// （用户批注「右侧栏一直没有发挥作用」）⇒ 这段「借鉴自
// SessionSidePanel」的沿革说明保留为历史注记，但当下
// 唯一真相源是 components/common/ColumnResizer.tsx
// （main-stage 这份自己那套手柄实现是历史遗留，尚未收敛）。
//
// Exported for unit testing (see
// main-stage.ChatResizer.test.tsx).
export const ChatResizer: React.FC<{
  width: number;
  onWidthChange: (w: number) => void;
}> = ({ width, onWidthChange }) => {
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onHandleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startWidth: width };
      const onMove = (ev: MouseEvent) => {
        if (!dragRef.current) return;
        // 拖手柄在右侧：向右拖 = 加宽，向左拖 = 收窄
        const delta = ev.clientX - dragRef.current.startX;
        const raw = dragRef.current.startWidth + delta;
        onWidthChange(Math.max(280, Math.min(720, raw)));
      };
      const onUp = () => {
        dragRef.current = null;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      document.body.style.cursor = 'ew-resize';
      document.body.style.userSelect = 'none';
    },
    [width, onWidthChange]
  );
  return (
    <div
      onMouseDown={onHandleMouseDown}
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整对话栏宽度"
      title="拖动调整宽度（280~720px）"
      data-testid="ceo-chat-resizer"
      className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-claude-accent/30 active:bg-claude-accent/50 transition-colors z-10"
    />
  );
};

export const MainStage: React.FC<{
  appTabs: AppTab[];
  activeAppTabId: string | null;
  onSwitchAppTab: (id: string) => void;
  onCloseAppTab: (id: string) => void;
  onOpenAppTab: (url: string, name: string) => void;
}> = ({ appTabs, activeAppTabId, onSwitchAppTab, onCloseAppTab, onOpenAppTab }) => {
  return (
    <StageVoiceProvider>
      <StageInner
        appTabs={appTabs}
        activeAppTabId={activeAppTabId}
        onSwitchAppTab={onSwitchAppTab}
        onCloseAppTab={onCloseAppTab}
        onOpenAppTab={onOpenAppTab}
      />
    </StageVoiceProvider>
  );
};

export default MainStage;
