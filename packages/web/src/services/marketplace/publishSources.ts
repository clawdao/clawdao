/**
 * publishSources.ts —— 「去发布」的四类来源收集（唯一实现）
 *
 * ⭐ v1.0.41 / plan 204：发布窗口不再有「手填表单」，左栏列出的每一项都是
 * **本机真实存在、可被解析的内容**：
 *   · 技能 → `skillService` 里 `isUserCreated === true` 的技能 + 它的 `SKILL.md`
 *   · MCP  → `mcpRegistry` 里「我创建的」（`type === 'enterprise'`）
 *   · 员工 → Redux `agentPreset.items`（员工模板）
 *   · 应用 → Redux `project.projects` + `.clawdao/project.json` + `.clawdao/source.json`
 *
 * 每个来源都交给 `publishParse.ts` 解析成 `ParsedPublishSource`（纯函数），
 * 这里只负责「取原始数据 + 组装成列表项」——没有第二份解析口径。
 */

import { skillService, type Skill } from '../skills/skills';
import { mcpRegistry } from '../mcp/registry';
import { readProjectMeta } from '../../apps/project/services/projectMeta';
import { readProjectBinding } from '../../apps/project/services/projectBinding';
import type { Project } from '../../apps/project/types';
import {
  parseAppSource,
  parseEmployeeSource,
  parseMcpSource,
  parseSkillSource,
  PUBLISH_KIND_LABELS,
  type EmployeePresetLike,
  type McpServerLike,
  type ParsedPublishSource,
  type ProjectBindingLike,
  type ProjectLike,
  type ProjectMetaLike,
  type PublishKind,
  type PublishStatus,
} from './publishParse';

export interface PublishSourceItem {
  /** 唯一键：`${kind}:${id}` */
  key: string;
  kind: PublishKind;
  id: string;
  title: string;
  subtitle: string;
  status: PublishStatus;
  parsed: ParsedPublishSource;
}

function subtitleOf(parsed: ParsedPublishSource): string {
  const kindLabel = PUBLISH_KIND_LABELS[parsed.kind];
  return `${kindLabel} · v${parsed.version || '1.0.0'} · ${parsed.slug}`;
}

export function toSourceItem(
  kind: PublishKind,
  id: string,
  parsed: ParsedPublishSource,
): PublishSourceItem {
  return {
    key: `${kind}:${id}`,
    kind,
    id,
    title: parsed.title || id,
    subtitle: subtitleOf(parsed),
    status: parsed.status,
    parsed,
  };
}

/** 是否「我创建的技能」—— 与 `SkillRow.isUserCreatedSkill` 同一判据（只认真值）。 */
function isPublishableUserSkill(skill: Skill): boolean {
  return skill.isUserCreated === true;
}

/** 收集用户可发布的技能（SKILL.md 读取失败 ⇒ 该项为 blocked，不隐藏）。 */
export async function loadSkillSources(): Promise<PublishSourceItem[]> {
  try {
    await skillService.init();
  } catch {
    // 注册表初始化失败时 getSkills() 仍返回已有列表（可能为空）
  }
  const skills = skillService.getSkills().filter(isPublishableUserSkill);
  const items: PublishSourceItem[] = [];
  for (const skill of skills) {
    let source: string | null = null;
    try {
      source = await skillService.getUserSkillContent(skill.id);
    } catch {
      source = null;
    }
    const parsed = parseSkillSource({
      id: skill.id,
      source,
      fallback: {
        name: skill.name,
        description: skill.description,
        category: skill.category,
        tags: skill.tags,
      },
    });
    items.push(toSourceItem('skill', skill.id, parsed));
  }
  return items;
}

/** 收集「我创建的 MCP」（企业 MCP）；只读配置键名，不读 env 值。 */
export async function loadMcpSources(): Promise<PublishSourceItem[]> {
  try {
    await mcpRegistry.init();
  } catch {
    // ignore
  }
  const servers = mcpRegistry.getEnterpriseServers();
  return servers.map((server) =>
    toSourceItem(
      'mcp',
      server.id,
      parseMcpSource({ server: server as unknown as McpServerLike }),
    ),
  );
}

/** 收集员工模板（Redux 里的全部 preset，含内置）。 */
export function buildEmployeeSources(presets: unknown[]): PublishSourceItem[] {
  return presets.map((preset) => {
    const record = preset as { id?: string };
    const id = String(record?.id || '');
    return toSourceItem(
      'employee',
      id,
      parseEmployeeSource({ preset: preset as EmployeePresetLike }),
    );
  });
}

/** 收集应用（项目 + `.clawdao/project.json` + `.clawdao/source.json`）。 */
export async function loadAppSources(projects: Project[]): Promise<PublishSourceItem[]> {
  const items = await Promise.all(
    projects.map(async (project) => {
      let meta: ProjectMetaLike | null = null;
      let binding: ProjectBindingLike | null = null;
      try {
        const res = await readProjectMeta(project.path);
        if (res.status === 'ok') meta = res.meta as unknown as ProjectMetaLike;
      } catch {
        meta = null;
      }
      try {
        binding = (await readProjectBinding(project.path)) as unknown as ProjectBindingLike;
      } catch {
        binding = null;
      }
      return toSourceItem(
        'app',
        project.id,
        parseAppSource({
          project: project as unknown as ProjectLike,
          meta,
          binding,
        }),
      );
    }),
  );
  return items;
}
