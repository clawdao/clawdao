/**
 * SKILL.md 解析器
 * 解析 ClawDao 格式的 SKILL.md 文件（YAML frontmatter + Markdown body）
 */

import yaml from 'js-yaml';
import type { SkillMetadata, ParsedSkill, SkillParameter, SkillExample } from './types';

// 解析 frontmatter
function parseFrontmatter(content: string): { metadata: Partial<SkillMetadata>; body: string } {
  const frontmatterRegex = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;
  const match = content.match(frontmatterRegex);

  if (!match) {
    return {
      metadata: {},
      body: content,
    };
  }

  const frontmatterStr = match[1];
  const body = match[2];

  let metadata: Partial<SkillMetadata> = {};
  try {
    metadata = yaml.load(frontmatterStr) as Partial<SkillMetadata>;
  } catch (error) {
    console.error('[SkillParser] Failed to parse frontmatter:', error);
  }

  return { metadata, body };
}

// 解析参数表格
function parseParametersTable(body: string): SkillParameter[] {
  const parameters: SkillParameter[] = [];
  const tableRegex = /## Parameters\n\|[\s\S]*?\n\|[\s\S]*?\n((?:\|[\s\S]*?\n)+)/g;

  let match;
  while ((match = tableRegex.exec(body)) !== null) {
    const tableContent = match[1];
    const rows = tableContent.trim().split('\n');

    for (const row of rows) {
      const cells = row.split('|').filter((c) => c.trim());
      if (cells.length >= 4) {
        parameters.push({
          name: cells[1].trim(),
          type: cells[2].trim(),
          required: cells[3].trim() === '是',
          description: cells[4]?.trim() || '',
        });
      }
    }
  }

  return parameters;
}

// 解析示例
function parseExamples(body: string): SkillExample[] {
  const examples: SkillExample[] = [];
  const exampleRegex = /## Examples\n((?:```[\s\S]*?```\n?)+)/g;

  let match;
  while ((match = exampleRegex.exec(body)) !== null) {
    const exampleBlocks = match[1];
    const jsonBlocks = exampleBlocks.match(/```json\n([\s\S]*?)```/g) || [];

    for (const block of jsonBlocks) {
      try {
        const jsonStr = block.replace(/```json\n/, '').replace(/```$/, '').trim();
        const obj = JSON.parse(jsonStr);
        examples.push({
          description: '示例',
          input: obj,
        });
      } catch (error) {
        // ignore parse errors
      }
    }
  }

  return examples;
}

// 解析关联技能
function parseRelatedSkills(body: string): string[] {
  const related: string[] = [];
  const relatedRegex = /## Related Skills\n((?:- `[\w-]+`:[\s\S]*?\n)+)/g;

  let match;
  while ((match = relatedRegex.exec(body)) !== null) {
    const content = match[1];
    const skillRefs = content.match(/`([\w-]+)`/g) || [];
    for (const ref of skillRefs) {
      const skillName = ref.replace(/`/g, '');
      if (!related.includes(skillName)) {
        related.push(skillName);
      }
    }
  }

  return related;
}

// 解析 SKILL.md 内容
export function parseSkillContent(id: string, content: string): ParsedSkill {
  const { metadata, body } = parseFrontmatter(content);

  return {
    id,
    metadata: {
      name: metadata.name || id,
      description: metadata.description || '',
      system: metadata.system || false,
      handler: metadata.handler,
      toolName: metadata.toolName,
      category: metadata.category || 'uncategorized',
      license: metadata.license,
      requires: metadata.requires,
      metadata: metadata.metadata,
    },
    body: body.trim(),
    parameters: parseParametersTable(body),
    examples: parseExamples(body),
    relatedSkills: parseRelatedSkills(body),
  };
}

// 解析 SKILL.md 文件路径
export async function parseSkillFile(filePath: string): Promise<ParsedSkill | null> {
  try {
    const response = await fetch(filePath);
    if (!response.ok) return null;
    const content = await response.text();
    const id = filePath.split('/').pop()?.replace('/SKILL.md', '') || filePath;
    return parseSkillContent(id, content);
  } catch (error) {
    console.error('[SkillParser] Failed to parse skill file:', error);
    return null;
  }
}

// 创建简单技能（用于系统内置技能）
export function createSimpleSkill(
  id: string,
  name: string,
  description: string,
  category: string = 'uncategorized'
): ParsedSkill {
  return {
    id,
    metadata: {
      name,
      description,
      system: true,
      category,
    },
    body: '',
    parameters: [],
    examples: [],
    relatedSkills: [],
  };
}