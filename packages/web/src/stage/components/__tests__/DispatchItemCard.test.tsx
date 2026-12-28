/**
 * DispatchItemCard.test.tsx —— 派工卡片「背景随状态变化」的行为量具。
 *
 * ⭐ 批注（2026-12-13 四次）「派工任务的背景优化」：
 *   ① 进行中 ⇒ 背景**鲜亮**（蓝色淡底 + 蓝色描边，不再与已完成同色）；
 *   ② 完成 / 失败（已结束）⇒ **取消背景**（透明底 / 透明描边）；
 *   ③ 排队 ⇒ 保持中性浅灰底。
 *
 * 这三条是**视觉判据**，写在 `dispatchCardClass()` 一处；这里直接渲染卡片
 * 断言类名，谁把状态底色改回去谁红。
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { DispatchItemCard } from '../DispatchItemCard';
import type { DispatchItem } from '../../../store/slices/dispatch.slice';

function makeItem(partial: Partial<DispatchItem> = {}): DispatchItem {
  return {
    dispatchId: 'd-1',
    sessionKey: 'clawdao:ceo:c-1',
    employeeId: 'emp-1',
    employeeName: 'Codey',
    taskTitle: '撰写 v1.0 发布说明',
    startedAt: '2026-12-13T07:19:00.000Z',
    status: 'running',
    ...partial,
  };
}

function renderCard(item: DispatchItem, onOpen = vi.fn()) {
  render(<DispatchItemCard item={item} onOpen={onOpen} />);
  return { onOpen };
}

describe('DispatchItemCard —— 派工背景按状态区分（批注 2026-12-13 四次）', () => {
  it('进行中：蓝色淡底 + 蓝色描边（鲜亮），且不再是浅灰底', () => {
    const { onOpen } = renderCard(makeItem({ status: 'running' }));
    const card = screen.getByTestId('dispatch-item-card');

    expect(card.getAttribute('data-status')).toBe('running');
    expect(card).toHaveClass('bg-blue-500/[0.12]');
    expect(card).toHaveClass('border-blue-500/40');
    expect(card).not.toHaveClass('bg-claude-surfaceInset');
    // 状态文案 + 运行中的脉冲点仍在
    expect(screen.getByText('进行中')).toBeTruthy();
    expect(card.querySelector('.animate-pulse')).not.toBeNull();

    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0].dispatchId).toBe('d-1');
  });

  it('完成：背景取消（透明底 + 透明描边），不再占一块浅灰', () => {
    renderCard(makeItem({ status: 'done', endedAt: '2026-12-13T07:20:00.000Z' }));
    const card = screen.getByTestId('dispatch-item-card');

    expect(card.getAttribute('data-status')).toBe('done');
    expect(card).toHaveClass('bg-transparent');
    expect(card).toHaveClass('border-transparent');
    expect(card).not.toHaveClass('bg-claude-surfaceInset');
    expect(screen.getByText('完成')).toBeTruthy();
  });

  it('失败：同样取消背景，但错误原因仍可见', () => {
    renderCard(
      makeItem({
        status: 'failed',
        endedAt: '2026-12-13T07:20:00.000Z',
        error: 'agent-server 重启，执行状态未知',
      }),
    );
    const card = screen.getByTestId('dispatch-item-card');

    expect(card.getAttribute('data-status')).toBe('failed');
    expect(card).toHaveClass('bg-transparent');
    expect(card).not.toHaveClass('bg-claude-surfaceInset');
    expect(screen.getByText('失败')).toBeTruthy();
    expect(screen.getByText('agent-server 重启，执行状态未知')).toBeTruthy();
  });

  it('排队：还没开始 ⇒ 保持中性浅灰底（与已结束的透明底区分）', () => {
    renderCard(makeItem({ status: 'queued' }));
    const card = screen.getByTestId('dispatch-item-card');

    expect(card.getAttribute('data-status')).toBe('queued');
    expect(card).toHaveClass('bg-claude-surfaceInset');
    expect(card).not.toHaveClass('bg-transparent');
    expect(screen.getByText('排队')).toBeTruthy();
  });
});
