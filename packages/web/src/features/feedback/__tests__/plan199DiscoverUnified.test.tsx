/**
 * features/feedback/__tests__/plan199DiscoverUnified.test.tsx —— v1.0.41 / plan 199 守卫
 *
 * | 守卫 | 断言 |
 * |---|---|
 * | G-199-1 | 发现页三段 = 创意 / 反馈 / 应用（plan 202 对齐 demo），默认创意，应用段内嵌官网市场 |
 * | G-199-2 | 创意 / 反馈详情按统一四段顺序渲染（进度 → 详情 → 时间线 → 行动），时间线条数与数据一致 |
 * | G-199-3 | `packages/web/src` 非测试源码（剥注释）不含「交给本机」 |
 * | G-199-4 | 反馈左栏默认不再铺开四块运维面板；执行细节展开后能力仍在；主区认领/交给 ClawDao/处理仍在 |
 * | G-199-5 | `progress` 缺失 / 非法时走旧字段兜底、不抛错；有 `progress` 时正确映射 |
 *
 * @module features/feedback/__tests__/plan199DiscoverUnified
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { listSourceFiles } from '@/test-utils/sourceFiles';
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
vi.mock('@/apps/marketplace/ddn-hub-marketplace', () => ({
  DdnHubMarketplaceView: () => <div data-testid="market-view" />,
}));
vi.mock('@/components/onboarding/GuideHelpButton', () => ({
  default: () => <div data-testid="guide-button" />,
}));
vi.mock('@/components/FileManager', () => ({
  default: () => <div data-testid="file-manager" />,
}));

import { DiscoverTab } from '@/apps/project/components/DiscoverTab';
import { FeedbackSegment } from '../components/FeedbackSegment';
import { FeedbackSidePanel } from '../components/FeedbackSidePanel';
import { IdeaProgressPanel, IssueProgressPanel } from '../components/IdeaProgressPanel';
import { SelectionPanel } from '../components/SelectionPanel';
import {
  extractIdeaProgress,
  fetchIdeas,
  fetchIdeaProgress,
  normalizeIdeaProgress,
} from '../ideasApi';
import type { FeedbackIdea, FeedbackIssue, IdeaProgress } from '../types';
import projectReducer from '@/store/slices/project.slice';

const WEB_SRC = join(__dirname, '..', '..', '..');
const FEATURE_DIR = join(__dirname, '..');

function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

const PROGRESS: IdeaProgress = {
  stage: 'ready',
  stageLabel: '可认领',
  votes: 12,
  threshold: 10,
  project: null,
  application: null,
  steps: [
    { id: 'voting', label: '投票', state: 'done' },
    { id: 'ready', label: '达标', state: 'current' },
    { id: 'reviewing', label: '审核', state: 'todo' },
    { id: 'claimed', label: '认领', state: 'todo' },
    { id: 'building', label: '实现', state: 'todo' },
    { id: 'online', label: '上线', state: 'todo' },
  ],
  timeline: [
    { at: '2026-12-01T02:00:00Z', type: 'vote', text: '收到 12 票支持' },
    { at: '2026-12-02T02:00:00Z', type: 'claim', text: '提交了实现申请' },
  ],
};

function makeIdea(overrides: Partial<FeedbackIdea> = {}): FeedbackIdea {
  return {
    id: '5',
    sourceId: '42',
    slug: 'demo-idea',
    categorySlug: 'office',
    title: '示例创意',
    summary: '一条只做内容创作的创意。',
    category: '办公',
    votes: 12,
    author: '张三',
    status: 'hit',
    progress: PROGRESS,
    ...overrides,
  };
}

function makeIssue(overrides: Partial<FeedbackIssue> = {}): FeedbackIssue {
  return {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'in_progress',
    priority: 1,
    title: '示例问题',
    bodyMd: '按钮点不动',
    humanClaimable: true,
    mine: true,
    claimable: true,
    canHost: true,
    ...overrides,
  };
}

function renderWithStore(ui: React.ReactElement) {
  const store = configureStore({ reducer: { project: projectReducer } });
  return render(<Provider store={store}>{ui}</Provider>);
}

function mockInvoke(issueItems: FeedbackIssue[] = []) {
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    switch (command) {
      case 'issue_agent_list':
        return { items: issueItems, total: issueItems.length, limit: 20, offset: 0 };
      case 'issue_agent_status':
        return { paired: true, deviceName: 'mbp', leases: [] };
      case 'issue_agent_auto_pair':
        return { paired: true, alreadyPaired: true };
      case 'managed_issue_list':
        return { instanceId: 'cli-mac-1234abcd', daemon: { running: true }, items: [] };
      case 'employee_list':
        return [{ id: 'emp-1', name: '架构师·林' }];
      case 'proxy_http_request': {
        const url = String((args as any)?.req?.url || '');
        if (url.includes('/api/v1/cms/')) {
          return {
            status: 200,
            body: JSON.stringify({
              status: 0,
              data: {
                items: [
                  {
                    publishedPostId: 5,
                    sourcePostId: 42,
                    title: '示例创意',
                    summary: '一条只做内容创作的创意。',
                    likes: 10,
                    voteBaseCount: 2,
                    voteThreshold: 10,
                    status: 'published',
                    progress: PROGRESS,
                  },
                ],
                total: 1,
              },
            }),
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
  mockInvoke();
});

// ─────────────────────────────────────────────────────────────────────────────
// G-199-1 · 三段保留 + 应用段仍渲染市场容器
// ─────────────────────────────────────────────────────────────────────────────

describe('G-199-1 —— 发现页三段与默认段（plan 202 对齐 demo 版式）', () => {
  it('⭐⭐ 分段顺序 创意 → 反馈 → 应用；默认创意；应用段内嵌官网市场（客户端内查看详情/安装）', async () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const segments = screen.getByTestId('discover-segments');
    const keys = Array.from(segments.querySelectorAll('button')).map(b => b.getAttribute('data-segment'));
    expect(keys).toEqual(['ideas', 'feedback', 'apps']);
    // 默认在「创意」段
    await waitFor(() => expect(screen.getByTestId('ideas-segment')).toBeTruthy());
    expect(screen.queryByTestId('market-view')).toBeNull();

    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    expect(screen.getByTestId('feedback-segment').getAttribute('data-layout')).toBe('discover');

    fireEvent.click(screen.getByTestId('discover-segment-apps'));
    expect(screen.getByTestId('discover-apps')).toBeTruthy();
    expect(screen.getByTestId('market-view')).toBeTruthy();

    // 源码守卫：应用段内嵌官网市场，已上架计数走公开市场资产接口（内嵌市场入口仍在预设库）
    const src = sourceOf(join(WEB_SRC, 'apps', 'project', 'components', 'DiscoverTab.tsx'));
    expect(src).toContain('fetchPublicMarketplaceAssets');
    expect(src).toContain('DiscoverAppsSegment');
    const appsSrc = sourceOf(join(WEB_SRC, 'apps', 'project', 'components', 'DiscoverAppsSegment.tsx'));
    expect(appsSrc).toContain('DdnHubMarketplaceView');
    expect(appsSrc).toContain('path="/marketplace"');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-199-2 · 创意 / 反馈详情四段骨架 + 时间线数据一致 + 行动按阶段
// ─────────────────────────────────────────────────────────────────────────────

describe('G-199-2 —— 创意详情统一四段（进度 → 详情 → 时间线 → 行动）', () => {
  it('⭐⭐ 四段按顺序出现；时间线条数与服务端数据一致；进度消费服务端字段', () => {
    const onAction = vi.fn();
    const idea = makeIdea();
    render(<SelectionPanel selection={{ kind: 'idea', idea }} onIdeaAction={onAction} />);

    const order = Array.from(document.querySelectorAll('[data-detail-section]')).map(el =>
      el.getAttribute('data-detail-section'),
    );
    expect(order).toEqual(['progress', 'content', 'timeline', 'action']);

    expect(screen.getByTestId('idea-progress-stage').textContent).toContain('可认领');
    expect(screen.getByTestId('idea-progress-votes').textContent).toContain('12');
    expect(screen.getByTestId('idea-progress-step-ready').getAttribute('data-state')).toBe('current');
    expect(screen.getAllByTestId('idea-progress-timeline-item')).toHaveLength(PROGRESS.timeline?.length || 0);
    expect(screen.getByTestId('idea-progress-timeline').textContent).toContain('收到 12 票支持');
    expect(screen.getByTestId('selection-panel-idea').textContent).toContain('一条只做内容创作的创意。');

    // 达标阶段 ⇒ 行动区按钮是「认领并交给 ClawDao 执行」，点它把动作交给上层（单一机制）
    const claimBtn = screen.getByTestId('idea-detail-action-claim');
    expect(claimBtn.textContent).toContain('认领并交给 ClawDao 执行');
    fireEvent.click(claimBtn);
    expect(onAction).toHaveBeenCalledWith('claim', idea);
  });

  it('⭐ 行动按服务端阶段变化（不重算阶段）：voting / building / offline', () => {
    const { rerender } = render(
      <SelectionPanel
        selection={{
          kind: 'idea',
          idea: makeIdea({ status: 'voting', progress: { ...PROGRESS, stage: 'voting', stageLabel: '投票中' } }),
        }}
        onIdeaAction={() => {}}
      />,
    );
    expect(screen.getByTestId('idea-detail-action-claim').textContent).toContain('我来实现');
    expect(screen.getByTestId('idea-detail-vote-link')).toBeTruthy();

    rerender(
      <SelectionPanel
        selection={{
          kind: 'idea',
          idea: makeIdea({ progress: { ...PROGRESS, stage: 'building', stageLabel: '实现中' } }),
        }}
        onIdeaAction={() => {}}
      />,
    );
    expect(screen.getByTestId('idea-action-executing')).toBeTruthy();
    expect(screen.getByTestId('idea-detail-action-view')).toBeTruthy();

    rerender(
      <SelectionPanel
        selection={{
          kind: 'idea',
          idea: makeIdea({ progress: { ...PROGRESS, stage: 'offline', stageLabel: '已下线' } }),
        }}
        onIdeaAction={() => {}}
      />,
    );
    expect(screen.getByTestId('idea-action-offline').textContent).toContain('已下线');
  });

  it('⭐⭐ 反馈详情同样按四段渲染，消费服务端 progress / project / timeline', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'issue_agent_detail') {
        return {
          issue: makeIssue(),
          context: {
            comments: [],
            similar: [],
            progress: {
              current: 2,
              total: 5,
              label: '修复中',
              steps: [
                { id: 'intake', label: '待分诊', state: 'done' },
                { id: 'ready', label: '已就绪', state: 'done' },
                { id: 'fixing', label: '修复中', state: 'current' },
                { id: 'verifying', label: '待验证', state: 'todo' },
                { id: 'done', label: '已完成', state: 'todo' },
              ],
            },
            project: { uuid: 'p-1', name: '示例项目', stage: 'active', tasksDone: 1, tasksTotal: 3 },
            timeline: [
              { at: '2026-12-01T00:00:00Z', type: 'comment', author: '修复者', text: '已定位到空指针' },
              { at: '2026-12-02T00:00:00Z', type: 'event', text: '进入修复中' },
            ],
          },
        };
      }
      return {};
    });

    render(<SelectionPanel selection={{ kind: 'issue', issue: makeIssue() }} />);

    await waitFor(() => expect(screen.getByTestId('issue-progress-step-fixing')).toBeTruthy());
    const order = Array.from(document.querySelectorAll('[data-detail-section]')).map(el =>
      el.getAttribute('data-detail-section'),
    );
    expect(order).toEqual(['progress', 'content', 'timeline', 'action']);
    expect(screen.getByTestId('issue-progress-project').textContent).toContain('示例项目');
    expect(screen.getByTestId('issue-progress-project').textContent).toContain('1/3');
    expect(screen.getAllByTestId('issue-timeline-item')).toHaveLength(2);
    expect(screen.getByTestId('issue-timeline').textContent).toContain('已定位到空指针');
    expect(screen.getByTestId('issue-action-hint').textContent).toContain('交给 ClawDao 执行');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-199-3 · 文案统一（源码守卫，剥注释）
// ─────────────────────────────────────────────────────────────────────────────

describe('G-199-3 —— 非测试源码不再出现「交给本机」', () => {
  it('⭐⭐ packages/web/src 非测试文本（剥注释）0 处「交给本机」', () => {
    const files = listSourceFiles(WEB_SRC, { includeTests: false });
    expect(files.length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const path of files) {
      const source = stripSourceComments(readFileSync(path, 'utf-8'));
      if (source.includes('交给本机')) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ 认领提示改用 ClawDao 执行口吻', () => {
    const src = sourceOf(join(FEATURE_DIR, 'manageClient.ts'));
    expect(src).toContain('已认领并交给 ClawDao 执行');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-199-4 · 反馈左栏简化（四块运维面板收起）+ 能力不丢
// ─────────────────────────────────────────────────────────────────────────────

describe('G-199-4 —— 反馈左栏简化：默认不再铺开四块运维面板，能力仍在', () => {
  const lease = {
    publicNo: 'CL-1',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimedAt: new Date().toISOString(),
    remainingMs: 60_000,
    leaseTokenMasked: '****7f3a',
  };

  function renderSidePanel() {
    return render(
      <FeedbackSidePanel
        status={{ paired: true, deviceName: 'mbp', leases: [lease] }}
        connection={'connected' as never}
        connectionError={null}
        onRetryConnection={() => {}}
        onReconnect={() => {}}
        onLogin={() => {}}
        onRefreshStatus={() => {}}
        bound={makeIssue()}
        onClearBound={() => {}}
        onOpenSession={() => {}}
        leaseRemainingMs={60_000}
        leaseExpired={false}
      />,
    );
  }

  it('⭐⭐ 默认收起：租约 / 回报表单 / 重型任务卡都不在默认视图；连接信息是紧凑 chip', () => {
    renderSidePanel();
    expect(screen.getByTestId('device-status-card').textContent).toContain('ClawDao 已连接');
    expect(screen.queryByTestId('bound-task-card')).toBeNull();
    expect(screen.queryByTestId('lease-panel')).toBeNull();
    expect(screen.queryByTestId('report-actions')).toBeNull();
    // 进度区仍清楚区分「服务端状态 / 本机」
    expect(screen.getByTestId('feedback-side-progress').textContent).toContain('服务端状态');
    expect(screen.getByTestId('bound-local-execution')).toBeTruthy();
    expect(screen.getByTestId('bound-open-session').textContent).toContain('在老板页打开');
    // 代发标注仍在（不谎报执行主体）
    expect(screen.getByTestId('report-actions-agent-badge').textContent).toContain('本机 ClawDao 代发');
  });

  it('⭐ 展开「执行细节」后租约与回报能力一个不少', () => {
    renderSidePanel();
    fireEvent.click(screen.getByTestId('execution-details-toggle'));
    expect(screen.getByTestId('lease-panel')).toBeTruthy();
    expect(screen.getByTestId('lease-heartbeat')).toBeTruthy();
    expect(screen.getByTestId('lease-release')).toBeTruthy();
    expect(screen.getByTestId('report-actions')).toBeTruthy();
    expect(screen.getByTestId('report-comment')).toBeTruthy();
    expect(screen.getByTestId('report-progress')).toBeTruthy();
    expect(screen.getByTestId('report-ask')).toBeTruthy();
    expect(screen.getByTestId('report-close')).toBeTruthy();
  });

  it('⭐⭐ 反馈主区仍保留认领 / 交给 ClawDao / 处理入口', async () => {
    mockInvoke([makeIssue({ publicNo: 'CL-9' })]);
    render(<FeedbackSegment />);
    await waitFor(() => expect(screen.getByTestId('claim-CL-9')).toBeTruthy());
    expect(screen.getByTestId('claim-CL-9').textContent).toContain('认领');
    expect(screen.getByTestId('manage-toggle-CL-9')).toBeTruthy();
    expect(screen.getByText('交给 ClawDao')).toBeTruthy();
    expect(screen.getByTestId('handle-CL-9')).toBeTruthy();
    // 左栏默认不铺开运维面板
    expect(screen.queryByTestId('lease-panel')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G-199-5 · progress 缺失 / 非法兜底（灰度期不崩）+ 正确映射
// ─────────────────────────────────────────────────────────────────────────────

describe('G-199-5 —— progress 缺失时走旧字段兜底、不抛错', () => {
  it('⭐⭐ normalizeIdeaProgress 对缺失 / 脏数据返回 null 或安全默认值', () => {
    expect(normalizeIdeaProgress(null)).toBeNull();
    expect(normalizeIdeaProgress(undefined)).toBeNull();
    expect(normalizeIdeaProgress('oops')).toBeNull();
    expect(normalizeIdeaProgress({ stage: '' })).toBeNull();
    const partial = normalizeIdeaProgress({
      stage: 'voting',
      steps: 'bad',
      timeline: [null, { at: '', text: 'no time' }, { at: '2026-12-01T00:00:00Z', text: '好事件' }],
    });
    expect(partial?.stage).toBe('voting');
    expect(partial?.steps).toEqual([]);
    expect(partial?.timeline).toHaveLength(1);
    expect(partial?.timeline?.[0].text).toBe('好事件');
  });

  it('⭐ 进度缺失 / 形状残缺时组件走旧字段兜底，不抛错', () => {
    render(<IdeaProgressPanel progress={null} fallback={{ votes: 3, status: 'voting', threshold: 10 }} />);
    expect(screen.getByTestId('idea-progress-fallback').textContent).toContain('3 票');
    expect(screen.getByTestId('idea-progress-fallback').textContent).toContain('投票中');

    // 只有 stage、缺 steps/timeline ⇒ 不崩（渲染空列表）
    render(<IdeaProgressPanel progress={{ stage: 'voting' } as IdeaProgress} />);
    expect(screen.getByTestId('idea-progress')).toBeTruthy();

    // 反馈进度缺失 ⇒ 状态兜底文案，不崩
    render(<IssueProgressPanel progress={null} fallbackStatus="修复中" />);
    expect(screen.getByTestId('issue-progress-fallback').textContent).toContain('修复中');
  });

  it('⭐⭐ fetchIdeaProgress 从公开详情映射服务端 progress；拿不到返回 null', async () => {
    invoke.mockImplementation(async (command: string, args?: unknown) => {
      const url = String((args as any)?.req?.url || '');
      if (command === 'proxy_http_request' && url.includes('/api/v1/cms/public/posts/5')) {
        return {
          status: 200,
          body: JSON.stringify({
            status: 0,
            data: {
              publishedPostId: 5,
              progress: {
                stage: 'building',
                stageLabel: '实现中',
                votes: 20,
                threshold: 10,
                project: { uuid: 'p-1', stage: 'active', tasksDone: 1, tasksTotal: 4 },
                application: { slug: 'demo', online: false, url: null, folder: null },
                steps: [{ id: 'building', label: '实现', state: 'current' }],
                timeline: [{ at: '2026-12-03T00:00:00Z', type: 'project', text: '项目已创建' }],
              },
            },
          }),
        };
      }
      return { status: 404, body: JSON.stringify({ status: 1, msg: 'not found' }) };
    });

    const progress = await fetchIdeaProgress({ postId: '5' });
    expect(progress?.stage).toBe('building');
    expect(progress?.project?.tasksTotal).toBe(4);
    expect(progress?.timeline).toHaveLength(1);

    expect(await fetchIdeaProgress({ postId: '404', slug: 'missing' })).toBeNull();
    expect(extractIdeaProgress(null)).toBeNull();
  });

  it('⭐ 列表映射保留服务端 progress 与阈值；老接口无 progress 时仍可渲染（null）', async () => {
    const result = await fetchIdeas();
    expect(result.items[0].progress?.stage).toBe('ready');
    expect(result.items[0].threshold).toBe(10);

    invoke.mockResolvedValue({
      status: 200,
      body: JSON.stringify({
        status: 0,
        data: {
          items: [{ publishedPostId: 9, sourcePostId: 90, title: '老接口创意', likes: 1, voteThreshold: 5 }],
          total: 1,
        },
      }),
    });
    const legacy = await fetchIdeas();
    expect(legacy.items[0].progress).toBeNull();
    expect(legacy.items[0].votes).toBe(1);
  });
});
