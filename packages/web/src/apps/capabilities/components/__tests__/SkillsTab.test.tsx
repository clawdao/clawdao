/**
 * SkillsTab —— 技能页 Tab 化 + 分页的行为守卫
 *
 * ⭐ v1.0.37 / plan 162 D2：技能页改成两段式 Tab：
 *   一级「全部 / 我的技能」；「我的技能」内二级「我创建的 / 已安装的」。
 *
 * 钉住的是**集合口径**（口径错了用户就会看到别人的东西 / 看不到自己的）：
 *   · 「我创建的」= `isUserCreated === true`（来自 `~/.clawdao/skills/` 的用户自建 / 导入）
 *   · 「已安装的」= `enabled === true`
 *   · 分页总数与页数
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import React from 'react';

const storeBacking = new Map<string, unknown>();

vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async () => ({
      get: async (key: string) =>
        storeBacking.has(key) ? (storeBacking.get(key) as unknown) : null,
      set: async (key: string, value: unknown) => {
        storeBacking.set(key, value);
      },
      save: async () => {},
      delete: async (key: string) => {
        storeBacking.delete(key);
      },
    }),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

// ⭐ plan 204：旧发布弹窗已删，发布入口统一跳独立发布页 —— 用 spy 钉住跳转参数
const navigateToPublishMock = vi.fn();
vi.mock('../../../../services/navigation', () => ({
  navigateToPublish: (...args: unknown[]) => navigateToPublishMock(...(args as [])),
}));

vi.mock('../SkillEditorModal', () => ({
  __esModule: true,
  default: () => null,
}));

// 安装弹窗有自己的测试（InstallSkillModal.test.tsx）——
// 这里只需要一个可识别的替身，钉「按钮 → 弹窗 → 关掉」这条线。
vi.mock('../InstallSkillModal', () => ({
  __esModule: true,
  default: ({
    onClose,
    onInstalled,
  }: {
    onClose: () => void;
    onInstalled: (info: {
      id: string;
      written: number;
      failed: string[];
      registryRefreshed: boolean;
    }) => void;
  }) => (
    <div data-testid="install-skill-modal-stub">
      <button type="button" data-testid="stub-close" onClick={onClose}>
        close
      </button>
      <button
        type="button"
        data-testid="stub-installed"
        onClick={() =>
          onInstalled({ id: 'zip-skill', written: 2, failed: [], registryRefreshed: true })
        }
      >
        installed
      </button>
    </div>
  ),
}));

/** 技能注册表（mock skillService） */
const SKILLS = [
  { id: 'official-a', name: 'official-a', description: '官方技能 A', enabled: true, isOfficial: true, isBuiltIn: true, updatedAt: 1, category: 'filesystem' },
  { id: 'official-b', name: 'official-b', description: '官方技能 B', enabled: false, isOfficial: true, isBuiltIn: true, updatedAt: 1, category: 'browser' },
  { id: 'built-in-c', name: 'built-in-c', description: '内置技能 C', enabled: true, isOfficial: false, isBuiltIn: true, updatedAt: 1, category: 'filesystem' },
  { id: 'mine-d', name: 'mine-d', description: '我写的技能 D', enabled: true, isOfficial: false, isBuiltIn: false, isUserCreated: true, updatedAt: 1, category: 'user-installed' },
  { id: 'mine-e', name: 'mine-e', description: '我写的技能 E', enabled: false, isOfficial: false, isBuiltIn: false, isUserCreated: true, updatedAt: 1, category: 'user-installed' },
];

const userSkillIds = new Set(['mine-d', 'mine-e']);

vi.mock('../../../../services/skills/skills', () => ({
  skillService: {
    init: async () => {},
    getSkills: () => SKILLS,
    getCategories: () => [
      { id: 'all', name: 'all', name_zh: '全部', name_en: 'All' },
      { id: 'filesystem', name: 'filesystem', name_zh: '文件系统', name_en: 'FS' },
      { id: 'browser', name: 'browser', name_zh: '浏览器', name_en: 'Browser' },
      { id: 'user-installed', name: 'user-installed', name_zh: '我创建的', name_en: 'User' },
    ],
    isUserSkill: (id: string) => userSkillIds.has(id),
    getSkillById: (id: string) => SKILLS.find((s) => s.id === id),
    setSkillEnabled: async () => {},
    installUserSkill: async () => ({}),
    updateUserSkill: async () => ({}),
    removeUserSkill: async () => true,
    getUserSkillContent: vi.fn(async () => '# 正文'),
  },
}));

