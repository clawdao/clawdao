/**
 * ProjectDirSelector — 薄包装（v1.0.29-pi plan 23 stage 2）
 *
 * 触发器形态的 chip（active project name）+ `<CreateProjectMenu />`
 * 抽离出的 popover。组件 import 路径不变，向后兼容现有 ChatInput /
 * centerToolbar 调用。
 *
 * v1.0.30 — uses `displayProjectName` so a `project.name` that was
 * persisted as the full path on Windows (legacy migration bug)
 * renders the basename instead of the path.
 *
 * ⭐ v1.0.34 / plan 094 W1 —— **默认知识库 = 「空间」**（用户 2026-11-06 批注 ①
 * 「这里默认是『无应用』，是否可以默认选择『空间』目录？这样默认把『空间』作为我的知识库」）。
 *
 * 批注前：没有选中应用时 chip 显示「无应用」⇒ 用户看到一个**空的**知识库，
 *         随手发一句话，产物也不知道该落哪。
 * 批注后：没有选中应用时 chip 显示「**空间**」⇒ 空间根目录就是默认知识库。
 *
 * ⚠️ **「空间」不是一个应用**（不改后端、不新增 project 实体）：
 *   它表达的是「**没有绑定任何应用，知识库 = 空间根目录**」这一个状态。
 *   空间根目录由已有的 `selectFileRootPath`（store/slices/file.slice）提供 ——
 *   产物落点本来就已经按「当前应用路径 → 空间根」的顺序解析过
 *   （见 `hooks/useMediaContext.ts`），本轮**只改显示**。
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { FolderOpenIcon } from '@heroicons/react/24/outline';
import { selectActiveProject } from '../../store/slices/project.slice';
import { CreateProjectMenu } from '../common/CreateProjectMenu';
import { displayProjectName } from '../../utils/pathBasename';

export const ProjectDirSelector: React.FC = () => {
  const { t } = useTranslation();
  const activeProject = useSelector(selectActiveProject);
  const displayName = displayProjectName(activeProject);
  // ⭐ v1.0.34 / plan 094 W1 —— 没有选中应用 ⇒ 默认知识库是「空间」，不是「无应用」。
  const isSpace = !displayName;
  return (
    <CreateProjectMenu
      popoverAlign="left"
      trigger={
        <span
          data-testid="project-trigger"
          title={isSpace ? t('session.project.spaceTooltip', '默认知识库：空间根目录') : undefined}
          className="flex items-center gap-1.5 px-2 py-1 text-xs rounded hover:bg-claude-surfaceInset transition-colors max-w-[180px]"
        >
          <FolderOpenIcon className="w-3.5 h-3.5 shrink-0 text-claude-accent" />
          <span className="truncate text-claude-text">
            {isSpace
              ? t('session.project.spaceChip', '空间')
              : displayName}
          </span>
        </span>
      }
    />
  );
};
