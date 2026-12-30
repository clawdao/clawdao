/**
 * publishAi.ts —— 「🤖 让 AI 帮我发布」（内置技能 `publish-to-market` 的执行侧）
 *
 * ⭐ v1.0.41 / plan 204 §1.6：AI **不改表单、不改价、不编造阻塞项**。
 *   输入 = 当前选中项的源文件解析结果（只读）；输出 = 源文件补丁（`PublishPatch`）：
 *   · 只针对**缺失且可补**的字段（非 blocking、有对应字段名）；
 *   · blocking 项（MCP 缺 url/command、应用缺 projectUuid、员工引用本机知识库）
 *     只进 `unsolved`，**绝不**让模型生成值；
 *   · 写回由 `publishWriteBack.ts` 负责，写回后由同一套解析器重新解析。
 */

import skillPrompt from '../../skills/system/publish-to-market/SKILL.md?raw';
import { llmComplete } from '../llm/dispatch';
import { buildLlmDispatchContext } from '../llm/dispatchContext';
import { PUBLISH_KIND_LABELS, SKILL_PERMISSION_VALUES, type ParsedPublishSource, type PublishKind } from './publishParse';
import type { PublishPatch, PublishPatchLine } from './publishWriteBack';

export const PUBLISH_AI_SKILL_ID = 'publish-to-market';

/** 每类内容：可补字段 → 源文件里的键 / 展示标签。 */
export const FILLABLE_FIELDS: Record<PublishKind, Record<string, { sourceKey: string; label: string }>> = {
  skill: {
    version: { sourceKey: 'version', label: 'Skill 版本号' },
    display_name: { sourceKey: 'display_name', label: '中文展示名' },
    display_name_en: { sourceKey: 'display_name_en', label: '英文展示名' },
    description_zh: { sourceKey: 'description_zh', label: '中文描述' },
    description_en: { sourceKey: 'description_en', label: '英文描述' },
    permissions: { sourceKey: 'metadata.permissions', label: '权限声明' },
  },
  employee: {
    name: { sourceKey: 'name', label: '员工模板名称' },
    description: { sourceKey: 'description', label: '员工模板描述' },
  },
  mcp: {
    name_zh: { sourceKey: 'name_zh', label: 'MCP 中文名称' },
    description_zh: { sourceKey: 'description_zh', label: 'MCP 中文描述' },
  },
  app: {
    name: { sourceKey: 'name', label: '应用名称' },
    description: { sourceKey: 'description', label: '应用描述' },
  },
};

interface FillTarget {
  field: string;
  sourceKey: string;
  label: string;
  message: string;
}

export function collectFillTargets(parsed: ParsedPublishSource): { fillable: FillTarget[]; unsolved: string[] } {
  const spec = FILLABLE_FIELDS[parsed.kind];
  const fillable: FillTarget[] = [];
  const unsolved: string[] = [];
  for (const issue of parsed.issues) {
    const target = issue.field && !issue.blocking ? spec[issue.field] : undefined;
    if (target && issue.field) {
      fillable.push({ field: issue.field, sourceKey: target.sourceKey, label: target.label, message: issue.message });
    } else {
      unsolved.push(issue.message);
    }
  }
  return { fillable, unsolved };
}

