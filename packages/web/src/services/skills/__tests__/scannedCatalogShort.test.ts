/**
 * scannedCatalogShort.test.ts — v1.0.33 / plan 074 W2（技能目录恒定层 / 按需层）
 *
 * 覆盖：
 *   1. **恒定层比完整目录小一个量级**（这是 W2 存在的理由本身）
 *   2. ⭐ **逐轮稳定**（system prompt 逐轮变 ⇒ 每轮重建会话 ⇒ 丢对话）
 *   3. ⭐ **顺序无关**（同样一组技能，输入顺序不同 ⇒ 输出完全相同）
 *   4. ⭐ **显式空数组 = 一个都没有**（不得回落到全量：用户禁用了技能，
 *      它就不该出现在 LLM 面前）
 *   5. **browser 类的实际 MCP 工具名映射不能丢**（v1.0.27-pi 的防呆信息）
 *   6. **分类顺序稳定**（不跟遍历顺序漂移）
 *   7. 按需层：只带命中的技能、带 browser 标注、空命中返回空串
 */
import { describe, it, expect } from 'vitest';
import {
  buildSkillCatalog,
  buildSkillCatalogShort,
} from '../scannedCatalog';
import { SCANNED_SKILLS } from '../scannedSkills';
import type { Skill } from '../skills';

const mkSkill = (id: string, category = 'uncategorized', description = 'desc'): Skill => ({
  id,
  name: id,
  description,
  enabled: true,
  isOfficial: false,
  isBuiltIn: false,
  updatedAt: 0,
  category,
});

describe('buildSkillCatalogShort — 体积', () => {
  it('恒定层显著小于完整目录（省 ≥80%）', () => {
    const full = buildSkillCatalog(SCANNED_SKILLS);
    const short = buildSkillCatalogShort(SCANNED_SKILLS);
    expect(full.length).toBeGreaterThan(0);
    expect(short.length).toBeGreaterThan(0);
    const ratio = short.length / full.length;
    // W0 实测：完整 48,205 → 恒定层 ≈ 5,051（-89.5%）。
    // 断言放宽到 -80% 以留出格式演进余量，但仍能挡住「退化回完整目录」。
    expect(ratio).toBeLessThan(0.2);
  });

  it('恒定层里每个技能的**短 id** 都在（LLM 看得见有哪些能力）', () => {
    const out = buildSkillCatalogShort(SCANNED_SKILLS);
    for (const s of SCANNED_SKILLS) {
      // ⭐ v1.0.33 / plan 075 W5：恒定层用**短 id**（去命名空间前缀）
      //   —— 前缀对 LLM 无信息量，却占 1,140 字符（19%）。
      const at = s.id.indexOf('@');
      const short = at >= 0 ? s.id.slice(at + 1) : s.id;
      expect(out).toContain(short);
    }
    // 命名空间前缀**不该**出现在恒定层里
    expect(out).not.toContain('clawdao/skills@');
  });
});

describe('buildSkillCatalogShort — 稳定性（system prompt 不可逐轮变）', () => {
  it('同样输入两次调用输出完全相同', () => {
    const a = buildSkillCatalogShort(SCANNED_SKILLS);
    const b = buildSkillCatalogShort(SCANNED_SKILLS);
    expect(a).toBe(b);
  });

  it('输入顺序打乱 ⇒ 输出完全相同', () => {
    const shuffled = [...SCANNED_SKILLS].reverse();
    expect(buildSkillCatalogShort(shuffled)).toBe(buildSkillCatalogShort(SCANNED_SKILLS));
  });

  it('分类顺序按内置分类表固定，不随技能集合的首个出现顺序漂移', () => {
    const out = buildSkillCatalogShort([
      mkSkill('zeta', 'platform'),
      mkSkill('alpha', 'memory'),
      mkSkill('mid', 'browser'),
    ]);
    // 内置分类表（DEFAULT_CATEGORY_NAMES）的顺序：
    // file-system → browser → ai → … → memory → … → platform
    // ⇒ 期望 browser → memory → platform。
    // ⭐ 断言用**技能 id 的出现位置**（比中文分类名更无歧义）。
    const browserIdx = out.indexOf('mid');
    const memoryIdx = out.indexOf('alpha');
    const platformIdx = out.indexOf('zeta');
    expect(browserIdx).toBeGreaterThan(-1);
    expect(memoryIdx).toBeGreaterThan(browserIdx);
    expect(platformIdx).toBeGreaterThan(memoryIdx);
  });
});

describe('buildSkillCatalogShort — 池语义', () => {
  it('显式空数组 ⇒ 空输出（不回落到全量）', () => {
    expect(buildSkillCatalogShort([])).toBe('');
  });

  it('不传参数 ⇒ 用全量 SCANNED_SKILLS', () => {
    const out = buildSkillCatalogShort();
    expect(out).toContain('## 可用技能 (Skills)');
    expect(out.length).toBeGreaterThan(1000);
  });
});

describe('buildSkillCatalogShort — browser 工具名（v1.0.33 / plan 075 W3 后）', () => {
  it('⭐ 目录里**不再有** browser→MCP 映射块（技能文档自带 ⇒ 重复真值）', () => {
    const out = buildSkillCatalogShort(
      SCANNED_SKILLS.filter((s) => s.category === 'browser'),
    );
    expect(out).toContain('browser-navigate');
    expect(out).not.toContain('mcp__playwright__playwright_navigate');
  });
});

// ⚠️ v1.0.33 / fix-41 —— `buildSkillCatalogDetailed`（按需层正文）**已迁走**：
//   它现在住在 `packages/clawdao/src/shared/skill-detail-block.ts`
//   （web 读侧剥离器与 sidecar 注入器共用**同一个标题常量** ⇒ 不可能漂移）。
//   ⇒ 本文件只守恒定层（`buildSkillCatalogShort`）。
