/**
 * features/feedback/__tests__/feedbackGuard.test.tsx —— 反馈工作台的守卫（plan 099 / §22 W-C · plan 113）
 *
 * ⭐ **行为级优先**；只有「前端不许持有令牌」这类**结构约束**才用源码扫描，
 *    且扫描走 **TypeScript AST**（注释与字符串在语法层根本不是节点 ⇒ 零误报零漏报；
 *    本仓踩过三次「正则匹配到注释里的示例 ⇒ 守卫恒绿」的坑，见 fix-38 的记录）。
 *
 * 守卫清单：
 * - G2 / G5：认领按钮的可用性**只由服务端给的 `claimable` 决定**（客户端不复制判据）；
 * - G3：不可认领时如实展示**服务端给的原因**；
 * - G4：崩溃摘要**只在认领态**出现；
 * - G6：渲染进程**拿不到**设备令牌 / 租约令牌明文；
 * - G7：「反馈 / 创意」是「发现」页内的分段，**不是**顶级导航项；
 * - ⭐ G8（plan 113 改写）：**界面里不得出现开发者契约** —— 接口路径 / 「接口对照」/
 *   「待新增」/ 「流程草图」/ 「下沉为反馈」/ 配对码输入框，一律不许出现在用户界面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore, getDefaultMiddleware } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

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
  accountBridgeService: { getSession: async () => null },
  ACCOUNT_SESSION_CHANGED_EVENT: 'clawdao:account-session-changed',
}));
vi.mock('@/apps/marketplace/ddn-hub-marketplace', () => ({
  DdnHubMarketplaceView: () => <div data-testid="market-view" />,
}));
vi.mock('@/components/onboarding/GuideHelpButton', () => ({
  default: () => <div data-testid="guide-button" />,
}));
/**
 * ⭐ FileManager 是重组件且**依赖 redux 的 file / settings slice** ——
 *   发现页右栏会懒加载它 ⇒ 测试里必须打桩，否则本文件那个只有 project slice 的
 *   最小 store 会把渲染炸掉（这不是被测行为）。
 */
vi.mock('@/components/FileManager', () => ({
  default: () => <div data-testid="file-manager" />,
}));

import { IssueTable } from '../components/IssueTable';
import { IssueDrawer } from '../components/IssueDrawer';
import { FeedbackSegment } from '../components/FeedbackSegment';
import { IdeasSegment } from '../components/IdeasSegment';
import { DiscoverTab } from '@/apps/project/components/DiscoverTab';
import projectReducer from '@/store/slices/project.slice';
import taskQueueReducer from '@/store/slices/taskQueue.slice';
import { CEO_DRAFT_HANDOFF_KEY } from '@/hooks/useChatDraft';
import { getIdeaExecutionMode, setIdeaExecutionMode } from '../ideaExecution';
import type { FeedbackIssue } from '../types';

/** ⭐ 创意页要 dispatch（建本地项目）⇒ 测试里给它一个**最小 store**。 */
function renderWithStore(ui: React.ReactElement) {
  const store = configureStore({ reducer: { project: projectReducer } });
  return render(<Provider store={store}>{ui}</Provider>);
}

const FEATURE_DIR = join(__dirname, '..');
const WEB_SRC = join(__dirname, '..', '..', '..');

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

/**
 * 命令桩：让两个页面都能正常渲染（不画假数据的前提是服务端返回空集合）。
 *
 * ⭐ 提到模块作用域：plan 117 的新守卫（G14~G16）也要用它。
 */
function mockInvoke() {
  invoke.mockImplementation(async (command: string) => {
    switch (command) {
      case 'issue_agent_list':
        return { items: [], total: 0, limit: 20, offset: 0 };
      case 'issue_agent_status':
        return { paired: true, deviceName: 'mbp', leases: [] };
      case 'issue_agent_auto_pair':
        return { paired: true, alreadyPaired: true };
      case 'proxy_http_request':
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
      default:
        return {};
    }
  });
}

