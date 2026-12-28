/**
 * MemoryToolbar —— 「合并」按钮的可观测性守卫。
 *
 * 真机事故：合并脚本 401 失败后，`runDailyConsolidation` 把原因写进
 * `report.errors`，但工具栏只渲染 notes/counts ⇒ 用户看到「点了没反应」。
 * 现在错误必须有可见的红色提示。
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import { MemoryToolbar } from '../MemoryToolbar';
import type { ConsolidationReport } from '../../../../../services/memory/consolidator';
import { MEMORY_TYPES, MEMORY_PRIORITIES } from '../../../../../services/memory/types';

const report = (overrides: Partial<ConsolidationReport> = {}): ConsolidationReport => ({
  ranAt: '2026-11-29T14:00:00.000Z',
  totalMemories: 74,
  deletions: 0,
  merges: 0,
  promotionsFound: 0,
  expiredEvicted: 0,
  errors: [],
  ...overrides,
});

const noop = vi.fn();

function renderToolbar(r: ConsolidationReport) {
  return render(
    <MemoryToolbar
      stats={{
        totalMemories: 74,
        totalEpisodes: 0,
        byType: Object.fromEntries(MEMORY_TYPES.map((t) => [t, 0])) as Record<
          (typeof MEMORY_TYPES)[number],
          number
        >,
        byPriority: Object.fromEntries(MEMORY_PRIORITIES.map((p) => [p, 0])) as Record<
          (typeof MEMORY_PRIORITIES)[number],
          number
        >,
      }}
      kbLinkCount={0}
      pending={[]}
      busy={null}
      report={r}
      onReload={noop}
      onConsolidate={noop}
      onPromoteAll={noop}
      onRefreshWorkspaces={noop}
    />,
  );
}

describe('MemoryToolbar 合并反馈', () => {
  it('报告标题为「本次合并」，表示刚执行完的结果', () => {
    renderToolbar(report({ deletions: 86 }));
    expect(screen.getByText(/本次合并：删除/).textContent).toContain('86');
  });

  it('成功报告不显示错误提示', () => {
    renderToolbar(report());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('失败原因可见，用户不再误以为按钮无效', () => {
    renderToolbar(report({ errors: ['consolidate skill failed: HTTP 401 Missing Authorization header'] }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('HTTP 401 Missing Authorization header');
  });

  it('多条错误摘要显示，并给出总数', () => {
    renderToolbar(report({ errors: ['e1', 'e2', 'e3', 'e4'] }));
    expect(screen.getByRole('alert').textContent).toContain('等 4 项');
  });
});
