/**
 * components/app-dock/CurrentAppHeader.tsx — Plan fix-01 (v1.0.29)
 *
 * Header strip for the "当前应用" Dock tab. Shows the bound app's
 * name + path + run-state dot. Reuses the `useProjectRuntime` hook
 * already powering `ProjectCard`, so the dot mirrors the cards on
 * the dedicated "应用" page in real time.
 *
 * v1.0.30 — uses the shared `displayProjectName` helper. The pre-fix
 * code used `project.name ?? basename(project.path) ?? '当前应用'`,
 * which on Windows surfaced the full path because `project.name` had
 * been persisted as the path during the legacy Tauri Store migration
 * (see useProjectSync). `displayProjectName` falls back to the
 * basename of `project.path` whenever the stored name is empty,
 * equal to the path, or itself looks like an absolute path.
 */
import React from 'react';
import type { Project } from '../../apps/project/types';
import { useProjectRuntime } from '../../services/project/useProjectRuntime';
import { displayProjectName } from '../../utils/pathBasename';

const STATE_LABEL: Record<string, string> = {
  stopped: '未运行',
  starting: '启动中',
  running: '运行中',
  error: '异常',
};

const STATE_DOT: Record<string, string> = {
  stopped: 'bg-claude-textTertiary',
  starting: 'bg-yellow-500 animate-pulse',
  running: 'bg-green-500',
  error: 'bg-red-500',
};

export interface CurrentAppHeaderProps {
  project: Project;
  runtime: ReturnType<typeof useProjectRuntime>;
}

export function CurrentAppHeader({ project, runtime }: CurrentAppHeaderProps): React.ReactElement {
  const state = runtime.runState;
  const label = STATE_LABEL[state] ?? state;
  const dotClass = STATE_DOT[state] ?? 'bg-claude-textTertiary';
  const name = displayProjectName(project) || '当前应用';
  return (
    <div
      className="px-3 py-2 border-b border-claude-border bg-claude-surface shrink-0 flex items-center gap-2 min-w-0"
      data-testid="dock-current-app-header"
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} title={label} />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-claude-text truncate" title={name}>
          {name}
        </div>
        {/* 启动失败的原因（Rust 侧带子进程输出尾巴）。以前 DTO 里有 error
            但没人渲染，「异常」这两个字背后是什么全靠猜。 */}
        {state === 'error' && runtime.error ? (
          <div className="text-[10px] text-red-500 truncate" title={runtime.error}>
            {runtime.error}
          </div>
        ) : null}
      </div>
      <span className="text-[10px] text-claude-textTertiary shrink-0">{label}</span>
    </div>
  );
}
