/**
 * `features/feedback/__tests__/plan123DiscoverUi.test.tsx` —— v1.0.35 / plan 123 的守卫
 *
 * ## 来源：用户 2026-11-16 的 5 张「发现」页截图批注（9 项）
 *
 * | 批注 | 问题 | 本守卫 |
 * |---|---|---|
 * | ① | 托管弹窗「指定执行人」读不到员工清单 | G33 |
 * | ② | 已登录却红条「需要登录 ddn-hub 账号」 | G34 |
 * | ③ | 发现页默认展开右侧栏 | G35 |
 * | ④ | 表格「交给 ClawDao」点了没反应 | G36 |
 * | ⑤ | 「当前会话任务」显示「修复中」但本机没在跑 | G37 |
 * | ⑥ | 「在会话中打开」只是一条提示 | G38 |
 * | ⑦ | 作用域说明都是设计说明 ⇒ 删除 | G39 |
 * | ⑧ | 说明改成按钮的 hover 帮助 | G40 |
 * | ⑨ | 页签改名 + 「我的反馈」不显示自动认领 | G41 |
 * | ⑩ | 创意页「认领」→「我来实现」 | G42 |
 *
 * ⚠️ **读源码的守卫先剥注释**（本仓踩过三次「正则匹配到注释里的示例 ⇒ 守卫恒绿」）。
 *
 * @module features/feedback/__tests__/plan123DiscoverUi
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '@/test-utils/stripSourceComments';

const invoke = vi.fn();
/** ⭐ 可切换：员工清单只在**桌面端**可读 ⇒ 测「读得到」时必须置 true。 */
let tauriMode = false;

vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => tauriMode,
}));
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  getDdnHubSessionToken: async () => 'user-jwt',
  // ⭐ plan 141 —— issueClient 的 401 会调 handleAuthFailure（本测试只钉
  //   「透传服务端人话 / 401 提示」语义，故做成空实现）。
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

import { IssueTable } from '../components/IssueTable';
import { ManageScheduleModal } from '../components/ManageScheduleModal';
import { FeedbackSegment } from '../components/FeedbackSegment';
import { IdeasSegment } from '../components/IdeasSegment';
import { DiscoverTab } from '@/apps/project/components/DiscoverTab';
import { resolveIssueGates } from '../issueGates';
import { describeLocalExecution } from '../dispatchState';
import {
  CEO_DRAFT_HANDOFF_KEY,
  buildIssueDraftText,
  consumeCeoDraftHandoff,
  openIssueInBoss,
} from '../openInBoss';
import { setManaged } from '@/services/issues/issueClient';
import projectReducer from '@/store/slices/project.slice';
import type { FeedbackIssue } from '../types';

const FEATURE_DIR = join(__dirname, '..');
const WEB_SRC = join(__dirname, '..', '..', '..');

/** ⭐ 创意页要 dispatch（建本地项目）⇒ 给它一个**最小 store**。 */
function renderWithStore(ui: React.ReactElement) {
  const store = configureStore({ reducer: { project: projectReducer } });
  return render(<Provider store={store}>{ui}</Provider>);
}

/** 去注释后的源码（读源码的守卫**必须**先剥注释）。 */
function sourceOf(path: string): string {
  return stripSourceComments(readFileSync(path, 'utf-8'));
}

function makeIssue(overrides: Partial<FeedbackIssue> = {}): FeedbackIssue {
  return {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'ready',
    priority: 1,
    title: '示例问题',
    votes: 3,
    comments: 2,
    ...overrides,
  };
}

