/**
 * publishParse.ts —— 「去发布」的源文件解析器（纯函数，无 IO）
 *
 * ⭐ v1.0.41 / plan 204：发布信息**全部来自内容自己的源文件**，不在表单里手填：
 *   · 技能   → `~/.clawdao/skills/<id>/SKILL.md` 的 YAML frontmatter + 正文
 *   · 员工   → 员工模板记录（preset）
 *   · MCP    → `~/.clawdao/mcpRegistry.json › servers[id]`（只读键名，不读值）
 *   · 应用   → 项目 + `.clawdao/project.json` + `.clawdao/source.json`
 *
 * 每一行解析结果都带来源标注（`SKILL.md › display_name`）；缺字段/不合法逐条报错，
 * 文案与 ddn-hub 技能包校验保持一致（「缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写」）。
 *
 * 状态三态：
 *   · `ready`        可直接发布
 *   · `needs-config` 源文件缺字段 —— 改源文件（或让 AI 补源文件）后重新解析即可
 *   · `blocked`      不能靠补字段解决（缺 MCP url/command、缺应用 projectUuid、引用本机知识库）
 */

import { load as parseYaml } from 'js-yaml';
import type { SkillPermission } from './skillImport';

export const PUBLISH_KINDS = ['employee', 'skill', 'mcp', 'app'] as const;
export type PublishKind = (typeof PUBLISH_KINDS)[number];

export const PUBLISH_KIND_LABELS: Record<PublishKind, string> = {
  employee: '员工',
  skill: '技能',
  mcp: 'MCP',
  app: '应用',
};

export const SKILL_PERMISSION_VALUES: readonly SkillPermission[] = [
  'network',
  'exec',
  'read',
  'write',
];

export type PublishStatus = 'ready' | 'needs-config' | 'blocked';

export interface PublishField {
  key: string;
  label: string;
  value: string;
  /** 来源标注：`SKILL.md › display_name` / `mcpRegistry.json › servers[id].url` 等 */
  source: string;
}

export interface PublishIssue {
  field?: string;
  message: string;
  /** true ⇒ 不可发布（不靠补字段解决） */
  blocking?: boolean;
}

export interface PublishPricing {
  priceType: 'free' | 'points' | 'paid';
  pointsCost: number;
  price: number;
}

export interface PackagePreview {
  fileName: string;
  files: string[];
  /** 预计大小（KB）；提交时以实际打包结果为准 */
  estimatedKb: number;
}

