/**
 * ceoRosterRendering.test.ts — CEO 提示词**实际渲染结果**的行为测试
 *
 * v1.0.33 / plan 053 C-7
 *
 * ⚠️ 为什么不能只做静态文本断言：
 * `ceoThreeTierFallback.test.ts` 钉的是「规则还在不在」（读源码字符串），
 * 但**规则写进源码 ≠ 真的进了发给 LLM 的那串 prompt**。
 * 名册渲染（roster）是纯函数、零依赖 ⇒ 可以用**真实名册数据**验证渲染结果，
 * 这才是 CEO 真正看到的东西。
 *
 * 本轮修复的正是这条缝：旧 roster 把标签为空渲染成「能力：无」，
 * 而提示词又说「名册显示『无』就不适合该任务」⇒ CEO 全员判定不适合。
 * 所以断言必须落在**渲染后的字符串**上，而不是源码上。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { buildCeoSystemPrompt } from '../ceo-chat-service';
import type { Employee } from '@clawdao/shared-types';

function emp(over: Partial<Employee>): Employee {
  return {
    id: over.id ?? 'e',
    name: over.name ?? 'X',
    role: over.role ?? 'member',
    orgId: 'org-1',
    status: 'created',
    avatarType: 'none',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    ...over,
  } as Employee;
}

/** 打包环境实测的**真实名册**（2026-10-11 读 clawdao.db 得到）。
 *  刻意保留「没有任何一名员工的 capabilities 覆盖装环境」这个事实 ——
 *  它正是原始事故的场景。 */
const REAL_ROSTER: Employee[] = [
  emp({
    id: 'ceo-1', name: 'Alex', role: 'director', title: 'CEO',
    capabilities: ['task-decomposition', 'team-management', 'strategic-planning'],
    modelProvider: 'api-llm-minimax-(cn)-1', modelName: 'MiniMax-M3',
    description: '团队负责人，负责整体战略',
  }),
  emp({
    id: 'lisa', name: 'Lisa', title: '主播',
    capabilities: ['live-streaming', 'voice-interaction'],
    modelProvider: 'api-llm-kimi-1', modelName: 'k3-256k',
    description: '负责直播',
  }),
  emp({
    id: 'jason', name: 'Jason', title: '中控',
    capabilities: ['live-control', 'data-monitoring'],
    modelProvider: 'api-llm-kimi-1', modelName: 'k3-256k',
    description: '负责直播中控',
  }),
  emp({
    id: 'luna', name: 'Luna', title: '客服',
    capabilities: ['customer-service'],
    modelProvider: 'api-llm-kimi-1', modelName: 'k3-256k',
    description: '负责客户服务',
  }),
  // ⭐ 这两个是打包环境实测存在的「半成品」员工：能力只有文档类、
  //   且 model_provider 为空 ⇒ 会被 roster 的过滤条件剔除
  emp({
    id: 'wz-1', name: '文助', capabilities: ['docx', 'pptx', 'xlsx', 'pdf'],
    modelProvider: '', modelName: '',
  }),
  emp({
    id: 'wz-2', name: '文助', capabilities: ['docx', 'pptx', 'xlsx', 'pdf'],
    modelProvider: '', modelName: '',
  }),
];

describe('CEO 提示词渲染 —— 用真实名册（plan 053 C-7）', () => {
  let prompt = '';

  beforeAll(async () => {
    prompt = await buildCeoSystemPrompt(REAL_ROSTER, null);
  });

  it('① ⭐⭐ 名册必须带上**语义描述**（CEO 靠它做 L1 匹配）', () => {
    // 旧实现只渲染 capabilities 标签，CEO 无从判断语义
    expect(prompt).toMatch(/负责直播/);
    expect(prompt).toMatch(/负责直播中控/);
    expect(prompt).toMatch(/负责客户服务/);
  });

  it('② ⭐⭐ 绝不能再出现「能力：无」这种毒文案', () => {
    // 它 + 提示词里的硬门禁 ⇒ CEO 判定全员不适合 ⇒ 退化成写说明书
    expect(prompt).not.toMatch(/能力：无/);
    expect(prompt).not.toMatch(/，能力：无/);
  });

  it('③ ⭐ 三层兜底规则必须真的进了 prompt（不是只在源码里）', () => {
    expect(prompt).toMatch(/L1/);
    expect(prompt).toMatch(/L2/);
    expect(prompt).toMatch(/L3/);
  });

  it('④ ⭐ 反退化条款必须真的进了 prompt', () => {
    expect(prompt).toMatch(/说明书/);
    // 明确禁止"给步骤当执行"
    expect(prompt).toMatch(/不是\*\*怎么装\*\*/);
  });

  it('⑤ ⭐ 半成品员工（model 为空）应被过滤，不占 CEO 的名册上下文', () => {
    // 它们会被 .filter(e => e.agentId || (e.modelProvider && e.modelName)) 剔除
    const rosterSection = prompt.slice(
      prompt.indexOf('当前团队可调配的员工'),
      prompt.indexOf('## '),
    );
    expect(rosterSection).not.toMatch(/文助/);
  });

  it('⑥ ⭐ CEO 自己（director）不出现在名册里（原本就被过滤）', () => {
    const rosterSection = prompt.slice(
      prompt.indexOf('当前团队可调配的员工'),
      prompt.indexOf('## '),
    );
    expect(rosterSection).not.toMatch(/Alex/);
  });

  it('⑦ ⭐ 兜底员工有专属标记（L2 才能在名册里认出来）', async () => {
    const p = await buildCeoSystemPrompt(
      [
        ...REAL_ROSTER,
        emp({
          id: 'fb-1', name: '环境工程师', title: '环境工程师',
          capabilities: ['installation'],
          modelProvider: 'api-llm-minimax-cn-1', modelName: 'MiniMax-Text-01',
          isFallback: true,
          toolAccess: 'readwrite',
        }),
      ],
      null,
    );
    expect(p).toMatch(/环境工程师/);
    expect(p).toMatch(/兜底员工/);
  });

  it('⑧ ⭐ 空名册时必须给出 L3 指令（不能让 CEO 掉进"无人可用就不做"）', async () => {
    const p = await buildCeoSystemPrompt([], null);
    expect(p).toMatch(/当前暂无其他团队成员/);
    // ⭐ 关键：空名册也要告诉 CEO 自己动手
    expect(p).toMatch(/自己用工具执行|不要输出说明书/);
  });

  it('⑨ 标签仍作为次要信号保留（没删掉能力信息）', () => {
    const rosterSection = prompt.slice(
      prompt.indexOf('当前团队可调配的员工'),
      prompt.indexOf('## '),
    );
    expect(rosterSection).toMatch(/live-streaming/);
  });

  it('⑩ ⭐ 恒定对话风格：自然口语、不列编号清单、信息不全先追问（plan 197 §27）', async () => {
    const p = await buildCeoSystemPrompt(REAL_ROSTER, null);
    expect(p).toMatch(/## 对话风格/);
    expect(p).toMatch(/1–3 句简短口语/);
    expect(p).toMatch(/不要编号列表/);
    expect(p).toMatch(/先用一句自然的追问确认/);
    // 恒定层：换一次调用结果逐字节一致 ⇒ 不破坏 Pi 会话指纹
    expect(await buildCeoSystemPrompt(REAL_ROSTER, null)).toBe(p);
  });
});