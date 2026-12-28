/**
 * capabilityLabels —— 「能力」弹窗的**文案与分类**（单一来源）。
 *
 * ⭐ 为什么从 `CapabilityDropdown.tsx` 里拆出来：
 *   那个文件已经顶到 **800 行硬门槛**（CI 有 `file-length` 闸门）⇒
 *   新增功能时必须拆，而不是加豁免。
 *
 * 拆出去的只有**纯文案 + 纯类型**（零副作用）⇒ 拆分不改变行为。
 */

/** 弹窗默认文案（可被 `labels` prop 覆盖，便于测试 / 复用）。 */
export const DEFAULT_LABELS = {
  trigger: '能力',
  selectedCount: (n: number) => `已选 ${n} 项能力`,
  searchPlaceholder: '搜索能力…',
  moreChipsLabel: (n: number) => `+${n} ▾`,
  emptyHint: '暂无可用能力',
  closeButton: '关闭',
};

export type CapabilityLabels = typeof DEFAULT_LABELS;

/** 列表里的一项能力（技能或 MCP server）。 */
export interface CapabilityItem {
  id: string;
  /** Display name (Chinese preferred, fallback to id). */
  name: string;
  /** Short description for the list row. */
  description?: string;
  /** Category id for filtering. */
  category: string;
  /** 'skill' or 'mcp-server'. */
  kind: 'skill' | 'mcp-server';
  /** Whether this item is currently enabled in the registry. */
  enabled: boolean;
}

/** 分类 id ⇒ 中文显示名。 */
export function categoryDisplayName(cat: string): string {
  switch (cat) {
    case 'all':
      return '全部';
    case 'mcp':
      return 'MCP';
    case 'search':
      return '搜索';
    case 'developer':
      return '开发工具';
    case 'productivity':
      return '效率工具';
    case 'browser':
      return '浏览器';
    case 'design':
      return '设计';
    case 'data-api':
      return '数据 & API';
    case 'ai-capability':
      return 'AI 能力';
    case 'memory':
      return '记忆';
    case 'web':
      return 'Web';
    case 'role':
      return '角色';
    case 'other':
      return '其他';
    case 'enterprise':
      return '企业级';
    // ⭐ fix-47：用户自己装的技能（`~/.clawdao/skills/`）——
    //   之前这个分类没有中文名 ⇒ 列表里直接显示英文 `user-installed`，
    //   用户根本认不出哪些是自己装的。
    case 'user-installed':
      return '已安装';
    default:
      return cat;
  }
}
