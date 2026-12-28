/**
 * generate-skill-catalog.ts - Build-time Skill Catalog Generator
 *
 * Scans SKILL.md files in src/skills/system and src/skills and generates
 * a TypeScript file with the Skill array.
 *
 * Usage:
 *   cd apps/desktop
 *   npx tsc --target es2022 --module commonjs --esModuleInterop --skipLibCheck \
 *     --outDir /tmp/skill-gen scripts/generate-skill-catalog.ts
 *   node /tmp/skill-gen/scripts/generate-skill-catalog.js
 *
 * This produces services/skills/scannedSkills.ts which is then imported by
 * skillService to drive the UI skill list.
 */
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'fs';
import { join, basename } from 'path';

const SKILLS_DIRS = [
  'src/skills/system',
  'src/skills',
];

const OUTPUT_FILE = 'src/services/skills/scannedSkills.ts';

/**
 * ⭐ v1.0.32 / plan 071 —— **第二份产物**：给 sidecar 用的精简技能目录。
 *
 * ## 为什么需要
 *
 * 侧写的「按需层」要判断「本轮该用哪个技能」⇒ 需要**中文语义**。
 * 而 SDK 发现出来的技能 description 大多是**英文** ⇒ 纯 bigram 匹配对中文意图几乎无效
 * （真机实测：用真实 251 条目录测中文意图，命中率极低）。
 *
 * ⇒ 前端早就解决了这个问题：`scannedSkills.ts` 里有构建期推断出的**中文 tags**
 *   （'浏览器' / '文件' / '搜索' …）⇒ 侧写复用**同一份生成逻辑**的产物。
 *
 * ## 为什么是「同一生成器、两个产物」而不是「两份实现」
 *
 * ⇒ tags 的推断逻辑只有一份（在这个生成器里）⇒ 两侧不会漂移；
 *   产物各存一份（前端要 `Skill` 全形、侧写只要精简形）⇒ 打包体积也不受影响。
 *
 * ⛔ 侧写**不能 import 前端包**（ADR-046：核心不依赖任何 workspace 包）⇒ 只能靠产物。
 */
const SIDECAR_OUTPUT_FILE = '../clawdao/src/server/skills/skill-catalog.generated.ts';

interface Frontmatter {
  name: string;
  description: string;
  category?: string;
  isOfficial?: boolean;
  isBuiltIn?: boolean;
  version?: string;
  tags?: string[];
}

function parseFrontmatter(content: string): Frontmatter | null {
  const match = /^---\s*\n([\s\S]*?)\n---/.exec(content);
  if (!match) return null;
  const yaml = match[1] ?? '';
  const fields: Record<string, string> = {};
  for (const line of yaml.split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (m) {
      const key = m[1] ?? '';
      let value = (m[2] ?? '').trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      fields[key] = value;
    }
  }
  if (!fields.name || !fields.description) return null;
  // 强制把所有历史命名空间（openakita/skills@xxx）改写为 ClawDao 命名空间。
  // 防止后续再次误植第三方项目命名空间。
  const name = fields.name.replace(/^openakita\/skills@/, 'clawdao/skills@');
  return {
    name,
    description: fields.description,
    category: fields.category,
    isOfficial: fields.system === 'true',
    isBuiltIn: fields.system === 'true',
    version: fields.version || '1.0.0',
  };
}

function inferCategory(name: string, dirName: string): string {
  if (dirName.startsWith('superpowers-')) return 'developer';
  if (dirName.startsWith('baidu-') || dirName === 'amap-maps' || dirName === 'fliggy-travel') return 'productivity';
  if (dirName.startsWith('baoyu-')) return 'ai';
  if (dirName.startsWith('feishu') || dirName.startsWith('dingtalk') || dirName.startsWith('wecom')) return 'communication';
  if (dirName.startsWith('bilibili') || dirName.startsWith('youtube') || dirName.startsWith('video')) return 'productivity';
  if (dirName.includes('browser')) return 'browser';
  if (dirName.includes('file') || dirName.includes('read') || dirName.includes('write')) return 'file-system';
  if (dirName.includes('search') || dirName.includes('crawler')) return 'productivity';
  if (dirName.includes('image') || dirName.includes('video') || dirName.includes('pdf')) return 'ai';
  if (name.includes('schedule') || name.includes('cron')) return 'productivity';
  if (name.includes('mcp')) return 'developer';
  if (name.includes('mcp') || name.includes('shell') || name.includes('code')) return 'developer';

  // ── v1.0.33 / plan 075 W4 —— 分类归位 ──────────────────────────────
  //
  // 为什么补：实测有 **45 条技能落在 `uncategorized`**（占恒定层 22%）。
  // 后果不是「不好看」而是**功能性的**：
  //   ① LLM 看恒定层的 id 清单时，这些技能的分组是「其他」⇒ 看不出能力边界；
  //   ② **预筛器按分类做粗路由**（`skillRelevance.ts` 的 KEYWORD_HINTS 里有
  //      按 category 匹配的分支）⇒ 分类错 ⇒ 命中错。
  //
  // ⭐ 规则只基于**目录名/技能名的关键词**（可复现、可审阅），
  //    不引入任何「模型判断」。
  const d = dirName;
  // 创作类（视觉 / 内容创作）
  if (/algorithmic-art|canvas-design|theme-factory|web-artifacts-builder|pretty-mermaid|gif-creator|frontend-design|novelist|chinese-writing|wechat-article|xiaohongshu|douyin/.test(d)) return 'ai';
  // 办公文档类
  if (/docx|pptx|ppt-creator|doc-coauthoring|spreadsheet|^xlsx$|yuque|obsidian|notebooklm|internal-comms|changelog/.test(d)) return 'productivity';
  // 平台 / 账号自动化
  if (/github-automation|gmail-automation|google-calendar|webapp-testing|app-builder|publish-agent/.test(d)) return 'developer';
  // 通讯 / 邮件
  if (/smtp|email-sender|knowledge-capture/.test(d)) return 'communication';
  // 工具类（创建类工具与 skill-creator 同类）
  if (/datetime-tool|summarizer|skill-creator|employee-creator/.test(d)) return 'developer';
  if (/todoist/.test(d)) return 'productivity';
  // 第三方平台服务（打车 / 音乐 / 电商 / 腾讯系 / 智能硬件 / 社区）
  if (/didi|netease|taobaoke|tencent-|qq-channel|xiaodu|moltbook|apify/.test(d)) return 'productivity';
  return 'uncategorized';
}

