/**
 * Tests for services/skills/scannedCatalog.ts
 *
 * Coverage:
 *   - buildSkillCatalog() with default (SCANNED_SKILLS) data
 *   - buildSkillCatalog() with caller-supplied skill subset
 *   - buildSkillCatalog() respects custom categoryNames/emoji
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { buildSkillCatalog } from '../scannedCatalog';
import { SCANNED_SKILLS } from '../scannedSkills';
import type { Skill } from '../skills';

describe('buildSkillCatalog', () => {
  it('contains the section header', () => {
    const out = buildSkillCatalog();
    expect(out).toContain('## 可用技能 (Skills)');
  });

  it('lists every enabled skill when given a custom subset', () => {
    const subset = SCANNED_SKILLS.slice(0, 5);
    const out = buildSkillCatalog(subset);
    for (const s of subset) {
      expect(out).toContain(`**${s.id}**`);
    }
  });

  it('falls back to SCANNED_SKILLS when given an empty list', () => {
    const out = buildSkillCatalog([]);
    expect(out.length).toBeGreaterThan(0);
    // The all-skills catalog is large; sanity-check size > 1000 chars.
    expect(out.length).toBeGreaterThan(1000);
  });

  it('groups by category and includes the category name (zh)', () => {
    const subset: Skill[] = [
      {
        id: 'demo-skill',
        name: 'demo-skill',
        description: 'demo',
        enabled: true,
        isOfficial: false,
        isBuiltIn: false,
        updatedAt: 0,
        category: 'file-system',
      },
    ];
    const out = buildSkillCatalog(subset);
    expect(out).toContain('文件系统');
    expect(out).toContain('**demo-skill**');
  });

  it('respects caller-supplied categoryNames override', () => {
    const subset: Skill[] = [
      {
        id: 'demo-skill',
        name: 'demo-skill',
        description: 'demo',
        enabled: true,
        isOfficial: false,
        isBuiltIn: false,
        updatedAt: 0,
        category: 'file-system',
      },
    ];
    const out = buildSkillCatalog(subset, { categoryNames: { 'file-system': 'FS-overridden' } });
    expect(out).toContain('FS-overridden');
    expect(out).not.toContain('文件系统');
  });

  it('respects showEmoji=false', () => {
    const subset: Skill[] = [
      {
        id: 'demo-skill',
        name: 'demo-skill',
        description: 'demo',
        enabled: true,
        isOfficial: false,
        isBuiltIn: false,
        updatedAt: 0,
        category: 'file-system',
      },
    ];
    const out = buildSkillCatalog(subset, { showEmoji: false });
    // Section header line should not start with an emoji when disabled
    const firstCatLine = out.split('\n').find((l) => l.includes('文件系统'));
    expect(firstCatLine).toBeDefined();
    expect(firstCatLine).not.toMatch(/^### .📁/);
  });
});

/**
 * v1.0.27-pi follow-up — browser 类技能的实际 MCP 工具名标注。
 *
 * 背景：ClawDao 旧 dispatch handler 的 SKILL.md 写 `tool-name: browser_open`
 * 等，但 Pi 走 MCP bridge 后实际工具是 `@executeautomation/playwright-mcp-server`
 * 暴露的 `playwright_navigate` / `playwright_click` 等（带 playwright_ 前缀）。
 * 两个命名空间不一致，LLM 按 SKILL.md 描述字面调会失败。catalog 注入时把真实
 * MCP 工具名追加到条目下，让 LLM 按真实名字调。
 */
describe('buildSkillCatalog — browser 工具名（v1.0.33 / plan 075 W3 根因修复后）', () => {
  const browserSubset: Skill[] = [
    {
      id: 'browser-navigate',
      name: 'browser-navigate',
      description: 'Navigate to URL',
      enabled: true,
      isOfficial: true,
      isBuiltIn: true,
      updatedAt: 0,
      category: 'browser',
    },
    {
      id: 'browser-open',
      name: 'browser-open',
      description: 'Launch browser',
      enabled: true,
      isOfficial: true,
      isBuiltIn: true,
      updatedAt: 0,
      category: 'browser',
    },
  ];

  it('⭐ 目录里**不再有** browser→MCP 的映射块（那是重复真值）', () => {
    const out = buildSkillCatalog(browserSubset);
    expect(out).toContain('**browser-navigate**');
    expect(out).not.toContain('mcp__playwright__playwright_navigate');
    expect(out).not.toMatch(/浏览器类技能.*mcp__<serverId>__<toolName>/);
  });

  it('⭐ 真实工具名写在**技能文档自己的 frontmatter** 里（根因所在）', () => {
    // `tool-name` / `handler` 全仓没有任何代码读取 ⇒ 它们只是给 LLM 看的文档
    // ⇒ 正确做法是「把文档改对」，而不是在目录里再打一块补丁。
    const SKILL_DIR = resolve(__dirname, '../../../skills/system');
    const files = readdirSync(SKILL_DIR).filter((f) => f.startsWith('browser-'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const dir of files) {
      const md = readFileSync(join(SKILL_DIR, dir, 'SKILL.md'), 'utf-8');
      const toolName = /^tool-name:\s*(.+)$/m.exec(md)?.[1]?.trim();
      expect(toolName, `${dir}/SKILL.md 必须声明 tool-name`).toBeTruthy();
      // 必须是**真实的 MCP 工具名**（mcp__<server>__<tool>）或 ClawDao 内部工具
      expect(
        /^mcp__[a-z0-9]+__[a-z0-9_]+$/.test(toolName!) || toolName === 'browser_task',
        `${dir}/SKILL.md 的 tool-name="${toolName}" 不是真实工具名（旧命名是 browser_*）`,
      ).toBe(true);
    }
  });
});

// ⚠️ v1.0.33 / plan 074 W2：`getSkillDescriptionMap()` 已删除
// （与 `SkillService.getSkillMap()` 重复 + 无生产调用方）⇒ 测试一并移除。
// 同名能力的唯一真值现在是 `SkillService.getSkillMap()`（见 skills.test.ts）。
