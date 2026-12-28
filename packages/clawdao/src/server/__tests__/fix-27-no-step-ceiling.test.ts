/**
 * src/server/__tests__/fix-27-no-step-ceiling.test.ts
 *
 * v1.0.33 / fix-27 W6/W7 —— ⭐ **终止判据只剩「空转」**。
 *
 * ## 触发这件事的真机证据（2026-10-25）
 *
 * 用户截图：一个**正常**的长任务跑到 **259 步**（读 129 个文件 / 写 1 个文件 /
 * 跑 118 条命令 / 更新 **11** 次计划），却被
 * 「本回合工具调用达到 200 步上限，P2-T3 的代码尚未落盘」**腰斩**。
 *
 * 同日用户进一步要求：
 * > 「时长限制也不是一个明智的选择，时长也应该去掉，应该判断真实的结果或原因
 * > （比如空转就是应该拦截）。」
 *
 * ⭐ 取证支持这个判断：
 * · **`/goal` 不是独立执行机制** —— 它只是给**正常回合**挂一个目标
 *   （状态机 + **token** 预算）⇒ 回合本身仍走同一套治理
 *   ⇒ 2h 时长闸门**确实会打断 24 小时级的目标执行**；
 * · 后台任务（下载 / 安装 / 训练）天然耗时长 ⇒ 时长闸门同样会误伤。
 *
 * ## 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-S11a | 源码里**不许**再有「步数 ⇒ 耗尽」的判据 |
 * | G-S11b | 源码里**不许**再有「时长 ⇒ 耗尽」的判据 |
 * | G-S11c | 步数/时长的**阈值与 env 都不存在了**（是移除，不是调大） |
 * | G-S11d | ⭐ 唯一能 `block` 工具调用的路径是**空转**（`spin.level >= 2`） |
 * | G-S11e | ⭐ 唯一能结束回合的路径是**空转收尾**（`continue: false`） |
 * | G-S11f | 空转阈值仍可配（真正的终止判据要能调） |
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTurnBudgetLimits } from '../extensions/turn-budget';
import { stripComments } from './helpers/strip-comments';

const SRC = stripComments(
  readFileSync(join(import.meta.dir, '..', 'extensions', 'turn-budget.ts'), 'utf8'),
);

describe('G-S11a / G-S11b — 步数与时长不再是终止条件', () => {
  test('⭐ 源码里不许再有「步数 ⇒ 耗尽」的判据', () => {
    expect(
      SRC,
      '回合治理里还在判步数 ⇒ 会再次腰斩长任务（2026-10-25 实测 259 步被砍）',
    ).not.toMatch(/state\.steps\s*>=\s*limits\.maxSteps/);
    expect(SRC, '步数阈值函数必须已移除（evaluateTurnBudget）').not.toContain(
      'evaluateTurnBudget',
    );
    expect(SRC, '步数阈值常量必须已移除').not.toContain('DEFAULT_MAX_TURN_STEPS');
  });

  test('⭐ 源码里不许再有「时长 ⇒ 耗尽」的判据', () => {
    expect(
      SRC,
      '回合治理里还在判时长 ⇒ 24 小时的 /goal 与后台训练会被打断（2026-10-25 用户要求）',
    ).not.toMatch(/elapsedMs\s*>=\s*limits\.maxDurationMs/);
    expect(SRC, '时长阈值常量必须已移除').not.toContain('DEFAULT_MAX_TURN_MS');
    expect(SRC, '状态里不该再有 exhausted（预算终止机制已退役）').not.toContain('exhausted');
    expect(SRC, '状态里不该再有 blockedCalls（预算型硬收尾已退役）').not.toContain(
      'blockedCalls',
    );
  });
});

describe('G-S11c — 阈值与 env 都不存在了（是移除，不是调大）', () => {
  test('⭐ readTurnBudgetLimits 不再返回步数/时长', () => {
    const limits = readTurnBudgetLimits({}) as unknown as Record<string, unknown>;
    expect(limits.maxSteps, '步数阈值必须不存在').toBeUndefined();
    expect(limits.maxDurationMs, '时长阈值必须不存在').toBeUndefined();
  });

  test('⭐ 步数/时长的 env 不再被读取（留着会让人误以为还能配终止阈值）', () => {
    const custom = readTurnBudgetLimits({
      CLAWDAO_TURN_MAX_STEPS: '12',
      CLAWDAO_TURN_MAX_MS: '60000',
    }) as unknown as Record<string, unknown>;
    expect(custom.maxSteps, 'CLAWDAO_TURN_MAX_STEPS 不该再被读取').toBeUndefined();
    expect(custom.maxDurationMs, 'CLAWDAO_TURN_MAX_MS 不该再被读取').toBeUndefined();
  });
});

describe('G-S11d / G-S11e — 终止回合的判据：空转 + 慢调用（plan 190 重新论证）', () => {
  // ⚠️ plan 190 —— 本组断言的数量从「1 处」放宽到「2 处」，**不是**放松治理，
  //   而是**新增了一条终止路径之后必须重新论证**（本组原本的失败信息就是这么写的：
  //   「任何新增的终止路径都要重新论证」）。
  //
  //   ### 重新论证：为什么「慢调用」不违反 fix-27 W7
  //
  //   fix-27 W7 砍掉「步数 / 时长」闸门的理由是：它们会误伤**长任务**
  //   （259 步的真任务 / 24 小时级 /goal / 后台训练）。
  //
  //   慢调用守卫与它们**不是一类**：
  //
  //   | 维度 | 被砍掉的「时长闸门」 | 慢调用守卫（plan 190） |
  //   |---|---|---|
  //   | 计时对象 | **回合墙钟**（含 LLM 推理） | **仅工具执行耗时**（推理时间**不计入**） |
  //   | 触发条件 | 回合总时长 > N | 本回合**工具执行累计** > N |
  //   | 单次长命令 | 照样误伤（一条 25 分钟的合法构建就被砍） | **只提示、不拦**（level 0） |
  //   | 终止对象 | 回合（且不给写结论的机会） | 回合，**先给一次写结论的机会**（与空转同构） |
  //   | 会话上下文 | 会被牵连 | **绝不**结束会话 |
  //
  //   ⇒ 且 plan 190 的① 已经把**单条命令**的硬顶压到 600s ⇒ 慢调用的硬预算
  //   （默认 20 min）**只可能由多条命令累计达成** ⇒ 「一条合法长构建被误伤」这条路已被堵死。
  //
  //   ⚠️ 并且下面两条断言**加固**了治理面：新增的终止路径**必须**仍然
  //   「只按工具执行耗时」判（不许退化成回合墙钟），且**必须**带写结论的机会。

  test('⭐ 只允许两处 block（空转阶梯 + 慢调用硬预算）', () => {
    const blockCount = (SRC.match(/block:\s*true/g) ?? []).length;
    expect(
      blockCount,
      '回合治理里只允许**两处** block（空转阶梯 / 慢调用硬预算）⇒ 再新增终止路径必须重新论证',
    ).toBe(2);
    expect(SRC, '空转阶梯必须在 level≥2 时拦一次（给模型写结论的机会）').toMatch(
      /spin\.level\s*>=\s*2/,
    );
  });

  test('⭐ 只允许两处 continue:false（空转收尾 + 慢调用收尾）', () => {
    const contCount = (SRC.match(/continue:\s*false/g) ?? []).length;
    expect(
      contCount,
      '回合治理里只允许**两处** continue:false（空转收尾 / 慢调用收尾）',
    ).toBe(2);
  });

  test('⭐ plan 190 —— 慢调用的终止判据必须**只按工具执行耗时**，不许退化成回合墙钟', () => {
    // 新增的终止路径必须挂在「工具执行累计」上（state.slowToolMs），
    // 而不是「回合总时长」⇒ 否则等于把 fix-27 W7 砍掉的时长闸门又装回来。
    expect(SRC, '慢调用判据必须用工具执行累计（state.slowToolMs）').toContain('state.slowToolMs');
    expect(
      SRC,
      '慢调用守卫不许出现「回合总时长 ⇒ 终止」的判据（fix-27 W7 已砍掉）',
    ).not.toMatch(/elapsedMs\s*>=\s*limits\.maxDurationMs/);
  });

  test('⭐ plan 190 —— 慢调用拦截必须**先给一次写结论的机会**（与空转同构）', () => {
    expect(SRC, '慢调用拦截后必须先放行一次让模型写结论').toContain('slowConcludeGranted');
  });

  test('⭐ 空转判据必须在位（真正的终止判据）', () => {
    expect(SRC, '空转判据必须被引用').toContain('evaluateSpin');
  });
});

describe('G-S11f — 真正的终止判据（空转阈值）仍可配', () => {
  test('⭐ CLAWDAO_SPIN_THRESHOLD 等仍可覆盖', () => {
    const custom = readTurnBudgetLimits({ CLAWDAO_SPIN_THRESHOLD: '12' });
    expect(custom.spinThreshold).toBe(12);
    // 非法值 ⇒ 用默认（不许因为 env 写错就关掉护栏）
    const bad = readTurnBudgetLimits({ CLAWDAO_SPIN_THRESHOLD: 'abc' });
    expect(bad.spinThreshold).toBeGreaterThan(0);
  });
});
