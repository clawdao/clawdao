/**
 * `IssueTable` —— **服务端 `canHost` 三态渲染契约**（与被测文件同目录）。
 *
 * | `canHost` | 期望 |
 * |---|---|
 * | `false` | **不渲染**「交给 ClawDao」复选框，改为显示「已完成」 |
 * | `true` | 照旧渲染复选框（可勾、可触发 `onToggleManage`） |
 * | 缺失 / `null` | **保持现状**（不猜） |
 *
 * ⚠️ 判据**只**来自服务端这个字段：客户端**不许**从 `status` / 时间戳 / 本机执行态
 *   推断第二套规则（单一机制）⇒ 最后一条用例用「读源码的守卫」钉住。
 *
 * @module features/feedback/components/IssueTable.canHost.test
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { stripSourceComments } from '@/test-utils/stripSourceComments';

import { IssueTable } from './IssueTable';
import type { FeedbackIssue } from '../types';

function makeIssue(overrides: Partial<FeedbackIssue> = {}): FeedbackIssue {
  return {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'new',
    priority: 2,
    title: '点保存没反应',
    visibility: 'public',
    // 作者本人 ⇒ 门③（可托管）= yes，复选框**不该**被门禁禁用
    mine: true,
    ...overrides,
  };
}

function renderRow(issue: FeedbackIssue, onToggleManage = vi.fn()) {
  const view = render(
    <IssueTable
      items={[issue]}
      now={Date.now()}
      onSelectIssue={() => {}}
      onClaim={() => {}}
      onHandle={() => {}}
      onToggleManage={onToggleManage}
    />,
  );
  return { ...view, onToggleManage };
}

/* ================================================================ 三态渲染 */

describe('⭐⭐ canHost === false ⇒ 隐藏托管复选框，显示「已完成」', () => {
  it('不渲染 checkbox，行内出现「已完成」标记', () => {
    renderRow(makeIssue({ canHost: false }));

    expect(screen.queryByTestId('manage-toggle-CL-1')).toBeNull();
    expect(screen.getByTestId('manage-done-CL-1').textContent).toBe('已完成');

    // 整行里**一个 checkbox 都不许有**（防止换个 testId 又漏一个）。
    const row = screen.getByTestId('issue-row-CL-1');
    expect(row.querySelector('input[type="checkbox"]')).toBeNull();
    expect(row.textContent).not.toContain('交给 ClawDao');
  });

  it('原因行如实转述服务端结论，不再骗人说「作者或已认领者可托管」', () => {
    renderRow(makeIssue({ canHost: false }));

    const reason = screen.getByTestId('manage-reason-CL-1').textContent ?? '';
    expect(reason).toBe('服务端判定：这条不能再托管');
    expect(reason).not.toContain('作者或已认领者可托管');
  });
});

describe('⭐ canHost === true ⇒ 照旧渲染复选框', () => {
  it('复选框存在、可点（不被门禁禁用）、勾选触发 onToggleManage', () => {
    const { onToggleManage } = renderRow(makeIssue({ canHost: true }));

    const toggle = screen.getByTestId('manage-toggle-CL-1') as HTMLInputElement;
    expect(toggle.disabled).toBe(false);
    expect(toggle.checked).toBe(false);
    expect(screen.queryByTestId('manage-done-CL-1')).toBeNull();

    fireEvent.click(toggle);
    expect(onToggleManage).toHaveBeenCalledTimes(1);
    expect(onToggleManage.mock.calls[0][0]).toMatchObject({ publicNo: 'CL-1' });
    expect(onToggleManage.mock.calls[0][1]).toBe(true);
  });
});

describe('⭐ 字段缺失 / null ⇒ 保持现状（客户端不猜）', () => {
  it('undefined（服务端还没发）⇒ 复选框照旧渲染，没有「已完成」标记', () => {
    const issue = makeIssue();
    expect(issue.canHost).toBeUndefined();

    renderRow(issue);

    expect(screen.getByTestId('manage-toggle-CL-1')).toBeTruthy();
    expect(screen.queryByTestId('manage-done-CL-1')).toBeNull();
  });

  it('null（旧数据）⇒ 同上，保持现状', () => {
    renderRow(makeIssue({ canHost: null }));

    expect(screen.getByTestId('manage-toggle-CL-1')).toBeTruthy();
    expect(screen.queryByTestId('manage-done-CL-1')).toBeNull();
  });

  it('⭐ 不许从 status 推断：服务端**没给** canHost 时，哪怕 status 已是 done，复选框仍在', () => {
    renderRow(makeIssue({ status: 'done', updatedAt: new Date(2020, 0, 1).toISOString() }));

    expect(screen.getByTestId('manage-toggle-CL-1')).toBeTruthy();
    expect(screen.queryByTestId('manage-done-CL-1')).toBeNull();
  });
});

/* ============================================================ 收敛（勾选后被完成） */

describe('⭐⭐ 本机已勾选托管、随后被别的客户端完成 ⇒ 自动收敛为「已完成」', () => {
  it('收到更新（canHost: true → false）后：已勾选的托管框消失，出现「已完成」', () => {
    const managed = { mgEnabled: true, mgMode: 'normal' };
    const view = renderRow(makeIssue({ canHost: true, autoManage: managed }));

    // 更新前：本机已勾选
    const before = screen.getByTestId('manage-toggle-CL-1') as HTMLInputElement;
    expect(before.checked).toBe(true);

    // 服务端更新到达（列表重读 / 刷新）
    view.rerender(
      <IssueTable
        items={[makeIssue({ canHost: false, autoManage: managed })]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
        onToggleManage={view.onToggleManage}
      />,
    );

    expect(screen.queryByTestId('manage-toggle-CL-1')).toBeNull();
    expect(screen.getByTestId('manage-done-CL-1').textContent).toBe('已完成');
    expect(screen.getByTestId('issue-row-CL-1').querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('直接给「已托管 + canHost=false」⇒ 也只显示「已完成」（不残留已勾选的框）', () => {
    renderRow(makeIssue({ canHost: false, autoManage: { mgEnabled: true, mgMode: 'urgent' } }));

    expect(screen.queryByTestId('manage-toggle-CL-1')).toBeNull();
    expect(screen.getByTestId('manage-done-CL-1').textContent).toBe('已完成');
  });
});

/* ============================================================ 读源码的守卫 */

describe('⭐ 读源码的守卫（先剥注释再匹配）—— 判据只能是服务端字段', () => {
  const source = stripSourceComments(readFileSync(join(__dirname, 'IssueTable.tsx'), 'utf8'));

  it('收敛判据写死为「严格 false」', () => {
    expect(source).toMatch(/const hostClosed = issue\.canHost === false/);
  });

  it('缺失 / null **不得**被当成 false（否则就是客户端自己在猜）', () => {
    // 变异示例：`!issue.canHost` / `issue.canHost !== true` 会把 undefined 判成 false。
    expect(source).not.toMatch(/!\s*issue\.canHost/);
    expect(source).not.toMatch(/canHost\s*!==\s*true/);
  });
});
