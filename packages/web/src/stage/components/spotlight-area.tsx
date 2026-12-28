import React, { Suspense, useState, useRef, useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectSpotlightEmployeeId,
  selectPipLayout,
  selectIsExpanded,
  selectIsLive,
  toggleExpanded,
  pipSwapMain,
  subtitleUpdated,
} from '../../store/slices/stage.slice';
import { selectEmployeeById, selectAllEmployees } from '../../store/slices/employee.slice';
import { selectCurrentOrg } from '../../store/slices/org.slice';
import { selectTurn } from '../../store/slices/turn.slice';
import type { TurnState, TurnSnapshot, SceneGalleryItem } from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
import {
  ArrowsPointingOutIcon,
  ArrowsPointingInIcon,
  Cog6ToothIcon,
  SparklesIcon,
} from '@heroicons/react/24/solid';
import type { FireworksGameHandle } from '../../components/FireworksGame';
import { SceneSettings } from './SceneSettings';
import { CharacterSettingsModal } from './CharacterSettingsModal';
import { selectActiveScene } from '../../store/slices/scene.slice';
import { selectStageMode } from '../../store/slices/stageEntity.slice';
import { useAssetUrl } from '../../hooks/useAssetUrl';
import { ImageAvatar } from '../../components/avatar/ImageAvatar';
import { StagePanel } from '../../components/StagePanel';
import { useOmniStage } from '../../hooks/useOmniStage';
import { omniStageBridge } from '../../services/voice/omniStageBridge';
import { OMNI_OUTPUT_SAMPLE_RATE } from '../../services/voice/omniPcm';
import { CameraInput } from './camera-input';
import { SceneComposer } from '../services/scene-composer';
import StageErrorBoundary from '../../components/avatar/StageErrorBoundary';

// Lazy-load the real-video renderer (same pattern as OverlayAvatar).
// v1.0.39 — VRM / Live2D 分支已删除（含它们的 stub 组件）。
const RealAvatarPlayer = React.lazy(() =>
  import('../../components/avatar/RealAvatarPlayer').then((m) => ({ default: m.RealAvatarPlayer }))
);
const FireworksGame = React.lazy(() =>
  import('../../components/FireworksGame').then((m) => ({ default: m.FireworksGame }))
);

const TurnBadge: React.FC<{ state: TurnState }> = ({ state }) => {
  switch (state) {
    case 'LISTENING':
      return (
        <span className="flex items-center gap-1 text-xs text-green-500 bg-black/50 px-2 py-0.5 rounded-full">
          <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
          聆听中
        </span>
      );
    case 'SPEAKING':
      return (
        <span className="flex items-center gap-1 text-xs text-blue-500 bg-black/50 px-2 py-0.5 rounded-full">
          <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
          回复中
        </span>
      );
    case 'PROCESSING':
      return (
        <span className="flex items-center gap-1 text-xs text-yellow-500 bg-black/50 px-2 py-0.5 rounded-full">
          <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          处理中
        </span>
      );
    case 'TRANSCRIBING':
      return (
        <span className="flex items-center gap-1 text-xs text-purple-500 bg-black/50 px-2 py-0.5 rounded-full">
          识别中
        </span>
      );
    default:
      return null;
  }
};

export { TurnBadge };