function inferTags(name: string, description: string, dirName: string): string[] {
  const tags: string[] = [];
  const text = `${name} ${description} ${dirName}`.toLowerCase();

  const tagPatterns: Record<string, string[]> = {
    '文件': ['file', 'read', 'write', 'edit', '目录', '文件'],
    '搜索': ['search', 'find', '查找', '搜索'],
    '浏览器': ['browser', 'playwright', '浏览器', '网页'],
    'AI': ['ai', 'gpt', 'claude', '智能', '生成'],
    '图片': ['image', 'photo', 'picture', '图片', '图像'],
    '视频': ['video', '视频', 'movie', 'animation'],
    '音乐': ['music', 'audio', '音乐', '声音'],
    '翻译': ['translate', 'translation', '翻译'],
    '代码': ['code', 'github', 'git', '代码'],
    '测试': ['test', 'testing', '测试', 'e2e'],
    '文档': ['doc', 'pdf', 'docx', '文档'],
    '邮件': ['email', 'mail', '邮件', 'gmail'],
    '消息': ['message', 'chat', '消息', '通讯'],
    '定时': ['schedule', 'cron', 'timer', '定时', '提醒'],
    '代理': ['agent', 'dispatch', '代理', 'subagent'],
  };

  for (const [tag, patterns] of Object.entries(tagPatterns)) {
    if (patterns.some((p) => text.includes(p))) {
      tags.push(tag);
    }
  }

  return tags.length > 0 ? tags.slice(0, 5) : ['技能'];
}

function scanSkills(): Frontmatter[] {
  const results: Frontmatter[] = [];
  const seen = new Set<string>();

  for (const dir of SKILLS_DIRS) {
    if (!existsSync(dir)) continue;
    const isSystem = dir.endsWith('/system');
    const entries = readdirSync(dir);

    for (const entry of entries) {
      const fullPath = join(dir, entry);
      if (!statSync(fullPath).isDirectory()) continue;
      // Skip special dirs
      if (entry === 'agent-browser' || entry === '_shared' || entry.startsWith('.')) continue;

      const skillMdPath = join(fullPath, 'SKILL.md');
      if (!existsSync(skillMdPath)) continue;

      try {
        const content = readFileSync(skillMdPath, 'utf-8');
        const fm = parseFrontmatter(content);
        if (!fm) continue;
        if (seen.has(fm.name)) continue;
        seen.add(fm.name);

        const finalFm: Frontmatter = {
          name: fm.name,
          description: fm.description,
          category: fm.category ? fm.category.toLowerCase().replace(/\s+/g, '-') : inferCategory(fm.name, entry),
          isOfficial: isSystem,
          isBuiltIn: isSystem,
          version: fm.version,
          tags: inferTags(fm.name, fm.description, entry),
        };
        results.push(finalFm);
      } catch (err) {
        console.warn(`Failed to parse ${skillMdPath}:`, err);
      }
    }
  }

  return results;
}

function escapeForTs(str: string): string {
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
}

