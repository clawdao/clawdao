/**
 * McpPage —— MCP 页 Tab 化 + 置顶默认卡片 + 分页的行为守卫
 *
 * ⭐ v1.0.37 / plan 162 D3/D4：
 *   · 一级 Tab「全部 / 我的 MCP」，二级 Tab「我创建的 / 已安装的」
 *   · 「我创建的」= `type === 'enterprise'`；「已安装的」= `enabled`
 *   · 默认 MCP 以**置顶卡片**呈现，且**不再在列表里重复出现**（只此一份）
 *   · 分页总数**含置顶项**（否则与侧栏计数对不上）
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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

vi.mock('../../../../components/Marketplace/MarketplacePublishModal', () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock('../../../services/confirmService', () => ({
  safeConfirm: async () => true,
}));

/** 8 个系统 MCP + 1 个企业 MCP */
const SERVERS = [
  { id: 's1', name: 's1', name_zh: '系统一', description: 'd1', category: 'search', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 's2', name: 's2', name_zh: '系统二', description: 'd2', category: 'developer', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: false, type: 'system' },
  { id: 's3', name: 's3', name_zh: '系统三', description: 'd3', category: 'developer', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 's4', name: 's4', name_zh: '系统四', description: 'd4', category: 'browser', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 's5', name: 's5', name_zh: '系统五', description: 'd5', category: 'browser', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 's6', name: 's6', name_zh: '系统六', description: 'd6', category: 'design', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 's7', name: 's7', name_zh: '系统七', description: 'd7', category: 'data-api', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 'default-mcp', name: 'default-mcp', name_zh: '默认的那个', description: '默认 MCP', category: 'productivity', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'system' },
  { id: 'e1', name: 'e1', name_zh: '我建的', description: '企业 MCP', category: 'enterprise', transportType: 'stdio', command: 'x', authType: 'none', requiredEnvKeys: [], optionalEnvKeys: [], enabled: true, type: 'enterprise' },
];

vi.mock('../../../../services/mcp/registry', () => ({
  mcpRegistry: {
    init: async () => {},
    // ⭐ v1.0.41 —— McpPage 加载时会从 sidecar 用户清单回读（这里给空）。
    syncFromSidecar: async () => {},
    getSystemServers: () => SERVERS.filter((s) => s.type === 'system'),
    getEnterpriseServers: () => SERVERS.filter((s) => s.type === 'enterprise'),
    updateServerEnabled: vi.fn(),
    addEnterpriseServer: vi.fn(),
    updateEnterpriseServer: vi.fn(),
    deleteEnterpriseServer: vi.fn(),
    getStats: () => ({ systemCount: 8, enterpriseCount: 1, enabledCount: 8 }),
  },
}));

// 默认 MCP 由 localStore 里的 `mcp_default_server_id` 决定
vi.mock('../../../../services/mcp/defaultServer', () => ({
  hydrateDefaultMcp: async () => {},
  resolveDefaultMcpId: (all: any[]) => all.find((s) => s.id === 'default-mcp')?.id ?? null,
  setDefaultMcpId: vi.fn(),
  clearDefaultMcpId: vi.fn(),
}));

vi.mock('../../../features/mcp/components/McpServerForm', () => ({
  McpServerForm: () => null,
}));

import { McpPage } from '../McpPage';

async function renderPage() {
  const utils = render(<McpPage />);
  await waitFor(() => expect(screen.getByTestId('mcp-default-card')).toBeTruthy());
  return utils;
}

const cardIds = () =>
  screen.getAllByTestId('mcp-card').map((c) => c.getAttribute('data-mcp-id'));

