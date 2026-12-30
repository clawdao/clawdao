/**
 * features/feedback/__tests__/plan202DiscoverLayout.test.tsx —— v1.0.41 / plan 202 守卫（发现页版式对齐 demo）
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-202-1 | 页签顺序 = 创意 / 反馈 / 应用，带计数；默认段为创意 |
 * | G-202-2 | 创意为左右双栏：首条默认在右详情，点另一行切换 |
 * | G-202-3 | 反馈双栏、默认无左栏；执行细节抽屉可打开且租约/回报能力仍在；卡片保留认领/托管/处理 |
 * | G-202-4 | 发现 › 应用渲染 `/api/v1/public/apps` 卡片（名称/目录/已上线/URL/打开）；空态可读 |
 * | G-202-5 | 源码守卫：DiscoverTab 不再渲染内嵌市场 iframe；市场入口仍在预设库；应用取数走 accountFetch |
 *
 * @module features/feedback/__tests__/plan202DiscoverLayout
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '@/test-utils/stripSourceComments';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  getDdnHubSessionToken: async () => 'user-jwt',
  accountBridgeService: { getSession: async () => null, handleAuthFailure: async () => {} },
  ACCOUNT_SESSION_CHANGED_EVENT: 'clawdao:account-session-changed',
}));
vi.mock('@/components/onboarding/GuideHelpButton', () => ({
  default: () => <div data-testid="guide-button" />,
}));
vi.mock('@/components/FileManager', () => ({
  default: () => <div data-testid="file-manager" />,
}));

import { DiscoverTab } from '@/apps/project/components/DiscoverTab';
import projectReducer from '@/store/slices/project.slice';

const WEB_SRC = join(__dirname, '..', '..', '..');

function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

function renderWithStore(ui: React.ReactElement) {
  const store = configureStore({ reducer: { project: projectReducer } });
  return render(<Provider store={store}>{ui}</Provider>);
}

const IDEAS = [
  {
    publishedPostId: 5,
    sourcePostId: 42,
    title: '第一个创意',
    summary: '第一条创意的说明。',
    likes: 10,
    voteBaseCount: 2,
    voteThreshold: 10,
    status: 'published',
  },
  {
    publishedPostId: 6,
    sourcePostId: 43,
    title: '第二个创意',
    summary: '第二条创意的说明。',
    likes: 3,
    voteBaseCount: 0,
    voteThreshold: 10,
    status: 'published',
  },
];

const ISSUES = [
  {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'in_progress',
    priority: 1,
    title: '第一条反馈',
    bodyMd: '按钮点不动',
    humanClaimable: true,
    mine: true,
    claimable: true,
    canHost: true,
  },
  {
    publicNo: 'CL-2',
    type: 'feature',
    status: 'ready',
    priority: 2,
    title: '第二条反馈',
    bodyMd: '希望支持导出',
    humanClaimable: true,
    mine: true,
    claimable: true,
    canHost: true,
  },
];

const APPS = [
  {
    slug: 'demo-app',
    name: '演示应用',
    desc: '一条演示用的已上线应用',
    ideaId: 5,
    projectUuid: 'p-1',
    url: 'https://demo.example.com/run',
    online: true,
  },
  {
    slug: 'offline-app',
    name: '下线应用',
    desc: '还没上线',
    ideaId: 6,
    projectUuid: 'p-2',
    url: '',
    online: false,
  },
];

function mockAll(options: { apps?: unknown[]; withLease?: boolean } = {}) {
  const apps = options.apps ?? APPS;
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const url = String((args as any)?.req?.url || '');
    switch (command) {
      case 'issue_agent_list':
        return { items: ISSUES, total: ISSUES.length, limit: 20, offset: 0 };
      case 'issue_agent_status':
        return {
          paired: true,
          deviceName: 'mbp',
          leases: options.withLease
            ? [
                {
                  publicNo: 'CL-1',
                  leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
                  claimedAt: new Date().toISOString(),
                  remainingMs: 60_000,
                  leaseTokenMasked: '****7f3a',
                },
              ]
            : [],
        };
      case 'issue_agent_auto_pair':
        return { paired: true, alreadyPaired: true };
      case 'issue_agent_detail':
        return {
          issue: ISSUES[0],
          context: { comments: [], progress: null },
        };
      case 'managed_issue_list':
        return { instanceId: 'cli-mac-1234abcd', daemon: { running: true }, items: [] };
      case 'employee_list':
        return [];
      case 'proxy_http_request': {
        if (url.includes('/api/v1/public/apps')) {
          return {
            status: 200,
            body: JSON.stringify({ status: 0, data: { items: apps, total: apps.length } }),
          };
        }
        if (url.includes('/api/v1/cms/')) {
          return {
            status: 200,
            body: JSON.stringify({ status: 0, data: { items: IDEAS, total: IDEAS.length } }),
          };
        }
        return { status: 200, body: JSON.stringify({ status: 0, data: { items: [], total: 0 } }) };
      }
      default:
        return {};
    }
  });
}

beforeEach(() => {
  invoke.mockReset();
  mockAll();
});

// ─────────────────────────────────────────────────────────────────────────────
// G-202-1 · 页签顺序 / 计数 / 默认段
// ─────────────────────────────────────────────────────────────────────────────

describe('G-202-1 —— 胶囊页签 创意 / 反馈 / 应用（带计数），默认创意', () => {
  it('⭐⭐ 顺序 = 创意 → 反馈 → 应用；三段计数由各自数据源汇总；默认创意', async () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const segments = screen.getByTestId('discover-segments');
    const keys = Array.from(segments.querySelectorAll('button')).map(b => b.getAttribute('data-segment'));
    expect(keys).toEqual(['ideas', 'feedback', 'apps']);
    // 默认落在创意段
    expect(screen.getByTestId('discover-segment-ideas').getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(screen.getByTestId('ideas-segment')).toBeTruthy());

    // 创意计数 = 2
    await waitFor(() => expect(screen.getByTestId('discover-segment-count-ideas').textContent).toBe('2'));
    // 应用计数 = 已上线数（online-only，对齐 demo）
    await waitFor(() => expect(screen.getByTestId('discover-segment-count-apps').textContent).toBe('1'));
    // 反馈计数在切到反馈段加载后 = 2
    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    await waitFor(() => expect(screen.getByTestId('discover-segment-count-feedback').textContent).toBe('2'));

    // ⭐ 审计补强：页签计数 = 全部反馈总数，切到「我的反馈」不跟着变
    fireEvent.click(within(screen.getByTestId('feedback-scope-switch')).getByText('我的反馈'));
    await screen.findByText('还没有我的反馈');
    expect(screen.getByTestId('discover-segment-count-feedback').textContent).toBe('2');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-202-2 · 创意双栏
// ─────────────────────────────────────────────────────────────────────────────

describe('G-202-2 —— 创意左右双栏：首条默认在右详情，点另一行切换', () => {
  it('⭐⭐ 左列表卡 + 右常驻详情；点第二行右侧详情切到第二条', async () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('idea-table')).toBeTruthy());
    const detailPane = screen.getByTestId('idea-detail-pane');
    // 首条默认选中并展示在右详情（四段详情由 SelectionPanel 渲染）
    expect(within(detailPane).getByText('第一个创意')).toBeTruthy();
    expect(screen.getByTestId('idea-row-5').getAttribute('data-selected')).toBe('true');

    fireEvent.click(screen.getByTestId('idea-row-6'));
    await waitFor(() => expect(within(detailPane).getByText('第二个创意')).toBeTruthy());
    expect(screen.getByTestId('idea-row-6').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('idea-row-5').getAttribute('data-selected')).toBe('false');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-202-3 · 反馈双栏 + 执行细节抽屉
// ─────────────────────────────────────────────────────────────────────────────

describe('G-202-3 —— 反馈双栏：无左栏；执行细节抽屉能力仍在；卡片保留认领/托管/处理', () => {
  it('⭐⭐ 默认无左栏、首条在右详情、点行切换；卡片锚点齐全', async () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    await waitFor(() => expect(screen.getByTestId('feedback-segment')).toBeTruthy());
    expect(screen.getByTestId('feedback-segment').getAttribute('data-layout')).toBe('discover');
    // 默认不渲染左栏
    expect(screen.queryByTestId('feedback-side-panel')).toBeNull();
    expect(screen.queryByTestId('device-status-card')).toBeNull();

    // 左卡片列表 + 右常驻详情
    await waitFor(() => expect(screen.getByTestId('issue-row-CL-1')).toBeTruthy());
    expect(screen.getByTestId('feedback-list-pane')).toBeTruthy();
    const detailPane = screen.getByTestId('feedback-detail-pane');
    // 审计补强：详情面板不得被 CSS 隐藏（窄窗口堆叠显示）
    expect(detailPane.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(within(detailPane).getByTestId('selection-panel-issue')).toBeTruthy();
    expect(within(detailPane).getByText('第一条反馈')).toBeTruthy();
    expect(screen.getByTestId('issue-row-CL-1').getAttribute('data-selected')).toBe('true');

    // 卡片行保留认领 / 交给 ClawDao / 处理
    expect(screen.getByTestId('claim-CL-1').textContent).toContain('认领');
    expect(screen.getByTestId('manage-toggle-CL-1')).toBeTruthy();
    expect(within(screen.getByTestId('feedback-list-pane')).getAllByText('交给 ClawDao').length).toBeGreaterThan(0);
    expect(screen.getByTestId('handle-CL-1')).toBeTruthy();

    // 点第二行 ⇒ 右详情切换
    fireEvent.click(screen.getByTestId('issue-row-CL-2'));
    await waitFor(() => expect(within(detailPane).getByText('第二条反馈')).toBeTruthy());
    expect(screen.getByTestId('issue-row-CL-2').getAttribute('data-selected')).toBe('true');
    expect(screen.getByTestId('issue-row-CL-1').getAttribute('data-selected')).toBe('false');
  });

  it('⭐⭐ 执行细节抽屉默认收起；打开后连接卡/租约/回报能力仍在；可关闭', async () => {
    mockAll({ withLease: true });
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    await waitFor(() => expect(screen.getByTestId('issue-row-CL-1')).toBeTruthy());

    expect(screen.queryByTestId('feedback-details-drawer')).toBeNull();
    fireEvent.click(screen.getByTestId('feedback-details-toggle'));
    expect(screen.getByTestId('feedback-details-drawer')).toBeTruthy();
    expect(screen.getByTestId('feedback-side-panel')).toBeTruthy();
    expect(screen.getByTestId('device-status-card')).toBeTruthy();
    expect(screen.getByTestId('feedback-side-progress')).toBeTruthy();
    expect(screen.queryByTestId('lease-panel')).toBeNull();

    fireEvent.click(screen.getByTestId('execution-details-toggle'));
    expect(screen.getByTestId('lease-panel')).toBeTruthy();
    expect(screen.getByTestId('report-actions')).toBeTruthy();
    expect(screen.getByTestId('report-comment')).toBeTruthy();
    expect(screen.getByTestId('report-progress')).toBeTruthy();
    expect(screen.getByTestId('report-ask')).toBeTruthy();
    expect(screen.getByTestId('report-close')).toBeTruthy();

    fireEvent.click(screen.getByTestId('feedback-details-close'));
    expect(screen.queryByTestId('feedback-details-drawer')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-202-4 · 应用卡片段
// ─────────────────────────────────────────────────────────────────────────────

describe('G-202-4 —— 发现 › 应用：已上架应用卡片 + 空态', () => {
  it('⭐⭐ 卡片含名称/目录/已上线/在线地址/打开链接；未上线不展示', async () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-apps'));
    await waitFor(() => expect(screen.getByTestId('discover-app-card-demo-app')).toBeTruthy());
    const card = screen.getByTestId('discover-app-card-demo-app');
    expect(card.textContent).toContain('演示应用');
    expect(card.textContent).toContain('apps/demo-app');
    expect(screen.getByTestId('discover-app-online-demo-app').textContent).toContain('已上线');
    expect(card.textContent).toContain('demo.example.com');
    const link = screen.getByTestId('discover-app-open-demo-app') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('https://demo.example.com/run');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.queryByTestId('discover-app-card-offline-app')).toBeNull();
  });

  it('⭐ 在线但缺地址的应用不显示「未上线」；缺 online 字段不算已上线', async () => {
    mockAll({
      apps: [
        { slug: 'no-url', name: '无地址应用', desc: '', projectUuid: 'p-3', online: true, url: '' },
        { slug: 'missing-online', name: '缺上线标记', desc: '', projectUuid: 'p-4', url: 'https://x.example.com' },
      ],
    });
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-apps'));
    await waitFor(() => expect(screen.getByTestId('discover-app-card-no-url')).toBeTruthy());
    const card = screen.getByTestId('discover-app-card-no-url');
    expect(card.textContent).toContain('暂无在线地址');
    expect(card.textContent).not.toContain('未上线');
    expect(screen.queryByTestId('discover-app-card-missing-online')).toBeNull();
  });

  it('⭐ 没有已上线应用时显示可读空态', async () => {
    mockAll({ apps: [APPS[1]] });
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-apps'));
    await waitFor(() => expect(screen.getByTestId('discover-apps-empty')).toBeTruthy());
    expect(screen.getByTestId('discover-apps-empty').textContent).toContain('还没有已上架的应用');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-202-5 · 源码守卫
// ─────────────────────────────────────────────────────────────────────────────

describe('G-202-5 —— 发现页不再内嵌市场 iframe；市场入口仍在预设库；应用取数走 accountFetch', () => {
  it('⭐⭐ DiscoverTab 不渲染市场 iframe，应用走 fetchPublicApps', () => {
    const src = sourceOf(join(WEB_SRC, 'apps', 'project', 'components', 'DiscoverTab.tsx'));
    expect(src).not.toContain('DdnHubMarketplaceView');
    expect(src).not.toContain('path="/marketplace"');
    expect(src).toContain('fetchPublicApps');
    expect(src).toContain('DiscoverAppsSegment');
  });

  it('⭐⭐ 内嵌市场入口仍保留在预设库（不误删）', () => {
    const launcher = sourceOf(
      join(WEB_SRC, 'features', 'preset-library', 'components', 'PresetDdnHubLauncher.tsx'),
    );
    expect(launcher).toContain('openDdnHubMarketplaceWindow');
  });

  it('⭐⭐ 公开应用取数唯一出口 accountFetch（/api/v1/public/apps）', () => {
    const api = sourceOf(join(WEB_SRC, 'apps', 'project', 'services', 'publicAppsApi.ts'));
    expect(api).toContain("from '../../../services/http/accountFetch'");
    expect(api).toContain('/api/v1/public/apps');
    expect(api).toContain('normalizePublicApp');
  });
});
