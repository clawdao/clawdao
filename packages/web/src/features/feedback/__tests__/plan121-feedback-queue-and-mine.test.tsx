/**
 * plan121-feedback-queue-and-mine.test.tsx —— v1.0.34 / plan 121 守卫
 *
 * 用户 2026-11-14 四张截图 + 批注：
 *   图3「把 **当前用户的反馈** 列表 mv 到「发现」-「反馈」页面 …你来合理设计」
 *   图4「用户等级阻碍了用户看到所有 反馈 列表吗？当前是系统管理员 admin，
 *        居然也看不到任何错误反馈信息」「等级不够无法认领，但是**不能不让看吧**」
 *
 * 五条契约：
 *   G1 「我的问题 / 我的贡献」在**「发现 › 反馈」页**里（页内二级分段「队列 / 我的」）；
 *   G2 设置页**不再**有「我的问题 / 我的贡献」（那页只剩隐私与数据）；
 *   G3 设备链路不可用 ⇒ **降级到公开只读队列**：看得见 + 认领禁用 + 人话说明；
 *   G4 公开队列也取不到 ⇒ 报**设备链路的原始人话**（不再是指向已删入口的死胡同）；
 *   G5 队列口径：「全部」传 `view=all`；「可认领」不传（默认口径不变）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import React from 'react';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  getDdnHubSessionToken: async () => 'user-jwt',
  accountBridgeService: {
    getSession: async () => ({ authToken: 'user-jwt', source: 'credentials' }),
  },
  ACCOUNT_SESSION_CHANGED_EVENT: 'clawdao:account-session-changed',
}));

import { FeedbackSegment } from '../components/FeedbackSegment';
import { FeedbackTab } from '@/components/SettingsPanel/FeedbackTab';
import projectReducer from '@/store/slices/project.slice';

function renderWithStore(ui: React.ReactElement) {
  const store = configureStore({ reducer: { project: projectReducer } });
  return render(<Provider store={store}>{ui}</Provider>);
}

/** 公开只读队列的响应（`/api/v1/public/issues` ⇒ 走 sidecar 代理）。 */
function publicQueueResponse(title = '公开反馈：界面卡住') {
  return {
    status: 200,
    body: JSON.stringify({
      status: 0,
      data: {
        items: [
          {
            publicNo: 'CL-9',
            type: 'bug',
            status: 'new',
            priority: 2,
            title,
            voteCount: 4,
            commentCount: 1,
          },
        ],
        pagination: { total: 1 },
      },
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case 'issue_agent_list':
        return { items: [], total: 0, limit: 20, offset: 0 };
      case 'issue_agent_status':
        return { paired: true, deviceName: 'mbp', leases: [] };
      case 'issue_agent_auto_pair':
        return { paired: true, alreadyPaired: true };
      case 'telemetry_status':
        return { clientId: 'x', alias: 'AB12', hasToken: false, uxOptIn: true, crashOptIn: true };
      case 'proxy_http_request':
        return publicQueueResponse();
      default:
        return {};
    }
  });
});

/**
 * ⭐⭐ plan 122 W5 —— 作用域口径已改（用户 2026-11-15 拍板）。
 *
 * 旧：`反馈队列` / `我的`（「我的」里面是「我的问题 + 我的贡献」—— 一个只读展示页）
 * 新：`ddn-hub 全部 issues` / `我的私有 issue` —— 后者是**可操作**的作用域
 *   （新建 / 托管 / 立即执行），因为「私有 issue 就是同一条 issue 加 visibility」。
 *
 * ⚠️ 「我的贡献 / 等级怎么提高」那一组（`MyIssuesSegment`）**没有删**，它仍在
 *   `features/feedback/components/MyIssuesSegment.tsx` 里，只是不再挂在作用域切换上；
 *   等级信息现在由门①「可认领（人）」的判据呈现（`issueGates.ts` + `IssueTable`）。
 */
describe('G1 —— 两个作用域（plan 123 用户口径：全部反馈 / 我的反馈）', () => {
  it('反馈页有「全部反馈 / 我的反馈」两个作用域', async () => {
    renderWithStore(<FeedbackSegment />);

    const scope = screen.getByTestId('feedback-scope-switch');
    expect(scope).toBeTruthy();
    expect(scope.textContent || '').toContain('全部反馈');
    expect(scope.textContent || '').toContain('我的反馈');

    // ⭐ v1.0.35 / plan 123：作用域说明条已删除（用户批注⑦）
    //   ⇒ 切到「我的反馈」后**不再有** `feedback-scope-note-*` 元素。
    fireEvent.click(screen.getByText('我的反馈'));
    await waitFor(() => expect(screen.queryByTestId('feedback-scope-note-mine')).toBeNull());
  });
});

