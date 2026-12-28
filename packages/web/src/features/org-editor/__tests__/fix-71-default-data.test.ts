/**
 * fix-71 —— **默认数据**的守卫（plan 071 W4）。
 *
 * 守三件**用户明确要过**的事：
 * 1. 内置员工模板 22 → 24（新增「视觉设计」「合规审核」两个增量 preset）
 * 2. 三个内置组织模板**各有兜底员工**（053 C-7 的 L2 判据载体）+ 编排边不越界
 * 3. 提示词模板覆盖核心分类（条数不设上限，含两条从「写作」移入「项目推进」）
 * 4. 「按模板建团队」翻译出的员工输入带角色 / 能力 / 权限 / 闸门
 *
 * @see docs/plans/v1/v1.0.32/071-ceo-dispatch-activation.md
 */

import { describe, expect, it } from 'vitest';

import { agentPresets } from '../../agent-manager/data/employeeTemplates';
import { orgTemplates } from '../data/orgTemplates';
import {
  planTeamFromTemplate,
  buildTeamNodes,
  buildTeamEdges,
  findPreset,
} from '../data/buildTeamFromTemplate';
import { PROMPT_TEMPLATES } from '../../../components/chat/PromptTemplatePicker';
import { CATEGORY_ORDER } from '../../../components/chat/promptTemplateData';

describe('fix-71 W4 —— 内置员工模板', () => {
  it('⭐ 24 个内置模板（含新增的视觉设计 / 合规审核）', () => {
    expect(agentPresets.length).toBe(24);
    const ids = agentPresets.map((p) => p.identifier);
    expect(ids).toContain('visual-designer');
    expect(ids).toContain('compliance-reviewer');
  });

  it('⭐ 每个内置模板都带**闸门字段**（并发上限 / 派工权 / 上报权）', () => {
    for (const p of agentPresets) {
      expect(
        typeof p.defaultMaxConcurrentTasks === 'number' && p.defaultMaxConcurrentTasks > 0,
        `${p.identifier} 缺 defaultMaxConcurrentTasks`,
      ).toBe(true);
      expect(typeof p.defaultCanDelegate).toBe('boolean');
      expect(typeof p.defaultCanEscalate).toBe('boolean');
    }
  });

  it('⭐ 新增的两个 preset 的 systemPrompt 写清了「要真的动手」', () => {
    const visual = findPreset('visual-designer');
    expect(visual?.systemPrompt).toContain('真的调用出图工具');
    const compliance = findPreset('compliance-reviewer');
    expect(compliance?.systemPrompt).toContain('按语义判');
  });
});

describe('fix-71 W4 —— 组织模板（默认组织）', () => {
  it('⭐ 三个组织模板**各有兜底员工**（isFallback + readwrite）', () => {
    expect(orgTemplates.length).toBe(3);
    for (const tpl of orgTemplates) {
      const fallbacks = tpl.presetNodes.filter((n) => n.isFallback === true);
      expect(fallbacks.length, `${tpl.id} 没有兜底员工`).toBe(1);
      expect(fallbacks[0]!.maxConcurrentTasks).toBe(1);
    }
  });

  it('⭐ 编排边的索引都指向存在的节点', () => {
    for (const tpl of orgTemplates) {
      for (const edge of tpl.presetEdges) {
        expect(edge.sourceIndex).toBeLessThan(tpl.presetNodes.length);
        expect(edge.targetIndex).toBeLessThan(tpl.presetNodes.length);
      }
    }
  });

  it('⭐ 运营团队模板含新增的「视觉设计」与「合规审核」', () => {
    const studio = orgTemplates.find((t) => t.id === 'content-studio');
    const presetIds = studio?.presetNodes.map((n) => n.presetId) ?? [];
    expect(presetIds).toContain('visual-designer');
    expect(presetIds).toContain('compliance-reviewer');
  });
});

describe('fix-71 W4 —— 按模板建团队', () => {
  const tpl = orgTemplates.find((t) => t.id === 'content-studio')!;

  it('⭐ 节点 → 员工输入：带角色 / 能力 / 闸门 / 兜底标记', () => {
    const plans = planTeamFromTemplate(tpl, 'org-1');
    expect(plans.length).toBe(tpl.presetNodes.length);

    const director = plans.find((p) => p.index === 0)!;
    expect(director.input.role).toBe('director');
    expect(director.input.orgId).toBe('org-1');
    expect(director.input.canDelegate).toBe(true);

    const fallback = plans.find((p) => p.input.isFallback === true)!;
    expect(fallback).toBeDefined();
    expect(fallback!.input.toolAccess).toBe('readwrite');
    expect(fallback!.input.maxConcurrentTasks).toBe(1);

    // 能力是派生层：capabilities 由 skills 派生，不另造词表
    const visual = plans.find((p) => p.input.roleTitle?.includes('视觉'))!;
    expect(visual.input.skills?.length).toBeGreaterThan(0);
    expect(visual.input.capabilities).toEqual(visual.input.skills);
  });

  it('⭐ 画布节点绑定**真实** employeeId，编排边随之建立', () => {
    const created = tpl.presetNodes.map((_, i) => ({ id: `emp-${i}` }));
    const nodes = buildTeamNodes(tpl, created);
    expect(nodes.length).toBe(tpl.presetNodes.length);
    expect(nodes[0]!.id).toBe('emp-node-emp-0');
    expect(nodes[0]!.data.employeeId).toBe('emp-0');
    // ⭐ 不再是 `tpl-<stamp>-<idx>` 幽灵 id
    for (const n of nodes) expect(n.data.employeeId).not.toMatch(/^tpl-/);

    const edges = buildTeamEdges(tpl, nodes);
    expect(edges.length).toBe(tpl.presetEdges.length);
    for (const e of edges) {
      expect(nodes.some((n) => n.id === e.source)).toBe(true);
      expect(nodes.some((n) => n.id === e.target)).toBe(true);
    }
  });
});

describe('fix-71 W4 —— 提示词模板', () => {
  it('⭐ 模板非空且分类集合覆盖全部已定义类别（条数不设上限）', () => {
    expect(PROMPT_TEMPLATES.length).toBeGreaterThan(0);
    const cats = new Set(PROMPT_TEMPLATES.map((t) => t.category));
    // 分类数跟随 CATEGORY_ORDER 真源，新增分类时守卫自动适配，不写死历史值
    expect(cats.size).toBe(CATEGORY_ORDER.length);
    expect(cats).toContain('project');
    expect(cats).toContain('content');
    expect(cats).toContain('visual');
    expect(cats).toContain('publish');
  });

  it('⭐ 两条既有模板已从「写作」移入「项目推进」', () => {
    const needs = PROMPT_TEMPLATES.find((t) => t.id === 'tpl-write-needs-article');
    expect(needs?.category).toBe('project');
    const meta = PROMPT_TEMPLATES.find((t) => t.id === 'tpl-project-meta');
    expect(meta?.category).toBe('project');
  });

  it('⭐ 「检查平台合规红线」在「发布与复盘」（不在视频图像）', () => {
    const compliance = PROMPT_TEMPLATES.find((t) => t.title === '检查平台合规红线');
    expect(compliance).toBeDefined();
    expect(compliance!.category).toBe('publish');
  });

  it('⭐ 每条模板都有标题 / 描述 / 正文', () => {
    for (const t of PROMPT_TEMPLATES) {
      expect(t.title.length).toBeGreaterThan(0);
      expect(t.description.length).toBeGreaterThan(0);
      expect(t.prompt.length).toBeGreaterThan(10);
    }
  });
});
