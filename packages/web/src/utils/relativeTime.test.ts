/**
 * utils/relativeTime.test.ts —— 相对时间格式化的单测（plan 127）
 *
 * 这是**仓内唯一的**相对时间实现（原先 feedback 与 memory 各有一份 ⇒ 收敛到此）。
 * ⇒ 这里同时钉住两种语境：
 * · UI 语境（通知 / 反馈）：相对时间 + 「未响应」兜底；
 * · LLM 语境（记忆提示词）：超过阈值改用**绝对日期**（模型不知道「现在」是哪天）。
 */
import { describe, it, expect } from 'vitest';

import { formatRelativeTime } from './relativeTime';

const NOW = new Date('2026-11-17T10:00:00Z').getTime();
const at = (iso: string) => new Date(iso).getTime();

describe('formatRelativeTime —— 相对时间（唯一实现）', () => {
  it('UI 语境：分钟 / 小时 / 天 / 月 / 年', () => {
    expect(formatRelativeTime('2026-11-17T09:59:30Z', NOW)).toBe('刚刚');
    expect(formatRelativeTime('2026-11-17T09:30:00Z', NOW)).toBe('30 分钟前');
    expect(formatRelativeTime('2026-11-17T07:00:00Z', NOW)).toBe('3 小时前');
    expect(formatRelativeTime('2026-11-14T10:00:00Z', NOW)).toBe('3 天前');
    expect(formatRelativeTime('2026-09-17T10:00:00Z', NOW)).toBe('2 个月前');
    expect(formatRelativeTime('2024-11-17T10:00:00Z', NOW)).toBe('2 年前');
  });

  it('未来时间 ⇒ 「刚刚」（不显示负数）', () => {
    expect(formatRelativeTime('2026-11-17T11:00:00Z', NOW)).toBe('刚刚');
  });

  it('空值 / 非法值 ⇒ 兜底文案（默认「未响应」）', () => {
    expect(formatRelativeTime(null, NOW)).toBe('未响应');
    expect(formatRelativeTime(undefined, NOW)).toBe('未响应');
    expect(formatRelativeTime('not-a-date', NOW)).toBe('未响应');
  });

  it('兜底文案可覆盖（记忆提示词用「未知」）', () => {
    expect(formatRelativeTime(null, NOW, { fallback: '未知' })).toBe('未知');
  });

  it('⭐ LLM 语境：超过阈值改用绝对日期（模型不知道「现在」是哪天）', () => {
    const old = '2026-03-01T10:00:00Z';
    // 默认：一直相对时间
    expect(formatRelativeTime(old, NOW)).toBe('8 个月前');
    // 开启阈值 ⇒ 绝对日期（与记忆提示词原有行为一致）
    expect(formatRelativeTime(old, NOW, { absoluteAfterDays: 30 })).toBe('2026-03-01');
    // 未到阈值 ⇒ 仍是相对时间
    expect(formatRelativeTime('2026-11-01T10:00:00Z', NOW, { absoluteAfterDays: 30 })).toBe(
      '16 天前',
    );
  });

  it('阈值判定用「天数」而不是「日历天差」⇒ 与原实现一致', () => {
    const exactly30 = NOW - 30 * 24 * 60 * 60 * 1000;
    expect(formatRelativeTime(new Date(exactly30).toISOString(), NOW, { absoluteAfterDays: 30 })).toBe(
      new Date(exactly30).toISOString().slice(0, 10),
    );
  });

  it('now 可注入 ⇒ 时间相关逻辑可确定性测试', () => {
    const base = at('2026-01-01T00:00:00Z');
    expect(formatRelativeTime('2026-01-01T00:00:00Z', base)).toBe('刚刚');
    expect(formatRelativeTime('2026-01-01T00:00:00Z', base + 60_000)).toBe('1 分钟前');
  });
});
