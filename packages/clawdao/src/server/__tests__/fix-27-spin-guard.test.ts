/**
 * src/server/__tests__/fix-27-spin-guard.test.ts
 *
 * v1.0.33 / fix-27 W5 —— **空转（spin）判据**。
 *
 * ## 用户的原话（本条的来源）
 *
 * > 「步数配额和时间限制感觉有点奇葩，既然是为了防止空转，就应该检测空转状态，
 * > 记录空转次数，连续多次终止会话即可，没必要把整个会话限制死了。」
 *
 * ⭐ 落地成三层：
 * 1. **进展信号**（写成功 / update_plan / assistant 自然语言）⇒ 连续无进展步数清零；
 * 2. **重复指纹**（同一条命令反复执行）⇒ 与「无进展」**同时**满足才算空转
 *    （⚠️ 只看无进展会误伤「正常的长任务」）；
 * 3. **阶梯动作**：提示 → 拦一次 → 结束**本回合**。
 *    ⭐ **终止对象是回合，不是会话** —— 用户的上下文不能因为「它在打转」而丢掉。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-S10a | 进展判定：write/edit **成功**才算；失败不算；update_plan 算；assistant 文本算 |
 * | G-S10b | 指纹：同工具同参数 ⇒ 同指纹；参数变 ⇒ 指纹变 |
 * | G-S10c | 判据：未达阈值不判空转 |
 * | G-S10d | 判据：达到阈值但**命令在变** ⇒ **不**判空转（不误伤长任务） |
 * | G-S10e | 判据：达到阈值且**同命令反复** ⇒ 判空转 |
 * | G-S10f | 阶梯：level 随连续空转回合数递增（1 提示 → 2 拦 → 3 收尾） |
 * | G-S10g | 事件级：连续空转 ⇒ 拦工具调用；turn_end 后 streak 累加 |
 * | G-S10h | ⭐ 连续 3 个回合空转 ⇒ 只**记录提示**，**不终止会话** |
 */
import { describe, expect, test } from 'bun:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  classifyProgress,
  evaluateSpin,
  extractText,
  toolCallFingerprint,
  getLastTurnSpinStop,
  clearTurnSpinStop,
  getSpinStreak,
  DEFAULT_SPIN_THRESHOLD,
  DEFAULT_SPIN_STREAK_LIMIT,
  type TurnBudgetLimits,
} from '../extensions/turn-budget';

const LIMITS: TurnBudgetLimits = {
  // ⭐ v1.0.35 —— `maxSteps` / `maxDurationMs` 已被**故意移除**
  //   （`turn-budget.ts`：「步数 / 时长相关变量已移除 ⇒ 不再是终止条件」）⇒
  //   这里继续传它们就是**旧契约**（类型系统会红，正好提醒）。
  planNudgeInterval: 10,
  spinThreshold: 10,
  repeatWindow: 8,
  repeatThreshold: 6,
  spinStreakLimit: 3,
};

describe('G-S10a — 进展信号', () => {
  test('⭐ write/edit 只有**成功**才算进展', () => {
    expect(classifyProgress({ toolName: 'write', isError: false })).toBe('write');
    expect(classifyProgress({ toolName: 'edit', isError: false })).toBe('edit');
    expect(classifyProgress({ toolName: 'write', isError: true })).toBe('none');
    expect(classifyProgress({ toolName: 'edit', isError: true })).toBe('none');
  });

  test('⭐ update_plan 算进展（计划面板的权威来源）', () => {
    expect(classifyProgress({ toolName: 'update_plan' })).toBe('plan');
  });

  test('⭐ assistant 的非空自然语言算进展；空文本不算', () => {
    expect(classifyProgress({ assistantText: '我先看看目录结构' })).toBe('assistant-text');
    expect(classifyProgress({ assistantText: '   ' })).toBe('none');
    expect(classifyProgress({ assistantText: '' })).toBe('none');
  });

  test('⭐ 纯读操作（read/bash）本身不算进展', () => {
    expect(classifyProgress({ toolName: 'read', isError: false })).toBe('none');
    expect(classifyProgress({ toolName: 'bash', isError: false })).toBe('none');
  });
});