export const SpotlightArea: React.FC = () => {
  const spotlightEmployeeId = useAppSelector(selectSpotlightEmployeeId);
  const spotlightEmployee = useAppSelector(
    spotlightEmployeeId ? selectEmployeeById(spotlightEmployeeId) : () => undefined
  );
  const dispatch = useAppDispatch();
  const isExpanded = useAppSelector(selectIsExpanded);
  const pipLayout = useAppSelector(selectPipLayout);
  const isLive = useAppSelector(selectIsLive);
  const currentStageMode = useAppSelector(selectStageMode);
  const [showSettings, setShowSettings] = useState(false);
  const [creatingEmployee, setCreatingEmployee] = useState(false);
  const fireworksRef = useRef<FireworksGameHandle>(null);
  const [fireworksAuto, setFireworksAuto] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const composerRef = useRef<SceneComposer | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const activeScene = useAppSelector(selectActiveScene);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const activeSceneItem = React.useMemo(() => {
    if (!activeScene?.sceneGallery?.length) return undefined;
    const activeId = activeScene.activeSceneItemId || activeScene.sceneGallery[0]?.id;
    return activeScene.sceneGallery.find((item: SceneGalleryItem) => item.id === activeId);
  }, [activeScene]);
  const backgroundUrl = activeSceneItem?.imageUrl;
  const resolvedBackgroundUrl = useAssetUrl(backgroundUrl);
  const isHtmlBackground = activeSceneItem?.filePath?.endsWith('.html') || activeSceneItem?.imageUrl?.endsWith('.html');

  // When no spotlight, fall back to CEO (director) as the default display target
  const employees = useAppSelector(selectAllEmployees);
  const ceoEmployee = employees.find(
    (emp: typeof employees[0]) => emp.role === 'director' || emp.title?.toLowerCase() === 'ceo'
  ) || null;

  // ─── Resolve secondary employees from pipLayout ─────────────────────────
  const secondaryEmployees = pipLayout.filter((a: any) => a.position !== 'main');
  const mainPipEntry = pipLayout.find((e: any) => e.position === 'main');

  // Use main pipLayout entry as active employee if it exists, else spotlight
  const effectiveSpotlightId = mainPipEntry?.employeeId || spotlightEmployeeId;
  const effectiveSpotlightEmployee = effectiveSpotlightId
    ? (effectiveSpotlightId === spotlightEmployeeId ? spotlightEmployee : employees.find((e: any) =>e.id === effectiveSpotlightId))
    : undefined;

  const activeEmployee = effectiveSpotlightEmployee || spotlightEmployee || ceoEmployee;
  const activeEmployeeId = effectiveSpotlightId || spotlightEmployeeId || ceoEmployee?.id || null;

  const turn = useAppSelector(
    activeEmployeeId ? selectTurn(activeEmployeeId) : () => null
  );

  // ⭐ plan 197 A4 —— 全双工语音 × 舞台接线。
  //   live     ⇒ live-studio 可达：挂 StagePanel（唯一口型渲染实现）吃下行 PCM 流；
  //   degraded ⇒ 不可达 / 未配置：显式提示降级，并用图片形象 SPEAKING 动效 + 字幕。
  const omniStage = useOmniStage();
  const omniLive = omniStage.active && omniStage.mode === 'live' && !!omniStage.sessionId;
  const omniTurnState: TurnState | null = omniStage.active
    ? omniStage.speaking
      ? 'SPEAKING'
      : 'LISTENING'
    : null;
  // 舞台的状态信号：全双工在前台时以它为准（Pi 回合状态与全双工无关），否则用回合状态。
  const stageTurn: Pick<TurnSnapshot, 'state'> | null = omniTurnState
    ? { state: omniTurnState }
    : turn;

  // 全双工字幕进舞台字幕条（复用既有 SubtitleBar，不另做一份字幕 UI）。
  const omniSubtitleText = omniStage.active ? omniStage.subtitle.trim() : '';
  useEffect(() => {
    if (!omniSubtitleText || !activeEmployeeId) return;
    dispatch(
      subtitleUpdated({
        id: `omni-${Date.now()}-${omniSubtitleText.length}`,
        employeeId: activeEmployeeId,
        employeeName: activeEmployee?.name ?? '',
        text: omniSubtitleText,
        timestamp: Date.now(),
      }),
    );
  }, [omniSubtitleText, activeEmployeeId, activeEmployee?.name, dispatch]);

  // Resolve model path: prefer file path (converted to asset://) over URL
  const resolvedModelUrl = activeEmployee
    ? activeEmployee.avatarModelFilePath || activeEmployee.avatarModelUrl || null
    : null;

  const backgroundStyle: React.CSSProperties = resolvedBackgroundUrl && !isHtmlBackground
    ? { backgroundImage: `url(${resolvedBackgroundUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : {};

  // ─── SceneComposer lifecycle ─────────────────────────────────────────────
  // Initialize the compositing canvas when live mode activates
  useEffect(() => {
    if (!isLive || !canvasRef.current) {
      // Stop composer when leaving live mode
      if (composerRef.current) {
        composerRef.current.stop();
        composerRef.current = null;
      }
      return;
    }

    const canvas = canvasRef.current;
    canvas.width = 1920;
    canvas.height = 1080;
    const composer = new SceneComposer(canvas);
    composerRef.current = composer;

    // Set background
    if (resolvedBackgroundUrl) {
      composer.setBackground(resolvedBackgroundUrl);
    }

    composer.start(30);

    return () => {
      composer.stop();
      if (composerRef.current === composer) {
        composerRef.current = null;
      }
    };
  }, [isLive, resolvedBackgroundUrl]);

  // Feed camera stream into scene-composer when available
  useEffect(() => {
    if (!composerRef.current || !cameraStream) return;
    // The composer uses the camera stream for the PiP layer.
    // The video element is rendered in the JSX and the composer
    // reads from it via addCameraLayer when the compositing runs.
  }, [cameraStream]);

  // ─── Render helpers ──────────────────────────────────────────────────────

  /**
   * Render an individual avatar stage for a given employee, reusing the
   * existing avatar renderer switch（real 视频 / image 照片 / 无形象）。
   */
  const renderEmployeeStage = (
    employee: typeof activeEmployee,
    modelUrl: string | null,
    employeeTurn: Pick<TurnSnapshot, 'state'> | null,
  ) => {
    if (!employee) return null;

    const avatarType = normalizeAvatarType(employee.avatarType);

    switch (avatarType) {
      case 'real':
        return (
          <StageErrorBoundary stageName="Real Avatar">
            <Suspense fallback={
              <div className="flex items-center justify-center h-full text-claude-textSecondary">
                <span>加载...</span>
              </div>
            }>
              <RealAvatarPlayer
                videoUrl={modelUrl}
                autoPlay
                loop
                className="w-full h-full object-cover"
              />
            </Suspense>
          </StageErrorBoundary>
        );

      // ⭐ v1.0.40「图片形象」：一张照片当 2D 数字人，
      //    说话/聆听时用 turn.state 驱动状态动效（见 ImageAvatar）。
      case 'image':
        return (
          <StageErrorBoundary stageName="Image Avatar">
            <ImageAvatar
              imageUrl={modelUrl}
              turnState={employeeTurn?.state ?? null}
              name={employee.name}
              className="w-full h-full"
            />
          </StageErrorBoundary>
        );

      default:
        return (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="w-24 h-24 rounded-full bg-claude-surfaceInset flex items-center justify-center mb-4 border-2 border-claude-border">
              <span className="text-3xl font-bold text-claude-textSecondary">
                {employee.name.charAt(0).toUpperCase()}
              </span>
            </div>
            <h2 className="text-xl font-semibold text-claude-text">{employee.name}</h2>
            <p className="text-sm text-claude-textSecondary">{employee.title}</p>
            {employeeTurn ? <TurnBadge state={employeeTurn.state} /> : (
              <span className="mt-2 text-xs px-2 py-0.5 bg-green-500/10 text-green-500 rounded-full">
                Online
              </span>
            )}
          </div>
        );
    }
  };

  const renderAvatar = () => {
    if (!activeEmployee) {
      return (
        <div className="flex flex-col items-center justify-center h-full gap-4">
          <div className="w-24 h-24 rounded-full bg-claude-accent/10 flex items-center justify-center">
            <span className="text-4xl font-bold text-claude-accent/40">?</span>
          </div>
          <div className="text-center">
            <h2 className="text-lg font-medium text-claude-text">暂无员工</h2>
            <p className="text-sm text-claude-textSecondary mt-1">创建你的第一个团队成员</p>
          </div>
          <button
            onClick={() => setCreatingEmployee(true)}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:opacity-90 transition-opacity"
          >
            创建员工
          </button>
        </div>
      );
    }

    const showFireworks = !resolvedBackgroundUrl && !isHtmlBackground;

    // If only a single employee (no secondary PiP), render full-screen as before
    const isSimpleMode = secondaryEmployees.length === 0 && !isLive;

    return (
      <div className="relative w-full h-full" style={backgroundStyle}>
        {/* Default background: fireworks animation */}
        {showFireworks && (
          <Suspense fallback={null}>
            <div className="absolute inset-0">
              <FireworksGame ref={fireworksRef} auto={fireworksAuto} />
            </div>
          </Suspense>
        )}
        {/* Fireworks controls */}
        {showFireworks && (
          <div className="absolute top-0 left-0 right-0 z-[10]">
            <div className="px-6 py-4">
              <div className="flex items-center gap-2">
                <SparklesIcon className="w-6 h-6 text-yellow-400" />
                <h1 className="text-2xl font-bold text-white/90 tracking-wide">礼花背景</h1>
              </div>
              <p className="text-sm text-white/50 mt-1">点击或拖拽鼠标发射礼花</p>
              <div className="flex items-center gap-3 mt-3">
                <button
                  onClick={() => setFireworksAuto((prev) => !prev)}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-white/15 text-white/90 hover:bg-white/25 transition-all"
                >
                  {fireworksAuto ? '✨ 自动燃放中' : '⏸️ 自动燃放'}
                </button>
                <button
                  onClick={() => fireworksRef.current?.launchAll()}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-claude-accent/20 text-claude-accent hover:bg-claude-accent/30 transition-all"
                >
                  🚀 齐放
                </button>
              </div>
            </div>
          </div>
        )}
        {/* HTML background via iframe */}
        {isHtmlBackground && resolvedBackgroundUrl && (
          <iframe
            src={resolvedBackgroundUrl}
            className="absolute inset-0 w-full h-full border-0"
            title="AI Generated Scene"
            sandbox="allow-scripts"
          />
        )}

        {/* ─── Main avatar stage ─── */}
        <div className="absolute inset-0 z-10">
          {omniLive ? (
            /* ⭐ plan 197 A4 —— live-studio 可达：数字人口型实时视频（唯一实现 = StagePanel） */
            <StageErrorBoundary stageName="Live Stage">
              <StagePanel
                sessionId={omniStage.sessionId as string}
                audioStream={omniStageBridge.getAudioStream()}
                sampleRate={OMNI_OUTPUT_SAMPLE_RATE}
                autoAvatarPath={
                  normalizeAvatarType(activeEmployee.avatarType) === 'image'
                    ? activeEmployee.avatarModelFilePath ?? null
                    : null
                }
                onPushError={(msg) => omniStageBridge.degrade(`live-studio 口型推送失败：${msg}`)}
              />
            </StageErrorBoundary>
          ) : (
            renderEmployeeStage(activeEmployee, resolvedModelUrl, stageTurn)
          )}
        </div>

        {/* ─── Secondary employee PiP overlays (bottom-left) ─── */}
        {secondaryEmployees.length > 0 && (
          <div className="absolute bottom-20 left-4 z-20 flex gap-2">
            {secondaryEmployees.map((entry) => {
              const emp = employees.find((e: any) =>e.id === entry.employeeId);
              if (!emp) return null;
              const empModelUrl = emp.avatarModelFilePath || emp.avatarModelUrl || null;
              const empTurn = undefined; // Turn tracking for PiP employees is deferred

              return (
                <div
                  key={entry.employeeId}
                  onClick={() => dispatch(pipSwapMain(entry.employeeId))}
                  className="relative w-[25%] min-w-[160px] aspect-video rounded-lg overflow-hidden border-2 border-white/30 bg-black/60 cursor-pointer hover:border-claude-accent transition-colors"
                >
                  {renderEmployeeStage(emp, empModelUrl, empTurn)}
                  {/* Employee name badge */}
                  <span className="absolute bottom-1 left-1 text-[10px] text-white/80 bg-black/50 px-1 py-0.5 rounded">
                    {emp.name}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* ─── Camera PiP (bottom-right, shows when stage mode is 'live') ─── */}
        {currentStageMode === 'live' && (
          <div className="absolute bottom-20 right-4 z-20 w-[25%] min-w-[160px] aspect-video rounded-lg overflow-hidden border-2 border-white/30 shadow-lg">
            <CameraInput
              onStreamReady={(stream) => setCameraStream(stream)}
              className="w-full h-full"
            />
          </div>
        )}

        {/* ─── Scene composer canvas (hidden, used for compositing live output) ─── */}
        <canvas
          ref={canvasRef}
          className="hidden"
        />

        {/* Top-right toolbar: fullscreen + settings */}
        <div className="absolute top-4 right-4 z-10 flex gap-2">
          <button
            onClick={() => dispatch(toggleExpanded())}
            className="w-8 h-8 rounded-lg bg-black/40 hover:bg-black/60 flex items-center justify-center text-white/80 hover:text-white transition-colors backdrop-blur-sm"
            title={isExpanded ? '显示面板' : '隐藏面板'}
          >
            {isExpanded ? (
              <ArrowsPointingInIcon className="w-4 h-4" />
            ) : (
              <ArrowsPointingOutIcon className="w-4 h-4" />
            )}
          </button>
          <button
            onClick={() => setShowSettings(true)}
            className="w-8 h-8 rounded-lg bg-black/40 hover:bg-black/60 flex items-center justify-center text-white/80 hover:text-white transition-colors backdrop-blur-sm"
            title="舞台设置"
          >
            <Cog6ToothIcon className="w-4 h-4" />
          </button>
        </div>

        {/* Overlay: main employee info + turn status at bottom-center */}
        <div className="absolute bottom-4 left-0 right-0 flex flex-col items-center gap-2 pointer-events-none z-10">
          <h2 className="text-lg font-semibold text-white drop-shadow-lg">
            {activeEmployee.name}
          </h2>
          <p className="text-sm text-white/80 drop-shadow">
            {activeEmployee.title}
          </p>
          {stageTurn && <TurnBadge state={stageTurn.state} />}
        </div>

        {/* ⭐ plan 197 A4 —— 显式降级提示（live-studio 不可达 / 途中掉线，不许静默）；
            §36 #4 —— 「立即重试」绕过重探的退避窗口。 */}
        {omniStage.active && omniStage.mode === 'degraded' && omniStage.notice && (
          <div
            className="absolute top-4 left-4 z-20 flex max-w-[60%] items-start gap-2 px-3 py-1.5 rounded-lg bg-black/60 text-xs text-yellow-300 backdrop-blur-sm"
            role="status"
            data-testid="omni-stage-degrade-notice"
          >
            <span className="min-w-0 break-words">{omniStage.notice}</span>
            <button
              type="button"
              data-testid="omni-stage-retry"
              onClick={omniStageBridge.retryNow}
              className="shrink-0 underline hover:opacity-80 whitespace-nowrap"
            >
              立即重试
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-full bg-gradient-to-b from-claude-bg to-claude-surfaceInset">
      {renderAvatar()}
      {showSettings && (
        <SceneSettings
          onClose={() => setShowSettings(false)}
        />
      )}
      {creatingEmployee && currentOrg && (
        <CharacterSettingsModal
          mode="create"
          orgId={currentOrg.id}
          onClose={() => setCreatingEmployee(false)}
        />
      )}
    </div>
  );
};