export interface ParsedPublishSource {
  kind: PublishKind;
  title: string;
  slug: string;
  name: string;
  description: string;
  version: string;
  category: string;
  tags: string[];
  author?: string;
  license?: string;
  readme: string;
  sourceFile: string;
  sourceText: string;
  fields: PublishField[];
  issues: PublishIssue[];
  status: PublishStatus;
  pricing: PublishPricing;
  permissions?: SkillPermission[];
  package: PackagePreview;
  /** 供 `buildPublishSnapshot` / 打包器使用的规范化内容 */
  content: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function str(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => str(v)).filter(Boolean);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 把任意名称规整为 ddn-hub 允许的 slug（小写字母/数字/中划线）。 */
export function toPublishSlug(raw: string, fallback = 'item'): string {
  const base = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  if (base) return base;
  const safeFallback = (fallback || 'item')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  return safeFallback || 'item';
}

function estimateKb(text: string): number {
  const bytes = new TextEncoder().encode(text).length;
  return Math.max(0.3, Math.round((bytes / 1024) * 10) / 10);
}

function resolveStatus(issues: PublishIssue[]): PublishStatus {
  if (issues.some((i) => i.blocking)) return 'blocked';
  if (issues.length > 0) return 'needs-config';
  return 'ready';
}

// ---------------------------------------------------------------------------
// YAML frontmatter
// ---------------------------------------------------------------------------

export interface FrontmatterResult {
  data: Record<string, unknown>;
  body: string;
  /** frontmatter 语法错误（不是缺字段）；调用方按 issue 呈现 */
  error?: string;
}

/** 解析 `---\n<yaml>\n---\n<body>`；没有 frontmatter 时 data 为空对象、body 为全文。 */
export function parseFrontmatter(raw: string): FrontmatterResult {
  const text = (raw || '').replace(/^\uFEFF/, '');
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text);
  if (!match) {
    if (/^---\s*(?:\r?\n|$)/.test(text)) {
      return { data: {}, body: text, error: 'YAML frontmatter 缺少结束标记 ---' };
    }
    return { data: {}, body: text };
  }
  const body = text.slice(match[0].length);
  try {
    const parsed = parseYaml(match[1] ?? '');
    return { data: isRecord(parsed) ? parsed : {}, body };
  } catch (err) {
    return {
      data: {},
      body,
      error: `YAML frontmatter 解析失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function parsePricing(data: Record<string, unknown>): PublishPricing {
  const rawType = str(data.price_type || data.priceType).toLowerCase();
  const priceType =
    rawType === 'points' || rawType === 'paid' ? (rawType as 'points' | 'paid') : 'free';
  const points = Number(data.points_cost ?? data.pointsCost);
  const price = Number(data.price);
  return {
    priceType,
    pointsCost: Number.isFinite(points) && points > 0 ? Math.floor(points) : 50,
    price: Number.isFinite(price) && price > 0 ? price : 19,
  };
}

const DEFAULT_PRICING: PublishPricing = { priceType: 'free', pointsCost: 50, price: 19 };

// ---------------------------------------------------------------------------
// 技能（SKILL.md）
// ---------------------------------------------------------------------------

export interface SkillSourceInput {
  id: string;
  /** SKILL.md 全文；读取失败为 null */
  source: string | null;
  fallback?: { name?: string; description?: string; category?: string; tags?: string[] };
}

export function parseSkillSource(input: SkillSourceInput): ParsedPublishSource {
  const sourceFile = `~/.clawdao/skills/${input.id}/SKILL.md`;
  const source = input.source ?? '';
  const { data, body, error } = parseFrontmatter(source);
  const metadata = isRecord(data.metadata) ? data.metadata : {};

  const rawName = str(data.name) || input.id;
  const slug = toPublishSlug(rawName, toPublishSlug(input.id, 'skill'));
  const version = str(data.version) || str(metadata.version);
  const displayName = str(data.display_name);
  const displayNameEn = str(data.display_name_en);
  const descZh = str(data.description_zh) || str(data.description);
  const descEn = str(data.description_en);
  const category =
    str(data.category) || str(metadata.category) || input.fallback?.category || '其他';
  const tags = strList(data.tags ?? metadata.tags ?? input.fallback?.tags);
  const rawPerms = Array.isArray(metadata.permissions)
    ? metadata.permissions
    : Array.isArray(data.permissions)
      ? data.permissions
      : [];
  const permissions: SkillPermission[] = [];
  const badPerms: string[] = [];
  for (const p of rawPerms) {
    if (
      typeof p === 'string' &&
      (SKILL_PERMISSION_VALUES as readonly string[]).includes(p)
    ) {
      permissions.push(p as SkillPermission);
    } else {
      badPerms.push(String(p));
    }
  }

  const issues: PublishIssue[] = [];
  if (input.source === null) {
    issues.push({
      field: 'source',
      message: '读取不到 SKILL.md 源文件（文件不存在或未保存），无法发布',
      blocking: true,
    });
  }
  if (error) issues.push({ field: 'frontmatter', message: `${error}，请在 SKILL.md frontmatter 中修正` });
  if (!rawName) {
    issues.push({ field: 'name', message: '缺少 Skill 标识（name），请在 SKILL.md frontmatter 中填写' });
  }
  if (!version) {
    issues.push({ field: 'version', message: '缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写' });
  }
  if (!displayName) {
    issues.push({ field: 'display_name', message: '缺少 Skill 中文展示名（display_name），请在 SKILL.md frontmatter 中填写' });
  }
  if (!displayNameEn) {
    issues.push({ field: 'display_name_en', message: '缺少 Skill 英文展示名（display_name_en），请在 SKILL.md frontmatter 中填写' });
  }
  if (!descZh) {
    issues.push({ field: 'description_zh', message: '缺少 Skill 中文描述（description_zh），请在 SKILL.md frontmatter 中填写' });
  }
  if (!descEn) {
    issues.push({ field: 'description_en', message: '缺少 Skill 英文描述（description_en），请在 SKILL.md frontmatter 中填写' });
  }
  if (permissions.length === 0 && badPerms.length === 0) {
    issues.push({ field: 'permissions', message: '缺少权限声明（metadata.permissions），请在 SKILL.md frontmatter 中填写至少一项权限' });
  }
  if (badPerms.length > 0) {
    issues.push({
      field: 'permissions',
      message: `未识别的权限「${badPerms.join('、')}」，可选：${SKILL_PERMISSION_VALUES.join(' / ')}`,
    });
  }
  if (!body.trim() && input.source !== null) {
    issues.push({ field: 'body', message: 'SKILL.md 正文为空，请在 SKILL.md 中补充技能指令' });
  }

  const name = displayName || str(input.fallback?.name) || rawName;
  const description = descZh || str(input.fallback?.description);
  const safeVersion = version || '1.0.0';

  return {
    kind: 'skill',
    title: name || input.id,
    slug,
    name,
    description,
    version,
    category,
    tags,
    readme: body.trim(),
    sourceFile,
    sourceText: source,
    fields: [
      { key: 'slug', label: '标识', value: slug, source: 'SKILL.md › name' },
      { key: 'name', label: '名称', value: displayName || '—', source: 'SKILL.md › display_name' },
      { key: 'nameEn', label: '英文名', value: displayNameEn || '—', source: 'SKILL.md › display_name_en' },
      { key: 'version', label: '版本', value: version || '—', source: 'SKILL.md › version' },
      { key: 'description', label: '中文简介', value: descZh || '—', source: 'SKILL.md › description_zh' },
      { key: 'descriptionEn', label: '英文简介', value: descEn || '—', source: 'SKILL.md › description_en' },
      { key: 'category', label: '分类', value: category, source: 'SKILL.md › category' },
      { key: 'tags', label: '标签', value: tags.length ? tags.join('、') : '—', source: 'SKILL.md › tags' },
      {
        key: 'permissions',
        label: '权限',
        value: permissions.length ? permissions.join('、') : '未声明',
        source: 'SKILL.md › metadata.permissions',
      },
      {
        key: 'body',
        label: '正文',
        value: body.trim() ? `${body.trim().length} 字符` : '空',
        source: 'SKILL.md › 正文',
      },
    ],
    issues,
    status: resolveStatus(issues),
    pricing: parsePricing(data),
    permissions,
    package: {
      fileName: `${slug}-${safeVersion}.zip`,
      files: ['SKILL.md'],
      estimatedKb: estimateKb(source),
    },
    content: { id: slug, permissions, sourceText: source },
  };
}

// ---------------------------------------------------------------------------
// 员工（employee preset）
// ---------------------------------------------------------------------------

export interface EmployeePresetLike {
  id: string;
  name?: string;
  description?: string;
  category?: string;
  identifier?: string;
  version?: string;
  tags?: string[];
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  skills?: string[];
  tools?: string[];
  mcpServers?: string[];
  defaultSkills?: string[];
  defaultTools?: string[];
  defaultCapabilities?: string[];
  systemPrompt?: string;
  defaultSystemPrompt?: string;
  isBuiltIn?: boolean;
  [key: string]: unknown;
}

const KNOWLEDGE_KEYS = ['knowledgeBase', 'knowledge_base', 'knowledgeBases', 'knowledgeBaseIds'];

function hasLocalKnowledge(preset: EmployeePresetLike): string | null {
  for (const key of KNOWLEDGE_KEYS) {
    const value = preset[key];
    if (Array.isArray(value) ? value.length > 0 : Boolean(value)) return key;
  }
  return null;
}

export function parseEmployeeSource(input: { preset: EmployeePresetLike }): ParsedPublishSource {
  const preset = input.preset;
  const sourceFile = `员工模板 › ${preset.id}`;
  const slug = toPublishSlug(preset.identifier || preset.id || preset.name || '', 'employee');
  const name = str(preset.name);
  const description = str(preset.description);
  const version = str(preset.version) || '1.0.0';
  const category = str(preset.category) || 'general';
  const tags = Array.isArray(preset.tags) ? strList(preset.tags) : [];
  const tools = strList(preset.tools ?? preset.defaultTools);
  const skills = strList(preset.skills ?? preset.defaultSkills);
  const prompt = str(preset.systemPrompt) || str(preset.defaultSystemPrompt);
  const knowledgeKey = hasLocalKnowledge(preset);

  const issues: PublishIssue[] = [];
  if (knowledgeKey) {
    issues.push({
      field: 'knowledge_base',
      message: `引用了仅本机的知识库（${knowledgeKey}），知识库不会随安装包发布，无法发布`,
      blocking: true,
    });
  }
  if (!name) {
    issues.push({ field: 'name', message: '缺少员工模板名称（name），请在员工模板中填写' });
  }
  if (!description) {
    issues.push({ field: 'description', message: '缺少员工模板描述（description），请在员工模板中填写' });
  }

  const sourceText = JSON.stringify(preset, null, 2);
  const pkgFile = `${slug}-${version}.template.json`;
  return {
    kind: 'employee',
    title: name || preset.id,
    slug,
    name,
    description,
    version,
    category,
    tags,
    readme: prompt,
    sourceFile,
    sourceText,
    fields: [
      { key: 'slug', label: '标识', value: slug, source: '员工模板 › identifier' },
      { key: 'name', label: '名称', value: name || '—', source: '员工模板 › name' },
      { key: 'version', label: '版本', value: version, source: '员工模板 › version（默认 1.0.0）' },
      { key: 'description', label: '简介', value: description || '—', source: '员工模板 › description' },
      { key: 'category', label: '分类', value: category, source: '员工模板 › category' },
      { key: 'role', label: '岗位', value: str(preset.roleTitle) || '—', source: '员工模板 › roleTitle' },
      { key: 'tools', label: '工具', value: tools.length ? tools.join('、') : '—', source: '员工模板 › tools' },
      { key: 'skills', label: '技能', value: skills.length ? skills.join('、') : '—', source: '员工模板 › skills' },
      { key: 'prompt', label: '提示词', value: prompt ? `${prompt.length} 字符` : '—', source: '员工模板 › systemPrompt' },
    ],
    issues,
    status: resolveStatus(issues),
    pricing: DEFAULT_PRICING,
    package: { fileName: pkgFile, files: [pkgFile], estimatedKb: estimateKb(sourceText) },
    content: { preset },
  };
}

// ---------------------------------------------------------------------------
// MCP（mcpRegistry.json 项）
// ---------------------------------------------------------------------------

export interface McpServerLike {
  id: string;
  name?: string;
  name_zh?: string;
  name_en?: string;
  description?: string;
  description_zh?: string;
  description_en?: string;
  version?: string;
  transportType?: string;
  command?: string;
  defaultArgs?: string[];
  url?: string;
  requiredEnvKeys?: string[];
  optionalEnvKeys?: string[];
  category?: string;
  authType?: string;
  type?: string;
  [key: string]: unknown;
}

/** 只挑可公开的字段用于「源文件」展示与打包 —— 不读 env 值 / headers。 */
export function sanitizeMcpServer(server: McpServerLike): Record<string, unknown> {
  return {
    id: server.id,
    name: server.name,
    name_zh: server.name_zh,
    name_en: server.name_en,
    description: server.description,
    description_zh: server.description_zh,
    description_en: server.description_en,
    version: server.version,
    transportType: server.transportType,
    command: server.command,
    defaultArgs: server.defaultArgs,
    url: server.url,
    requiredEnvKeys: server.requiredEnvKeys ?? [],
    optionalEnvKeys: server.optionalEnvKeys ?? [],
    category: server.category,
    authType: server.authType,
  };
}

export function parseMcpSource(input: { server: McpServerLike }): ParsedPublishSource {
  const server = input.server;
  const sourceFile = `~/.clawdao/mcpRegistry.json › servers[${server.id}]`;
  const slug = toPublishSlug(server.id, 'mcp');
  const name = str(server.name_zh) || str(server.name);
  const description = str(server.description_zh) || str(server.description);
  const version = str(server.version) || '1.0.0';
  const transport = str(server.transportType);
  const category = str(server.category) || 'other';
  const requiredEnvKeys = strList(server.requiredEnvKeys);
  const optionalEnvKeys = strList(server.optionalEnvKeys);
  const sanitized = sanitizeMcpServer(server);

  const issues: PublishIssue[] = [];
  if (!name) {
    issues.push({ field: 'name_zh', message: '缺少 MCP 名称（name_zh），请在 MCP 配置中填写' });
  }
  if (!description) {
    issues.push({ field: 'description_zh', message: '缺少 MCP 描述（description_zh），请在 MCP 配置中填写' });
  }
  if (!transport) {
    issues.push({ field: 'transportType', message: '缺少传输类型（transportType），无法发布', blocking: true });
  } else if (transport === 'stdio') {
    if (!str(server.command)) {
      issues.push({ field: 'command', message: 'stdio 传输的 MCP 缺少启动命令（command），无法发布', blocking: true });
    }
  } else if (transport === 'http' || transport === 'streamable_http') {
    if (!str(server.url)) {
      issues.push({ field: 'url', message: `${transport} 传输的 MCP 缺少服务地址（url），无法发布`, blocking: true });
    }
  } else {
    issues.push({ field: 'transportType', message: `不认识的传输类型「${transport}」，无法发布`, blocking: true });
  }

  const sourceText = JSON.stringify(sanitized, null, 2);
  const pkgFile = `mcp-${slug}-${version}.json`;
  return {
    kind: 'mcp',
    title: name || server.id,
    slug,
    name,
    description,
    version,
    category,
    tags: [],
    readme: description,
    sourceFile,
    sourceText,
    fields: [
      { key: 'slug', label: '标识', value: slug, source: 'mcpRegistry.json › servers[id]' },
      { key: 'name', label: '名称', value: name || '—', source: 'mcpRegistry.json › name_zh' },
      { key: 'description', label: '简介', value: description || '—', source: 'mcpRegistry.json › description_zh' },
      { key: 'version', label: '版本', value: version, source: 'mcpRegistry.json › version（默认 1.0.0）' },
      { key: 'transport', label: '传输方式', value: transport || '—', source: 'mcpRegistry.json › transportType' },
      {
        key: 'entry',
        label: transport === 'stdio' ? '启动命令' : '服务地址',
        value: transport === 'stdio' ? str(server.command) || '—' : str(server.url) || '—',
        source: `mcpRegistry.json › ${transport === 'stdio' ? 'command' : 'url'}`,
      },
      {
        key: 'requiredEnvKeys',
        label: '必填环境变量（仅键名）',
        value: requiredEnvKeys.length ? requiredEnvKeys.join('、') : '无',
        source: 'mcpRegistry.json › requiredEnvKeys',
      },
      {
        key: 'optionalEnvKeys',
        label: '可选环境变量（仅键名）',
        value: optionalEnvKeys.length ? optionalEnvKeys.join('、') : '无',
        source: 'mcpRegistry.json › optionalEnvKeys',
      },
    ],
    issues,
    status: resolveStatus(issues),
    pricing: DEFAULT_PRICING,
    package: { fileName: pkgFile, files: [pkgFile], estimatedKb: estimateKb(sourceText) },
    content: { server: sanitized },
  };
}

// ---------------------------------------------------------------------------
// 应用（项目 + .clawdao/project.json + .clawdao/source.json）
// ---------------------------------------------------------------------------

export interface ProjectLike {
  id: string;
  name?: string;
  description?: string;
  path?: string;
  version?: string;
  tags?: string[];
  slug?: string;
  category?: string;
}

export interface ProjectMetaLike {
  name?: string;
  description?: string;
  version?: string;
  kind?: string;
  tags?: string[];
}

export interface ProjectBindingLike {
  remoteProjectUuid?: string | null;
}

export function parseAppSource(input: {
  project: ProjectLike;
  meta?: ProjectMetaLike | null;
  binding?: ProjectBindingLike | null;
}): ParsedPublishSource {
  const project = input.project;
  const meta = input.meta ?? null;
  const name = str(project.name) || str(meta?.name);
  const description = str(project.description) || str(meta?.description);
  const slug = toPublishSlug(project.slug || project.id || project.name || '', 'app');
  const version = str(project.version) || str(meta?.version) || '1.0.0';
  const category = str(project.category) || str(meta?.kind) || 'app';
  const tags = strList(project.tags ?? meta?.tags);
  const projectUuid = str(input.binding?.remoteProjectUuid);

  const issues: PublishIssue[] = [];
  if (!name) {
    issues.push({ field: 'name', message: '缺少应用名称（name），请在项目设置中填写' });
  }
  if (!description) {
    issues.push({ field: 'description', message: '缺少应用描述（description），请在项目设置中填写' });
  }
  if (!projectUuid) {
    issues.push({
      field: 'projectUuid',
      message: '未关联平台项目（projectUuid），请先认领需求或关联平台项目后再发布',
      blocking: true,
    });
  }

  const sourcePayload = {
    name,
    slug,
    version,
    description,
    category,
    tags,
    projectUuid: projectUuid || null,
  };
  const sourceText = JSON.stringify(sourcePayload, null, 2);
  return {
    kind: 'app',
    title: name || project.id,
    slug,
    name,
    description,
    version,
    category,
    tags,
    readme: description,
    sourceFile: `${project.path || '<项目目录>'}/.clawdao/project.json`,
    sourceText,
    fields: [
      { key: 'slug', label: '标识', value: slug, source: 'clawdao.project.json › slug' },
      { key: 'name', label: '名称', value: name || '—', source: 'clawdao.project.json › name' },
      { key: 'version', label: '版本', value: version, source: 'clawdao.project.json › version' },
      { key: 'description', label: '简介', value: description || '—', source: 'clawdao.project.json › description' },
      { key: 'category', label: '分类', value: category, source: 'clawdao.project.json › category' },
      { key: 'tags', label: '标签', value: tags.length ? tags.join('、') : '—', source: 'clawdao.project.json › tags' },
      {
        key: 'projectUuid',
        label: '关联项目',
        value: projectUuid || '未关联',
        source: '.clawdao/source.json › remoteProjectUuid',
      },
    ],
    issues,
    status: resolveStatus(issues),
    pricing: DEFAULT_PRICING,
    package: {
      fileName: `${slug}-${version}.zip`,
      files: ['clawdao.project.json'],
      estimatedKb: estimateKb(sourceText),
    },
    content: {
      project: sourcePayload,
      projectUuid,
    },
  };
}
