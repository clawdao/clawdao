/**
 * plan 204 —— 统一发布中心行为守卫（G-204-1 ~ G-204-9）
 *
 * 钉住的都是「UI 照样能跑、构建照样过，但闭环断了」的静默回归：
 *   · 解析文案与状态（ready / needs-config / blocked）逐字钉死；
 *   · MCP sanitize 绝不回显 env 值（安全）；
 *   · 应用缺 projectUuid、员工引用本机知识库 —— AI 不许编造；
 *   · 打包产物（zip / template.json / mcp.json）与安装侧同格式；
 *   · 定价是唯一可改字段，free 必须 0/0；
 *   · 旧发布入口（SkillPublishDialog / McpPublishDialog）删除后不得回来。
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

// publishSubmit / publishAi 顶层 import 了 accountBridge / ddnHubConfig ——
// 纯函数守卫不需要真连接，mock 掉即可（模块副作用最小化）。
vi.mock('../../http/accountFetch', () => ({
  accountFetch: vi.fn(async () => ({ ok: false, status: 0, body: '', json: null, error: 'mocked' })),
}));
vi.mock('../../accountBridge', () => ({
  getDdnHubAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer lims_test', 'X-Dao-Id': 'dao-1' })),
}));
vi.mock('../../ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://ddnhub.example.com',
  getDdnHubAdminBaseUrl: () => 'https://ddnhub.example.com',
}));

import {
  parseSkillSource,
  parseEmployeeSource,
  parseMcpSource,
  parseAppSource,
  sanitizeMcpServer,
  type EmployeePresetLike,
  type McpServerLike,
} from '../publishParse';
import { createZip, sha256Hex, packagePublishSource } from '../publishPackager';
import {
  buildCreateAssetBody,
  getPublishAuthBlockMessage,
  describePublishIdentity,
  SUBMIT_STAGES,
  submitPublishAsset,
  validatePricing,
} from '../publishSubmit';
import {
  buildPublishAiPrompt,
  buildPublishPatchFromModelOutput,
  collectFillTargets,
  PUBLISH_AI_SKILL_ID,
} from '../publishAi';
import { patchSkillMarkdown } from '../publishWriteBack';
import type { ParsedPublishSource } from '../publishParse';

const FULL_SKILL_MD = [
  '---',
  'name: demo-skill',
  'display_name: 演示技能',
  'display_name_en: Demo Skill',
  'description_zh: 演示用技能',
  'description_en: A demo skill',
  'version: 1.2.0',
  'category: tools',
  'metadata:',
  '  permissions:',
  '    - network',
  '    - read',
  '---',
  '# 用法',
  '做演示。',
].join('\n');

const MIN_SKILL_MD = [
  '---',
  'name: demo-skill',
  '---',
  '正文占位。',
].join('\n');

describe('G-204-1 技能源解析：必填字段逐字文案 + 状态机', () => {
  it('字段齐 ⇒ ready', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: FULL_SKILL_MD });
    expect(parsed.status).toBe('ready');
    expect(parsed.slug).toBe('demo-skill');
    expect(parsed.version).toBe('1.2.0');
    expect(parsed.permissions).toEqual(['network', 'read']);
    expect(parsed.fields.every((f) => f.source.includes('SKILL.md'))).toBe(true);
  });

  it('缺 5 个必填字段 ⇒ needs-config，文案与 ddn-hub 上传页逐字一致', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: MIN_SKILL_MD });
    expect(parsed.status).toBe('needs-config');
    const messages = parsed.issues.map((i) => i.message);
    for (const text of [
      '缺少 Skill 版本号（version），请在 SKILL.md frontmatter 中填写',
      '缺少 Skill 中文展示名（display_name），请在 SKILL.md frontmatter 中填写',
      '缺少 Skill 英文展示名（display_name_en），请在 SKILL.md frontmatter 中填写',
      '缺少 Skill 中文描述（description_zh），请在 SKILL.md frontmatter 中填写',
      '缺少 Skill 英文描述（description_en），请在 SKILL.md frontmatter 中填写',
    ]) {
      expect(messages).toContain(text);
    }
  });

  it('读不到源文件 ⇒ blocked（不猜内容）', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: null });
    expect(parsed.status).toBe('blocked');
    expect(parsed.issues.some((i) => i.blocking && /读取不到 SKILL\.md/.test(i.message))).toBe(true);
  });
});

describe('G-204-2 员工模板解析：本机知识库 blocking + 缺描述 needs-config', () => {
  const base: EmployeePresetLike = {
    id: 'wb-a',
    identifier: 'whiteboard-assistant',
    name: '白板助理',
    description: '把想法画成图',
    systemPrompt: '你是白板助理',
  };

  it('字段齐 ⇒ ready', () => {
    expect(parseEmployeeSource({ preset: base }).status).toBe('ready');
  });

  it('缺 description ⇒ needs-config', () => {
    const parsed = parseEmployeeSource({ preset: { ...base, description: undefined } });
    expect(parsed.status).toBe('needs-config');
    expect(parsed.issues.some((i) => i.field === 'description')).toBe(true);
  });

  it('四种知识库键任一非空 ⇒ blocked，不可发布', () => {
    for (const key of ['knowledgeBase', 'knowledge_base', 'knowledgeBases', 'knowledgeBaseIds']) {
      const parsed = parseEmployeeSource({ preset: { ...base, [key]: ['kb-1'] } });
      expect(parsed.status).toBe('blocked');
      expect(
        parsed.issues.some((i) => i.blocking && /知识库不会随安装包发布/.test(i.message)),
      ).toBe(true);
    }
  });
});

describe('G-204-3 MCP 解析：sanitize 不回显密钥 + 传输类型阻断', () => {
  const server: McpServerLike & Record<string, unknown> = {
    id: 'search',
    name_zh: '搜索',
    name: 'search',
    description_zh: '联网搜索',
    transportType: 'http',
    url: 'https://mcp.example.com',
    requiredEnvKeys: ['SEARCH_TOKEN'],
    // ⚠️ 故意带敏感形态字段 —— sanitize 之后必须消失
    envValues: { SEARCH_TOKEN: 'sk-super-secret' },
    headers: { Authorization: 'Bearer another-secret' },
    apiKey: 'plain-secret',
  };

  it('sanitize 只留公开字段，任何 secret 形态字段不外泄', () => {
    const clean = sanitizeMcpServer(server) as Record<string, unknown>;
    expect(clean.requiredEnvKeys).toEqual(['SEARCH_TOKEN']);
    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain('sk-super-secret');
    expect(serialized).not.toContain('another-secret');
    expect(serialized).not.toContain('plain-secret');
    expect('envValues' in clean).toBe(false);
    expect('headers' in clean).toBe(false);
    expect('apiKey' in clean).toBe(false);
  });

  it('http 缺 url ⇒ blocked；stdio 缺 command ⇒ blocked；缺 transport ⇒ blocked', () => {
    const noUrl = parseMcpSource({ server: { ...server, url: undefined } });
    expect(noUrl.status).toBe('blocked');
    expect(noUrl.issues.some((i) => /缺少服务地址（url），无法发布/.test(i.message))).toBe(true);

    const stdio = parseMcpSource({
      server: { ...server, transportType: 'stdio', url: undefined, command: undefined },
    });
    expect(stdio.status).toBe('blocked');
    expect(stdio.issues.some((i) => /缺少启动命令（command），无法发布/.test(i.message))).toBe(true);

    const noTransport = parseMcpSource({ server: { ...server, transportType: undefined } });
    expect(noTransport.status).toBe('blocked');
  });

  it('字段齐 ⇒ ready，来源指向 mcpRegistry.json', () => {
    const parsed = parseMcpSource({ server });
    expect(parsed.status).toBe('ready');
    expect(parsed.sourceFile).toContain('mcpRegistry.json');
    expect(parsed.content.server.id).toBe('search');
  });
});

describe('G-204-4 应用解析：未关联平台项目 blocked', () => {
  const project = {
    id: 'p1',
    name: 'Demo App',
    description: '演示应用',
    path: '/tmp/demo',
  };

  it('无 remoteProjectUuid ⇒ blocked（认领前不能发布）', () => {
    const parsed = parseAppSource({ project: APP_PROJECT, binding: { remoteProjectUuid: null } });
    expect(parsed.status).toBe('blocked');
    expect(
      parsed.issues.some((i) => i.blocking && /未关联平台项目（projectUuid）/.test(i.message)),
    ).toBe(true);
  });

  it('已关联 ⇒ ready，projectUuid 进 content（供 create body 透传）', () => {
    const parsed = parseAppSource({ project: APP_PROJECT, binding: { remoteProjectUuid: 'uuid-9' } });
    expect(parsed.status).toBe('ready');
    expect(parsed.content.projectUuid).toBe('uuid-9');
  });
});

describe('G-204-5 打包：四类产物 + sha256', () => {
  it('sha256Hex 对标准输入给出已知摘要（算法自证）', () => {
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('createZip 产出合法 zip（PK 头 + EOCD），store 条目可回读', () => {
    const bytes = createZip([{ path: 'SKILL.md', content: '# hi' }]);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    expect(eocd).toBeGreaterThan(0);
    expect(view.getUint16(eocd + 10, true)).toBe(1);
  });

  it('技能 / 应用 ⇒ zip，员工 ⇒ template.json，MCP ⇒ mcp-*.json', async () => {
    const skill = parseSkillSource({ id: 'demo-skill', source: FULL_SKILL_MD });
    const skillPkg = await packagePublishSource({
      kind: skill.kind,
      slug: skill.slug,
      version: skill.version,
      name: skill.name,
      description: skill.description,
      sourceText: skill.sourceText,
      content: skill.content,
    });
    expect(skillPkg.fileName).toBe('demo-skill-1.2.0.zip');
    expect(skillPkg.sha256).toMatch(/^[0-9a-f]{64}$/);

    const employee = parseEmployeeSource({ preset: { id: 'wb-a', name: '白板', description: 'd' } });
    const empPkg = await packagePublishSource({
      kind: employee.kind,
      slug: employee.slug,
      version: employee.version,
      name: employee.name,
      description: employee.description,
      sourceText: employee.sourceText,
      content: employee.content,
    });
    expect(empPkg.fileName).toMatch(/\.template\.json$/);
    const empJson = JSON.parse(new TextDecoder().decode(empPkg.bytes));
    expect(empJson.kind).toBe('employee-templates');
    expect(Array.isArray(empJson.presets)).toBe(true);

    const mcp = parseMcpSource({ server: { id: 'search', name_zh: '搜索', description_zh: 'd', transportType: 'http', url: 'https://x' } });
    const mcpPkg = await packagePublishSource({
      kind: mcp.kind,
      slug: mcp.slug,
      version: mcp.version,
      name: mcp.name,
      description: mcp.description,
      sourceText: mcp.sourceText,
      content: mcp.content,
    });
    expect(mcpPkg.fileName).toMatch(/^mcp-.*\.json$/);

    const app = parseAppSource({ project: APP_PROJECT, binding: { remoteProjectUuid: 'uuid-9' } });
    const appPkg = await packagePublishSource({
      kind: app.kind,
      slug: app.slug,
      version: app.version,
      name: app.name,
      description: app.description,
      sourceText: app.sourceText,
      content: app.content,
    });
    expect(appPkg.fileName).toMatch(/\.zip$/);
  });
});

const APP_PROJECT = {
  id: 'p1',
  name: 'Demo App',
  description: '演示应用',
  path: '/tmp/demo',
};

describe('G-204-6 提交：定价唯一可改 + free 必须 0/0 + 身份前置拦截', () => {
  const readySkill = () => parseSkillSource({ id: 'demo-skill', source: FULL_SKILL_MD });

  it('buildCreateAssetBody：free ⇒ pointsCost/price 归零；points/paid 各带其值', () => {
    const parsed = readySkill();
    const snapshot = {
      snapshotVersion: '1.0' as const,
      assetType: 'skill' as const,
      payload: {},
    };
    const free = buildCreateAssetBody(parsed, { priceType: 'free', pointsCost: 50, price: 19 }, snapshot);
    expect(free.priceType).toBe('free');
    expect(free.pointsCost).toBe(0);
    expect(free.price).toBe(0);
    expect(free.type).toBe('skill');

    const points = buildCreateAssetBody(parsed, { priceType: 'points', pointsCost: 88, price: 19 }, snapshot);
    expect(points.pointsCost).toBe(88);
    expect(points.price).toBe(0);
  });

  it('validatePricing：积分需 1~100000 整数；付费金额需 > 0', () => {
    expect(validatePricing({ priceType: 'points', pointsCost: 0, price: 0 })).toEqual([
      '积分数量需为 1~100000 的整数',
    ]);
    expect(validatePricing({ priceType: 'paid', pointsCost: 0, price: -1 })).toEqual([
      '付费金额需大于 0',
    ]);
    expect(validatePricing({ priceType: 'free', pointsCost: 0, price: 0 })).toEqual([]);
  });

  it('⭐ 身份前置拦截：只要求登录，**绝不因未选组织拦截**（发布给平台不是给组织）', () => {
    expect(getPublishAuthBlockMessage({ loggedIn: false, session: null })).toMatch(/请先在顶栏登录/);
    // 未选组织 / 多组织未选 / 已选组织 —— 一律放行
    expect(getPublishAuthBlockMessage({ loggedIn: true, session: {} })).toBeNull();
    expect(
      getPublishAuthBlockMessage({ loggedIn: true, session: { needsDaoSelection: true } }),
    ).toBeNull();
    expect(getPublishAuthBlockMessage({ loggedIn: true, session: null })).toBeNull();
    expect(getPublishAuthBlockMessage({ loggedIn: true, session: { daoId: 'dao-1' } })).toBeNull();
    expect(describePublishIdentity({ loggedIn: true, session: {} }).ok).toBe(true);
    expect(describePublishIdentity({ loggedIn: true, session: {} }).text).toContain('发布到平台');
    expect(describePublishIdentity({ loggedIn: true, session: {} }).text).not.toContain('未选组织');
  });

  it('SUBMIT_STAGES 六步顺序钉死（打包只在 submit 模式出现语义）', () => {
    expect(SUBMIT_STAGES.map((s) => s.label)).toEqual([
      '读取源文件',
      '自动打包',
      '计算校验和',
      '上传安装包',
      '创建草稿',
      '提交审核',
    ]);
  });

  it('源文件未通过解析 ⇒ 直接失败，不发任何网络请求', async () => {
    const blocked = parseAppSource({ project: APP_PROJECT, binding: { remoteProjectUuid: null } });
    const result = await submitPublishAsset({
      parsed: blocked,
      pricing: { priceType: 'free', pointsCost: 0, price: 0 },
      mode: 'submit',
    });
    expect(result.ok).toBe(false);
    expect(result.outcome).toBe('error');
    expect(result.message).toContain('源文件还有未解决的问题');
    expect(result.failedStage).toBeUndefined();
  });
});

describe('G-204-7 AI 补全：不编造 blocking 项，只输出可写字段', () => {
  it('内置技能文本进入提示词（publish-to-market 的执行侧）', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: MIN_SKILL_MD });
    const { fillable } = collectFillTargets(parsed as ParsedPublishSource);
    const prompt = buildPublishAiPrompt(parsed as ParsedPublishSource, fillable);
    expect(prompt.length).toBeGreaterThan(500);
    expect(prompt).toContain('### 待补字段');
    expect(prompt).toContain('### 不能补的项');
    expect(prompt).toContain('不得修改定价');
  });

  it('缺字段技能：模型输出只允许 fillable 键，越界键（url/projectUuid）被丢弃', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: MIN_SKILL_MD }) as ParsedPublishSource;
    const { fillable } = collectFillTargets(parsed);
    const fillableKeys = fillable.map((f) => f.field).sort();
    expect(fillableKeys).toEqual([
      'description_en',
      'description_zh',
      'display_name',
      'display_name_en',
      'permissions',
      'version',
    ]);
    const patch = buildPublishPatchFromModelOutput(
      parsed,
      fillable,
      JSON.stringify({
        fields: {
          version: '1.0.0',
          display_name: '演示技能',
          url: 'https://fabricated.example.com',
          projectUuid: 'fabricated-uuid',
        },
        note: '依据 SKILL.md 正文',
      }),
    );
    const keys = patch.lines.map((l) => l.key);
    expect(keys).toContain('version');
    expect(keys).toContain('display_name');
    expect(keys.join(',')).not.toContain('url');
    expect(keys.join(',')).not.toContain('projectUuid');
  });

  it('员工引用本机知识库（blocking）⇒ 进 unsolved，AI 无从补起', () => {
    const parsed = parseEmployeeSource({
      preset: { id: 'wb-a', name: '白板', description: 'd', knowledgeBase: ['kb-1'] },
    }) as ParsedPublishSource;
    const { unsolved } = collectFillTargets(parsed);
    expect(unsolved.some((u) => /知识库不会随安装包发布/.test(u))).toBe(true);
  });

  it('模型输出非 JSON ⇒ lines 为空且带说明（永不抛错）', () => {
    const parsed = parseSkillSource({ id: 'demo-skill', source: MIN_SKILL_MD }) as ParsedPublishSource;
    const { fillable } = collectFillTargets(parsed);
    const patch = buildPublishPatchFromModelOutput(parsed, fillable, '抱歉，我无法完成');
    expect(patch.lines).toEqual([]);
    expect(patch.note).toContain('未生成补丁');
  });
});

describe('G-204-8 写回：patchSkillMarkdown 只动 frontmatter，支持点分键', () => {
  it('插入缺失字段到 frontmatter，正文原样保留', () => {
    const next = patchSkillMarkdown(MIN_SKILL_MD, {
      version: '1.0.0',
      display_name: '演示技能',
      'metadata.permissions': ['network', 'read'],
    });
    expect(next).toContain('version: "1.0.0"');
    expect(next).toContain('display_name: "演示技能"');
    expect(next).toContain('正文占位');
    expect(next).toMatch(/---\s*\n[\s\S]*\n---\s*\n正文占位。/);
  });

  it('已有字段不被重复插入（幂等）', () => {
    const once = patchSkillMarkdown(FULL_SKILL_MD, { version: '1.2.0' });
    expect((once.match(/^version:/gm) || []).length).toBeLessThanOrEqual(1);
    const twice = patchSkillMarkdown(once, { version: '1.2.0' });
    expect((twice.match(/^version:/gm) || []).length).toBeLessThanOrEqual(1);
  });
});

describe('G-204-9 旧发布入口清理：删掉的不得回来（源码守卫）', () => {
  const fs = require('fs');
  const path = require('path');
  const webRoot = path.resolve(__dirname, '../../../..');

  const readSrc = (rel: string) =>
    fs.readFileSync(path.join(webRoot, rel), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('SkillPublishDialog / McpPublishDialog 文件已删除且无残留 import', () => {
    expect(fs.existsSync(path.join(webRoot, 'src/apps/capabilities/components/skills/SkillPublishDialog.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(webRoot, 'src/features/mcp/components/McpPublishDialog.tsx'))).toBe(false);
    const { execSync } = require('child_process');
    let hits = '';
    try {
      hits = execSync(
        `grep -rln "SkillPublishDialog\\|McpPublishDialog" src --include=*.ts --include=*.tsx --exclude-dir=__tests__ || true`,
        { cwd: webRoot, encoding: 'utf8' },
      );
    } catch {
      hits = '';
    }
    expect(hits.trim()).toBe('');
  });

  it('MarketplacePublishModal 只剩组织模板（OrgEditorCanvas）一个消费者', () => {
    const { execSync } = require('child_process');
    const hits = execSync(
      `grep -rln "MarketplacePublishModal" src --include=*.ts --include=*.tsx --exclude-dir=__tests__ || true`,
      { cwd: webRoot, encoding: 'utf8' },
    ).trim().split('\n').filter(Boolean).map((h: string) => h.replace(/\\/g, '/'));
    expect(hits.length).toBe(2);
    expect(hits.some((h: string) => h.includes('OrgEditorCanvas'))).toBe(true);
    expect(hits.some((h: string) => h.endsWith('MarketplacePublishModal.tsx'))).toBe(true);
  });

  it('ViewType 含 publish，windowNavigation 注册 clawdao-navigate-publish 成对监听', () => {
    const types = readSrc('src/app/types.ts');
    expect(types).toMatch(/'publish'/);
    const nav = readSrc('src/app/windowNavigation.ts');
    expect(nav).toMatch(/setActiveView\('publish'\)/);
    // import + addEventListener + removeEventListener = 3 处（成对注册 + 常量导入）
    expect((nav.match(/NAVIGATE_TO_PUBLISH_EVENT/g) || []).length).toBe(3);
  });

  it('App.tsx 渲染 UnifiedPublishPage；navigation.ts 导出 navigateToPublish', () => {
    const app = readSrc('src/App.tsx');
    expect(app).toMatch(/UnifiedPublishPage/);
    const navigation = readSrc('src/services/navigation.ts');
    expect(navigation).toMatch(/export function navigateToPublish/);
    expect(navigation).toMatch(/clawdao-navigate-publish/);
  });

  it('技能 / MCP / 员工页底部不再散落常驻发布卡片，统一入口在能力页顶部「去发布」', () => {
    expect(readSrc('src/apps/capabilities/components/SkillsTab.tsx')).not.toMatch(/PublishToMarketCard/);
    expect(readSrc('src/features/mcp/components/McpPage.tsx')).not.toMatch(/PublishToMarketCard/);
    expect(readSrc('src/features/employee-tab/components/EmployeeTemplateCards.tsx')).not.toMatch(/PublishToMarketCard/);
    expect(readSrc('src/apps/capabilities/capabilities-page.tsx')).toMatch(/capabilities-publish-btn/);
  });

  it('组织模板 iframe 走隐藏的 publish/new 表单路由（不被 publish → publish-upload 跳转截走）', () => {
    const modal = readSrc('src/components/Marketplace/MarketplacePublishModal.tsx');
    expect(modal).toMatch(/path="\/user\/marketplace\/publish\/new"/);
  });

  it('AI 面板随选中项切换清空补丁（防上一个条目的 unsolved 串台到当前项）', () => {
    const page = readSrc('src/apps/publish/UnifiedPublishPage.tsx');
    expect(page).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*setAiPatch\(null\);\s*setAiNote\(null\);[\s\S]{0,120}?\},\s*\[selectedItem\?\.key/);
  });

  it('能力页有「去发布」唯一入口', () => {
    expect(readSrc('src/apps/capabilities/capabilities-page.tsx')).toMatch(/navigateToPublish\(\)/);
    expect(readSrc('src/apps/capabilities/capabilities-page.tsx')).toMatch(/capabilities-publish-btn/);
  });
});

describe('G-204-10 员工只列用户自建：系统默认员工一律不进发布列表', () => {
  it('isBuiltIn=true 与系统种子 id（default / content-creator 等）全被排除，用户自建保留', async () => {
    const { buildEmployeeSources, isPublishableEmployeePreset } = await import('../publishSources');
    const presets = [
      { id: 'default', identifier: 'default', name: '夏至', description: '通用全能助手', isBuiltIn: true },
      // 模拟远端 agent_preset_list 漏标 isBuiltIn 的内置项 —— 靠种子 id 也必须排除
      { id: 'default', name: '夏至', description: '通用全能助手' },
      { id: 'content-creator', name: '自媒体达人', description: '内容创作' },
      { id: 'video-planner', name: '视频策划', description: '短视频策划' },
      { id: 'custom-uuid-001', name: '我的专属助理', description: '用户自己创建的员工', isBuiltIn: false },
      { id: 'custom-uuid-002', name: '另一个自建员工', description: '没有 isBuiltIn 字段但非种子', systemPrompt: '你是助手' },
    ];
    const sources = buildEmployeeSources(presets);
    expect(sources.map((s) => s.id)).toEqual(['custom-uuid-001', 'custom-uuid-002']);
    expect(isPublishableEmployeePreset({ id: 'default' })).toBe(false);
    expect(isPublishableEmployeePreset({ id: 'custom-1' })).toBe(true);
    expect(isPublishableEmployeePreset({ id: 'custom-1', isBuiltIn: true })).toBe(false);
  });
});
