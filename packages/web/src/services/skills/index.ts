/**
 * skills/index.ts — Sub-Plan F-2 U1 barrel file
 *
 * Re-exports all types and utilities from the skills module.
 * Required by skills/skills.ts import './index'.
 */
export type {
  SkillMetadata,
  SkillParameter,
  SkillExample,
  ParsedSkill,
  SkillConfig,
  SkillCategory,
  SkillRegistry,
} from './types';
export { SYSTEM_SKILL_CATEGORIES } from './types';
export { parseSkillContent, createSimpleSkill } from './parser';

// Re-export Skill interface from skills.ts for compatibility
export type { Skill, SkillCategory as SkillCategoryAlias } from './skills';
export { SKILL_CATEGORIES, skillService } from './skills';

// Re-export scanned skill catalog
export { buildSkillCatalog } from './scannedCatalog';