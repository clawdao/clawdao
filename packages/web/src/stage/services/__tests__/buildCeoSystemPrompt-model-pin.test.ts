/**
 * Plan 038 P2.5 — buildCeoSystemPrompt 注入当前 model pin 的回归测试。
 *
 * 根因（见 commit 657b23b2 fix description）：
 *   sidecar session 重建时 pin 不落 model_change → JSONL model_change 历史
 *   粘连旧值 → CEO 误报自己用的模型（典型案例：实际是 DeepSeek，JSONL 残留
 *   之前会话的 Qwen）。
 *
 * 修复：在 buildCeoSystemPrompt 顶层注入「当前运行模型」段，LLM 自报身份时
 * 据此回答，不再回读 JSONL。
 *
 * 覆盖：
 *   1. modelPin 缺省 → 不注入（向后兼容旧调用方）
 *   2. modelPin=null → 不注入
 *   3. modelPin={provider,model} → 注入 section，含 provider/model
 *   4. 注入位置在 base prompt 之后、roster/skill/tool 之前
 */

import { describe, it, expect } from 'vitest';
import { buildCeoSystemPrompt } from '../ceo-chat-service';
import type { Employee } from '@clawdao/shared-types';

const employeesFixture: Employee[] = [
  {
    id: 'ceo-1',
    name: 'Test CEO',
    role: 'director',
    title: 'Chief Executive',
    capabilities: [],
  } as Employee,
];

describe('buildCeoSystemPrompt — Plan 038 P2.5 model pin injection', () => {
  it('omits the section when modelPin is undefined (backward-compat)', async () => {
    const prompt = await buildCeoSystemPrompt(employeesFixture);
    expect(prompt).not.toContain('当前运行模型');
    expect(prompt).not.toContain('你**正在**用这个回答用户');
  });

  it('omits the section when modelPin is null (backward-compat)', async () => {
    const prompt = await buildCeoSystemPrompt(employeesFixture, null);
    expect(prompt).not.toContain('当前运行模型');
  });

  it('injects the section with provider + model when modelPin is set', async () => {
    const prompt = await buildCeoSystemPrompt(employeesFixture, {
      provider: 'DeepSeek',
      model: 'deepseek-chat',
    });
    // section heading
    expect(prompt).toContain('当前运行模型');
    // provider + model surfaced
    expect(prompt).toContain('- Provider: DeepSeek');
    expect(prompt).toContain('- Model: deepseek-chat');
    // anti-regression note: explicitly forbid reading model_change history
    expect(prompt).toContain('不要去读 model_change 历史');
  });

  it('places the model pin section right after base prompt, before roster', async () => {
    const prompt = await buildCeoSystemPrompt(employeesFixture, {
      provider: 'OpenAI',
      model: 'gpt-4o-mini',
    });
    const idxPin = prompt.indexOf('当前运行模型');
    const idxRoster = prompt.indexOf('当前团队可调配的员工');
    expect(idxPin).toBeGreaterThan(0);
    expect(idxRoster).toBeGreaterThan(0);
    expect(idxPin).toBeLessThan(idxRoster);
  });
});
