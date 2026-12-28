/**
 * src/server/__tests__/plan189-spin-unattended.test.ts
 *
 * v1.0.39 / plan 189 —— **派工往返预算**：空转判据为什么拦不住「同一条命令重复 14 次」。
 *
 * ## 真机取证（2026-12-13，5h45m 派工任务）
 *
 * 一个派工回合里同一 python heredoc 重复执行了 14 次，spin-guard **一次都没拦**。
 * 复盘出三个缺口（全部在本文件用例锁住）：
 *
 * | 缺口 | 根因 | 用例 |
 * |---|---|---|
 * | ① 「旁白」被算成进展 | `message_end` 只要 assistant 产出非空文本就清零
 *   `noProgressSteps` —— 而模型每步都带一句「再试一次」⇒ 计数永远到不了阈值 | G-P1 |
 * | ② level 1 提示是**死代码** | `tool_call` 在判定空转时**先**置位
 *   `spinHintIssued`，`tool_result` 的提示分支要求 `!spinHintIssued` ⇒ 永远进不去
 *   ⇒ 模型从「没提示」直接跳到「被拦」 | G-P2 |
 * | ③ 派工（无人值守）与交互式共用 50 步阈值 | 派工没有人盯着，多等一步就多烧一次
 *   全量上下文的 LLM 调用 ⇒ 需要更紧的空转阈值 | G-P3 |
 *
 * ## 设计边界（不违反 fix-27 W7）
 *
 * 终止判据**仍然只有空转**（同一条命令反复执行），不是步数、不是时长：
 * - 阶梯依旧是 提示 → 拦一次 → 结束本回合；
 * - ⭐ 新增「给一次写结论的机会」：拦一次之后先**不放行也不结束**，让模型看到
 *   拦截理由、用一句自然语言收尾（派工的回报质量依赖它）；若它还要调工具
 *   ⇒ 才真正结束本回合。
 * - 交互式会话（员工聊天 / CEO）阈值**不变**（50 步）；只有派工 / issue 等
 *   无人值守回合（`beginUserTurnBudget` 带 `unattended: true`）用紧阈值
 *   （默认 10 步，env `CLAWDAO_UNATTENDED_SPIN_THRESHOLD` 可覆盖）。
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-P1 | ① 带工具调用的旁白**不**清零无进展计数（拦得住）；② 纯文本结论仍清零（不误伤） |
 * | G-P2 | level 1 的提示必须真的出现在 tool_result 里 |
 * | G-P3 | 派工回合：10 次重复 ⇒ 提示 → 拦一次（给结论机会）→ 仍在调工具 ⇒ 结束本回合 |
 * | G-P4 | 交互式会话 10 次重复**不**触发（阈值仍是 50，不误伤） |
 * | G-P5 | `readUnattendedSpinThreshold` 的 env 解析（非法值回默认） |
 * | G-P6 | 侧写必须按「任务级会话 / issue 模式」标记无人值守 |
 */
import { describe, expect, test } from 'bun:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
  beginUserTurnBudget,
  clearTurnBudgetState,
  hasToolCall,
  readUnattendedSpinThreshold,
  DEFAULT_UNATTENDED_SPIN_THRESHOLD,
  type TurnBudgetLimits,
} from '../extensions/turn-budget';

const LIMITS: TurnBudgetLimits = {
  planNudgeInterval: 10,
  spinThreshold: 3,
  repeatWindow: 8,
  repeatThreshold: 2,
  spinStreakLimit: 3,
};

type Handler = (event: unknown, ctx: ExtensionContext) => Promise<unknown>;

async function mount(opts?: {
  limits?: Partial<TurnBudgetLimits>;
  unattendedSpinThreshold?: number;
}) {
  const { default: turnBudgetExtension } = await import('../extensions/turn-budget');
  const handlers = new Map<string, Handler>();
  const fakePi = {
    on: (name: string, h: Handler) => {
      handlers.set(name, h);
    },
  } as unknown as ExtensionAPI;
  turnBudgetExtension(fakePi, {
    limits: { ...LIMITS, ...opts?.limits },
    unattendedSpinThreshold: opts?.unattendedSpinThreshold,
  });
  return { handlers };
}

