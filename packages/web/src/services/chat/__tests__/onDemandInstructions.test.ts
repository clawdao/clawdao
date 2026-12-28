/**
 * onDemandInstructions.test.ts — v1.0.33 / plan 075 W1（按需指令）
 *
 * 覆盖：
 *   1. 定时意图 ⇒ 命中 scheduled 块；其它意图 ⇒ 不命中
 *   2. 记忆意图 ⇒ 命中 memory 块
 *   3. ⭐ **宽匹配**：多种说法（中文俗语 + 英文）都能命中
 *   4. ⭐ 落空时返回空串（调用方直接不追加）
 *   5. ⭐ 指令块正文**原文照搬**（含 `<<scheduled>>` 标签格式）
 *      —— 改一个字都可能破坏标签解析 ⇒ 用快照钉住关键片段
 */
import { describe, it, expect } from 'vitest';
import {
  selectInstructionBlockIds,
  buildOnDemandInstructionBlock,
  INSTRUCTION_BLOCKS,
} from '../onDemandInstructions';

describe('selectInstructionBlockIds — 命中', () => {
  it('定时意图 ⇒ scheduled', () => {
    expect(selectInstructionBlockIds('每天早上八点提醒我开会')).toContain('scheduled');
    expect(selectInstructionBlockIds('帮我设个周期任务')).toContain('scheduled');
    expect(selectInstructionBlockIds('schedule a weekly report')).toContain('scheduled');
  });

  it('记忆意图 ⇒ memory', () => {
    expect(selectInstructionBlockIds('记住这个偏好，以后都要这样做')).toContain('memory');
    expect(selectInstructionBlockIds('帮我记一下这个备忘')).toContain('memory');
    expect(selectInstructionBlockIds('remember that the deploy is on Friday')).toContain('memory');
  });

  it('⭐ 宽匹配：俗语说法也要命中（宁可多给，不能功能失灵）', () => {
    const cases = [
      '每隔十分钟给我报一次',
      '这个每天都要做',
      '设个闹钟',
      '我的日程安排一下',
      '定时',
      'cron 一下',
      '别忘这件事',
      '存到记忆里',
      'keep in mind',
      'jot this down',
    ];
    for (const c of cases) {
      const ids = selectInstructionBlockIds(c);
      expect(ids.length, `「${c}」应当命中至少一个指令块`).toBeGreaterThan(0);
    }
  });

  it('两个块可以同时命中', () => {
    const ids = selectInstructionBlockIds('记住每天提醒我这件事');
    expect(ids).toContain('scheduled');
    expect(ids).toContain('memory');
  });
});

describe('selectInstructionBlockIds — 落空', () => {
  it('无关意图 ⇒ 空', () => {
    expect(selectInstructionBlockIds('帮我看一下这个文件的内容')).toEqual([]);
    expect(selectInstructionBlockIds('写一首诗')).toEqual([]);
  });

  it('空输入 ⇒ 空', () => {
    expect(selectInstructionBlockIds('')).toEqual([]);
    expect(selectInstructionBlockIds('   ')).toEqual([]);
  });

  it('⭐ 不误伤：不含定时/记忆关键词的普通句子不命中', () => {
    // 「日程」含「程」但不含「日程」以外的定时词；「记」单字不算命中
    expect(selectInstructionBlockIds('今天的行程怎么样')).toEqual([]);
  });
});

describe('buildOnDemandInstructionBlock', () => {
  it('命中 ⇒ 返回对应正文', () => {
    const out = buildOnDemandInstructionBlock('每天提醒我一次');
    expect(out).toContain('<<scheduled>>');
    expect(out).toBe(INSTRUCTION_BLOCKS.scheduled);
  });

  it('落空 ⇒ 空串（调用方不追加）', () => {
    expect(buildOnDemandInstructionBlock('帮我读个文件')).toBe('');
  });

  it('⭐ 指令块原文包含标签格式（改了就会破坏解析）', () => {
    expect(INSTRUCTION_BLOCKS.scheduled).toContain('<<scheduled>>{"name"');
    expect(INSTRUCTION_BLOCKS.scheduled).toContain('triggerType');
    expect(INSTRUCTION_BLOCKS.memory).toContain('memory_add');
  });
});