import { skillService } from '../../../../services/skills/skills';
import { SkillsTab } from '../SkillsTab';

/**
 * 渲染并等到技能列表出现。
 *
 * ⚠️ `SkillsTab` 先显示「加载技能中...」，等 `skillService.init()` 的
 *   effect 跑完才渲染列表 ⇒ 测试必须等，不能同步断言。
 */
async function renderTab() {
  const utils = render(<SkillsTab />);
  // ⭐ 默认视图是卡片（plan 162 + 用户 2026-11-29 要求）
  await waitFor(() => expect(screen.getAllByTestId('skill-card').length).toBeGreaterThan(0));
  return utils;
}

const rowNames = () =>
  screen.getAllByTestId('skill-card').map((r) => r.getAttribute('data-skill-id'));

describe('SkillsTab —— 两段式 Tab 与集合口径（plan 162 D2）', () => {
  beforeEach(() => {
    storeBacking.clear();
    vi.clearAllMocks();
  });

  it('① ⭐ 一级 Tab 有「全部 / 我的技能」，默认在「全部」', async () => {
    await renderTab();
    const tabs = screen.getByTestId('skill-top-tabs');
    expect(within(tabs).getByRole('tab', { name: /全部/ })).toBeTruthy();
    expect(within(tabs).getByRole('tab', { name: /我的技能/ })).toBeTruthy();
    expect((within(tabs).getByRole('tab', { name: /全部/ }) as HTMLElement).getAttribute('aria-selected')).toBe('true');
  });

  it('② ⭐ 「全部」列出全部技能（含未启用的）', async () => {
    await renderTab();
    expect(rowNames()).toEqual(['official-a', 'official-b', 'built-in-c', 'mine-d', 'mine-e']);
  });

  it('③ ⭐⭐ 「我创建的」= isUserCreated —— 只有 mine-d / mine-e', async () => {
    await renderTab();
    fireEvent.click(within(screen.getByTestId('skill-top-tabs')).getByRole('tab', { name: /我的技能/ }));
    const mineTabs = screen.getByTestId('skill-mine-tabs');
    fireEvent.click(within(mineTabs).getByRole('tab', { name: /我创建的/ }));
    expect(rowNames()).toEqual(['mine-d', 'mine-e']);
  });

  it('④ ⭐⭐ 「已安装的」= enabled —— official-a / built-in-c / mine-d', async () => {
    await renderTab();
    fireEvent.click(within(screen.getByTestId('skill-top-tabs')).getByRole('tab', { name: /我的技能/ }));
    const mineTabs = screen.getByTestId('skill-mine-tabs');
    fireEvent.click(within(mineTabs).getByRole('tab', { name: /已安装的/ }));
    expect(rowNames()).toEqual(['official-a', 'built-in-c', 'mine-d']);
  });

  it('⑤ ⭐ 「去发布」是常驻卡片，不占 Tab 位（plan 162 D1）', async () => {
    await renderTab();
    fireEvent.click(within(screen.getByTestId('skill-top-tabs')).getByRole('tab', { name: /我的技能/ }));
    expect(screen.getByTestId('skill-publish-card')).toBeTruthy();
    // 一级 Tab 里没有第三个「去发布」Tab
    const tabs = screen.getByTestId('skill-top-tabs');
    expect(within(tabs).queryByRole('tab', { name: /发布/ })).toBeNull();
  });

  it('⑥ ⭐ 列表分页：共 N 条 · 每页 9 条 · 第 x/y 页', async () => {
    await renderTab();
    // 5 条 ⇒ 1 页
    expect(screen.getByTestId('pagination-summary').textContent).toContain('共 5 条');
    expect(screen.getByTestId('pagination-summary').textContent).toContain('每页 9 条');
    expect(screen.getByTestId('pagination-summary').textContent).toContain('第 1/1 页');
  });

  it('⑦ ⭐ 默认卡片视图；切到列表视图后同一批技能以行形态呈现', async () => {
    await renderTab();
    const toggle = screen.getByTestId('view-mode-toggle');
    expect(within(toggle).getByRole('button', { name: '卡片视图' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('skill-card')).toHaveLength(5);
    expect(screen.queryByTestId('skill-row')).toBeNull();

    const before = rowNames();
    fireEvent.click(within(toggle).getByRole('button', { name: '列表视图' }));
    expect(screen.queryByTestId('skill-card')).toBeNull();
    expect(
      screen.getAllByTestId('skill-row').map((r) => r.getAttribute('data-skill-id')),
    ).toEqual(before);
  });

  it('⑧ ⭐ 顶部有「安装技能」按钮（次级样式），点击弹出安装弹窗', async () => {
    await renderTab();
    const installBtn = screen.getByTestId('skill-install-btn') as HTMLButtonElement;
    // 文案走 i18n（`t(...) || '安装技能'`）：测试里的 t 是「key 原样返回」的替身
    // ⇒ 两种形态都算通过（真实 UI 取不到时回落中文）。
    expect(installBtn.textContent).toMatch(/安装技能|settings\.capabilities\.skills\.install/);
    // 次级样式：不和「创建新技能」抢主色
    expect(installBtn.className).not.toContain('bg-claude-accent');
    expect(installBtn.className).toContain('border');

    expect(screen.queryByTestId('install-skill-modal-stub')).toBeNull();
    fireEvent.click(installBtn);
    expect(screen.getByTestId('install-skill-modal-stub')).toBeTruthy();

    fireEvent.click(screen.getByTestId('stub-close'));
    expect(screen.queryByTestId('install-skill-modal-stub')).toBeNull();
  });

  it('⑨ ⭐ 按钮位置：「安装技能」在「创建新技能」左边（用户截图里的位置）', async () => {
    await renderTab();
    const installBtn = screen.getByTestId('skill-install-btn');
    const createBtn = screen.getByRole('button', { name: /创建新技能/ });
    const position = installBtn.compareDocumentPosition(createBtn);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('⑩ ⭐⭐ 安装完成后新技能立刻出现在列表里、也能搜到（不用重启 / reload）', async () => {
    await renderTab();
    fireEvent.click(screen.getByTestId('skill-install-btn'));

    // 模拟 installSkillAsset 已把 zip 技能写进注册表（refreshUserSkills 后）
    const added = {
      id: 'zip-skill',
      name: 'zip-skill',
      description: '从 zip 包的技能',
      enabled: true,
      isOfficial: false,
      isBuiltIn: false,
      isUserCreated: true,
      updatedAt: 1,
      category: 'user-installed',
      tags: ['user'],
    };
    SKILLS.push(added);
    try {
      fireEvent.click(screen.getByTestId('stub-installed'));

      // 列表立刻更新（不用重新 mount）
      await waitFor(() => expect(rowNames()).toContain('zip-skill'));
      expect(screen.queryByTestId('install-skill-modal-stub')).toBeNull();

      // 搜索也立刻能命中
      fireEvent.change(
        screen.getByPlaceholderText('settings.capabilities.skills.searchPlaceholder'),
        { target: { value: 'zip-skill' } },
      );
      expect(rowNames()).toEqual(['zip-skill']);
    } finally {
      SKILLS.pop();
    }
  });

  it('⑪ ⭐⭐ 仓库自带扫描技能（双 false 但非用户技能）不得进「我创建的」与发布列表（E3 回归）', async () => {
    const scanned = {
      id: 'clawdao/skills@algorithmic-art',
      name: 'clawdao/skills@algorithmic-art',
      description: '仓库自带技能',
      enabled: true,
      isOfficial: false,
      isBuiltIn: false,
      updatedAt: 1,
      category: 'ai',
    };
    SKILLS.push(scanned);
    try {
      await renderTab();
      fireEvent.click(within(screen.getByTestId('skill-top-tabs')).getByRole('tab', { name: /我的技能/ }));
      fireEvent.click(within(screen.getByTestId('skill-mine-tabs')).getByRole('tab', { name: /我创建的/ }));
      expect(rowNames()).toEqual(['mine-d', 'mine-e']);

      fireEvent.click(
        within(screen.getByTestId('skill-publish-card')).getByRole('button', { name: /发布我的技能/ }),
      );
      // ⭐ plan 204：不再弹旧对话框（SkillPublishDialog 已删），统一跳 /publish 独立发布页
      expect(navigateToPublishMock).toHaveBeenCalledWith({ kind: 'skill' });
      // 旧弹窗的「预取内容」步骤也没有了 —— 任何技能都不应在跳转前被读正文
      expect(skillService.getUserSkillContent).not.toHaveBeenCalled();
    } finally {
      SKILLS.pop();
    }
  });
});
