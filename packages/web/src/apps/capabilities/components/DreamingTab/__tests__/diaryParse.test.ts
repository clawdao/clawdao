/**
 * DreamingTab/__tests__/diaryParse.test.ts — v1.0.28 U6。
 *
 * 覆盖计划 U6 日记解析场景（DiaryView 直接复用 diary.ts 的解析器，
 * 这里钉住视图依赖的契约行为）：
 *   - Happy path：合法 DREAMS.md（3 条目）→ 3 条 entry，正文清洗后
 *     无小节名 / [memory/] 引用 / [durability] 前缀残留
 *   - Edge：无 marker 包裹 / 缺日期行 / 空文件 → 不崩，返回 [] 或
 *     date=null 兜底（视图据此显示空态或「条目 N」chip）
 */

import { describe, it, expect } from 'vitest';
import {
  parseDiaryEntries,
  formatDiaryEntry,
  appendDiaryEntry,
  type DreamDiarySections,
} from '../../../../../services/memory/dreaming/diary';

function sections(overrides: Partial<DreamDiarySections> = {}): DreamDiarySections {
  return {
    whatHappened: '项目栈的记忆被反复想起。',
    reflections: '用户持续关注技术选型。',
    candidates: [
      { memoryId: 'mem-1', durability: 'likely_durable', text: '项目使用 React 18' },
      { memoryId: null, durability: 'unclear', text: '一条无法归因的线索' },
    ],
    lastingUpdates: '技术栈偏好值得固化。',
    ...overrides,
  };
}

function buildDiaryMd(dates: string[]): string {
  let content: string | null = null;
  for (const date of dates) {
    content = appendDiaryEntry(content, formatDiaryEntry(date, sections()));
  }
  return content ?? '';
}

describe('parseDiaryEntries — DiaryView 契约', () => {
  it('合法 DREAMS.md（3 条目）→ 3 条 entry，日期齐全（chip 分页数据源）', () => {
    const entries = parseDiaryEntries(buildDiaryMd(['2026-08-26', '2026-08-27', '2026-08-28']));
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.date)).toEqual(['2026-08-26', '2026-08-27', '2026-08-28']);
  });

  it('正文清洗：小节名 / [memory/] 引用 / [durability] 前缀不残留在展示字段里', () => {
    const [entry] = parseDiaryEntries(buildDiaryMd(['2026-08-28']));
    const rendered = [
      entry.whatHappened,
      entry.reflections,
      entry.lastingUpdates,
      ...entry.candidates.map((c) => c.text),
    ].join('\n');
    for (const heading of ['What Happened', 'Reflections', 'Candidates', 'Possible Lasting Updates']) {
      expect(rendered).not.toContain(`## ${heading}`);
    }
    expect(rendered).not.toMatch(/\[memory\//);
    expect(rendered).not.toMatch(/\[likely_durable\]|\[likely_situational\]|\[unclear\]/);
    // 结构化字段仍在（DiaryView 的 durability chip / 引用归因用）
    expect(entry.candidates[0]).toMatchObject({ durability: 'likely_durable', memoryId: 'mem-1' });
    expect(entry.candidates[1]).toMatchObject({ durability: 'unclear', memoryId: null });
  });

  it('无 marker 包裹 → []（空态兜底），不抛错', () => {
    expect(parseDiaryEntries('# Dream Diary\n\n随手写的没有 marker 的内容\n')).toEqual([]);
    expect(parseDiaryEntries('<!-- dream-entry -->\n未闭合的块')).toEqual([]);
  });

  it('缺日期行 → entry.date 为 null，其余小节正常解析', () => {
    const raw = [
      '<!-- dream-entry -->',
      '',
      '## What Happened',
      '没有日期行的条目。',
      '',
      '## Reflections',
      '仍然可读。',
      '<!-- /dream-entry -->',
    ].join('\n');
    const [entry] = parseDiaryEntries(raw);
    expect(entry.date).toBeNull();
    expect(entry.whatHappened).toBe('没有日期行的条目。');
    expect(entry.reflections).toBe('仍然可读。');
  });

  it('空文件 / null → []，不崩', () => {
    expect(parseDiaryEntries('')).toEqual([]);
    expect(parseDiaryEntries(null)).toEqual([]);
  });
});
