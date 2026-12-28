/**
 * v1.0.26 — Goal 种子场景（plan 29 §Stage 4 S4-1）。
 *
 * 3 个内置目标模板：整理工作区 / 代码审查 / 知识总结。
 * 用户在 GoalEditDialog（新建模式）可一键填入，降低首次使用门槛。
 *
 * @module services/goal/seedGoals
 */

import type { PlanItem } from '@clawdao/shared-types';

/** 种子目标模板（不含 sessionId —— 由调用方绑定） */
export interface SeedGoal {
  /** 展示名（UI 列表标题） */
  title: string;
  /** 填入 objective 的完整描述 */
  objective: string;
  /** 建议 token 预算；undefined 表示不限 */
  suggestedTokenBudget?: number;
  /** plan 30 §Stage D D-1 — 种子附带的初始任务清单 */
  initialPlan?: PlanItem[];
}

export const SEED_GOALS: readonly SeedGoal[] = [
  {
    title: '整理工作区',
    objective:
      '整理当前工作区的文件结构：识别并归档散乱文件，清理明显的临时产物，' +
      '按现有目录约定归类。每完成一类整理先汇报清单再继续，不要删除任何无法确认无用的文件。',
    suggestedTokenBudget: 20_000,
    initialPlan: [
      { step: '盘点工作区现状，列出散乱文件清单', status: 'in_progress' },
      { step: '按目录约定设计归档方案并汇报', status: 'pending' },
      { step: '执行归档移动（不删除无法确认的文件）', status: 'pending' },
      { step: '清理临时产物并复核', status: 'pending' },
      { step: '输出整理报告', status: 'pending' },
    ],
  },
  {
    title: '代码审查',
    objective:
      '对当前项目做一次完整的代码审查：按严重程度列出 bug、回归风险与缺失的测试，' +
      '每条给出文件与行号引用。审查完成后输出总结报告，不要直接修改代码。',
    suggestedTokenBudget: 30_000,
  },
  {
    title: '知识总结',
    objective:
      '把本次会话中讨论过的关键决策、约束与结论整理成一份结构化摘要，' +
      '按主题分组，标注每条结论的来源上下文。完成后询问用户是否需要追加补充。',
    suggestedTokenBudget: 10_000,
  },
] as const;
