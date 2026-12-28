/**
 * FileManagerToolbar —— 文件管理器的工具条（plan 166 W1-5 从 `index.tsx` 抽出）。
 *
 * ## ⭐ 2026-12-06 用户批注后的形态
 *
 * - 浏览模式只有**阅读**与**图谱**：「阅读 / 文件」切换按钮与列表/图标切换
 *   全部删除（默认阅读模式，功能保留；文件模式及其功能已删）。
 * - 「全文 / 语义」两个入口删除：三种搜索已合并到目录栏上方的统一搜索框。
 * - 「右键有更多操作」提示文字删除；帮助按钮移到最右。
 * - 「图谱」按钮紧跟「前往」放左侧入口区（用户 2026-12-06 批注）；「信息」留在右簇。
 *   标签随状态切：阅读模式 =「图谱」，图谱模式 =「知识库」（图谱视图即知识库，
 *   与「空间」同指 —— 用户 2026-12-06 裁决）。
 * - 图谱按钮是**开关**：再点一次回阅读模式（阅读按钮已删，否则用户出不来）。
 *
 * ## ⭐ 2026-12-07 用户批注后的形态
 *
 * - 「整理」按钮移到「图谱」右侧（从目录栏顶部的 TreeActionBar 迁来，space scope）。
 * - 统一搜索框移到「整理」右侧（工具条中间）——直接检索操作，不再占目录栏头部。
 *   两个入口都只在 space scope 出现；搜索点结果 → `onOpenFileByRelPath` 打开预览。
 */

import React from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import type { FileScope, FileViewMode } from '../../store/slices/file.slice';
import { RootFolderSelector } from './RootFolderSelector';
import { GoToInput } from './GoToInput';
import { UnifiedSearchBox } from './UnifiedSearchBox';
import GuideHelpButton from '../onboarding/GuideHelpButton';

interface Props {
  embedded: boolean;
  scope: FileScope;
  rootPath: string;
  viewMode: FileViewMode;
  isSpinning: boolean;
  infoOpen: boolean;
  /**
   * 垃圾箱条目数（用户 2026-12-06 批注）：
   * `> 0` 显示灰色数字徽标；`0` 或 `null`（还没查到）不显示。
   */
  trashCount?: number | null;
  /** 整理面板开着吗（「整理」按钮的激活态；面板本体挂在 index.tsx）。 */
  tidyOpen?: boolean;
  /** 搜索框点结果 → 打开文件预览（相对 root 的路径）。 */
  onOpenFileByRelPath?: (relPath: string) => void;
  onSetViewMode: (mode: FileViewMode) => void;
  onToggleInfo: () => void;
  onToggleOrganize?: () => void;
  onOpenTrash: () => void;
  onRefresh: () => void;
}

const toggleClass = (active: boolean): string =>
  `flex items-center gap-1 px-2 py-1 rounded hover:bg-claude-surfaceInset text-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
    active
      ? 'text-claude-text bg-claude-surfaceInset'
      : 'text-claude-textSecondary hover:text-claude-text'
  }`;

