/**
 * 技能类型定义
 * 定义 ClawDao 技能注册表使用的所有结构。
 */

// 技能元数据
export interface SkillMetadata {
  name: string;
  description: string;
  system: boolean;
  handler?: string;
  toolName?: string;
  category: string;
  license?: string;
  requires?: {
    env?: string[];
    bins?: string[];
  };
  metadata?: {
    author?: string;
    version?: string;
  };
}

// 参数定义
export interface SkillParameter {
  name: string;
  type: string;
  required: boolean;
  description: string;
}

// 示例
export interface SkillExample {
  description: string;
  input: Record<string, unknown>;
}

// 解析后的技能
export interface ParsedSkill {
  id: string;
  metadata: SkillMetadata;
  body: string;
  parameters: SkillParameter[];
  examples: SkillExample[];
  relatedSkills: string[];
}

// 技能配置
export interface SkillConfig {
  id: string;
  enabled: boolean;
  config?: Record<string, unknown>;
}

// 技能分类
export interface SkillCategory {
  id: string;
  name_zh: string;
  name_en: string;
  description?: string;
}

// 技能注册表
export interface SkillRegistry {
  categories: SkillCategory[];
  skills: ParsedSkill[];
}

// 系统技能分类
export const SYSTEM_SKILL_CATEGORIES: SkillCategory[] = [
  { id: 'file-system', name_zh: '文件系统', name_en: 'File System' },
  { id: 'browser', name_zh: '浏览器', name_en: 'Browser' },
  { id: 'developer', name_zh: '开发者工具', name_en: 'Developer Tools' },
  { id: 'communication', name_zh: '通讯', name_en: 'Communication' },
  { id: 'productivity', name_zh: '效率工具', name_en: 'Productivity' },
  { id: 'ai', name_zh: 'AI 能力', name_en: 'AI Capabilities' },
];