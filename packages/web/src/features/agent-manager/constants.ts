// Agent 管理面板常量定义
import type { CategoryConfig, AgentCategory } from './types';

// 默认图标列表
export const DEFAULT_ICONS = [
  '👨‍💼', '👩‍💼', '👨‍💻', '👩‍💻', '🎨', '🚀', '📊', '💡',
  '🔧', '⚙️', '🎯', '🤝', '📝', '🔍', '🌟', '🎭',
];

// 默认颜色列表
export const DEFAULT_COLORS = [
  '#3B82F6', '#EF4444', '#10B981', '#F59E0B',
  '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16',
];

// 分类配置
export const CATEGORIES: CategoryConfig[] = [
  { id: 'general', label: '通用', color: 'text-sky-600', bgColor: 'bg-sky-100' },
  { id: 'content', label: '内容', color: 'text-rose-600', bgColor: 'bg-rose-100' },
  { id: 'enterprise', label: '企业', color: 'text-emerald-600', bgColor: 'bg-emerald-100' },
  { id: 'education', label: '教育', color: 'text-violet-600', bgColor: 'bg-violet-100' },
  { id: 'management', label: '管理', color: 'text-blue-600', bgColor: 'bg-blue-100' },
  { id: 'development', label: '开发', color: 'text-green-600', bgColor: 'bg-green-100' },
  { id: 'design', label: '设计', color: 'text-purple-600', bgColor: 'bg-purple-100' },
  { id: 'operations', label: '运营', color: 'text-orange-600', bgColor: 'bg-orange-100' },
  { id: 'marketing', label: '营销', color: 'text-pink-600', bgColor: 'bg-pink-100' },
  { id: 'support', label: '支持', color: 'text-cyan-600', bgColor: 'bg-cyan-100' },
  { id: 'research', label: '研究', color: 'text-indigo-600', bgColor: 'bg-indigo-100' },
  { id: 'custom', label: '自定义', color: 'text-gray-600', bgColor: 'bg-gray-100' },
];

// 获取分类配置
export function getCategoryConfig(categoryId: AgentCategory): CategoryConfig {
  return CATEGORIES.find(c => c.id === categoryId) || CATEGORIES[CATEGORIES.length - 1];
}

// 编辑面板宽度
export const EDITOR_SHEET_WIDTH = '480px';

// 网格列数配置
export const GRID_COLUMNS = {
  desktop: 5,
  tablet: 3,
  mobile: 1,
};