function ctxOf(sessionId: string): ExtensionContext {
  return { sessionManager: { getSessionId: () => sessionId } } as unknown as ExtensionContext;
}

/** 带旁白 + 工具调用的 assistant message_end（真机形态：一句「再试一次」+ bash 调用）。 */
function narratedMessageEnd(): unknown {
  return {
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '让我修复引号问题再试一次' },
        { type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'python <<EOF' } },
      ],
    },
  };
}

function bashCall(command = 'python <<EOF'): unknown {
  return { toolName: 'bash', input: { command } };
}

function bashResult(text = 'ok'): unknown {
  return { toolName: 'bash', isError: false, content: [{ type: 'text', text }] };
}

describe('G-P6 — hasToolCall 纯函数', () => {
  test('⭐ 带工具调用的内容块 ⇒ true；纯文本 ⇒ false', () => {
    expect(
      hasToolCall([
        { type: 'text', text: 'a' },
        { type: 'toolCall', id: 't', name: 'bash', arguments: {} },
      ]),
    ).toBe(true);
    expect(hasToolCall([{ type: 'text', text: 'a' }])).toBe(false);
    expect(hasToolCall('纯文本')).toBe(false);
    expect(hasToolCall(undefined)).toBe(false);
  });
});

describe('G-P1 — 旁白不算进展（缺口①）', () => {
  test('⭐ 每步「一句话 + 工具调用」⇒ 空转照常触发（旁白不清零计数）', async () => {
    const { handlers } = await mount();
    const ctx = ctxOf('plan189-narration');
    clearTurnBudgetState('plan189-narration');
    beginUserTurnBudget({ sessionId: 'plan189-narration' });

    // 3 步空转（阈值 3）+ 每步带旁白 ⇒ 第 4 步的工具调用应被拦（streak=1 ⇒ level 2）。
    for (let i = 0; i < 3; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('message_end')!(narratedMessageEnd(), ctx);
      await handlers.get('tool_call')!(bashCall(), ctx);
      await handlers.get('tool_result')!(bashResult(), ctx);
    }
    await handlers.get('turn_end')!({ toolResults: [] }, ctx);

    await handlers.get('turn_start')!({}, ctx);
    const blocked = (await handlers.get('tool_call')!(bashCall(), ctx)) as {
      block?: boolean;
    };
    expect(
      blocked?.block,
      '旁白伴随工具调用不算进展 ⇒ 同一命令反复执行必须被判空转（真机 14 次重复的根因）',
    ).toBe(true);
    clearTurnBudgetState('plan189-narration');
  });

  test('⭐ 纯文本结论（不带工具调用）仍算进展 ⇒ 不拦', async () => {
    const { handlers } = await mount();
    const ctx = ctxOf('plan189-conclusion');
    clearTurnBudgetState('plan189-conclusion');
    beginUserTurnBudget({ sessionId: 'plan189-conclusion' });

    for (let i = 0; i < 3; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      // 纯文本说明（模型在复盘 / 汇报）⇒ 真进展 ⇒ 计数清零。
      await handlers.get('message_end')!({
        message: { role: 'assistant', content: [{ type: 'text', text: '已完成 A，正在分析 B' }] },
      }, ctx);
      await handlers.get('tool_call')!(bashCall(), ctx);
      await handlers.get('tool_result')!(bashResult(), ctx);
    }
    await handlers.get('turn_end')!({ toolResults: [] }, ctx);

    await handlers.get('turn_start')!({}, ctx);
    const blocked = (await handlers.get('tool_call')!(bashCall(), ctx)) as {
      block?: boolean;
    };
    expect(blocked?.block, '每步都有实质文本输出 ⇒ 不是空转 ⇒ 不许拦').toBeUndefined();
    clearTurnBudgetState('plan189-conclusion');
  });
});