/** 构造给模型的提示词（导出以便守卫断言「确实带上了内置技能文本」）。 */
export function buildPublishAiPrompt(parsed: ParsedPublishSource, fillable: FillTarget[]): string {
  const allowedKeys = fillable.map((f) => f.field);
  const schemaHint =
    parsed.kind === 'skill'
      ? 'version 为版本号字符串（如 "1.0.0"）；display_name / display_name_en 为展示名；description_zh / description_en 为一句话描述；permissions 为数组，取值仅限 network / exec / read / write。'
      : '各字段均为字符串（name / name_zh 名称，description / description_zh 一句话描述）。';
  return [
    skillPrompt,
    '',
    '---',
    '',
    '## 本次任务',
    `发布类型：${PUBLISH_KIND_LABELS[parsed.kind]}（${parsed.kind}）`,
    `源文件：${parsed.sourceFile}`,
    '',
    '### 当前源文件',
    '```',
    parsed.sourceText.slice(0, 6000),
    '```',
    '',
    '### 待补字段（仅这些字段允许出现在结果里）',
    ...fillable.map((f) => `- ${f.field}：${f.message}`),
    '',
    '### 不能补的项（不要为它们生成任何值）',
    ...(collectFillTargets(parsed).unsolved.length > 0
      ? collectFillTargets(parsed).unsolved.map((u) => `- ${u}`)
      : ['- 无']),
    '',
    '### 输出要求',
    '只返回一个 JSON 对象，不要 markdown 代码块、不要解释：',
    `{"fields": {${allowedKeys.map((k) => `"${k}": "..."`).join(', ')}}, "note": "一句话说明依据"}`,
    `只允许这些键：${allowedKeys.join(' / ')}。`,
    schemaHint,
    '不得编造源文件里没有依据的值；不得修改定价；不得为「不能补的项」输出任何字段。',
  ].join('\n');
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  const raw = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function coerceValue(field: string, raw: unknown): string | string[] | null {
  if (field === 'permissions') {
    if (!Array.isArray(raw)) return null;
    const perms = raw
      .filter((v): v is string => typeof v === 'string')
      .filter((v) => (SKILL_PERMISSION_VALUES as readonly string[]).includes(v));
    return perms.length > 0 ? Array.from(new Set(perms)) : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed || null;
  }
  return null;
}

function existingFieldValue(parsed: ParsedPublishSource, field: string): string {
  const row = parsed.fields.find((f) => f.key === field);
  if (!row || row.value === '—' || row.value === '未声明' || row.value === '空') return '';
  return row.value;
}

/** 把模型输出折算成只含「允许字段」的补丁；不合法/缺失的值直接丢弃。 */
export function buildPublishPatchFromModelOutput(
  parsed: ParsedPublishSource,
  fillable: FillTarget[],
  modelText: string,
): PublishPatch {
  const { unsolved } = collectFillTargets(parsed);
  const json = extractJsonObject(modelText);
  if (!json) {
    return {
      sourceFile: parsed.sourceFile,
      kind: parsed.kind,
      lines: [],
      note: 'AI 返回的内容不是合法 JSON，未生成补丁；请重试或手动改源文件',
      unsolved,
    };
  }
  const fields = (json.fields && typeof json.fields === 'object' ? json.fields : {}) as Record<string, unknown>;
  const lines: PublishPatchLine[] = [];
  for (const target of fillable) {
    if (!(target.field in fields)) continue;
    const value = coerceValue(target.field, fields[target.field]);
    if (value === null) continue;
    lines.push({
      key: target.sourceKey,
      label: target.label,
      before: existingFieldValue(parsed, target.field),
      after: Array.isArray(value) ? value.join(', ') : value,
      value,
    });
  }
  const note = typeof json.note === 'string' && json.note.trim() ? json.note.trim() : undefined;
  return {
    sourceFile: parsed.sourceFile,
    kind: parsed.kind,
    lines,
    note: lines.length > 0 ? note : note || 'AI 没有给出可写回的字段值',
    unsolved,
  };
}

/**
 * 让 AI 为当前源文件起草补丁（不写回、不提交 —— 只返回 diff 交用户确认）。
 *
 * ⚠️ 永不抛错：模型不可用 / 返回不合法时返回 `lines: []` + `note` 说明。
 */
export async function suggestPublishPatch(parsed: ParsedPublishSource): Promise<PublishPatch> {
  const { fillable, unsolved } = collectFillTargets(parsed);
  if (parsed.issues.length === 0) {
    return {
      sourceFile: parsed.sourceFile,
      kind: parsed.kind,
      lines: [],
      note: '源文件已齐全，无需补全 —— 直接提交审核即可',
      unsolved: [],
    };
  }
  if (fillable.length === 0) {
    return {
      sourceFile: parsed.sourceFile,
      kind: parsed.kind,
      lines: [],
      note: '这些问题不能靠补字段解决（AI 不编造）：请先处理下方列出的项',
      unsolved,
    };
  }
  try {
    const prompt = buildPublishAiPrompt(parsed, fillable);
    const result = await llmComplete(
      { useCase: 'generic', prompt, chatParams: { temperature: 0.2 } },
      buildLlmDispatchContext(),
    );
    if (!result?.text) {
      return {
        sourceFile: parsed.sourceFile,
        kind: parsed.kind,
        lines: [],
        note: 'AI 没有返回内容（模型未配置或调用失败），请重试或手动改源文件',
        unsolved,
      };
    }
    return buildPublishPatchFromModelOutput(parsed, fillable, result.text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      sourceFile: parsed.sourceFile,
      kind: parsed.kind,
      lines: [],
      note: `AI 调用失败：${message}`,
      unsolved,
    };
  }
}
