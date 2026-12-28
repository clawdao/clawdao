/**
 * ⭐ 2026-12-11 —— 会话来源标注的判据守卫（用户批注：「执行的时候更加清晰」）。
 *
 * 判据的真值在 `services/session/sessionSource.ts`；这里守两件事：
 * ① 两种来源都认得出来；② **不误标**（派工 / issue 认领 / 普通对话都不是来源）。
 */
import { describe, expect, it } from 'vitest';

import {
  resolveScheduledSessionTitle,
  resolveSessionSource,
  SCHEDULED_SESSION_TITLE,
  SCHEDULED_SESSION_TITLE_PREFIX,
} from '../sessionSource';

describe('resolveSessionSource', () => {
  it('⭐ 承接单：带 execId 的会话 id ⇒ 认出单号', () => {
    expect(
      resolveSessionSource({ id: 'clawdao:employee:emp-1:managed-CL-3-ab12cd34ef56' }),
    ).toEqual({ kind: 'managed', publicNo: 'CL-3' });
  });

  it('承接单：历史形态（无 execId）也认', () => {
    expect(resolveSessionSource({ id: 'clawdao:employee:issue-fixer:managed-CL-3' })).toEqual({
      kind: 'managed',
      publicNo: 'CL-3',
    });
  });

  it('⭐ 定时任务：侧写会话 id（task-<uuid>-<runId>）', () => {
    expect(
      resolveSessionSource({
        id: 'clawdao:employee:emp-1:task-1f2e3d4c-5b6a-4789-8a0b-1c2d3e4f5a6b-m1abc2de-x7k2pq',
      }),
    ).toEqual({ kind: 'scheduled' });
  });

  it('⭐ 定时任务：前端建的执行会话靠标题前缀', () => {
    expect(resolveSessionSource({ id: '9f8e7d6c', title: `${SCHEDULED_SESSION_TITLE_PREFIX}每日简报` })).toEqual({
      kind: 'scheduled',
    });
  });

  it('⚠️ 不误标：issue 认领链路（issue-<publicNo>）不是承接单', () => {
    expect(resolveSessionSource({ id: 'clawdao:employee:issue-fixer:issue-CL-3' })).toBeNull();
  });

  it('⚠️ 不误标：普通对话 / 派工会话', () => {
    expect(resolveSessionSource({ id: 'clawdao:employee:emp-1', title: '帮我写个页面' })).toBeNull();
    expect(resolveSessionSource({ id: 'ceo-1700000000-1', title: '你好' })).toBeNull();
    expect(resolveSessionSource({ id: 'clawdao:employee:emp-1:dispatch-abc' })).toBeNull();
  });

  it('⚠️ 不误标：长得像 task- 但不是「uuid + runId」两段', () => {
    expect(resolveSessionSource({ id: 'clawdao:employee:emp-1:task-abc' })).toBeNull();
    expect(resolveSessionSource({ id: 'clawdao:employee:emp-1:task-1f2e3d4c-5b6a-4789-8a0b-1c2d3e4f5a6b' })).toBeNull();
  });

  it('空 / 缺字段 ⇒ null（不抛）', () => {
    expect(resolveSessionSource(null)).toBeNull();
    expect(resolveSessionSource(undefined)).toBeNull();
    expect(resolveSessionSource({})).toBeNull();
    expect(resolveSessionSource({ id: 'clawdao:employee:emp-1:managed-' })).toBeNull();
  });
});

/**
 * ⭐ 2026-12-12 —— 用户批注：「这个是定时任务，显示定时任务+日期标题 是不是更好点」
 * → 最终口径：「最好是：定时任务+标题+时间」。
 *
 * 定时任务的执行会话在列表里**不再拿任务原文当标题**（一屏七八条长句子，
 * 分不清是哪一次跑的），而是三段式「定时任务 · <标题> · MM-DD HH:mm」。
 */
describe('resolveScheduledSessionTitle', () => {
  // 本地时间构造 ⇒ 期望文案与跑测时区无关。
  const CREATED_AT = new Date(2026, 11, 11, 9, 5).toISOString(); // 12-11 09:05

  it('⭐ 带前缀标题 ⇒ 去掉「定时 · 」前缀当标题，拼成三段', () => {
    expect(
      resolveScheduledSessionTitle({ title: `${SCHEDULED_SESSION_TITLE_PREFIX}每日科技简报`, createdAt: CREATED_AT }),
    ).toBe('定时任务 · 每日科技简报 · 12-11 09:05');
  });

  it('⭐ 手动改名（没有前缀）⇒ 直接用手动名字当标题，仍带「定时任务」来源', () => {
    expect(
      resolveScheduledSessionTitle({ title: '我的科技早报', createdAt: CREATED_AT }),
    ).toBe('定时任务 · 我的科技早报 · 12-11 09:05');
  });

  it('⚠️ 标题为空 / 只剩空白 ⇒ 省略中间段，退回「定时任务 · MM-DD HH:mm」', () => {
    expect(resolveScheduledSessionTitle({ title: '', createdAt: CREATED_AT })).toBe(
      '定时任务 · 12-11 09:05',
    );
    expect(resolveScheduledSessionTitle({ title: '   ', createdAt: CREATED_AT })).toBe(
      '定时任务 · 12-11 09:05',
    );
    // 只剩前缀（去掉后是空）也算没标题
    expect(
      resolveScheduledSessionTitle({ title: SCHEDULED_SESSION_TITLE_PREFIX, createdAt: CREATED_AT }),
    ).toBe('定时任务 · 12-11 09:05');
  });

  it('单位数月/日/时/分也补零', () => {
    const createdAt = new Date(2026, 0, 2, 3, 4).toISOString(); // 01-02 03:04
    expect(
      resolveScheduledSessionTitle({ title: `${SCHEDULED_SESSION_TITLE_PREFIX}周报`, createdAt }),
    ).toBe('定时任务 · 周报 · 01-02 03:04');
  });

  it('⚠️ 时间缺失 / 非法 ⇒ 退到「定时任务 · <标题>」，不编时间', () => {
    const title = `${SCHEDULED_SESSION_TITLE_PREFIX}每日简报`;
    expect(resolveScheduledSessionTitle({ title })).toBe('定时任务 · 每日简报');
    expect(resolveScheduledSessionTitle({ title, createdAt: '' })).toBe('定时任务 · 每日简报');
    expect(resolveScheduledSessionTitle({ title, createdAt: 'not-a-date' })).toBe(
      '定时任务 · 每日简报',
    );
    expect(resolveScheduledSessionTitle(null)).toBe(SCHEDULED_SESSION_TITLE);
  });

  it('⚠️ 标题与时间都没有 ⇒ 只给「定时任务」', () => {
    expect(resolveScheduledSessionTitle({})).toBe(SCHEDULED_SESSION_TITLE);
    expect(resolveScheduledSessionTitle({ title: '  ' })).toBe(SCHEDULED_SESSION_TITLE);
    expect(resolveScheduledSessionTitle(undefined)).toBe(SCHEDULED_SESSION_TITLE);
  });
});
