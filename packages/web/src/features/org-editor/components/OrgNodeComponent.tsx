import React from 'react';
import { Handle, Position } from '@xyflow/react';
import type { OrgNodeData } from '../types';
import { NODE_WIDTH, NODE_HEIGHT, STATUS_COLORS } from '../constants';

interface OrgNodeComponentProps {
  data: OrgNodeData;
  selected?: boolean;
}

export const OrgNodeComponent: React.FC<OrgNodeComponentProps> = ({ data, selected }) => {
  return (
    <div
      className={`relative rounded-xl border-2 transition-all duration-200 ${
        selected ? 'border-claude-accent shadow-lg shadow-claude-accent/20' : 'border-claude-border'
      }`}
      style={{
        width: NODE_WIDTH,
        minHeight: NODE_HEIGHT,
        backgroundColor: '#ffffff',
      }}
    >
      {/* 顶部彩色条 */}
      <div
        className="absolute top-0 left-0 right-0 h-1 rounded-t-xl"
        style={{ backgroundColor: data.color || '#3B82F6' }}
      />

      {/* 连接点 */}
      <Handle
        type="target"
        position={Position.Top}
        className="w-3 h-3 border-2 border-white bg-claude-accent"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        className="w-3 h-3 border-2 border-white bg-claude-accent"
      />

      {/* 内容区域 */}
      <div className="p-3 pt-4">
        {/* 头像和状态 */}
        <div className="flex items-center gap-2 mb-2">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center text-lg"
            style={{ backgroundColor: `${data.color || '#3B82F6'}15` }}
          >
            {data.icon || '👤'}
          </div>
          <span
            className="w-2.5 h-2.5 rounded-full"
            style={{ backgroundColor: STATUS_COLORS[data.status || 'idle'] }}
          />
        </div>

        {/* 名称 */}
        <h4 className="font-semibold text-claude-text text-sm truncate">
          {data.name}
        </h4>

        {/* 角色标题 */}
        {data.roleTitle && (
          <p className="text-xs text-claude-textSecondary mt-1">
            {data.roleTitle}
          </p>
        )}

        {/* 底部操作提示 */}
        <div className="absolute bottom-1 right-2">
          <span className="text-[10px] text-claude-textSecondary/60">
            拖拽移动
          </span>
        </div>
      </div>
    </div>
  );
};