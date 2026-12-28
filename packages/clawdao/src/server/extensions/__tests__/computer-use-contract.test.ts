/**
 * computer-use-contract.test.ts —— 跨进程契约的判据（plan 197 §19 B0/B4/B5）
 *
 * 钉住四件事：
 *   1. **整批校验**：任何一步不合法 ⇒ 整批拒绝（一步都不执行）；
 *   2. **高危判定**（needsHand）：付款 / 删除 / 运行 / 发送 / 同意 / 无名点击必须人手点；
 *   3. **截断**：改变屏幕之后必须先看一眼；
 *   4. **本地短路命令**：闭集命中才执行，认不出来返回 null。
 */

import { describe, expect, it } from 'vitest';

import {
  COMPUTER_USE_MAX_STEPS,
  COMPUTER_USE_TOOL_NAMES,
  computerUseNeedsHand,
  isComputerUseWriteTool,
  needsHand,
  parseLocalCommand,
  truncateIndexAfterChange,
  validateComputerUseSteps,
} from '../../../shared/computer-use-contract';

describe('整批校验', () => {
  it('合法的一批通过', () => {
    const r = validateComputerUseSteps([
      { action: 'click', effect: 'none', x: 100, y: 200 },
      { action: 'type', effect: 'none', text: 'hello' },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.steps).toHaveLength(2);
  });

  it('空数组 / 非数组 / 超步数 一律拒绝', () => {
    expect(validateComputerUseSteps([]).ok).toBe(false);
    expect(validateComputerUseSteps('nope').ok).toBe(false);
    const many = Array.from({ length: COMPUTER_USE_MAX_STEPS + 1 }, () => ({
      action: 'wait',
      seconds: 1,
    }));
    const r = validateComputerUseSteps(many);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('最多');
  });

  it('坐标越界 / 缺坐标 ⇒ 整批拒绝', () => {
    const r = validateComputerUseSteps([
      { action: 'click', x: 100, y: 200 },
      { action: 'click', x: 1200, y: 200 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('第 2 步');
  });

  it('未知动作 / 未知 effect ⇒ 拒绝', () => {
    expect(validateComputerUseSteps([{ action: 'explode' }]).ok).toBe(false);
    expect(
      validateComputerUseSteps([{ action: 'click', effect: 'whatever', x: 1, y: 1 }]).ok,
    ).toBe(false);
  });

  it('type 缺 text / 超长 ⇒ 拒绝', () => {
    expect(validateComputerUseSteps([{ action: 'type' }]).ok).toBe(false);
    expect(
      validateComputerUseSteps([{ action: 'type', text: 'x'.repeat(5001) }]).ok,
    ).toBe(false);
  });

  it('scroll 的 dy 越界 ⇒ 拒绝', () => {
    expect(
      validateComputerUseSteps([{ action: 'scroll', x: 500, y: 500, dy: 99999 }]).ok,
    ).toBe(false);
  });

  it('wait 的 seconds 越界 ⇒ 拒绝', () => {
    expect(validateComputerUseSteps([{ action: 'wait', seconds: 0 }]).ok).toBe(false);
    expect(validateComputerUseSteps([{ action: 'wait', seconds: 16 }]).ok).toBe(false);
  });

  it('不接坐标的动作带坐标 ⇒ 拒绝（防止把坐标当噪音混进去）', () => {
    expect(validateComputerUseSteps([{ action: 'type', text: 'a', x: 1 }]).ok).toBe(false);
  });

  it('⭐ 同动作同坐标（±25）判重复 ⇒ 整批拒绝', () => {
    const r = validateComputerUseSteps([
      { action: 'click', x: 500, y: 500 },
      { action: 'click', x: 510, y: 515 },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('重复');
  });

  it('同动作但坐标差很大 ⇒ 不算重复', () => {
    const r = validateComputerUseSteps([
      { action: 'click', x: 100, y: 100 },
      { action: 'click', x: 400, y: 400 },
    ]);
    expect(r.ok).toBe(true);
  });
});

describe('needsHand（必须人手点）', () => {
  it('高危 effect 一律要人手', () => {
    for (const effect of ['pay', 'delete', 'run', 'send', 'agree'] as const) {
      expect(needsHand({ action: 'click', effect, x: 1, y: 1 })).toBe(true);
    }
  });

  it('没声明 effect 的点击 ⇒ 要人手（无名点击）', () => {
    expect(needsHand({ action: 'click', x: 1, y: 1 })).toBe(true);
    expect(needsHand({ action: 'double_click', x: 1, y: 1 })).toBe(true);
    expect(needsHand({ action: 'right_click', x: 1, y: 1 })).toBe(true);
  });

  it('声明 effect:none 的点击 + 明确无害 ⇒ 不用人手', () => {
    expect(needsHand({ action: 'click', effect: 'none', x: 1, y: 1 })).toBe(false);
  });

  it('⭐ 声明 none 也挡不住文本里的高危词（声明只能加不能减）', () => {
    expect(needsHand({ action: 'type', effect: 'none', text: '确认删除所有文件' })).toBe(true);
    expect(needsHand({ action: 'type', effect: 'none', text: 'hello world' })).toBe(false);
  });

  it('回车 / 空格按可执行处理', () => {
    expect(needsHand({ action: 'press', effect: 'none', combo: 'enter' })).toBe(true);
    expect(needsHand({ action: 'press', effect: 'none', combo: 'tab' })).toBe(false);
  });

  it('工具入参判定：认不出来 ⇒ 按高危（fail-closed）', () => {
    expect(computerUseNeedsHand(undefined)).toBe(true);
    expect(computerUseNeedsHand({})).toBe(true);
    expect(computerUseNeedsHand({ steps: 'nope' })).toBe(true);
    expect(
      computerUseNeedsHand({ steps: [{ action: 'click', effect: 'none', x: 1, y: 1 }] }),
    ).toBe(false);
    expect(
      computerUseNeedsHand({ steps: [{ action: 'click', effect: 'pay', x: 1, y: 1 }] }),
    ).toBe(true);
  });
});

describe('截断（改变屏幕后必须先看一眼）', () => {
  it('连续两个改变屏幕的动作 ⇒ 第二个被截断', () => {
    const cut = truncateIndexAfterChange([
      { action: 'click', x: 1, y: 1 },
      { action: 'type', text: 'a' },
    ]);
    expect(cut).toBe(1);
  });

  it('move / wait 不改变屏幕 ⇒ 不截断', () => {
    const cut = truncateIndexAfterChange([
      { action: 'move', x: 1, y: 1 },
      { action: 'click', x: 2, y: 2 },
    ]);
    expect(cut).toBeNull();
  });

  it('只有一个动作 ⇒ 不截断', () => {
    expect(truncateIndexAfterChange([{ action: 'click', x: 1, y: 1 }])).toBeNull();
  });
});

describe('本地短路命令', () => {
  it('向下 / 向上滚动命中', () => {
    const down = parseLocalCommand('向下滚动');
    expect(down?.rule).toBe('scroll-down');
    expect(down?.step.dy).toBeGreaterThan(0);

    const up = parseLocalCommand('向上滚动');
    expect(up?.rule).toBe('scroll-up');
    expect(up?.step.dy).toBeLessThan(0);
  });

  it('回车命中且按 run 处理（保守）', () => {
    const enter = parseLocalCommand('回车');
    expect(enter?.rule).toBe('press-enter');
    expect(enter?.step.effect).toBe('run');
    expect(needsHand(enter!.step)).toBe(true);
  });

  it('需要看屏幕的指令 ⇒ 不命中（返回 null）', () => {
    expect(parseLocalCommand('点击确定按钮')).toBeNull();
    expect(parseLocalCommand('打开计算器')).toBeNull();
    expect(parseLocalCommand('')).toBeNull();
    expect(parseLocalCommand(42)).toBeNull();
    expect(parseLocalCommand('x'.repeat(200))).toBeNull();
  });
});

describe('工具名与闸门口径', () => {
  it('写工具只有 act / local_command', () => {
    expect(isComputerUseWriteTool(COMPUTER_USE_TOOL_NAMES.act)).toBe(true);
    expect(isComputerUseWriteTool(COMPUTER_USE_TOOL_NAMES.localCommand)).toBe(true);
    expect(isComputerUseWriteTool(COMPUTER_USE_TOOL_NAMES.screenCapture)).toBe(false);
    expect(isComputerUseWriteTool(COMPUTER_USE_TOOL_NAMES.uiTree)).toBe(false);
    expect(isComputerUseWriteTool('bash')).toBe(false);
  });
});
