/**
 * UseTemplateConfirmModal —— 「使用此模板」确认框的行为守卫
 *
 * ⭐ 用户 2026-11-29 批注：点「使用此模板」应弹框，让用户**改员工名 +
 *   确认是否可委派**，其他默认字段折叠。
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { AgentPreset } from '@clawdao/shared-types';
import { UseTemplateConfirmModal } from '../UseTemplateConfirmModal';

const PRESET = {
  id: 'p1',
  name: '夏至',
  description: '通用全能助手',
  category: 'general',
  roleTitle: '通用全能助手',
  roleGoal: '理解用户目标',
  roleBackstory: '你是夏至。',
  skills: ['filesystem'],
  tools: ['memory'],
  systemPrompt: '你是通用助手。',
  defaultCanDelegate: false,
  defaultCanEscalate: true,
} as unknown as AgentPreset;

describe('UseTemplateConfirmModal —— 使用模板确认框（用户 2026-11-29 批注）', () => {
  it('① ⭐ 打开时员工名预填模板名，可编辑、可确认', () => {
    const onConfirm = vi.fn();
    render(<UseTemplateConfirmModal preset={PRESET} onConfirm={onConfirm} onClose={vi.fn()} />);

    const nameInput = screen.getByLabelText(/员工名字/) as HTMLInputElement;
    expect(nameInput.value).toBe('夏至');
    fireEvent.change(nameInput, { target: { value: '小夏' } });
    fireEvent.click(screen.getByRole('button', { name: /确认创建/ }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      name: '小夏',
      canDelegate: false,
    });
  });

  it('② ⭐ 是否可委派是勾选框，默认取模板的 defaultCanDelegate，可改', () => {
    const onConfirm = vi.fn();
    render(<UseTemplateConfirmModal preset={PRESET} onConfirm={onConfirm} onClose={vi.fn()} />);

    const delegate = screen.getByLabelText(/可委派/) as HTMLInputElement;
    expect(delegate.checked).toBe(false);
    fireEvent.click(delegate);
    fireEvent.click(screen.getByRole('button', { name: /确认创建/ }));

    expect(onConfirm.mock.calls[0][0].canDelegate).toBe(true);
  });

  it('③ ⭐ 其他默认字段（职位/目标/技能/预设提示词）默认折叠', () => {
    render(<UseTemplateConfirmModal preset={PRESET} onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByDisplayValue('通用全能助手')).toBeNull();
    expect(screen.queryByText(/你是通用助手。/)).toBeNull();
    fireEvent.click(screen.getByText(/其他默认字段/));
    expect(screen.getByDisplayValue('通用全能助手')).toBeTruthy();
    expect(screen.getByText(/你是通用助手。/)).toBeTruthy();
  });

  it('④ 取消不触发确认', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<UseTemplateConfirmModal preset={PRESET} onConfirm={onConfirm} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /取消/ }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
