/**
 * SignalsView —— 信号页 Tab 化的行为守卫。
 *
 * 钉住用户指定的严格数据流顺序与默认可见性：
 *   等待中条目 → 已扎根信号 → 今日已提升
 * 三组从「同屏堆叠」改为「Tab 切换」，今日已提升不再沉在页面底部。
 */

import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

import { SignalsView } from '../SignalsView';
import type { DreamSignalEntry, DreamingStatusData } from '../../../../../services/memory/dreaming/status';

function entry(memoryId: string, snippet: string): DreamSignalEntry {
  return {
    memoryId,
    subject: null,
    snippet,
    source: 'extraction',
    recallCount: 3,
    uniqueQueryCount: 2,
    lastRecalledAt: '2026-11-29T10:00:00.000Z',
    accessCount: 1,
    groundedCount: 2,
    promotedAt: null,
  };
}

const status: DreamingStatusData = {
  enabled: true,
  frequency: 'nightly-3am',
  phases: [],
  lastRun: { at: '2026-11-29T03:00:00.000Z', status: 'success' },
  promotedToday: 1,
  grounded: [entry('m1', 'grounded-item')],
  waiting: [entry('m2', 'waiting-item-a'), entry('m3', 'waiting-item-b')],
  promotedTodayEntries: [entry('m4', 'promoted-item')],
  confirmQueue: [],
};

const noop = vi.fn(async () => ({ status: 'skipped' as const, reason: 'noop' }));

function renderView() {
  return render(
    <SignalsView
      status={status}
      loading={false}
      confirmBusy={null}
      onConfirm={noop}
      onReject={noop}
    />,
  );
}

describe('SignalsView Tab 布局', () => {
  it('按 等待中条目 / 已扎根信号 / 今日已提升 的顺序渲染，并带数量', () => {
    renderView();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual([
      '等待中条目2',
      '已扎根信号1',
      '今日已提升1',
    ]);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  });

  it('默认只显示等待中组，另两组内容不同屏出现', () => {
    renderView();
    expect(screen.getByText('waiting-item-a')).toBeTruthy();
    expect(screen.getByText('waiting-item-b')).toBeTruthy();
    expect(screen.queryByText('grounded-item')).toBeNull();
    expect(screen.queryByText('promoted-item')).toBeNull();
  });

  it('排序切换只在等待中组出现；点击已扎根后显示扎根内容', () => {
    renderView();
    expect(screen.getByRole('button', { name: '信号' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /已扎根信号/ }));
    expect(screen.getByText('grounded-item')).toBeTruthy();
    expect(screen.queryByText('waiting-item-a')).toBeNull();
    expect(screen.queryByRole('button', { name: '信号' })).toBeNull();
  });

  it('点击今日已提升后直接看到提升结果，不再沉在底部', () => {
    renderView();
    fireEvent.click(screen.getByRole('tab', { name: /今日已提升/ }));
    expect(screen.getByText('promoted-item')).toBeTruthy();
    expect(screen.queryByText('waiting-item-a')).toBeNull();
  });
});