describe('G-S10b — 工具调用指纹', () => {
  test('⭐ 同工具同参数 ⇒ 同指纹', () => {
    const a = toolCallFingerprint('bash', { command: 'ls -la' });
    const b = toolCallFingerprint('bash', { command: 'ls -la' });
    expect(a).toBe(b);
  });

  test('⭐ 参数变 ⇒ 指纹变（⇒ 「在推进」不会被误判成打转）', () => {
    const a = toolCallFingerprint('bash', { command: 'ls -la' });
    const b = toolCallFingerprint('bash', { command: 'cat package.json' });
    expect(a).not.toBe(b);
  });

  test('⭐ 不同工具 ⇒ 不同指纹', () => {
    expect(toolCallFingerprint('read', { path: 'a' })).not.toBe(
      toolCallFingerprint('write', { path: 'a' }),
    );
  });

  test('⭐ 参数无法 JSON 化时也不能抛（要能继续判空转）', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => toolCallFingerprint('bash', cyclic)).not.toThrow();
  });
});

describe('G-S10c~G-S10f — 空转判据与阶梯', () => {
  test('⭐ 未达阈值 ⇒ 不判空转', () => {
    const state = { noProgressSteps: LIMITS.spinThreshold - 1, fingerprints: ['bash:x'] };
    expect(evaluateSpin(state, LIMITS, 0).stalled).toBe(false);
  });

  test('⭐ 达到阈值但命令在变 ⇒ **不**判空转（不误伤正常长任务）', () => {
    // 20 步无进展，但每步命令都不同 ⇒ 它在推进，只是慢。
    const fingerprints = Array.from({ length: 20 }, (_, i) => `bash:cmd-${i}`);
    const state = { noProgressSteps: 20, fingerprints };
    const verdict = evaluateSpin(state, LIMITS, 0);
    expect(verdict.stalled, '命令一直在变 ⇒ 不是打转 ⇒ 绝不能判空转').toBe(false);
  });

  test('⭐ 达到阈值且同命令反复 ⇒ 判空转', () => {
    const fingerprints = Array.from({ length: 8 }, () => 'bash:ls -la');
    const state = { noProgressSteps: 20, fingerprints };
    const verdict = evaluateSpin(state, LIMITS, 0);
    expect(verdict.stalled).toBe(true);
    expect(verdict.level).toBe(1);
    expect(verdict.reason).toContain('空转');
  });

  test('⭐ level 随连续空转回合数递增（1 提示 → 2 拦 → 3 收尾）', () => {
    const state = { noProgressSteps: 20, fingerprints: Array.from({ length: 8 }, () => 'bash:x') };
    expect(evaluateSpin(state, LIMITS, 0).level).toBe(1);
    expect(evaluateSpin(state, LIMITS, 1).level).toBe(2);
    expect(evaluateSpin(state, LIMITS, 2).level).toBe(3);
    expect(evaluateSpin(state, LIMITS, 9).level).toBe(3); // 封顶
  });

  test('⭐ 默认阈值：50 步（真空转 356 步 / 真长任务 177 步 ⇒ 50 能区分）', () => {
    expect(DEFAULT_SPIN_THRESHOLD).toBe(50);
    expect(DEFAULT_SPIN_STREAK_LIMIT).toBe(3);
  });
});

