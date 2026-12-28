/**
 * approval-gate-computer-use.test.ts —— computer-use 写工具的闸门（plan 197 §19 B5）
 *
 * 钉住三条安全契约：
 *   1. 写工具（`computer_use_act` / `computer_use_local_command`）**一律**过闸门；
 *   2. 高危动作（needsHand）**即使开了「始终授权」🔓 也不放行**；
 *   3. 读工具（截屏 / 控件树）不拦。
 *
 * ⚠️ 拆成独立文件：仓库对新测试有「不许塞进既有文件」的纪律，且
 *   `approval-gate.ts` 的既有测试只覆盖 GATED_TOOLS 常量。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveGateDecision } from '../approval-gate';
import { COMPUTER_USE_TOOL_NAMES } from '../../../shared/computer-use-contract';
import { stripComments } from '../../__tests__/helpers/strip-comments';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, '..', '..');

describe('computer-use 闸门判定', () => {
  it('⭐ 写工具一律要审批', () => {
    for (const tool of [COMPUTER_USE_TOOL_NAMES.act, COMPUTER_USE_TOOL_NAMES.localCommand]) {
      const d = resolveGateDecision(tool, { steps: [{ action: 'click', effect: 'none', x: 1, y: 1 }] });
      expect(d.gated).toBe(true);
      expect(d.computerUse).toBeDefined();
    }
  });

  it('读工具不拦（截屏 / 控件树没有副作用）', () => {
    expect(resolveGateDecision(COMPUTER_USE_TOOL_NAMES.screenCapture).gated).toBe(false);
    expect(resolveGateDecision(COMPUTER_USE_TOOL_NAMES.uiTree).gated).toBe(false);
  });

  it('⭐ 高危动作标 needsHand（即使声明 effect:none）', () => {
    const harmless = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.act, {
      steps: [{ action: 'click', effect: 'none', x: 500, y: 500 }],
    });
    expect(harmless.computerUse?.needsHand).toBe(false);

    const dangerous = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.act, {
      steps: [{ action: 'click', effect: 'pay', x: 500, y: 500 }],
    });
    expect(dangerous.computerUse?.needsHand).toBe(true);

    const typed = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.act, {
      steps: [{ action: 'type', effect: 'none', text: '确认删除全部' }],
    });
    expect(typed.computerUse?.needsHand).toBe(true);
  });

  it('⭐ 入参认不出来 ⇒ fail-closed（按高危）', () => {
    const d = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.act, undefined);
    expect(d.gated).toBe(true);
    expect(d.computerUse?.needsHand).toBe(true);
  });

  it('本地命令也判高危（回车 = run）', () => {
    const d = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.localCommand, { instruction: '回车' });
    expect(d.gated).toBe(true);
    expect(d.computerUse?.needsHand).toBe(true);

    const scroll = resolveGateDecision(COMPUTER_USE_TOOL_NAMES.localCommand, {
      instruction: '向下滚动',
    });
    expect(scroll.computerUse?.needsHand).toBe(false);
  });

  it('既有工具的判定不受影响（bash 仍拦、read 仍放行）', () => {
    expect(resolveGateDecision('bash').gated).toBe(true);
    expect(resolveGateDecision('read').gated).toBe(false);
  });
});

/**
 * ⭐ 源码级守卫：三条 fail-closed 分支在 `registerGate` 里，**行为单测看不到**
 * （`registerGate` 需要真实 Pi session + 桌面订阅者）。先剥注释再匹配，
 * 防止「去掉门控 / 去掉 needsHand 例外 / 无人值守放行」静默回归。
 */
describe('plan 197 B5 —— 闸门入口的 fail-closed 接线（源码级守卫）', () => {
  const gateSrc = stripComments(
    readFileSync(join(SERVER_DIR, 'extensions', 'approval-gate.ts'), 'utf8'),
  );

  it('⭐ computer-use 写工具走唯一判定点，且把入参传进去', () => {
    expect(gateSrc).toContain('isComputerUseWriteTool(toolName)');
    expect(gateSrc).toContain('resolveGateDecision(event.toolName, event.input)');
    expect(gateSrc).not.toContain('resolveGateDecision(event.toolName)');
  });

  it('⭐ needsHand 即使「始终授权」🔓 也不放行', () => {
    expect(gateSrc).toContain('if (ctx.alwaysApprove && !gate.computerUse?.needsHand) return;');
  });

  it('⭐ 没有交互回合 / 无人值守时，computer-use 一律拦下', () => {
    expect(gateSrc.match(/if \(gate\.computerUse\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
