/**
 * ProjectList — 项目列表/网格视图
 *
 * 展示所有项目的列表（网格模式）。
 * 支持按状态筛选、搜索。
 *
 * Plan 24 — 首次 mount 时静默跑一遍 backfill，给存量项目补 .clawdao/project.json。
 */

import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MagnifyingGlassIcon,
  FolderOpenIcon,
} from '@heroicons/react/24/solid';
import type { Project, ProjectSummary } from '../types';
import type { ProjectOnlineInfo } from '../services/projectWorkspaceApi';
import { ProjectCard } from './ProjectCard';
import { backfillAllProjectMeta } from '../services/backfill';

export interface ProjectListProps {
  projects: Project[];
  summaries: Record<string, ProjectSummary>;
  onOpen: (project: Project) => void;
  onSettings?: (project: Project) => void;
  onArchive?: (project: Project) => void;
  onUnarchive?: (project: Project) => void;
  onDelete?: (project: Project) => void;
  onTogglePin?: (project: Project) => void;
  onOpenWorkspace?: (project: Project) => void;
  onlineByProject?: Record<string, ProjectOnlineInfo>;
  onSyncStatus?: (project: Project) => void;
  showArchived?: boolean;
}

export const ProjectList: React.FC<ProjectListProps> = ({
  projects,
  summaries,
  onOpen,
  onSettings,
  onArchive,
  onUnarchive,
  onDelete,
  onTogglePin,
  onOpenWorkspace,
  onlineByProject,
  onSyncStatus,
  showArchived,
}) => {
  const [search, setSearch] = useState('');
  const backfillRan = useRef(false);
  const { t } = useTranslation();

  // Plan 24 — fire-and-forget backfill on first mount, scoped to the
  // active project set so we never re-run on rerender.
  useEffect(() => {
    if (backfillRan.current) return;
    if (showArchived) return;
    if (projects.length === 0) return;
    backfillRan.current = true;
    backfillAllProjectMeta(projects).catch((err) => {
      console.warn('[ProjectList] backfill crashed:', err);
    });
  }, [projects, showArchived]);

  const filtered = projects.filter((p) => {
    if (!showArchived && p.status === 'archived') return false;
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.tags.some((t) => t.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-claude-textSecondary">
        <FolderOpenIcon className="w-16 h-16 mb-4 opacity-30" />
        <p className="text-sm mb-1">
          {search ? t('project.list.emptyMatch') : t('project.list.emptyNoApps')}
        </p>
        {!search && (
          <p className="text-xs">{t('project.list.emptyHint')}</p>
        )}
      </div>
    );
  }

  return (
    <div>
      {/* 搜索 */}
      {projects.length > 6 && (
        <div className="mb-4">
          <div className="relative">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('project.list.searchPlaceholder')}
              className="w-full bg-claude-surfaceInset border border-claude-border rounded-lg pl-9 pr-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
            />
          </div>
        </div>
      )}

      {/* 项目网格 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map((project) => (
          <ProjectCard
            key={project.id}
            project={project}
            summary={summaries[project.id]}
            onOpen={onOpen}
            onSettings={onSettings}
            onArchive={onArchive}
            onUnarchive={onUnarchive}
            onDelete={onDelete}
            onTogglePin={onTogglePin}
            onOpenWorkspace={onOpenWorkspace}
            onlineInfo={onlineByProject?.[project.id]}
            onSyncStatus={onSyncStatus}
          />
        ))}
      </div>
    </div>
  );
};
