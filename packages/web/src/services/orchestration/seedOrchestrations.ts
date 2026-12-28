/**
 * v1.0.26 — 种子编排模板（plan 31 §Stage F F-1）。
 *
 * 3 个内置编排：短视频生产 / 竞品分析 / 周报生成。
 * 结构与 StrategyPlanner 输出同构（PlannedStrategy），可直接持久化。
 *
 * @module services/orchestration/seedOrchestrations
 */

import type { PlannedStrategy } from './strategy-planner';

export interface SeedOrchestration {
  title: string;
  /** 用户目标描述（create_orchestration 的 objective） */
  objective: string;
  strategies: PlannedStrategy[];
}

export const SEED_ORCHESTRATIONS: readonly SeedOrchestration[] = [
  {
    title: '短视频生产',
    objective: '为一个主题生产一条 60 秒短视频：脚本 → 素材 → 合成 → 审校。',
    strategies: [
      {
        mode: 'serial',
        description: '短视频串行生产线',
        subStrategies: [
          {
            employeeId: 'scriptwriter',
            employeeName: '编剧员工',
            mode: 'serial',
            taskDescription: '根据主题写 60 秒短视频脚本（含分镜与口播文案），输出结构化脚本。',
            outputKey: 'script',
            retryPolicy: 'retry_once',
            timeoutMs: 300_000,
          },
          {
            employeeId: 'editor',
            employeeName: '剪辑员工',
            mode: 'serial',
            taskDescription: '基于 script 产出选择素材并给出合成方案（镜头顺序 / 字幕 / BGM 建议）。',
            outputKey: 'edit_plan',
            retryPolicy: 'retry_once',
            timeoutMs: 300_000,
          },
          {
            employeeId: 'reviewer',
            employeeName: '审校员工',
            mode: 'serial',
            taskDescription: '审校 edit_plan 的事实错误与表达问题，输出通过/修改意见清单。',
            outputKey: 'review_notes',
            retryPolicy: 'escalate_to_ceo',
            timeoutMs: 180_000,
          },
        ],
      },
    ],
  },
  {
    title: '竞品分析',
    objective: '对指定竞品做并行调研并汇合成一份分析报告。',
    strategies: [
      {
        mode: 'parallel',
        description: '三路并行调研',
        subStrategies: [
          {
            employeeId: 'researcher-product',
            employeeName: '产品调研员工',
            mode: 'parallel',
            taskDescription: '调研竞品的产品功能矩阵与定价，输出要点列表。',
            outputKey: 'product_research',
            retryPolicy: 'skip_on_fail',
            timeoutMs: 300_000,
          },
          {
            employeeId: 'researcher-market',
            employeeName: '市场调研员工',
            mode: 'parallel',
            taskDescription: '调研竞品的市场表现与用户口碑，输出要点列表。',
            outputKey: 'market_research',
            retryPolicy: 'skip_on_fail',
            timeoutMs: 300_000,
          },
        ],
      },
      {
        mode: 'serial',
        description: '汇总成报告',
        subStrategies: [
          {
            employeeId: 'analyst',
            employeeName: '分析员工',
            mode: 'serial',
            taskDescription: '汇总 product_research 与 market_research，输出结构化竞品分析报告。',
            outputKey: 'final_report',
            retryPolicy: 'retry_once',
            timeoutMs: 300_000,
          },
        ],
      },
    ],
  },
  {
    title: '周报生成',
    objective: '汇总本周工作记录，生成结构化周报并校对。',
    strategies: [
      {
        mode: 'serial',
        description: '周报撰写与校对',
        subStrategies: [
          {
            employeeId: 'writer',
            employeeName: '撰稿员工',
            mode: 'serial',
            taskDescription: '把本周工作记录整理成周报（本周完成 / 进行中 / 下周计划 / 风险）。',
            outputKey: 'weekly_draft',
            retryPolicy: 'retry_once',
            timeoutMs: 240_000,
          },
          {
            employeeId: 'proofreader',
            employeeName: '校对员工',
            mode: 'serial',
            taskDescription: '校对 weekly_draft 的逻辑与表达，输出终稿。',
            outputKey: 'weekly_final',
            retryPolicy: 'none',
            timeoutMs: 180_000,
          },
        ],
      },
    ],
  },
] as const;