describe('G-P2 — level 1 提示必须真的送达（缺口②）', () => {
  test('⭐ 首次空转 ⇒ tool_result 里追加提示（旧实现在 tool_call 先置位 ⇒ 死代码）', async () => {
    const { handlers } = await mount();
    const ctx = ctxOf('plan189-hint');
    clearTurnBudgetState('plan189-hint');
    beginUserTurnBudget({ sessionId: 'plan189-hint' });

    let hinted = '';
    for (let i = 0; i < 3; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('tool_call')!(bashCall(), ctx);
      const out = (await handlers.get('tool_result')!(bashResult(), ctx)) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      for (const block of out?.content ?? []) {
        if (block.type === 'text' && block.text?.includes('[提示] 检测到**空转**')) {
          hinted = block.text;
        }
      }
    }
    expect(hinted, 'level 1 必须在 tool_result 里提示（不拦、不浪费一步）').toContain('空转');
    clearTurnBudgetState('plan189-hint');
  });
});

describe('G-P3 / G-P4 — 派工紧阈值 + 结论机会（缺口③）', () => {
  const PY = 'python3 - <<PYEOF\nprint("openai daily")\nPYEOF';

  test('⭐ 无人值守回合：10 次重复 ⇒ 提示 → 拦一次（给结论机会）→ 还在调工具 ⇒ 结束本回合', async () => {
    const { handlers } = await mount({ unattendedSpinThreshold: 10 });
    const ctx = ctxOf('plan189-unattended');
    clearTurnBudgetState('plan189-unattended');
    beginUserTurnBudget({ sessionId: 'plan189-unattended' }, Date.now(), { unattended: true });

    let hintAt = -1;
    // 前 9 次：什么都不发生（还没到紧阈值）。
    for (let i = 1; i <= 9; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('message_end')!(narratedMessageEnd(), ctx);
      const call = (await handlers.get('tool_call')!(bashCall(PY), ctx)) as { block?: boolean };
      expect(call?.block, `第 ${i} 步不该拦`).toBeUndefined();
      const out = (await handlers.get('tool_result')!(bashResult(), ctx)) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      for (const block of out?.content ?? []) {
        if (block.type === 'text' && block.text?.includes('[提示] 检测到**空转**')) hintAt = i;
      }
    }
    expect(hintAt, '前 9 步不许提前触发').toBe(-1);

    // 第 10 次：level 1 ⇒ tool_result 里提示。
    await handlers.get('turn_start')!({}, ctx);
    await handlers.get('message_end')!(narratedMessageEnd(), ctx);
    await handlers.get('tool_call')!(bashCall(PY), ctx);
    const hinted = (await handlers.get('tool_result')!(bashResult(), ctx)) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    expect(
      (hinted?.content ?? []).some(
        (b) => b.type === 'text' && b.text?.includes('[提示] 检测到**空转**'),
      ),
      '第 10 步必须提示',
    ).toBe(true);
    await handlers.get('turn_end')!({ toolResults: [] }, ctx);

    // 第 11 次：level 2 ⇒ 拦一次，但**不**立刻结束本回合（给模型写结论的机会）。
    await handlers.get('turn_start')!({}, ctx);
    await handlers.get('message_end')!(narratedMessageEnd(), ctx);
    const blocked = (await handlers.get('tool_call')!(bashCall(PY), ctx)) as {
      block?: boolean;
      reason?: string;
    };
    expect(blocked?.block, '第 11 步必须拦一次工具调用').toBe(true);
    expect(blocked?.reason).toContain('空转');
    const granted = await handlers.get('turn_end')!({ toolResults: [] }, ctx);
    expect(
      (granted as { continue?: boolean } | undefined)?.continue,
      '拦一次后必须给模型一次写结论的机会（不许直接结束）',
    ).toBeUndefined();

    // 第 12 次：还在调工具 ⇒ 真正结束本回合。
    await handlers.get('turn_start')!({}, ctx);
    await handlers.get('message_end')!(narratedMessageEnd(), ctx);
    await handlers.get('tool_call')!(bashCall(PY), ctx);
    const ended = (await handlers.get('turn_end')!({ toolResults: [] }, ctx)) as {
      continue?: boolean;
    };
    expect(ended?.continue, '给过机会还在调工具 ⇒ 必须结束本回合').toBe(false);
    clearTurnBudgetState('plan189-unattended');
  });

  test('⭐ 交互式回合（员工聊天）：同样 10 次重复 ⇒ 什么都不发生（默认阈值仍是 50）', async () => {
    // 挂载真实默认阈值（50）⇒ 验证紧阈值只作用于无人值守回合。
    const { handlers } = await mount({ limits: { spinThreshold: 50 }, unattendedSpinThreshold: 10 });
    const ctx = ctxOf('plan189-interactive');
    clearTurnBudgetState('plan189-interactive');
    beginUserTurnBudget({ sessionId: 'plan189-interactive' });

    let fired = false;
    for (let i = 0; i < 10; i += 1) {
      await handlers.get('turn_start')!({}, ctx);
      await handlers.get('message_end')!(narratedMessageEnd(), ctx);
      const call = (await handlers.get('tool_call')!(bashCall(PY), ctx)) as { block?: boolean };
      const out = (await handlers.get('tool_result')!(bashResult(), ctx)) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      if (call?.block) fired = true;
      for (const block of out?.content ?? []) {
        if (block.type === 'text' && block.text?.includes('[提示] 检测到**空转**')) fired = true;
      }
      await handlers.get('turn_end')!({ toolResults: [] }, ctx);
    }
    expect(fired, '交互式会话不许被 10 步紧阈值误伤（阈值仍是 50）').toBe(false);
    clearTurnBudgetState('plan189-interactive');
  });
});

