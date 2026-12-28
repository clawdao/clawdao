/**
 * fix-47 —— 「能力」弹窗的**可见性**守卫（UI 层）。
 *
 * ## 背景
 *
 * 用户装了 `html-ppt-skill` 之后，在「能力」弹窗里搜不到
 * （2026-10-30 用户实测截图）。
 *
 * ⭐ 真根因不在「搜索」上，而在**列表来源**：
 *   - 弹窗在 mount 时把 `skillService.getSkills()` 拷进自己的 state；
 *   - 用户**手工**把技能目录拷进 `~/.clawdao/skills/` ⇒ 没有任何前端代码
 *     被触发 ⇒ 内存里的列表还是旧的 ⇒ 搜不到。
 *
 * ⇒ 这里钉住 4 条：
 *   ① **打开面板就重读磁盘**（覆盖「手工安装」）；
 *   ② 注册表变化 ⇒ 弹窗列表跟着变（不必重启 App）；
 *   ③ 读盘失败 ⇒ **把原因显示出来**（不是静默）；
 *   ④ 命中但被停用的能力 ⇒ 给一句提示（否则用户以为「不存在」）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

const mocks = vi.hoisted(() => ({
  skills: [] as Array<Record<string, unknown>>,
  error: null as string | null,
  listeners: new Set<() => void>(),
  refreshUserSkills: vi.fn(),
}));

vi.mock('../../../services/skills/skills', () => ({
  skillService: {
    init: vi.fn().mockResolvedValue(undefined),
    getSkills: () => mocks.skills,
    getUserSkillsError: () => mocks.error,
    refreshUserSkills: mocks.refreshUserSkills,
    subscribe: (fn: () => void) => {
      mocks.listeners.add(fn);
      return () => mocks.listeners.delete(fn);
    },
  },
}));

vi.mock('../../../services/mcp/registry', () => ({
  mcpRegistry: {
    init: vi.fn().mockResolvedValue(undefined),
    getEnabledServers: vi.fn().mockReturnValue([]),
  },
}));

import { CapabilityDropdown } from '../components/CapabilityDropdown';

const BASE_SKILL = {
  id: 'web-search',
  name: 'Web Search',
  description: 'Search the web',
  category: 'search',
  enabled: true,
};

function userSkill() {
  return {
    id: 'html-ppt-skill',
    name: 'html-ppt',
    description: 'HTML PPT Studio',
    category: 'user-installed',
    enabled: true,
  };
}

beforeEach(() => {
  cleanup();
  mocks.skills = [{ ...BASE_SKILL }];
  mocks.error = null;
  mocks.listeners.clear();
  mocks.refreshUserSkills.mockReset();
  mocks.refreshUserSkills.mockImplementation(async () => {
    // 模拟「重读磁盘后，用户装的技能出现了」
    if (!mocks.skills.some((s) => s.id === 'html-ppt-skill')) {
      mocks.skills = [...mocks.skills, userSkill() as unknown as Record<string, unknown>];
    }
  });
});

describe('fix-47 —— 能力弹窗里的自装技能', () => {
  it('① 打开面板会重读磁盘（⇒ 手工装的技能能出现）', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    expect(mocks.refreshUserSkills).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /能力/ }));
    await waitFor(() => expect(mocks.refreshUserSkills).toHaveBeenCalled());

    // 重读之后，搜索就能命中自装技能
    const search = screen.getByPlaceholderText(/搜索能力/);
    await userEvent.type(search, 'html-ppt');
    await waitFor(() => expect(screen.getByText('html-ppt')).toBeInTheDocument());
  });

  it('② 注册表变化通知 ⇒ 列表立刻跟着变', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /能力/ }));
    await waitFor(() => expect(mocks.refreshUserSkills).toHaveBeenCalled());

    // 别的界面装了技能 ⇒ 触发订阅回调（用一个**新** id，避免与重读盘的结果重复）
    const other = { ...userSkill(), id: 'other-skill', name: 'other-skill' };
    mocks.skills = [...mocks.skills, other as unknown as Record<string, unknown>];
    expect(mocks.listeners.size).toBeGreaterThan(0);
    act(() => {
      for (const fn of mocks.listeners) fn();
    });

    await waitFor(() => expect(screen.getByText('other-skill')).toBeInTheDocument());
  });

  it('③ 读盘失败 ⇒ 面板显示原因（不是静默）', async () => {
    mocks.error = 'sidecar unreachable';
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /能力/ }));

    await waitFor(() => {
      expect(screen.getByTestId('capability-dropdown-user-skills-error')).toBeInTheDocument();
    });
    expect(screen.getByTestId('capability-dropdown-user-skills-error').textContent).toContain(
      'sidecar unreachable',
    );
  });

  it('④ 命中但被停用的能力 ⇒ 给出提示（否则用户以为「不存在」）', async () => {
    mocks.skills = [{ ...BASE_SKILL, id: 'html-ppt-skill', name: 'html-ppt', enabled: false }];
    mocks.refreshUserSkills.mockImplementation(async () => {});
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /能力/ }));

    const search = screen.getByPlaceholderText(/搜索能力/);
    await userEvent.type(search, 'html-ppt');

    await waitFor(() => {
      expect(screen.getByTestId('capability-dropdown-disabled-hint')).toBeInTheDocument();
    });
    expect(screen.getByTestId('capability-dropdown-disabled-hint').textContent).toContain('1');
  });

  it('⑤ 面板上有显式「刷新」入口', async () => {
    render(<CapabilityDropdown selectedIds={[]} onChange={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /能力/ }));
    await waitFor(() => expect(mocks.refreshUserSkills).toHaveBeenCalled());

    mocks.refreshUserSkills.mockClear();
    await userEvent.click(screen.getByTestId('capability-dropdown-refresh'));
    await waitFor(() => expect(mocks.refreshUserSkills).toHaveBeenCalled());
  });
});
