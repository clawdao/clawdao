/**
 * publishWriteBack.ts —— 「源文件补丁」的类型与写回（AI 帮发布的落地点）
 *
 * ⭐ v1.0.41 / plan 204 §1.6：AI 不改表单，只补源文件。补丁必须：
 *   · 只补**缺失字段**（before 为空）——不覆盖用户已写好的内容；
 *   · 交用户确认后才写回；写回后由同一套解析器（publishParse）重新解析；
 *   · 写回目标 = 该项的真实源文件：
 *       技能 → `skillService.updateUserSkill(id, 新 SKILL.md 全文)`
 *       员工 → `updateAgentPreset({ id, updates })`
 *       MCP  → `mcpRegistry.updateEnterpriseServer(id, updates)`
 *       应用 → `writeProjectMeta(project.path, partial)`（`.clawdao/project.json`）
 */

import { store } from '../../store';
import { updateAgentPreset } from '../../store/slices/agentPreset.slice';
import { skillService } from '../skills/skills';
import { mcpRegistry } from '../mcp/registry';
import { writeProjectMeta } from '../../apps/project/services/projectMeta';
import type { PublishKind } from './publishParse';

export interface PublishPatchLine {
  /** 源文件里的字段名（如 `version` / `display_name` / `description` / `metadata.permissions`） */
  key: string;
  label: string;
  /** 源文件里当前值（缺失时为空串） */
  before: string;
  /** 补丁后的展示值 */
  after: string;
  /** 写回用的结构化值（字符串或字符串数组） */
  value: string | string[];
}

export interface PublishPatch {
  sourceFile: string;
  kind: PublishKind;
  lines: PublishPatchLine[];
  note?: string;
  /** 不能靠补字段解决的项（只提示，AI 不编造） */
  unsolved: string[];
}

function yamlValue(value: string | string[]): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
  }
  return JSON.stringify(value);
}

/**
 * 把补丁写进 SKILL.md（纯函数）：只插入缺失的 frontmatter 字段，不动正文与已有行。
 *
 * 支持点分键（`metadata.permissions`）：若 frontmatter 已有 `metadata:` 块则插入其缩进子行，
 * 否则退化为顶层 `permissions:`（解析器与安装侧两种写法都认）。
 */
export function patchSkillMarkdown(raw: string, updates: Record<string, string | string[]>): string {
  const text = (raw || '').replace(/^\uFEFF/, '');
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text);
  const body = match ? text.slice(match[0].length) : text;
  const lines = match && match[1] ? match[1].split(/\r?\n/) : [];

  for (const [rawKey, value] of Object.entries(updates)) {
    let key = rawKey;
    if (key.includes('.')) {
      const [parent, child] = key.split('.');
      const parentIdx = lines.findIndex((l) => new RegExp(`^${parent}\\s*:`).test(l));
      if (parentIdx < 0) {
        // 没有 parent 块：整个键不存在 ⇒ 建块（幂等）
        lines.push(`${parent}:`, `  ${child}: ${yamlValue(value)}`);
        continue;
      }
      // 幂等：child 已在该块内 ⇒ 跳过
      let scan = parentIdx + 1;
      let exists = false;
      while (scan < lines.length && /^\s+\S/.test(lines[scan] ?? '')) {
        if (new RegExp(`^\\s+${child}\\s*:`).test(lines[scan] ?? '')) {
          exists = true;
          break;
        }
        scan++;
      }
      if (exists) continue;
      let insertAt = parentIdx + 1;
      while (
        insertAt < lines.length &&
        (/^\s+\S/.test(lines[insertAt] ?? '') || (lines[insertAt] ?? '').trim() === '')
      ) {
        insertAt++;
      }
      lines.splice(insertAt, 0, `  ${child}: ${yamlValue(value)}`);
      continue;
    }
    // 幂等：顶层键已存在 ⇒ 跳过（只补缺失字段，不覆盖用户已填的值）
    if (lines.some((l) => new RegExp(`^${key}\\s*:`).test(l))) continue;
    lines.push(`${key}: ${yamlValue(value)}`);
  }

  const frontmatter = `---\n${lines.join('\n')}\n---\n`;
  return body ? `${frontmatter}${body.replace(/^\r?\n/, '')}` : frontmatter;
}

function linesToUpdates(lines: PublishPatchLine[]): Record<string, string | string[]> {
  const updates: Record<string, string | string[]> = {};
  for (const line of lines) updates[line.key] = line.value;
  return updates;
}

export interface WriteBackResult {
  /** 员工模板：写回后的 preset 对象（调用方据此重新解析出最新项） */
  preset?: Record<string, unknown>;
}

/**
 * 把已确认的补丁写回该项的源文件。
 *
 * @throws 写回失败时抛错（调用方展示错误，不把失败当成功）
 */
export async function writeBackPublishPatch(args: {
  kind: PublishKind;
  id: string;
  sourceText: string;
  lines: PublishPatchLine[];
}): Promise<WriteBackResult> {
  const { kind, id, sourceText, lines } = args;
  const updates = linesToUpdates(lines);
  if (lines.length === 0) return {};

  if (kind === 'skill') {
    const next = patchSkillMarkdown(sourceText, updates);
    await skillService.updateUserSkill(id, next);
    return {};
  }

  if (kind === 'employee') {
    const result = store.dispatch(updateAgentPreset({ id, updates: updates as Record<string, unknown> }));
    const dispatched = result as unknown as { unwrap?: () => Promise<unknown> };
    if (typeof dispatched?.unwrap === 'function') {
      await dispatched.unwrap();
    }
    const items =
      (store.getState() as { agentPreset?: { items?: Array<Record<string, unknown>> } }).agentPreset
        ?.items ?? [];
    const updated = items.find((p) => p?.id === id);
    return { preset: updated };
  }

  if (kind === 'mcp') {
    const updated = await mcpRegistry.updateEnterpriseServer(id, updates as never);
    if (!updated) {
      throw new Error('写回 MCP 配置失败：未找到该 MCP');
    }
    return {};
  }

  // app → .clawdao/project.json
  const projects: Array<{ id?: string; path?: string }> =
    (store.getState() as { project?: { projects?: Array<{ id?: string; path?: string }> } }).project
      ?.projects ?? [];
  const project = projects.find((p) => p.id === id);
  if (!project?.path) {
    throw new Error('写回失败：找不到项目目录');
  }
  const ok = await writeProjectMeta(project.path, updates as never);
  if (!ok) {
    throw new Error('写回 .clawdao/project.json 失败');
  }
  return {};
}