describe('G2 —— 设置页不再放「我的问题」', () => {
  it('设置页只剩隐私与数据（体验改进计划 + 匿名标识）', async () => {
    renderWithStore(<FeedbackTab />);
    await waitFor(() => expect(screen.getByTestId('feedback-tab')).toBeTruthy());
    const text = document.body.textContent || '';
    expect(text).toContain('体验改进计划');
    expect(text).toContain('本机匿名标识');
    expect(text).not.toContain('我的问题');
    expect(text).not.toContain('我的贡献');
  });
});

describe('G3 —— 等级不够也要看得见（降级到公开只读）', () => {
  it('设备链路不可用 ⇒ 列表仍然有内容，认领禁用，且有人话说明', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'issue_agent_list') {
        throw new Error('修复终端未连接：登录亿检链账号后会自动连接');
      }
      if (command === 'proxy_http_request') return publicQueueResponse();
      if (command === 'issue_agent_status') return { paired: false, leases: [] };
      if (command === 'issue_agent_auto_pair') return { paired: true, alreadyPaired: true };
      return {};
    });

    renderWithStore(<FeedbackSegment />);

    await waitFor(() => expect(screen.getByText('公开反馈：界面卡住')).toBeTruthy());
    // 只读提示（人话）
    expect(document.body.textContent || '').toContain('当前是只读浏览');
    // 认领按钮禁用（公开列表没有 claimable ⇒ 一律不可认领）
    const claim = screen.getByTestId('claim-CL-9') as HTMLButtonElement;
    expect(claim.disabled).toBe(true);
  });

  it('⭐ 公开队列也取不到 ⇒ 报设备链路的原始人话（不是死胡同）', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'issue_agent_list') {
        throw new Error('修复终端未连接：登录亿检链账号后会自动连接');
      }
      if (command === 'proxy_http_request') return { status: 500, body: 'boom' };
      if (command === 'issue_agent_status') return { paired: false, leases: [] };
      if (command === 'issue_agent_auto_pair') return { paired: true, alreadyPaired: true };
      return {};
    });

    renderWithStore(<FeedbackSegment />);

    await waitFor(() => expect(screen.getByText('列表加载失败')).toBeTruthy());
    // ⭐ 断言**列表错误区**里的那一句（左栏的连接状态卡也会显示同一句 ⇒
    //   断言整页文本会「误判为通过」）。
    const listError = screen.getByText('列表加载失败').parentElement?.textContent || '';
    expect(listError).toContain('修复终端未连接');
    const text = document.body.textContent || '';
    // ⭐ 旧文案是死胡同（配对码输入框已在 plan 113 删除）⇒ 不许再出现
    expect(text).not.toContain('输入配对码');
  });
});

describe('G5 —— 队列口径', () => {
  it('「全部」⇒ 传 view=all（看得见全部反馈）', async () => {
    renderWithStore(<FeedbackSegment />);
    await waitFor(() => {
      const call = invoke.mock.calls.find(([command]) => command === 'issue_agent_list');
      expect(call).toBeTruthy();
      expect((call?.[1] as { view?: string } | undefined)?.view).toBe('all');
    });
  });

  it('「可认领」⇒ 不传 view（默认口径 = 抢单候选池，历史行为不变）', async () => {
    renderWithStore(<FeedbackSegment />);
    await waitFor(() => expect(screen.getByTestId('feedback-queue-view')).toBeTruthy());
    // ⚠️ 队列口径按钮的文案已从「可认领」改为「可领池」——
    //   「可认领」现在是**门①（人）**的标记，两个概念不许再共用一个词（Bug A 的温床）
    fireEvent.click(screen.getByText('可领池'));
    await waitFor(() => {
      const calls = invoke.mock.calls.filter(([command]) => command === 'issue_agent_list');
      const last = calls[calls.length - 1];
      expect((last?.[1] as { view?: string } | undefined)?.view).toBeUndefined();
    });
  });
});