describe('G-P5 — readUnattendedSpinThreshold', () => {
  test('⭐ 默认 10；env 可覆盖；非法值回默认', () => {
    expect(DEFAULT_UNATTENDED_SPIN_THRESHOLD).toBe(10);
    expect(readUnattendedSpinThreshold({})).toBe(10);
    expect(readUnattendedSpinThreshold({ CLAWDAO_UNATTENDED_SPIN_THRESHOLD: '5' })).toBe(5);
    expect(readUnattendedSpinThreshold({ CLAWDAO_UNATTENDED_SPIN_THRESHOLD: 'abc' })).toBe(10);
    expect(readUnattendedSpinThreshold({ CLAWDAO_UNATTENDED_SPIN_THRESHOLD: '0' })).toBe(10);
    expect(readUnattendedSpinThreshold({ CLAWDAO_UNATTENDED_SPIN_THRESHOLD: '-3' })).toBe(10);
  });

  test('⭐ 紧阈值必须 ≥ 指纹判据的窗口下限（至少要能攒满一个窗口的重复）', () => {
    expect(readUnattendedSpinThreshold({})).toBeGreaterThanOrEqual(4);
  });
});

describe('G-P6 — 侧写必须按「任务级会话 / issue 模式」标记无人值守', () => {
  test('⭐ pi-runtime 在 beginUserTurnBudget 处按 req.sessionId / req.issueMode 传 unattended', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../pi-runtime.ts', import.meta.url), 'utf8');
    const at = src.indexOf('beginUserTurnBudget(entry');
    expect(at, '侧写必须在用户回合开始时调 beginUserTurnBudget(entry)').toBeGreaterThan(-1);
    const body = src.slice(at, at + 400);
    expect(body, '派工（任务级 sessionId）必须标记 unattended').toMatch(/req\.sessionId/);
    expect(body, 'issue 模式必须标记 unattended').toMatch(/req\.issueMode/);
  });
});
