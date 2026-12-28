/**
 * MCP 服务器选择器组件
 * 用于在会话创建/编辑时选择关联的 MCP 服务器
 */

import React, { useState, useEffect } from 'react';
import {
  MagnifyingGlassIcon,
  CommandLineIcon,
  CheckIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/solid';
import { mcpRegistry } from '../../services/mcp';
import { SYSTEM_MCP_CATEGORIES } from '../../services/mcp/types';
import type { MCPServerConfig, MCPCategory } from '../../services/mcp/types';

interface MCPServerSelectorProps {
  selectedServerIds: string[];
  onChange: (serverIds: string[]) => void;
  disabled?: boolean;
}

export const MCPServerSelector: React.FC<MCPServerSelectorProps> = ({
  selectedServerIds,
  onChange,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [servers, setServers] = useState<MCPServerConfig[]>([]);

  useEffect(() => {
    mcpRegistry.init().then(() => {
      setServers(mcpRegistry.getEnabledServers());
    });
  }, []);

  // 过滤服务器
  const filteredServers = servers.filter((server) => {
    if (selectedCategory !== 'all' && server.category !== selectedCategory) {
      return false;
    }
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      return (
        server.name.toLowerCase().includes(query) ||
        server.name_zh?.toLowerCase().includes(query) ||
        server.description.toLowerCase().includes(query) ||
        server.description_zh?.toLowerCase().includes(query)
      );
    }
    return true;
  });

  const toggleServer = (serverId: string) => {
    if (selectedServerIds.includes(serverId)) {
      onChange(selectedServerIds.filter((id) => id !== serverId));
    } else {
      onChange([...selectedServerIds, serverId]);
    }
  };

  const getCategoryName = (categoryId: string): string => {
    const cat = SYSTEM_MCP_CATEGORIES.find((c) => c.id === categoryId || c.id === (categoryId as MCPCategory));
    return cat?.name_zh || categoryId;
  };

  return (
    <div className="relative">
      {/* Trigger button */}
      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        disabled={disabled}
        className={`w-full flex items-center justify-between px-3 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm transition-colors ${
          disabled
            ? 'opacity-50 cursor-not-allowed'
            : 'hover:border-claude-accent/50 cursor-pointer'
        }`}
      >
        <div className="flex items-center gap-2">
          <CommandLineIcon className="w-4 h-4 text-claude-accent" />
          <span className="text-claude-text">
            {selectedServerIds.length > 0
              ? `已选择 ${selectedServerIds.length} 个 MCP 服务`
              : '选择 MCP 服务（可选）'}
          </span>
        </div>
        <ChevronDownIcon
          className={`w-4 h-4 text-claude-textSecondary transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-claude-surface border border-claude-border rounded-lg shadow-lg max-h-80 overflow-hidden flex flex-col">
          {/* Search */}
          <div className="p-2 border-b border-claude-border">
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-2 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索 MCP..."
                className="w-full pl-8 pr-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-xs focus:outline-none focus:border-claude-accent"
              />
            </div>
          </div>

          {/* Category tabs */}
          <div className="flex flex-wrap gap-1 p-2 border-b border-claude-border">
            <button
              onClick={() => setSelectedCategory('all')}
              className={`px-2 py-0.5 rounded text-xs ${
                selectedCategory === 'all'
                  ? 'bg-claude-accent text-white'
                  : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              全部
            </button>
            {SYSTEM_MCP_CATEGORIES.filter(c => c.id !== 'all').slice(0, 4).map((cat) => (
              <button
                key={cat.id}
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-2 py-0.5 rounded text-xs ${
                  selectedCategory === cat.id
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                {cat.name_zh}
              </button>
            ))}
          </div>

          {/* Server list */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {filteredServers.length === 0 ? (
              <div className="text-center py-4 text-claude-textSecondary text-xs">
                暂无启用的 MCP 服务
              </div>
            ) : (
              filteredServers.map((server) => {
                const isSelected = selectedServerIds.includes(server.id);
                return (
                  <button
                    key={server.id}
                    onClick={() => toggleServer(server.id)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left transition-colors ${
                      isSelected
                        ? 'bg-claude-accent/10 border border-claude-accent/30'
                        : 'hover:bg-claude-surfaceInset border border-transparent'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-claude-accent border-claude-accent'
                          : 'border-claude-border'
                      }`}
                    >
                      {isSelected && (
                        <CheckIcon className="w-3 h-3 text-white" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium text-claude-text truncate">
                        {server.name_zh || server.name}
                      </div>
                      <div className="text-[10px] text-claude-textSecondary truncate">
                        {server.description_zh || server.description}
                      </div>
                    </div>
                    <span className="text-[10px] px-1 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary shrink-0">
                      {getCategoryName(server.category)}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="p-2 border-t border-claude-border flex justify-end">
            <button
              onClick={() => setIsOpen(false)}
              className="px-3 py-1 text-xs text-claude-textSecondary hover:text-claude-text"
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* Click outside to close */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setIsOpen(false)}
        />
      )}
    </div>
  );
};

export default MCPServerSelector;