/**
 * ⭐⭐ plan 122 W5 —— **G2 / G5 的口径已按「三道门」重写**。
 *
 * 旧断言：「认领按钮只由服务端 `claimable` 决定」。
 * ⚠️ 那条口径本身就是 **Bug A**：`claimable` 是 **agent 判据**（type 白名单），
 *   而人侧 `canClaim` **全程不看 type** ⇒ 用它决定人的认领按钮 = 把 agent 判据当人的判据。
 *
 * ⇒ 新口径：
 * - 门① **可认领（人）** 只由服务端 `humanClaimable` 决定（**与 type 无关**）；
 * - 门② **ClawDao 能接** 只由服务端 `claimable` 决定；
 * - 两者**分别渲染**，**绝不**合并成一个「不可认领」。
 */
describe('G2 / G5 —— 三道门分别渲染：认领按钮只看门①（人），不看 agent 判据', () => {
  it('⭐⭐ 门① = 不可以 ⇒ 认领按钮禁用（哪怕门② 说 ClawDao 能接）', () => {
    render(
      <IssueTable
        items={[ makeIssue({ humanClaimable: false, claimable: true }) ]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
      />,
    );
    const button = screen.getByTestId('claim-CL-1') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('title')).toContain('等级');
  });

  it('⭐⭐⭐ 门① = 可以 但门② = 不可以 ⇒ **认领按钮仍可用**（Bug A 回归守卫）', () => {
    // 这正是 `type='feedback'` 的形态：人可认领（等级够）但 ClawDao 不接此类
    render(
      <IssueTable
        items={[
          makeIssue({
            type: 'feedback',
            humanClaimable: true,
            claimable: false,
            claimBlockedReason: '类型「反馈」不在 agent 可认领范围内',
          }),
        ]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
      />,
    );
    const claim = screen.getByTestId('claim-CL-1') as HTMLButtonElement;
    expect(claim.disabled).toBe(false);
    // 门② 如实标「ClawDao 不接此类」—— **但不影响门①**
    const agentGate = screen.getByTestId('gate-agent-CL-1');
    expect(agentGate.getAttribute('data-verdict')).toBe('no');
    expect(agentGate.textContent).toContain('不在 agent 可认领范围内');
    const humanGate = screen.getByTestId('gate-human-CL-1');
    expect(humanGate.getAttribute('data-verdict')).toBe('yes');
  });

  it('⭐ 两套判据**独立**：门① yes + 门② yes 是最常见形态', () => {
    render(
      <IssueTable
        items={[ makeIssue({ humanClaimable: true, claimable: true }) ]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
      />,
    );
    expect((screen.getByTestId('claim-CL-1') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('gate-human-CL-1').getAttribute('data-verdict')).toBe('yes');
    expect(screen.getByTestId('gate-agent-CL-1').getAttribute('data-verdict')).toBe('yes');
  });

  it('⭐⭐ 服务端没给门①（降级只读）⇒ 显示「以服务端为准」，**不拿 agent 判据顶替**', () => {
    render(
      <IssueTable
        items={[ makeIssue({ claimable: false, claimBlockedReason: '未连接修复终端' }) ]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
      />,
    );
    const humanGate = screen.getByTestId('gate-human-CL-1');
    expect(humanGate.getAttribute('data-verdict')).toBe('unknown');
    expect(humanGate.textContent).toContain('以服务端为准');
    expect((screen.getByTestId('claim-CL-1') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('G3 —— 不可认领时如实展示服务端给的原因', () => {
  it('认领态把服务端返回的原因显示出来', () => {
    render(
      <IssueDrawer
        open
        onClose={() => {}}
        issue={ makeIssue() }
        mode="claim"
        claimError="状态为「修复中」，需先流转到「已就绪」"
        onConfirmClaim={() => {}}
        onBackToDetail={() => {}}
      />,
    );
    expect(screen.getByText('状态为「修复中」，需先流转到「已就绪」')).toBeTruthy();
  });
});

describe('G4 —— 崩溃摘要只在认领态出现', () => {
  const context = {
    comments: [],
    similar: [],
    crash: { signal: 'SIGSEGV', fingerprint: 'a1f3c9d2' },
    task: { uuid: 'task-1' },
  };

  it('详情态不渲染崩溃摘要', () => {
    render(
      <IssueDrawer
        open
        onClose={() => {}}
        issue={ makeIssue({ type: 'crash' }) }
        detailContext={ context }
        mode="detail"
        onConfirmClaim={() => {}}
      />,
    );
    expect(screen.queryByText('SIGSEGV')).toBeNull();
    expect(screen.queryByText('a1f3c9d2')).toBeNull();
  });

  it('认领态渲染崩溃摘要', () => {
    render(
      <IssueDrawer
        open
        onClose={() => {}}
        issue={ makeIssue({ type: 'crash' }) }
        claimContext={ context }
        mode="claim"
        onConfirmClaim={() => {}}
        onBackToDetail={() => {}}
      />,
    );
    expect(screen.getByText('SIGSEGV')).toBeTruthy();
  });
});

describe('⭐ G8（plan 113）—— 界面里不得出现开发者契约', () => {
  const FORBIDDEN = [
    '/api/v1/',        // 接口路径
    '接口对照',        // 契约表标题
    '待新增',          // 开发期状态标记
    '流程草图',        // 流程说明
    '下沉为反馈',      // 已取消的链路
    '配对码',          // 后台才该出现的东西
  ];

  it('反馈页：界面文本里没有接口路径 / 契约表 / 流程条 / 配对码', async () => {
    mockInvoke();
    render(<FeedbackSegment />);
    const text = document.body.textContent || '';
    for (const word of FORBIDDEN) {
      expect(text).not.toContain(word);
    }
  });

  it('反馈页：**没有配对码输入框**，改成「登录后自动连接」', async () => {
    mockInvoke();
    render(<FeedbackSegment />);
    expect(screen.queryByPlaceholderText('配对码')).toBeNull();
    expect(screen.getByTestId('device-status-card')).toBeTruthy();
  });

  it('创意页：没有流程草图 / 「下沉为反馈」禁用按钮，操作是「认领」', async () => {
    mockInvoke();
    renderWithStore(<IdeasSegment />);
    await screen.findByTestId('idea-table');
    const text = document.body.textContent || '';
    for (const word of FORBIDDEN) {
      expect(text).not.toContain(word);
    }
    expect(screen.getByTestId('idea-claim-5')).toBeTruthy();
  });

  it('⭐ 源码里不再有接口对照表组件（契约归 plan / README）', () => {
    const files = listSourceFiles(FEATURE_DIR, { includeTests: false });
    const offenders: string[] = [];
    for (const path of files) {
      // ⚠️ 读源码的守卫**必须先剥注释** —— 否则「这里曾经有过契约表」这种
      //   说明性注释会被当成代码 ⇒ 守卫恒绿、变异直接漏过（本仓踩过两次）。
      const source = stripSourceComments(readFileSync(path, 'utf-8'));
      if (/ContractTable|AGENT_CONTRACT|ISSUE_FLOW_STEPS/.test(source)) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});

describe('G7 —— 反馈 / 创意是「发现」页内的分段，不是顶级导航', () => {
  it('发现页有 创意 / 应用 / 反馈 三个分段', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    expect(screen.getByTestId('discover-segment-apps')).toBeTruthy();
    expect(screen.getByTestId('discover-segment-feedback')).toBeTruthy();
    expect(screen.getByTestId('discover-segment-ideas')).toBeTruthy();
  });

  it('切到「反馈」段渲染反馈工作台，切到「创意」段渲染创意页', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    expect(screen.getByTestId('feedback-segment')).toBeTruthy();
    fireEvent.click(screen.getByTestId('discover-segment-ideas'));
    expect(screen.getByTestId('ideas-segment')).toBeTruthy();
  });

  it('⭐ 顶级导航（App.tsx 的侧栏）里**没有** 反馈 / 创意 两项', () => {
    const source = readFileSync(join(WEB_SRC, 'App.tsx'), 'utf-8');
    const file = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const navKeys: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        for (const prop of node.properties) {
          if (!ts.isPropertyAssignment(prop) || prop.name.getText(file) !== 'key') continue;
          const value = prop.initializer;
          const literal = ts.isAsExpression(value) ? value.expression : value;
          if (ts.isStringLiteral(literal)) navKeys.push(literal.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(navKeys.length).toBeGreaterThan(0);
    expect(navKeys).not.toContain('feedback');
    expect(navKeys).not.toContain('ideas');
  });
});

describe('G6 —— 渲染进程拿不到令牌明文', () => {
  it('⭐ 前端源码里**没有** deviceToken / leaseToken 的属性访问', () => {
    const files = listSourceFiles(FEATURE_DIR, { includeTests: false });
    expect(files.length).toBeGreaterThan(5);

    const offenders: string[] = [];
    for (const path of files) {
      const source = readFileSync(path, 'utf-8');
      const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAccessExpression(node) && node.name.text) {
          if (node.name.text === 'deviceToken' || node.name.text === 'leaseToken') {
            offenders.push(`${path}: ${node.name.text}`);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐ sidecar **命令函数**的返回值里不含 leaseToken / deviceToken 明文', () => {
    const path = join(WEB_SRC, '..', '..', 'clawdao', 'src', 'server', 'commands', 'issue-agent.ts');
    const source = readFileSync(path, 'utf-8');
    const file = ts.createSourceFile('issue-agent.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const offenders: string[] = [];
    const visit = (node: ts.Node) => {
      // ⭐ 只看**命令函数**（`issueAgent*`）：sidecar 内部辅助函数（如 requireLease）
      //   本来就要拿到租约令牌 —— 它不出命令返回值就没事。
      if (ts.isFunctionDeclaration(node) && node.name?.text.startsWith('issueAgent')) {
        const scan = (inner: ts.Node) => {
          // ⭐ 只看**返回语句**里的对象字面量：
          //   sidecar 内部辅助（如 saveCredentials 的入参）本来就要写令牌，
          //   真正要禁的是「令牌从命令返回值流出去」。
          if (ts.isReturnStatement(inner) && inner.expression) {
            const walk = (target: ts.Node) => {
              if (ts.isObjectLiteralExpression(target)) {
                for (const prop of target.properties) {
                  if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
                    if (prop.name.text === 'leaseToken' || prop.name.text === 'deviceToken') {
                      offenders.push(`${node.name?.text}: ${prop.name.text}`);
                    }
                  }
                }
              }
              ts.forEachChild(target, walk);
            };
            walk(inner.expression);
          }
          ts.forEachChild(inner, scan);
        };
        scan(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(offenders).toEqual([]);
  });
});

/**
 * ⭐⭐ plan 117（用户 2026-11-13 桌面端截图批注）—— 三条新守卫
 *
 * - **G14**：分段顺序 = **创意 › 应用 › 反馈**，且用**箭头**分隔
 *   （原顺序「市场 / 反馈 / 创意」；用户原话：「顺序改成：创意 > 应用 > 反馈，
 *   样式使用箭头的方式」—— 语义是闭环：有了创意产生应用，应用产生反馈，反馈改进应用）。
 * - **G15**：发现页**右侧栏**存在（文件 / 内容 两个页签），且**点列表行在右栏「内容」里打开**。
 * - **G16**：**错误只显示人话** —— 界面里不得出现 `[tauri/web]` / `{"error":…}` / `HTTP 4xx`
 *   这种「程序错误」串（用户原话：「直接显示错误消息就行了，不要把 json 数据都输出来吧」）。
 */
describe('⭐ G14 —— 发现页分段顺序（plan 202 对齐 demo：创意 ｜ 反馈 ｜ 应用 胶囊页签）', () => {
  it('三段的 DOM 顺序就是 创意 → 反馈 → 应用', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const segments = screen.getByTestId('discover-segments');
    const keys = Array.from(segments.querySelectorAll('button')).map(node => node.getAttribute('data-segment'));
    expect(keys).toEqual(['ideas', 'feedback', 'apps']);
    const texts = Array.from(segments.querySelectorAll('button')).map(node => node.textContent || '');
    expect(texts[0]).toContain('创意');
    expect(texts[1]).toContain('反馈');
    expect(texts[2]).toContain('应用');
  });

  it('⭐ 胶囊页签不再用箭头分隔（旧箭头分隔符已移除）', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const segments = screen.getByTestId('discover-segments');
    expect(segments.querySelectorAll('[data-testid="discover-segment-separator"]')).toHaveLength(0);
  });

  it('切段仍然能切到反馈 / 创意工作台 / 内嵌应用市场', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    fireEvent.click(screen.getByTestId('discover-segment-feedback'));
    expect(screen.getByTestId('feedback-segment')).toBeTruthy();
    fireEvent.click(screen.getByTestId('discover-segment-ideas'));
    expect(screen.getByTestId('ideas-segment')).toBeTruthy();
    fireEvent.click(screen.getByTestId('discover-segment-apps'));
    expect(screen.getByTestId('discover-apps')).toBeTruthy();
  });
});

describe('⭐ G15 —— 发现页有右侧栏（文件 / 内容），点列表行在「内容」里打开', () => {
  it('右栏存在，且有「文件」「内容」两个页签', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    // ⭐ v1.0.35 / plan 123：默认**收起**（用户批注③）⇒ 先展开再断言
    fireEvent.click(screen.getByTestId('discover-panel-toggle'));
    expect(screen.getByTestId('discover-side-panel')).toBeTruthy();
    expect(screen.getByTestId('discover-panel-tab-files')).toBeTruthy();
    expect(screen.getByTestId('discover-panel-tab-content')).toBeTruthy();
  });

  it('⭐ 点创意标题 ⇒ 右栏「内容」页签打开这条创意（plan 202：右栏需先手动展开；详情另在右常驻面板）', async () => {
    mockInvoke();
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    // ⭐ plan 202：默认段已是「创意」；右栏默认收起，先展开右栏再验证「内容」页签同步
    fireEvent.click(screen.getByTestId('discover-panel-toggle'));
    await screen.findByTestId('idea-table');
    fireEvent.click(screen.getByTestId('idea-open-5'));
    const sidePanel = screen.getByTestId('discover-side-panel');
    const panel = within(await within(sidePanel).findByTestId('selection-panel-idea'));
    expect(panel.getByText('示例创意')).toBeTruthy();
    expect(panel.getByText('一个只做内容创作的人。')).toBeTruthy();
  });

  it('右栏可以收起 / 展开', () => {
    renderWithStore(<DiscoverTab onInstall={() => {}} />);
    const toggle = screen.getByTestId('discover-panel-toggle');
    // ⭐ v1.0.35 / plan 123：默认收起（用户批注③）
    expect(toggle.getAttribute('data-panel-open')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('discover-side-panel')).toBeTruthy();
    fireEvent.click(screen.getByTestId('discover-panel-toggle'));
    expect(screen.queryByTestId('discover-side-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('discover-panel-toggle'));
    expect(screen.getByTestId('discover-side-panel')).toBeTruthy();
  });
});

describe('⭐ G16 —— 错误只显示人话，不甩 JSON 给用户', () => {
  it('⭐ 列表加载失败 ⇒ 界面里只有服务端那句人话', async () => {
    const raw =
      '[tauri/web] Command "issue_agent_list" failed: HTTP 400 — {"error":"设备未配对：请先在「发现 → 反馈」里输入配对码"}';
    invoke.mockImplementation(async (command: string) => {
      if (command === 'issue_agent_list' || command === 'issue_agent_auto_pair') {
        throw new Error(raw);
      }
      if (command === 'issue_agent_status') return { paired: false, leases: [] };
      return {};
    });

    render(<FeedbackSegment />);
    await screen.findByText('设备未配对：请先在「发现 → 反馈」里输入配对码');

    const text = document.body.textContent || '';
    expect(text).not.toContain('[tauri/web]');
    expect(text).not.toContain('{"error"');
    expect(text).not.toContain('HTTP 400');
  });
});

describe('⭐ 创意认领申请闭环（票数未达标可申请、平台审批可见）', () => {
  /** 按 URL 路由代理响应，让列表 / 我的申请 / 直接认领 / 提交申请各回各的。 */
  const stubProxy = (handlers: {
    mine?: unknown;
    claim?: unknown;
    claimRequest?: unknown;
  }) => {
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === 'home_directory') return '/Users/tester';
      if (command !== 'proxy_http_request') return {};
      const url = String(args?.req?.url || '');
      const body = (payload: unknown) => ({
        status: 200,
        body: JSON.stringify({ status: 0, data: payload }),
      });
      if (url.includes('post-implementation-applications/mine')) {
        return body(handlers.mine ?? { items: [], total: 0 });
      }
      if (url.endsWith('/claim-request')) {
        return handlers.claimRequest ?? body({ id: 9, postId: 42, status: 'pending' });
      }
      if (url.endsWith('/claim')) {
        return handlers.claim ?? body({
          application: { id: 1 },
          project: { uuid: 'proj-1', name: '示例创意' },
        });
      }
      if (url.includes('/public/categories')) return body({ items: [] });
      return body({
        items: [
          {
            publishedPostId: 5,
            sourcePostId: 42,
            title: '示例创意',
            summary: '一个只做内容创作的人。',
            likes: 1,
            voteBaseCount: 0,
            voteThreshold: 50,
            status: 'published',
          },
        ],
        total: 1,
      });
    });
  };

  beforeEach(() => {
    stubProxy({});
  });

  it('★ 抽屉里同时有「我来实现」与「提交认领申请」入口', async () => {
    renderWithStore(<IdeasSegment />);
    fireEvent.click(await screen.findByTestId('idea-claim-5'));
    expect(screen.getByText('提交认领申请')).toBeTruthy();
    expect(screen.getByText(/票数未达标时可提交认领申请，由平台审批认领/)).toBeTruthy();
  });

  it('★ 票数未达标 422 后给出「改为提交认领申请」按钮，点了打 /claim-request', async () => {
    stubProxy({
      claim: {
        status: 422,
        body: JSON.stringify({
          status: 1,
          msg: '票数未达标（1/50），无法直接认领。可提交申请，由平台审批认领',
        }),
      },
    });
    renderWithStore(<IdeasSegment />);
    fireEvent.click(await screen.findByTestId('idea-claim-5'));
    fireEvent.change(screen.getByTestId('idea-claim-plan'), {
      target: { value: '先做最小可用版本' },
    });
    fireEvent.click(screen.getByTestId('idea-claim-confirm'));

    expect(await screen.findByTestId('idea-claim-approval-fallback')).toBeTruthy();
    expect(screen.getByText(/票数未达标（1\/50）/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('idea-claim-approval-fallback'));
    await waitFor(() => {
      const call = invoke.mock.calls.find(
        ([cmd, payload]: any[]) =>
          cmd === 'proxy_http_request' && String(payload?.req?.url || '').endsWith('/42/claim-request'),
      );
      expect(call).toBeTruthy();
      expect(call[1].req.bodyJson).toEqual({ plan: '先做最小可用版本' });
    });
  });

  it('★ 已有待审批申请时显示「审批中」且不允许重复提交', async () => {
    stubProxy({
      mine: { items: [ { id: 9, postId: 42, status: 'pending', claimMode: 'approval' } ], total: 1 },
    });
    renderWithStore(<IdeasSegment />);
    expect(await screen.findByTestId('idea-application-5')).toBeTruthy();
    expect(screen.getByText('审批中')).toBeTruthy();

    fireEvent.click(screen.getByTestId('idea-claim-5'));
    expect(screen.queryByTestId('idea-claim-request')).toBeNull();
    expect(screen.getByTestId('idea-application-status').textContent).toContain('等待平台审批');
  });

  it('★ 被驳回时展示驳回原因，且允许重新提交申请', async () => {
    stubProxy({
      mine: {
        items: [
          {
            id: 9,
            postId: 42,
            status: 'rejected',
            claimMode: 'approval',
            reviewRemark: '方案不够具体，请补充交付物',
          },
        ],
        total: 1,
      },
    });
    renderWithStore(<IdeasSegment />);
    expect(await screen.findByText('已驳回')).toBeTruthy();

    fireEvent.click(screen.getByTestId('idea-claim-5'));
    expect(screen.getByTestId('idea-application-status').textContent).toContain('方案不够具体');
    expect(screen.getByTestId('idea-claim-request')).toBeTruthy();
  });
});

describe('⭐⭐ 创意审批通过后的执行闭环（对齐「反馈」的执行方式）', () => {
  const stubProxy = (mine: unknown) => {
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === 'home_directory') return '/Users/tester';
      if (command !== 'proxy_http_request') return {};
      const url = String(args?.req?.url || '');
      const body = (payload: unknown) => ({
        status: 200,
        body: JSON.stringify({ status: 0, data: payload }),
      });
      if (url.includes('post-implementation-applications/mine')) return body(mine);
      if (url.includes('/public/categories')) return body({ items: [] });
      // ⭐ 真实详情端点按 publishedPostId 取，正文在 renderInput.content
      if (url.includes('/public/posts/5')) {
        return body({
          publishedPostId: 5,
          sourcePostId: 42,
          renderInput: {
            title: '示例创意',
            content: '## 一、背景与问题\n完整创意正文：一句话变一篇文章，自动配封面插图。',
          },
        });
      }
      return body({
        items: [
          {
            publishedPostId: 5,
            sourcePostId: 42,
            title: '示例创意',
            summary: '一个只做内容创作的人。',
            slug: '001-ai',
            categorySlug: 'office',
            likes: 1,
            voteBaseCount: 0,
            voteThreshold: 50,
            status: 'published',
          },
        ],
        total: 1,
      });
    });
  };

  const acceptedMine = {
    items: [
      {
        id: 9,
        postId: 42,
        status: 'accepted',
        claimMode: 'approval',
        plan: '先做选题与排版',
        projectUuid: 'proj-9',
      },
    ],
    total: 1,
  };

  function renderWithTaskStore() {
    const dispatched: any[] = [];
    const store = configureStore({
      reducer: { project: projectReducer, taskQueue: taskQueueReducer },
      middleware: getDefaultMiddleware => getDefaultMiddleware().concat(() => next => action => {
        dispatched.push(action);
        return next(action);
      }),
    });
    const view = render(<Provider store={store}><IdeasSegment /></Provider>);
    return { dispatched, store, ...view };
  }

  const enqueuedTasks = (dispatched: any[]) =>
    dispatched.filter(action => action.type === 'taskQueue/enqueue/fulfilled');

  beforeEach(() => {
    invoke.mockReset();
    window.localStorage.clear();
    window.localStorage.setItem('ddnHubAccountBaseUrl', 'https://limschain.com');
    stubProxy(acceptedMine);
  });

  it('★ 自动模式：审批通过 ⇒ 自动建应用 + 写 docs/创意方案.md + 派无人值守任务', async () => {
    expect(getIdeaExecutionMode()).toBe('auto');
    const { dispatched } = renderWithTaskStore();

    await waitFor(() => {
      expect(enqueuedTasks(dispatched)).toHaveLength(1);
    });
    const task = enqueuedTasks(dispatched)[0].payload;
    expect(task.params.ideaExecution.remoteProjectUuid).toBe('proj-9');
    expect(task.params.ideaExecution.applicationId).toBe(9);
    expect(task.runtimePrefs.alwaysApprove).toBe(true);
    expect(task.content).toContain('docs/创意方案.md');

    const spec = invoke.mock.calls.find(
      call => call[0] === 'write_text_file' && (call[1] as { path?: string })?.path === 'docs/创意方案.md',
    );
    const specContent = String((spec?.[1] as { content?: string })?.content || '');
    expect(specContent).toContain('先做选题与排版');
    expect(specContent).toContain('完整创意正文：一句话变一篇文章，自动配封面插图');
    expect(specContent).not.toContain('详情接口未提供正文');
    expect(specContent).toContain('https://limschain.com/ideas/office/001-ai');
    expect(await screen.findByTestId('idea-execution-notice')).toBeTruthy();

    // 重复轮询不会二次派工
    expect(enqueuedTasks(dispatched)).toHaveLength(1);
  });

  it('★ 拿不到创意正文 ⇒ 不建应用、不派工，并给出明确错误（绝不拿简介冒充正文）', async () => {
    // 用真实应用列表 + 404 详情，模拟正文接口故障
    stubProxy(acceptedMine);
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command: string, args?: any) => {
      const url = String(args?.req?.url || '');
      if (command === 'proxy_http_request' && url.includes('/public/posts/')) {
        return { status: 404, body: JSON.stringify({ status: 1, msg: 'not found' }) };
      }
      return original(command, args);
    });
    const toasts: string[] = [];
    const onToast = (event: Event) => {
      toasts.push(String((event as CustomEvent<{ message?: string }>).detail?.message || ''));
    };
    window.addEventListener('app:showToast', onToast);

    const { dispatched } = renderWithTaskStore();
    await waitFor(() => expect(toasts.some(text => text.includes('未能获取创意正文'))).toBe(true));
    expect(enqueuedTasks(dispatched)).toHaveLength(0);
    expect(invoke.mock.calls.filter(
      call => call[0] === 'ensure_directory' && String((call[1] as { path?: string })?.path || '').includes('示例创意'),
    )).toHaveLength(0);
    window.removeEventListener('app:showToast', onToast);
  });

  it('★ 手动模式：停在「已认领」，给「直接执行」「进入会话」两个按钮，点了才派工', async () => {
    setIdeaExecutionMode('manual');
    const { dispatched } = renderWithTaskStore();
    expect(await screen.findByTestId('idea-application-5')).toBeTruthy();
    expect(enqueuedTasks(dispatched)).toHaveLength(0);

    fireEvent.click(screen.getByTestId('idea-claim-5'));
    expect(screen.getByTestId('idea-execute-now').textContent).toContain('直接执行');
    expect(screen.getByTestId('idea-enter-session').textContent).toContain('进入会话');
    expect(screen.getByText(/在应用列表查看/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('idea-execute-now'));
    await waitFor(() => {
      expect(enqueuedTasks(dispatched)).toHaveLength(1);
    });
    expect(enqueuedTasks(dispatched)[0].payload.params.ideaExecution.applicationId).toBe(9);
  });

  it('★「进入会话」：写交接稿并跳老板页，不自动派工', async () => {
    setIdeaExecutionMode('manual');
    const navigated = vi.fn();
    window.addEventListener('clawdao-navigate-stage', navigated);
    const { dispatched } = renderWithTaskStore();

    fireEvent.click(await screen.findByTestId('idea-claim-5'));
    fireEvent.click(screen.getByTestId('idea-enter-session'));

    await waitFor(() => expect(navigated).toHaveBeenCalledTimes(1));
    expect(window.localStorage.getItem(CEO_DRAFT_HANDOFF_KEY)).toContain('docs/创意方案.md');
    expect(enqueuedTasks(dispatched)).toHaveLength(0);
    window.removeEventListener('clawdao-navigate-stage', navigated);
  });

  it('★「在应用列表查看」：跳到应用列表', async () => {
    const navigated = vi.fn();
    window.addEventListener('clawdao-navigate-apps', navigated);
    renderWithTaskStore();

    await waitFor(() => expect(screen.getByTestId('idea-execution-notice')).toBeTruthy());
    fireEvent.click(screen.getByTestId('idea-claim-5'));
    fireEvent.click(screen.getByTestId('idea-project-link'));
    expect(navigated).toHaveBeenCalledTimes(1);
    window.removeEventListener('clawdao-navigate-apps', navigated);
  });
});