describe('G-S10g / G-S10h — 事件级行为', () => {
  type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

  async function mount(opts?: { spinThreshold?: number; repeatThreshold?: number }) {
    const { default: turnBudgetExtension } = await import('../extensions/turn-budget');
    const handlers = new Map<string, Handler>();
    const fakePi = {
      on: (name: string, h: Handler) => {
        handlers.set(name, h);
      },
    } as unknown as ExtensionAPI;
    turnBudgetExtension(fakePi, {
      limits: {
        ...LIMITS,
        spinThreshold: opts?.spinThreshold ?? LIMITS.spinThreshold,
        repeatThreshold: opts?.repeatThreshold ?? LIMITS.repeatThreshold,
      },
    });
    const ctx = {
      sessionManager: { getSessionId: () => 'spin-test-session' },
    } as unknown as ExtensionContext;
    return { handlers, ctx };
  }

  test('⭐ 连续空转 ⇒ 拦工具调用（level≥2 时 block）', async () => {
    const { handlers, ctx } = await mount({ spinThreshold: 3, repeatThreshold: 2 });
    // 第 1 个回合：制造空转
    for (let i = 0; i < 5; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('tool_call')!({ toolName: 'bash', input: { command: 'ls' } }, ctx);
      await handlers.get('tool_result')!(
        { toolName: 'bash', isError: false, content: [{ type: 'text', text: 'ok' }] },
        ctx,
      );
    }
    // 第 1 个回合结束 ⇒ 连续空转回合数 +1（streak=1）
    await handlers.get('turn_end')!({ toolResults: [{}] }, ctx);

    // 第 2 个回合：streak=1 ⇒ level=2 ⇒ 应当拦
    await handlers.get('turn_start')!({}, ctx);
    const blocked = (await handlers.get('tool_call')!(
      { toolName: 'bash', input: { command: 'ls' } },
      ctx,
    )) as { block?: boolean; reason?: string };
    expect(blocked?.block, '第二个回合起应当拦工具调用').toBe(true);
    expect(blocked?.reason).toContain('空转');
  });

  test('⭐ turn_end 之后连续空转回合数累加；正常回合会清零', async () => {
    const { handlers, ctx } = await mount({ spinThreshold: 3, repeatThreshold: 2 });
    clearTurnSpinStop('spin-test-session');

    // 制造一个空转回合
    for (let i = 0; i < 5; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('tool_call')!({ toolName: 'bash', input: { command: 'ls' } }, ctx);
      await handlers.get('tool_result')!(
        { toolName: 'bash', isError: false, content: [{ type: 'text', text: 'ok' }] },
        ctx,
      );
    }
    await handlers.get('turn_end')!({ toolResults: [{}] }, ctx);
    expect(getSpinStreak('spin-test-session')).toBeGreaterThanOrEqual(1);

    // 一个**有进展**的回合 ⇒ streak 应清零
    await handlers.get('turn_start')!({}, ctx);
    await handlers.get('tool_result')!(
      { toolName: 'write', isError: false, content: [{ type: 'text', text: 'written' }] },
      ctx,
    );
    await handlers.get('turn_end')!({ toolResults: [{}] }, ctx);
    expect(getSpinStreak('spin-test-session'), '有进展的回合应把连续空转计数清零').toBe(0);
  });

  test('⭐ 连续 3 个回合空转 ⇒ 只**记录提示**，**不终止会话**', async () => {
    const { handlers, ctx } = await mount({ spinThreshold: 3, repeatThreshold: 2 });
    clearTurnSpinStop('spin-test-session');

    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 5; i += 1) {
        await handlers.get('turn_start')!({}, ctx);
        await handlers.get('tool_call')!({ toolName: 'bash', input: { command: 'ls' } }, ctx);
        await handlers.get('tool_result')!(
          { toolName: 'bash', isError: false, content: [{ type: 'text', text: 'ok' }] },
          ctx,
        );
      }
      await handlers.get('turn_end')!({ toolResults: [{}] }, ctx);
    }

    const stop = getLastTurnSpinStop('spin-test-session');
    expect(stop, '连续 3 回合空转 ⇒ 应记录下来给侧写翻译成人话').not.toBeNull();
    expect(stop!.streak).toBeGreaterThanOrEqual(3);
    expect(stop!.reason).toContain('空转');
    clearTurnSpinStop('spin-test-session');
  });
});

describe('extractText', () => {
  test('⭐ 从内容块数组里抽文本', () => {
    expect(
      extractText([
        { type: 'text', text: 'a' },
        { type: 'image' },
        { type: 'text', text: 'b' },
      ]),
    ).toBe('ab');
  });
  test('⭐ 字符串直接返回；其它返回空串', () => {
    expect(extractText('hi')).toBe('hi');
    expect(extractText(undefined)).toBe('');
    expect(extractText(42)).toBe('');
  });
});
