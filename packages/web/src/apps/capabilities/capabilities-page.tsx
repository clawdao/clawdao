/**
 * CapabilitiesPage - 能力页面
 * 包含：智能体、技能、MCP 三个 Tab
 * 重构自 CommunityPage
 */

import React, { useState, useRef } from 'react';
import {
  WrenchIcon,
  CommandLineIcon,
  CircleStackIcon,
  SparklesIcon,
  UserGroupIcon,
} from '@heroicons/react/24/solid';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { SkillsTab } from './components/SkillsTab';
import { MCPTab } from './components/MCPTab';
import { DreamingTab } from './components/DreamingTab';
import { MemoryTab } from '../knowledge/components/MemoryTab/index.js';
import { EmployeeTemplateCards } from '../../features/employee-tab/components/EmployeeTemplateCards';
import GuideHelpButton from '../../components/onboarding/GuideHelpButton';
import { navigateToPublish } from '../../services/navigation';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../features/contextMenu/editOps';

type TabType = 'staff' | 'skills' | 'mcp' | 'memory' | 'dreaming';

// ⭐ v1.0.37 / plan 162：「员工」置顶（demo v1 起用户确认的排序）。
const tabs = [
  { key: 'staff' as TabType, label: '员工', icon: UserGroupIcon },
  { key: 'skills' as TabType, label: '技能', icon: WrenchIcon },
  { key: 'mcp' as TabType, label: 'MCP', icon: CommandLineIcon },
  { key: 'memory' as TabType, label: '记忆', icon: CircleStackIcon },
  { key: 'dreaming' as TabType, label: '梦境', icon: SparklesIcon },
];

const CapabilitiesPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabType>('staff');
  const [collapsed, setCollapsed] = useState(false);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'capabilities',
    items: [
      {
        id: 'capabilities.copyPageText',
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
      {/* Left Sidebar */}
      <div
        className={`${collapsed ? 'w-14' : 'w-56'} border-r border-claude-border bg-claude-surface flex flex-col transition-all duration-200`}
      >
        <div className="flex items-center justify-between px-3 py-3 border-b border-claude-border">
          {!collapsed && (
            <div>
              <h1 className="text-sm font-semibold text-claude-text">能力中心</h1>
              {!collapsed && (
                <p className="text-xs text-claude-textSecondary mt-0.5">管理技能、MCP 与员工梦境</p>
              )}
            </div>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
            title={collapsed ? '展开' : '折叠'}
          >
            {collapsed ? <ChevronRightIcon className="w-4 h-4" /> : <ChevronLeftIcon className="w-4 h-4" />}
          </button>
        </div>
        <nav data-guide-id="capabilities.tabs" className="flex-1 overflow-y-auto py-2">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                data-guide-id={`capabilities.tab${tab.key.charAt(0).toUpperCase()}${tab.key.slice(1)}`}
                onClick={() => setActiveTab(tab.key)}
                className={`w-full text-left px-3 py-2.5 text-sm font-medium transition-colors flex items-center gap-3 ${
                  isActive
                    ? 'bg-claude-accent/10 text-claude-accent border-r-2 border-claude-accent'
                    : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
                }`}
                title={tab.label}
              >
                <Icon className="w-5 h-5 shrink-0" />
                {!collapsed && <span>{tab.label}</span>}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Right Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* v1.0.32 — 页签引导入口。走 window bus → OnboardingGuideHost。 */}
        {/* ⭐ v1.0.41 / plan 204 —— 能力页顶部动作区：「去发布」唯一入口（跳到独立发布页 /publish） */}
        <div className="flex items-center justify-end gap-2 px-3 py-1.5 border-b border-claude-border">
          <button
            type="button"
            data-testid="capabilities-publish-btn"
            onClick={() => navigateToPublish()}
            className="px-3 py-1.5 rounded-lg bg-claude-accent text-white text-xs font-medium hover:bg-claude-accent/90 transition-colors"
          >
            去发布
          </button>
          <GuideHelpButton featureKey="capabilities" />
        </div>
        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {/* 员工 Tab —— ⭐ plan 162：卡片列表页（默认不选中任何模板） */}
          {activeTab === 'staff' && (
            <div className="h-full">
              <EmployeeTemplateCards />
            </div>
          )}

          {/* Skills Tab */}
          {activeTab === 'skills' && (
            <div className="h-full">
              <SkillsTab />
            </div>
          )}

          {/* MCP Tab */}
          {activeTab === 'mcp' && (
            <div className="h-full">
              <MCPTab />
            </div>
          )}

          {/* Memory Tab */}
          {activeTab === 'memory' && (
            <div className="h-full">
              <MemoryTab />
            </div>
          )}

          {/* Dreaming Tab — 后台调度系统（Light/REM/Deep 自动跑），独立于记忆数据视图 */}
          {activeTab === 'dreaming' && (
            <div className="h-full">
              <DreamingTab />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CapabilitiesPage;