describe('McpPage —— Tab 化 + 置顶默认卡片 + 分页（plan 162 D3/D4）', () => {
  beforeEach(() => {
    storeBacking.clear();
    vi.clearAllMocks();
  });

  it('① ⭐ 一级 Tab「全部 / 我的 MCP」', async () => {
    await renderPage();
    const tabs = screen.getByTestId('mcp-top-tabs');
    expect(within(tabs).getByRole('tab', { name: /全部/ })).toBeTruthy();
    expect(within(tabs).getByRole('tab', { name: /我的 MCP/ })).toBeTruthy();
  });

  it('② ⭐⭐ 默认 MCP 以置顶卡片呈现，且**不在列表里重复出现**', async () => {
    await renderPage();
    const pinned = screen.getByTestId('mcp-default-card');
    expect(pinned.textContent).toContain('默认的那个');
    expect(cardIds()).not.toContain('default-mcp');
    // 全页只有一个「默认」徽标
    expect(screen.getAllByTestId('mcp-default-badge')).toHaveLength(1);
  });

  it('③ ⭐ 列表里没有那个默认项，其余 8 个系统 MCP 都在（每页 15 ⇒ 1 页）', async () => {
    await renderPage();
    expect(screen.getByTestId('pagination-summary').textContent).toContain('每页 15 条');
    expect(screen.getByTestId('pagination-summary').textContent).toContain('第 1/1 页');
    // 9 个 MCP − 1 个默认 = 8 个在列表里 ⇒ 每页 15 ⇒ 第 1 页 8 张
    expect(cardIds().length).toBe(8);
    expect(cardIds()).not.toContain('default-mcp');
  });

  it('④ ⭐ 分页总数**含置顶项**（否则和侧栏计数对不上）', async () => {
    await renderPage();
    // 9 个 MCP（8 系统 + 1 企业），默认项在列表外 ⇒ 列表 8 条 + 1 置顶 = 9
    expect(screen.getByTestId('pagination-summary').textContent).toContain('共 9 条（含 1 个置顶）');
  });

  it('④⭐ 三个计数口径一致：一级 Tab / 分类 chip「全部」/ 分页总数', async () => {
    await renderPage();
    const tabText = screen.getByTestId('mcp-top-tabs').textContent || '';
    const tabAll = Number(tabText.match(/全部\s*(\d+)/)?.[1]);

    // 分类 chip 的「全部」（chip 文本带括号计数；Tab 上的计数没有括号）
    const chipAll = Array.from(document.querySelectorAll('button')).find((b) =>
      /^全部\s*\(\d+\)/.test((b.textContent || '').trim()),
    );
    const chipCount = Number((chipAll?.textContent || '').match(/\((\d+)\)/)?.[1]);

    const pagerTotal = Number(
      (screen.getByTestId('pagination-summary').textContent || '').match(/共 (\d+) 条/)?.[1],
    );

    expect(tabAll).toBe(9);
    expect(chipCount).toBe(9);
    expect(pagerTotal).toBe(9);
  });

  it('⑤ ⭐⭐ 「我创建的」= type === enterprise', async () => {
    await renderPage();
    fireEvent.click(within(screen.getByTestId('mcp-top-tabs')).getByRole('tab', { name: /我的 MCP/ }));
    const mineTabs = screen.getByTestId('mcp-mine-tabs');
    fireEvent.click(within(mineTabs).getByRole('tab', { name: /我创建的/ }));
    expect(cardIds()).toEqual(['e1']);
  });

  it('⑥ ⭐⭐ 「已安装的」= enabled', async () => {
    await renderPage();
    fireEvent.click(within(screen.getByTestId('mcp-top-tabs')).getByRole('tab', { name: /我的 MCP/ }));
    const mineTabs = screen.getByTestId('mcp-mine-tabs');
    fireEvent.click(within(mineTabs).getByRole('tab', { name: /已安装的/ }));
    const ids = cardIds();
    expect(ids).toContain('s1');
    expect(ids).not.toContain('s2'); // s2 是未启用
  });

  it('⑦ ⭐ 「去发布」是常驻卡片，不占 Tab 位（plan 162 D1）', async () => {
    await renderPage();
    fireEvent.click(within(screen.getByTestId('mcp-top-tabs')).getByRole('tab', { name: /我的 MCP/ }));
    expect(screen.getByTestId('mcp-publish-card')).toBeTruthy();
    const tabs = screen.getByTestId('mcp-top-tabs');
    expect(within(tabs).queryByRole('tab', { name: /发布/ })).toBeNull();
  });

  it('⑧ ⭐ 默认卡片视图；切到列表视图后同一批 MCP 以紧凑行呈现', async () => {
    await renderPage();
    const toggle = screen.getByTestId('view-mode-toggle');
    expect(within(toggle).getByRole('button', { name: '卡片视图' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('mcp-card')).toHaveLength(8);
    expect(screen.queryByTestId('mcp-row')).toBeNull();

    const before = cardIds();
    fireEvent.click(within(toggle).getByRole('button', { name: '列表视图' }));
    expect(screen.queryByTestId('mcp-card')).toBeNull();
    expect(
      screen.getAllByTestId('mcp-row').map((r) => r.getAttribute('data-mcp-id')),
    ).toEqual(before);
    // 再切回卡片视图
    fireEvent.click(within(toggle).getByRole('button', { name: '卡片视图' }));
    expect(screen.getAllByTestId('mcp-card')).toHaveLength(8);
  });
});