function generate(): void {
  console.log('🔍 Scanning SKILL.md files...');
  const skills = scanSkills();
  console.log(`✓ Found ${skills.length} skills`);

  // Group by category
  const byCategory: Record<string, Frontmatter[]> = {};
  for (const s of skills) {
    const cat = s.category || 'uncategorized';
    if (!byCategory[cat]) byCategory[cat] = [];
    byCategory[cat]!.push(s);
  }

  console.log('📊 Categories:');
  for (const [cat, items] of Object.entries(byCategory)) {
    console.log(`  - ${cat}: ${items.length} skills`);
  }

  // Generate TypeScript file
  const lines: string[] = [
    '/**',
    ' * scannedSkills.ts — AUTO-GENERATED FILE',
    ' *',
    ' * Generated by `scripts/generate-skill-catalog.ts` from SKILL.md files in `src/skills/`.',
    ' * DO NOT EDIT MANUALLY — re-run the generator to refresh.',
    ' *',
    ' * To regenerate: npx tsx apps/desktop/scripts/generate-skill-catalog.ts',
    ' *',
    ' * file-length-exempt: scannedSkills.ts —— 本身是**数据文件**（构建期扫描生成的',
    ' * 技能目录 + 元信息），不是逻辑代码；拆分它只会把数据摊到多个文件里，',
    ' * 反而制造「哪份是真的」的第二真值（coding-standards §10）。',
    ' * ⚠️ 这条豁免必须留在**生成器模板**里 —— 重新生成会覆盖整个文件，',
    ' * 标记写在产物里会被冲掉（2026-10-21 实测踩到）。',
    ' */',
    "import type { Skill } from './skills';",
    '',
    'export const SCANNED_SKILLS: Skill[] = [',
  ];

  for (const skill of skills) {
    const desc = escapeForTs(skill.description ?? '');
    const name = escapeForTs(skill.name);
    const tags = (skill.tags ?? []).map((t) => `'${escapeForTs(t)}'`).join(', ');
    const cat = escapeForTs(skill.category ?? 'uncategorized');
    const isOfficial = skill.isOfficial ? 'true' : 'false';
    const isBuiltIn = skill.isBuiltIn ? 'true' : 'false';
    const version = escapeForTs(skill.version ?? '1.0.0');

    lines.push(`  {`);
    lines.push(`    id: '${name}',`);
    lines.push(`    name: '${name}',`);
    lines.push(`    description: '${desc}',`);
    lines.push(`    enabled: true,`);
    lines.push(`    isOfficial: ${isOfficial},`);
    lines.push(`    isBuiltIn: ${isBuiltIn},`);
    lines.push(`    updatedAt: Date.now(),`);
    lines.push(`    category: '${cat}',`);
    lines.push(`    tags: [${tags}],`);
    lines.push(`    version: '${version}',`);
    lines.push(`  },`);
  }

  lines.push('];');
  lines.push('');

  writeFileSync(OUTPUT_FILE, lines.join('\n'), 'utf-8');
  console.log(`✓ Wrote ${OUTPUT_FILE}`);

  // ── v1.0.32 / plan 071：sidecar 侧的第二份产物（精简形 + 中文 tags）────
  const sidecarLines: string[] = [];
  sidecarLines.push('/**');
  sidecarLines.push(' * skill-catalog.generated.ts —— AUTO-GENERATED FILE');
  sidecarLines.push(' *');
  sidecarLines.push(' * Generated by `packages/web/scripts/generate-skill-catalog.ts`（**同一份生成逻辑**）。');
  sidecarLines.push(' * DO NOT EDIT MANUALLY — re-run the generator to refresh.');
  sidecarLines.push(' *');
  sidecarLines.push(' * ⭐ v1.0.32 / plan 071 —— 侧写的「按需层」用它做中文语义匹配');
  sidecarLines.push(' *   （SDK 发现出来的 description 多为英文 ⇒ 纯 bigram 对中文意图无效）。');
  sidecarLines.push(' * file-length-exempt: skill-catalog.generated.ts —— 本身是**数据文件**。');
  sidecarLines.push(' */');
  sidecarLines.push('');
  sidecarLines.push('export interface GeneratedSkill {');
  sidecarLines.push('  id: string;');
  sidecarLines.push('  description: string;');
  sidecarLines.push('  /** 构建期推断出的**中文标签**（与前端同一份推断逻辑）。 */');
  sidecarLines.push('  tags: string[];');
  sidecarLines.push('  category: string;');
  sidecarLines.push('}');
  sidecarLines.push('');
  sidecarLines.push('export const SKILL_CATALOG: GeneratedSkill[] = [');
  for (const skill of skills) {
    const name = escapeForTs(skill.name);
    const desc = escapeForTs(skill.description);
    const cat = escapeForTs(skill.category);
    const tags = (skill.tags ?? [])
      .map((t) => `'${escapeForTs(t)}'`)
      .join(', ');
    sidecarLines.push('  {');
    sidecarLines.push(`    id: '${name}',`);
    sidecarLines.push(`    description: '${desc}',`);
    sidecarLines.push(`    tags: [${tags}],`);
    sidecarLines.push(`    category: '${cat}',`);
    sidecarLines.push('  },');
  }
  sidecarLines.push('];');
  sidecarLines.push('');
  writeFileSync(SIDECAR_OUTPUT_FILE, sidecarLines.join('\n'), 'utf-8');
  console.log(`✓ Wrote ${SIDECAR_OUTPUT_FILE}`);

  console.log(`✓ Total skills generated: ${skills.length}`);
}

generate();