/** 反馈页/创意页共用的命令桩。 */
function mockInvoke() {
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    switch (command) {
      case 'issue_agent_list':
        return { items: [], total: 0, limit: 20, offset: 0 };
      case 'issue_agent_status':
        return { paired: true, deviceName: 'mbp', leases: [] };
      case 'issue_agent_auto_pair':
        return { paired: true, alreadyPaired: true };
      case 'managed_issue_list':
        return { instanceId: 'cli-mac-1234abcd', daemon: { running: true }, items: [] };
      case 'employee_list':
        return [{ id: 'emp-1', name: '架构师·林' }];
      case 'proxy_http_request': {
        // ⭐ 代理请求要**按 URL 分派**（同一桩服务多个端点）：
        //   · `/api/v1/cms/...` ⇒ 创意列表（给一条，界面才有行内按钮）
        //   · `/api/v1/user/issues` ⇒ 我的反馈（空列表即可）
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
                    summary: '一个只做内容创作的人。',
                    likes: 10,
                    voteBaseCount: 2,
                    voteThreshold: 100,
                    status: 'published',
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
  tauriMode = false;
  invoke.mockReset();
  mockInvoke();
  try {
    window.localStorage.removeItem(CEO_DRAFT_HANDOFF_KEY);
  } catch {
    /* 忽略 */
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// G33 · 托管弹窗「指定执行人」读得到本机员工清单
// ─────────────────────────────────────────────────────────────────────────────

describe('G33 —— 「指定执行人」读得到本机员工清单（用户批注①）', () => {
  it('⭐⭐ orgId 取自 **`org.currentOrg`**（不是画布编辑器的 `orgEditor`）', () => {
    const src = sourceOf(join(FEATURE_DIR, 'components', 'FeedbackSegment.tsx'));
    // 旧实现读的是画布编辑器那一份 ⇒ 反馈页恒为 null ⇒ 下拉永远禁用
    expect(src, '不许再读 orgEditor.currentOrgId').not.toContain('orgEditor');
    expect(src).toContain('currentOrg');
  });

  it('⭐⭐ 弹窗在下拉里列出本机员工（不再是一句「读不到」）', async () => {
    tauriMode = true;
    render(
      <ManageScheduleModal
        open
        publicNo="CL-5"
        title="UI 需要调整处理"
        orgId="org-1"
        instanceId="cli-mac-1234abcd"
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    );
    await waitFor(() => {
      const select = screen.getByTestId('manage-assignee') as HTMLSelectElement;
      expect(select.disabled).toBe(false);
    });
    expect(screen.getByText('架构师·林')).toBeTruthy();
    // 「读不到本机员工清单」这句提示**不该**出现
    expect(screen.queryByTestId('manage-assignee-unavailable')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G34 · 403 不再谎报「需要登录」
// ─────────────────────────────────────────────────────────────────────────────

describe('G34 —— 托管失败**透传服务端的人话**（用户批注②）', () => {
  it('⭐⭐ 403 ⇒ 抛服务端那句原因（不是「需要登录 ddn-hub 账号」）', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'proxy_http_request') {
        return {
          status: 403,
          body: JSON.stringify({ status: 1, msg: '只有作者或已认领这条 issue 的人可以托管' }),
        };
      }
      return {};
    });
    await expect(setManaged('CL-5', { mgEnabled: true })).rejects.toThrow(
      '只有作者或已认领这条 issue 的人可以托管',
    );
    await expect(setManaged('CL-5', { mgEnabled: true })).rejects.not.toThrow('需要登录');
  });

  it('⭐ 401 ⇒ 仍然是「需要登录 ddn-hub 账号」（真·未登录）', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'proxy_http_request') {
        return { status: 401, body: JSON.stringify({ status: 1, msg: 'unauthorized' }) };
      }
      return {};
    });
    await expect(setManaged('CL-5', { mgEnabled: true })).rejects.toThrow('需要登录');
  });

  it('⭐ 本机实例注册失败的原因**不丢**（sidecar 已给，前端此前丢掉）', () => {
    const src = sourceOf(join(FEATURE_DIR, '..', 'task-center', 'useManagedIssues.ts'));
    expect(src).toContain('lastRegistrationError');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G35 · 发现页默认收起右栏
// ─────────────────────────────────────────────────────────────────────────────

describe('G35 —— 发现页**不默认**打开右侧栏（用户批注③）', () => {
  it('⭐⭐ 初始 `data-panel-open="false"` 且右栏不在 DOM 里', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const toggle = screen.getByTestId('discover-panel-toggle');
    expect(toggle.getAttribute('data-panel-open')).toBe('false');
    expect(screen.queryByTestId('discover-side-panel')).toBeNull();
  });

  it('⭐ 点开关仍能展开（收起 ≠ 禁用）', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-panel-toggle'));
    expect(screen.getByTestId('discover-side-panel')).toBeTruthy();
    expect(screen.getByTestId('discover-panel-toggle').getAttribute('data-panel-open')).toBe('true');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G36 · 托管门禁放宽 + 原因行内可见
// ─────────────────────────────────────────────────────────────────────────────

describe('G36 —— 「交给 ClawDao」点了有反应（用户批注④）', () => {
  it('⭐⭐ 门③**不再**被「ClawDao 能接」（type 白名单 / P0 官方专属）拦住', () => {
    const gates = resolveIssueGates({
      claimable: false,
      claimBlockedReason: 'P0 为官方专属，社区修复终端不可认领',
      humanClaimable: true,
    } as never);
    expect(gates.agent.verdict).toBe('no');
    // ⭐ 托管 = 「定向交给自己的机器」⇒ 不再被门②拦住
    expect(gates.manage.verdict).not.toBe('no');
  });

  it('⭐ 「我已认领」为 false 时才拦（且原因是人话）', () => {
    const gates = resolveIssueGates({ mine: false, claimable: true } as never);
    expect(gates.manage.verdict).toBe('no');
    expect(gates.manage.reason).toContain('认领');
  });

  it('⭐⭐ 行内写明原因（不再只靠 hover），且勾选框**可用**', () => {
    const issue = makeIssue({
      publicNo: 'CL-185',
      priority: 0,
      claimable: false,
      claimBlockedReason: 'P0 为官方专属，社区修复终端不可认领',
    });
    render(
      <IssueTable
        items={[issue]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
        onToggleManage={() => {}}
      />,
    );
    const toggle = screen.getByTestId('manage-toggle-CL-185') as HTMLInputElement;
    expect(toggle.disabled, 'P0 不该再把开关锁死').toBe(false);
    const reason = screen.getByTestId('manage-reason-CL-185');
    expect(reason.textContent || '').toContain('作者或已认领者可托管');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G37 · 服务端状态 vs 本机执行状态
// ─────────────────────────────────────────────────────────────────────────────

describe('G37 —— 「当前会话任务」把**服务端状态**与**本机执行**分开（用户批注⑤）', () => {
  it('⭐⭐ 本机没在跑 ⇒ 如实说「未交给 ClawDao 执行」，绝不拿服务端状态顶替', () => {
    expect(describeLocalExecution(null).label).toContain('未交给 ClawDao 执行');
    expect(describeLocalExecution({ status: 'running', percent: 40 }).label).toContain('本机执行中');
    expect(describeLocalExecution({ status: 'queued', queueReason: 'not_before' }).label).toContain(
      '排队中',
    );
    expect(describeLocalExecution({ status: 'done' }).label).toContain('本机已完成');
  });

  it('⭐⭐ 任务卡上**两行都有**：服务端状态 / 本机', () => {
    const src = sourceOf(join(FEATURE_DIR, 'components', 'FeedbackSidePanel.tsx'));
    // ⚠️ 判据必须**精确到标签**（'服务端状态' 这几个字在正文里也有 ⇒ 只匹配子串会漏过）
    expect(src).toContain('>服务端状态</span>');
    expect(src).toContain('>本机</span>');
    expect(src).toContain('bound-local-execution');
    // 旧写法：服务端状态与类型/优先级挤在同一行 ⇒ 看起来像「本机在修」
    expect(src).not.toMatch(/ISSUE_STATUS_META\[bound\.status\][\s\S]{0,400}进行中的任务/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G38 · 「在老板页打开」真的把内容带过去
// ─────────────────────────────────────────────────────────────────────────────

describe('G38 —— 「在老板页打开」= 复制内容 + 跳页（用户批注⑥）', () => {
  it('⭐⭐ 正文含编号与标题（`#CL-5` 可被会话引用）', () => {
    const text = buildIssueDraftText({
      publicNo: 'CL-5',
      title: 'UI 需要调整处理',
      bodyMd: '按钮点不动',
      type: 'bug',
      priority: 2,
    });
    expect(text).toContain('#CL-5');
    expect(text).toContain('UI 需要调整处理');
    expect(text).toContain('按钮点不动');
  });

  it('⭐⭐ 交接稿写入 ⇒ 事件派发 ⇒ 消费端能取到（且只取一次）', () => {
    const seen: string[] = [];
    const handler = () => seen.push('nav');
    window.addEventListener('clawdao-navigate-stage', handler);
    const result = openIssueInBoss({ publicNo: 'CL-5', title: 't' });
    window.removeEventListener('clawdao-navigate-stage', handler);
    expect(result.ok).toBe(true);
    expect(seen).toEqual(['nav']);
    expect(consumeCeoDraftHandoff()).toContain('#CL-5');
    // 读完即删 ⇒ 不会反复灌进输入框
    expect(consumeCeoDraftHandoff()).toBeNull();
  });

  it('⭐ 按钮文案与跳转事件对得上（不再是「在会话中打开」这句提示）', () => {
    const src = sourceOf(join(FEATURE_DIR, 'components', 'FeedbackSidePanel.tsx'));
    expect(src).toContain('在老板页打开');
    expect(src).not.toContain('在会话中打开');
  });

  it('⭐⭐ 老板页**会话 id 就绪后**才消费交接稿（否则会被会话切换冲掉）', () => {
    const src = sourceOf(join(WEB_SRC, 'stage', 'components', 'ceo-chat.tsx'));
    expect(src).toContain('consumeChatDraftHandoff');
    // ⚠️ 会话 id 未恢复 ⇒ 必须 return（草稿桶是 `__default__`，会被随后的切换覆盖）
    expect(src).toMatch(/if \(!activeSessionId\) return;[\s\S]{0,200}consumeChatDraftHandoff\(\)/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G39 / G40 · 设计说明删除 + 说明收进 hover
// ─────────────────────────────────────────────────────────────────────────────

describe('G39 —— 作用域说明**删掉**（用户批注⑦）', () => {
  it('⭐⭐ `ScopeNote.tsx` 文件已不存在（删而不藏）', () => {
    expect(existsSync(join(FEATURE_DIR, 'components', 'ScopeNote.tsx'))).toBe(false);
  });

  it('⭐⭐ 工作台不再渲染说明条', () => {
    const src = sourceOf(join(FEATURE_DIR, 'components', 'FeedbackWorkbench.tsx'));
    expect(src).not.toContain('ScopeNote');
    expect(src).not.toContain('feedback-scope-note');
  });
});

describe('G40 —— 「自动领一条」的说明**收进 hover**（用户批注⑧）', () => {
  it('⭐⭐ 页面上不再挂独立说明段落，说明在按钮的 `title` 里', () => {
    const src = sourceOf(join(FEATURE_DIR, 'components', 'FeedbackSegment.tsx'));
    expect(src).not.toContain('feedback-claim-vs-poll-note');
    expect(src).toContain('就点那一行右侧的「认领」');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G41 / G42 · 页签改名 + 创意页文案
// ─────────────────────────────────────────────────────────────────────────────

describe('G41 —— 页签改名 + 「我的反馈」不显示自动认领（用户批注⑨）', () => {
  it('⭐⭐ 页签是「全部反馈 / 我的反馈」', async () => {
    render(<FeedbackSegment />);
    const scope = screen.getByTestId('feedback-scope-switch');
    expect(scope.textContent || '').toContain('全部反馈');
    expect(scope.textContent || '').toContain('我的反馈');
    // 旧口径不许再出现在界面文案里
    expect(scope.textContent || '').not.toContain('ddn-hub');
    expect(scope.textContent || '').not.toContain('私有 issue');
  });

  it('⭐⭐ 「我的反馈」作用域**不显示**「让 ClawDao 自动领一条」', async () => {
    render(<FeedbackSegment />);
    expect(screen.getByTestId('feedback-poll-claim')).toBeTruthy();
    fireEvent.click(screen.getByText('我的反馈'));
    await waitFor(() => expect(screen.queryByTestId('feedback-poll-claim')).toBeNull());
  });
});

describe('G42 —— 创意页按钮文案「我来实现」（用户批注⑩）', () => {
  it('⭐⭐ 行内按钮是「我来实现」，不是「认领」', async () => {
    renderWithStore(<IdeasSegment />);
    await waitFor(() => expect(screen.getByText('我来实现')).toBeTruthy());
    expect(screen.queryByText('认领')).toBeNull();
  });
});
