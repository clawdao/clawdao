/**
 * components/app-dock/CurrentAppActions.tsx — Plan fix-01 (v1.0.29)
 *
 * Action bar for the "当前应用" Dock tab. Mirrors the three
 * buttons on `ProjectCard` (启动/停止 / 主页 / 详情) so
 * the dock and the dedicated "应用" page behave identically.
 *
 * Plan §5.1.3 calls out the subtleties here:
 *   1. 启动 disables while starting to prevent double-clicks.
 *   2. 停止 keeps the file tab and browser tab open — only the
 *      app process stops.
 *   3. 应用路径无效时禁用启动并显示错误。
 *   4. 主页走 dockOpener 而不是 openPath / openInBrowser —— 与
 *      R15 链接点击共用同一条管道（plan §13.6）。
 */
import React from 'react';
import {
  PlayIcon,
  StopIcon,
  GlobeAltIcon,
  InformationCircleIcon,
} from '@heroicons/react/24/outline';
import type { Project } from '../../apps/project/types';
import { useProjectRuntime } from '../../services/project/useProjectRuntime';
import { useProjectCapabilities } from '../../services/project/useProjectCapabilities';
import { canStartApp, canOpenHomepage } from '../../services/project/projectInspector';

export interface CurrentAppActionsProps {
  project: Project;
  runtime: ReturnType<typeof useProjectRuntime>;
  onOpenHomepage: () => void;
  onOpenDetails: () => void;
}

export function CurrentAppActions({
  project,
  runtime,
  onOpenHomepage,
  onOpenDetails,
}: CurrentAppActionsProps): React.ReactElement {
  const isStarting = runtime.runState === 'starting';
  const isRunning = runtime.runState === 'running';
  const hasEntry = !!runtime.entryUrl;
  const pathValid = !!(project.path && project.path.length > 0);

  // 能力画像走 projectInspector（§10 唯一探测实现），和 ProjectCard 同一份判据 ——
  // 空项目、只当工作目录用的项目没有启动脚本，这两个按钮对它们只是摆设。
  const caps = useProjectCapabilities(project.path);
  const showStart = canStartApp(caps);
  const showHomepage = canOpenHomepage(caps, runtime.entryUrl);

  return (
    <div
      className="flex items-center gap-1 px-2 py-1.5 border-b border-claude-border bg-claude-surface shrink-0"
      data-testid="dock-current-app-actions"
    >
      {!showStart ? (
        // 没有启动脚本（空项目 / 只当工作目录用）—— 和 ProjectCard 同一句话，
        // 免得操作条空一块让人以为坏了。
        <div
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-claude-textSecondary"
          data-testid="dock-action-no-start"
        >
          <GlobeAltIcon className="w-3.5 h-3.5 opacity-50" />
          请在会话中调用
        </div>
      ) : !isRunning ? (
        <button
          onClick={() => {
            if (!pathValid) return;
            // ⭐ `start()` 不会 reject（失败写进 `runtime.error`）⇒ 这里不会漏成
            //   unhandledrejection；2026-12-07 之前点「启动」失败是**完全静默**的。
            void runtime.start();
          }}
          disabled={!pathValid || isStarting}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50 disabled:cursor-not-allowed"
          title={pathValid ? '启动应用' : '应用路径无效'}
          data-testid="dock-action-start"
        >
          <PlayIcon className="w-3.5 h-3.5" />
          {isStarting ? '启动中…' : '启动'}
        </button>
      ) : (
        <button
          onClick={() => void runtime.stop()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-claude-text hover:bg-claude-surfaceInset"
          title="停止应用"
          data-testid="dock-action-stop"
        >
          <StopIcon className="w-3.5 h-3.5" />
          停止
        </button>
      )}
      {showHomepage && (
        <button
          onClick={onOpenHomepage}
          disabled={!isRunning || !hasEntry}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50 disabled:cursor-not-allowed"
          title={isRunning ? '在浏览器 tab 中打开主页' : '先启动应用'}
          data-testid="dock-action-homepage"
        >
          <GlobeAltIcon className="w-3.5 h-3.5" />
          主页
        </button>
      )}
      <div className="flex-1" />
      {runtime.error && (
        <span
          className="text-[10px] text-red-500 truncate max-w-[420px]"
          title={runtime.error}
          data-testid="dock-action-error"
        >
          {runtime.error}
        </span>
      )}
      <button
        onClick={onOpenDetails}
        className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-claude-text hover:bg-claude-surfaceInset"
        title="跳到应用详情"
        data-testid="dock-action-details"
      >
        <InformationCircleIcon className="w-3.5 h-3.5" />
        详情
      </button>
    </div>
  );
}
