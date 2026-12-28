/**
 * AppsPage — 应用/项目 Tab
 *
 * v1.0.22 之前：渲染 AgentHub（智能体管理）
 * v1.0.23+ 重构：渲染 ProjectsPage（项目管理）
 * 
 * 项目是 ClawDao 的工作单元：
 * - 一个项目 = 一个本地文件夹
 * - CEO 对话、员工会话都隶属于一个项目
 * - 可以从「发现」页面远程克隆/下载
 * - 本质是文件夹式管理，无需 Docker 或其他运行时依赖
 */
import React, { useRef } from 'react';
import { ProjectsPage } from './project/components/ProjectsPage';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../features/contextMenu/editOps';

const AppsPage: React.FC = () => {
  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'apps',
    items: [
      {
        id: 'apps.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  return (
    <div ref={rootRef} className="h-full flex bg-claude-bg">
      <ProjectsPage />
    </div>
  );
};

export default AppsPage;
