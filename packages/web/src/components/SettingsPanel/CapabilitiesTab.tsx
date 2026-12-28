/**
 * Capabilities Tab 组件
 * 能力 Tab - 包含技能和 MCP 管理
 */

import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { PuzzlePieceIcon, CommandLineIcon } from '@heroicons/react/24/solid';
import { mcpRegistry } from '../../services/mcp';
import { MCPPanel } from './mcp/MCPPanel';
import { SkillsPanel } from './skills/SkillsPanel';

type CapabilitiesSubTab = 'skills' | 'mcp';

export const CapabilitiesTab: React.FC = () => {
  const { t } = useTranslation();
  const [activeSubTab, setActiveSubTab] = useState<CapabilitiesSubTab>('skills');
  const [mcpStats, setMcpStats] = useState({ systemCount: 0, enterpriseCount: 0, enabledCount: 0 });

  useEffect(() => {
    // 初始化 MCP 注册表
    mcpRegistry.init().then(() => {
      setMcpStats(mcpRegistry.getStats());
    });
  }, []);

  const handleMcpChange = () => {
    setMcpStats(mcpRegistry.getStats());
  };

  return (
    <div className="space-y-4">
      {/* 子 Tab 切换 */}
      <div className="flex border-b border-claude-border">
        <button
          onClick={() => setActiveSubTab('skills')}
          className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 ${
            activeSubTab === 'skills'
              ? 'text-claude-accent border-claude-accent'
              : 'text-claude-textSecondary border-transparent hover:text-claude-text'
          }`}
        >
          <PuzzlePieceIcon className="w-5 h-5" />
          {t('settings.capabilities.skills.title')}
        </button>
        <button
          onClick={() => setActiveSubTab('mcp')}
          className={`flex items-center gap-2 px-4 py-3 text-sm font-medium transition-colors border-b-2 ${
            activeSubTab === 'mcp'
              ? 'text-claude-accent border-claude-accent'
              : 'text-claude-textSecondary border-transparent hover:text-claude-text'
          }`}
        >
          <CommandLineIcon className="w-5 h-5" />
          {t('settings.capabilities.mcp.title')}
          <span className="ml-1 px-1.5 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent text-xs">
            {mcpStats.systemCount}
          </span>
        </button>
      </div>

      {/* 子面板内容 */}
      <div className="py-4">
        {activeSubTab === 'skills' && <SkillsPanel />}
        {activeSubTab === 'mcp' && <MCPPanel onChange={handleMcpChange} />}
      </div>
    </div>
  );
};

export default CapabilitiesTab;