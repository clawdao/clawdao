// 组织编排画布常量定义
import type { EdgeType } from './types';

// 连线类型配置
export const EDGE_TYPES: { type: EdgeType; label: string; color: string; style: 'solid' | 'dashed' }[] = [
  { type: 'hierarchy', label: '层级', color: '#3B82F6', style: 'solid' },
  { type: 'collaborate', label: '协作', color: '#10B981', style: 'dashed' },
  { type: 'escalate', label: '升级', color: '#EF4444', style: 'solid' },
  { type: 'consult', label: '咨询', color: '#8B5CF6', style: 'solid' },
];

// 获取连线类型配置
export function getEdgeTypeConfig(type: EdgeType) {
  return EDGE_TYPES.find((t) => t.type === type) || EDGE_TYPES[0];
}

// 节点尺寸
export const NODE_WIDTH = 180;
export const NODE_HEIGHT = 120;

// 布局间距
export const LAYOUT_HORIZONTAL_GAP = 200;
export const LAYOUT_VERTICAL_GAP = 150;

// 状态颜色映射
export const STATUS_COLORS: Record<string, string> = {
  idle: '#10B981',
  busy: '#F59E0B',
  error: '#EF4444',
  offline: '#9CA3AF',
};

// 画布默认视图
export const DEFAULT_VIEWPORT = { x: 0, y: 0, zoom: 1 };

// 导出列表
export * from './types';