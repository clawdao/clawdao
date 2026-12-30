/**
 * publishSources.ts —— 「去发布」的四类来源收集（唯一实现）
 *
 * ⭐ v1.0.41 / plan 204：发布窗口不再有「手填表单」，左栏列出的每一项都是
 * **本机真实存在、可被解析的内容**：
 *   · 技能 → `skillService` 里 `isUserCreated === true` 的技能 + 它的 `SKILL.md`
 *   · MCP  → `mcpRegistry` 里「我创建的」（`type === 'enterprise'`）
 *   · 员工 → Redux `agentPreset.items` 中**用户自己创建的**模板
 *             （排除 `isBuiltIn` 与内置种子 id —— 系统默认员工不能发布）
 *   · 应用 → Redux `project.projects` + `.clawdao/project.json` + `.clawdao/source.json`
 *
 * 每个来源都交给 `publishParse.ts` 解析成 `ParsedPublishSource`（纯函数），
 * 这里只负责「取原始数据 + 组装成列表项」——没有第二份解析口径。
 */

import { skillService, type Skill } from '../skills/skills';
import { mcpRegistry } from '../mcp/registry';
import { readProjectMeta } from '../../apps/project/services/projectMeta';
import { readProjectBinding } from '../../apps/project/services/projectBinding';
import { agentPresets as BUILT_IN_SEED_PRESETS } from '../../features/agent-manager/data/employeeTemplates';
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
/**
 * 内置种子员工 id 集合（`employeeTemplates.ts` 种子全量，含「夏至 default」「自媒体达人 content-creator」等）。
 * 与 `agentPreset.slice.ts` 的 `syncBuiltInPresets` 合并口径一致：种子 id 属于系统模板，
 * 即便远端 `agent_preset_list` 返回的条目漏标 `isBuiltIn`，也不能被当成用户自建发布出去。
 */
const BUILT_IN_SEED_IDS = new Set(
  BUILT_IN_SEED_PRESETS.map((p) => String(p.id)),
);

/** 「我创建的员工」= 非内置（`isBuiltIn !== true`）且不在系统种子集合里。 */
export function isPublishableEmployeePreset(preset: unknown): boolean {
  const record = preset as { id?: unknown; isBuiltIn?: unknown } | null | undefined;
  if (!record || typeof record !== 'object') return false;
  if (record.isBuiltIn === true) return false;
  const id = String(record.id ?? '');
  if (!id) return false;
  return !BUILT_IN_SEED_IDS.has(id);
}

export function buildEmployeeSources(presets: unknown[]): PublishSourceItem[] {
  return presets
    .filter(isPublishableEmployeePreset)
    .map((preset) => {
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