const FileManagerToolbar: React.FC<Props> = ({
  embedded,
  scope,
  rootPath,
  viewMode,
  isSpinning,
  infoOpen,
  trashCount = null,
  tidyOpen = false,
  onOpenFileByRelPath,
  onSetViewMode,
  onToggleInfo,
  onToggleOrganize,
  onOpenTrash,
  onRefresh,
}) => {
  return (
    <div
      data-guide-id="files.toolbar"
      className="flex items-center gap-2 px-4 py-2 border-b border-claude-border shrink-0"
    >
      {!embedded && <RootFolderSelector />}
      {!embedded && <GoToInput />}
      {/* ⭐ 用户 2026-12-06 批注：图谱按钮紧跟「前往」（左侧入口区），不放右簇。
          标签随状态切：阅读模式显示「图谱」（点进去），图谱模式显示「知识库」
          ——本项目里图谱视图即「知识库」，与「空间」同指（用户 2026-12-06 裁决）。 */}
      {scope === 'space' && (
        <button
          onClick={() => onSetViewMode(viewMode === 'graph' ? 'reader' : 'graph')}
          disabled={!rootPath}
          className={toggleClass(viewMode === 'graph')}
          title={viewMode === 'graph' ? '当前在知识库（图谱）视图，点这里回阅读模式' : '进入知识库（空间链接图谱）：节点 = 文件，边 = [[wiki]] / markdown 相对链接'}
        >
          <span className="text-sm leading-none">{viewMode === 'graph' ? '📖' : '🕸'}</span>
          {viewMode === 'graph' ? '知识库' : '图谱'}
        </button>
      )}
      {/* ⭐ 用户 2026-12-07 批注：「整理」移到「图谱」右侧（从目录栏 TreeActionBar 迁来）。
          整理规则 / 提案都只对空间根生效 ⇒ 只在 space scope 出现（与图谱同条件）。 */}
      {scope === 'space' && (
        <button
          onClick={() => onToggleOrganize?.()}
          disabled={!rootPath}
          className={toggleClass(tidyOpen)}
          title="整理：待处理 / 保留 / 移入垃圾箱 —— 规则清理（零模型成本）+ AI 提案（可选调用模型）"
        >
          <span className="text-sm leading-none">🧹</span>
          整理
        </button>
      )}
      {/* ⭐ 用户 2026-12-07 批注：统一搜索框移到工具条中间（「整理」右侧），
          方便直接检索；宽度封顶避免吃掉右侧簇。 */}
      <div className="w-[300px] max-w-[36%] [&>div]:mb-0 shrink">
        <UnifiedSearchBox onOpenFile={(relPath) => onOpenFileByRelPath?.(relPath)} />
      </div>
      <div className="flex-1" />
      {/* ⭐ 用户 2026-12-06 批注：信息留在右簇，只在 space scope。 */}
      {scope === 'space' && (
        <button
          onClick={onToggleInfo}
          disabled={!rootPath}
          className={toggleClass(infoOpen)}
          title="大纲 / 反向链接 / 出链 / 标签"
        >
          <span className="text-sm leading-none">🔗</span>
          信息
        </button>
      )}
      {/* ⭐ plan 166 W0-4 —— 垃圾箱入口（保留期与占用在面板里显示）。
          ⭐ 2026-12-06 用户批注：有内容时显示**灰色数字徽标**，空的就不显示。 */}
      <button
        onClick={onOpenTrash}
        disabled={!rootPath}
        className="flex items-center gap-1 px-2 py-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors text-xs disabled:opacity-50 disabled:cursor-not-allowed"
        title={rootPath ? '垃圾箱：删除的东西在这里，30 天内可还原' : '尚未选择根目录'}
      >
        <span className="text-sm leading-none">🗑</span>
        垃圾箱
        {trashCount !== null && trashCount > 0 && (
          <span
            data-testid="trash-count-badge"
            className="min-w-[1.25rem] px-1 rounded-full bg-claude-border text-[10px] leading-4 text-center text-claude-textSecondary tabular-nums"
            title={`垃圾箱里有 ${trashCount} 条（30 天内可还原）`}
          >
            {trashCount > 99 ? '99+' : trashCount}
          </span>
        )}
      </button>
      {/* Refresh — hotfix-12: 走 `onRefresh` ⇒ 用户总能看见转圈；root 为空时禁用。 */}
      <button
        onClick={onRefresh}
        disabled={!rootPath}
        className="p-1.5 rounded hover:bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        title={rootPath ? '刷新' : '尚未选择根目录'}
      >
        <ArrowPathIcon className={`w-4 h-4 ${isSpinning ? 'animate-spin' : ''}`} />
      </button>
      {/* ⭐ 用户 2026-12-06 批注：帮助按钮放在最右边。 */}
      {!embedded && <GuideHelpButton featureKey="space" />}
    </div>
  );
};

export default FileManagerToolbar;
