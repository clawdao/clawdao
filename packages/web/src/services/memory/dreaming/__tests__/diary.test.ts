/**
 * services/memory/dreaming/__tests__/diary.test.ts — v1.0.28 U4.
 *
 * Covers the plan's U4 test scenarios（纯函数部分）：
 *   - 日记条目格式拼装：日期行 / 四小节 / marker 包裹 / 候选行前缀
 *   - 多条目追加后仍可被解析器逐条读出（round-trip）
 *   - 空候选 / 缺日期 / 无 marker 的边界输入不崩
 */

import { describe, it, expect } from 'vitest';
import {
  formatDiaryEntry,
  formatCandidateLine,
  appendDiaryEntry,
  parseDiaryEntries,
  DREAM_ENTRY_OPEN,
  DREAM_ENTRY_CLOSE,
  type DreamDiarySections,
} from '../diary';

function sections(overrides: Partial<DreamDiarySections> = {}): DreamDiarySections {
  return {
    whatHappened: '今天项目栈的记忆被反复想起。',
    reflections: '用户持续关注技术选型。',
    candidates: [
      { memoryId: 'mem-1', durability: 'likely_durable', text: '项目使用 React 18' },
      { memoryId: 'mem-2', durability: 'likely_situational', text: '下午讨论过发布窗口' },
      { memoryId: null, durability: 'unclear', text: '一条无法归因的线索' },
    ],
    lastingUpdates: '技术栈偏好值得固化。',
    ...overrides,
  };
}

describe('formatCandidateLine', () => {
  it('带 durability 前缀 + [memory/id] 引用', () => {
    expect(formatCandidateLine({ memoryId: 'mem-1', durability: 'likely_durable', text: 'x' }))
      .toBe('- [likely_durable] x [memory/mem-1]');
  });

  it('无 memoryId → 省略引用；非法 durability → 归一为 unclear', () => {
    expect(formatCandidateLine({ memoryId: null, durability: 'unclear', text: 'y' }))
      .toBe('- [unclear] y');
    expect(
      formatCandidateLine({ memoryId: 'm', durability: 'bogus' as never, text: 'z' }),
    ).toBe('- [unclear] z [memory/m]');
  });
});

describe('formatDiaryEntry', () => {
  it('marker 包裹 + *日期* 首行 + 四小节齐全', () => {
    const entry = formatDiaryEntry('2026-08-28', sections());
    expect(entry.startsWith(DREAM_ENTRY_OPEN)).toBe(true);
    expect(entry.trimEnd().endsWith(DREAM_ENTRY_CLOSE)).toBe(true);
    expect(entry).toContain('*2026-08-28*');
    for (const heading of [
      '## What Happened',
      '## Reflections',
      '## Candidates',
      '## Possible Lasting Updates',
    ]) {
      expect(entry).toContain(heading);
    }
    expect(entry).toContain('- [likely_durable] 项目使用 React 18 [memory/mem-1]');
    expect(entry).toContain('- [unclear] 一条无法归因的线索');
  });

  it('空小节 / 空候选 → 占位符（无），不崩', () => {
    const entry = formatDiaryEntry('2026-08-28', sections({
      whatHappened: '', reflections: '  ', candidates: [], lastingUpdates: '',
    }));
    expect(entry.match(/（无）/g)?.length).toBe(4);
  });
});

describe('appendDiaryEntry + parseDiaryEntries — round-trip', () => {
  it('空文件 → 铺文件头后追加；多条目以 \\n---\\n 分隔且逐条可读', () => {
    let content = appendDiaryEntry(null, formatDiaryEntry('2026-08-26', sections()));
    expect(content).toContain('# Dream Diary');

    content = appendDiaryEntry(content, formatDiaryEntry('2026-08-27', sections({
      whatHappened: '第二天的梦。',
    })));
    content = appendDiaryEntry(content, formatDiaryEntry('2026-08-28', sections()));

    expect(content).toContain('\n---\n');

    const entries = parseDiaryEntries(content);
    expect(entries.length).toBe(3);
    expect(entries.map((e) => e.date)).toEqual(['2026-08-26', '2026-08-27', '2026-08-28']);

    // 正文清洗后无小节名 / marker / 引用残留
    const first = entries[0];
    expect(first.whatHappened).toBe('今天项目栈的记忆被反复想起。');
    expect(first.whatHappened).not.toContain('##');
    expect(first.candidates.length).toBe(3);
    expect(first.candidates[0]).toEqual({
      memoryId: 'mem-1',
      durability: 'likely_durable',
      text: '项目使用 React 18',
    });
    expect(first.candidates[2].memoryId).toBeNull();
    expect(first.lastingUpdates).toBe('技术栈偏好值得固化。');
  });

  it('占位符小节解析回空串', () => {
    const content = appendDiaryEntry(null, formatDiaryEntry('2026-08-28', sections({
      whatHappened: '', candidates: [],
    })));
    const [entry] = parseDiaryEntries(content);
    expect(entry.whatHappened).toBe('');
    expect(entry.candidates).toEqual([]);
    expect(entry.reflections).toBe('用户持续关注技术选型。');
  });
});

describe('parseDiaryEntries — 边界输入', () => {
  it('null / 空串 / 无 marker 内容 → []，不崩', () => {
    expect(parseDiaryEntries(null)).toEqual([]);
    expect(parseDiaryEntries('')).toEqual([]);
    expect(parseDiaryEntries('# 手工写的文件\n没有 marker')).toEqual([]);
  });

  it('marker 未闭合 → 跳过该块', () => {
    const broken = `${DREAM_ENTRY_OPEN}\n*2026-08-28*\n## What Happened\nx`;
    expect(parseDiaryEntries(broken)).toEqual([]);
  });

  it('缺日期行 → date 为 null，其余小节照常解析', () => {
    const entry = formatDiaryEntry('2026-08-28', sections()).replace('*2026-08-28*\n', '');
    const [parsed] = parseDiaryEntries(entry);
    expect(parsed.date).toBeNull();
    expect(parsed.whatHappened).toBe('今天项目栈的记忆被反复想起。');
  });
});
