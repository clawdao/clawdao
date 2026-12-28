/**
 * features/feedback/__tests__/plan175IssueCidAndManagedScope.test.tsx
 * —— plan 175「按 CID 取我的反馈」+「本机托管单可见」的守卫与行为测试
 *
 * 覆盖（用户 2026-12 三张截图批注）：
 * - **G1 口径**：有 CID ⇒ 走 CID 维度；服务端不支持 ⇒ **回退账号维度 + 如实提示**
 *   （**绝不静默显示 0** —— 批注①）。
 * - **G2 老服务端**：200 但**没有口径标记** ⇒ 判定为「静默忽略了 clientId」
 *   ⇒ 回退（**不拿错答案冒充 CID 结果**）。
 * - **G3 错误分流**：401 ⇒ 游客；**403 ⇒ 原样透传服务端人话**（不被吞成「需要登录」）。
 * - **G4 托管单可见**：网页端托管/排期 ⇒ 本机作用域能取到（`view=auto-managed`）。
 * - **G5 托管人话**：`已排期：明天 09:00 执行` / `已下发 · 等本机启动` / `执行中` /
 *   `已完成` / `已阻塞`；**绝不出现「已执行」**；**不判断「到点没到点」**。
 * - **G6 计数口径**：「我的反馈」用服务端 `total`；「未托管」**不许负数**。
 * - **G7 单一机制**：CID 维度路径**只有一处**；客户端**不裸 fetch** 第二份请求实现。
 * - **G8 写入侧**：创建 issue 时**带上本机 CID**（否则 CID 维度永远是空的）。
 *
 * ⚠️ **源码级守卫必须先剥注释再匹配**（仓库铁律：不剥注释的守卫恒绿）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';

import { listSourceFiles } from '@/test-utils/sourceFiles';
import { stripSourceComments } from '@/test-utils/stripSourceComments';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));

const accountFetch = vi.fn();
vi.mock('@/services/http/accountFetch', () => ({
  accountFetch: (...args: unknown[]) => accountFetch(...args),
}));

const handleAuthFailure = vi.fn();
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  accountBridgeService: { handleAuthFailure: (...args: unknown[]) => handleAuthFailure(...args) },
}));

vi.mock('@/services/ddnHubConfig', () => ({
  getAccountBaseUrl: () => 'https://limschain.com',
}));

const getClientId = vi.fn();
vi.mock('@/services/clientIdentity', () => ({
  getClientId: () => getClientId(),
}));

import {
  IssueAuthRequiredError,
  IssueClientScopeUnsupportedError,
  IssueRequestError,
  createIssue,
  listMyIssuesByClient,
  resolveMyIssuesScope,
} from '@/services/issues/issueClient';
import { browseManagedIssues, browseMyIssues } from '../browseQueue';
import { describeTerminalOutcomeDetail, resolveManagedView } from '../dispatchState';
import { computeWorkbenchStats } from '../workbenchStats';
import { buildWorkbenchCards } from '../components/FeedbackWorkbench';
import { IssueTable } from '../components/IssueTable';
import type { FeedbackIssue } from '../types';

const CID = 'a0eb4aff-1111-2222-3333-5925cea87b5f';

const WEB_SRC = join(__dirname, '..', '..', '..');
const FEATURE_DIR = join(__dirname, '..');
const ISSUES_DIR = join(WEB_SRC, 'services', 'issues');

/** 造一条客户端形状的 issue。 */
function makeIssue(overrides: Partial<FeedbackIssue> = {}): FeedbackIssue {
  return {
    publicNo: 'CL-1',
    type: 'bug',
    status: 'new',
    priority: 2,
    title: '标题',
    visibility: 'private',
    ...overrides,
  };
}

/** 造一个服务端信封响应。 */
function ok(data: unknown, extra: Record<string, unknown> = {}) {
  return { status: 200, ok: true, json: { status: 0, msg: 'success', data, ...extra } };
}

beforeEach(() => {
  invoke.mockReset();
  accountFetch.mockReset();
  getClientId.mockReset();
  handleAuthFailure.mockReset();
  getClientId.mockResolvedValue(CID);
});

/* ================================================================== G1 */

describe('⭐ G1 —— 「我的反馈」按 CID 取数；不支持 ⇒ 回退 + 如实提示', () => {
  it('⭐⭐ 有本机 CID ⇒ 走 CID 维度（打专用路径，带 clientId）', async () => {
    accountFetch.mockResolvedValue(
      ok({ scope: 'client', clientId: CID, items: [], total: 0 }, { scope: 'client' }),
    );
    const result = await browseMyIssues({ visibility: 'private', pageSize: 50 }, { clientId: CID });

    expect(result.scope).toBe('client');
    expect(result.notice).toBeNull();
    const url = String(accountFetch.mock.calls[0]?.[0]?.url ?? '');
    expect(url).toContain('/api/v1/client/issues');
    expect(url).toContain(`clientId=${CID}`);
  });

  it('⭐⭐ plan 048 —— 「我的反馈」不过滤 visibility（公开单也要出现）', async () => {
    accountFetch.mockResolvedValue(
      ok({ scope: 'client', clientId: CID, items: [], total: 0 }, { scope: 'client' }),
    );
    await browseMyIssues({ pageSize: 50 }, { clientId: CID });

    const url = String(accountFetch.mock.calls[0]?.[0]?.url ?? '');
    expect(url).not.toContain('visibility=', '页签叫「我的反馈」，不能偷偷只查 private');

    // 源码级守卫：调用点不许写死 `visibility: 'private'`（CL-3 真机回归）。
    const source = readFileSync(
      join(WEB_SRC, 'features', 'feedback', 'components', 'FeedbackSegment.tsx'),
      'utf-8',
    );
    const stripped = stripSourceComments(source);
    const mineCall = stripped.slice(
      stripped.indexOf('if (scope === \'mine\')'),
      stripped.indexOf('if (scope === \'managed\')'),
    );
    expect(mineCall).not.toContain("visibility: 'private'");
  });

  it('⭐⭐ 服务端明确不支持（404）⇒ 回退账号维度 + 人话提示', async () => {
    accountFetch
      .mockResolvedValueOnce({ status: 404, ok: false, json: { status: 1, msg: '接口不存在' } })
      .mockResolvedValueOnce(ok({ items: [{ publicNo: 'CL-9', title: '账号维度的一条' }], total: 1 }));

    const result = await browseMyIssues({ visibility: 'private' }, { clientId: CID });

    expect(result.scope).toBe('account');
    expect(result.notice).toContain('暂不支持按本机 CID 查询');
    expect(result.items).toHaveLength(1);
    // ⚠️ 第二跳必须是**账号维度**路径（不是又打一次 CID 路径）。
    const urls = accountFetch.mock.calls.map(call => String(call[0]?.url ?? ''));
    expect(urls[1]).toContain('/api/v1/user/issues');
  });

  it('⭐ 读不到本机 CID ⇒ 直接账号维度 + 人话提示（**不是**静默 0）', async () => {
    accountFetch.mockResolvedValue(ok({ items: [], total: 0 }));
    const result = await browseMyIssues({ visibility: 'private' }, { clientId: null });

    expect(result.scope).toBe('account');
    expect(result.notice).toContain('读不到本机标识');
    expect(String(accountFetch.mock.calls[0]?.[0]?.url ?? '')).toContain('/api/v1/user/issues');
  });

  it('⭐ 服务端 5xx / 网络错 ⇒ **不回退**（真因不吞）', async () => {
    accountFetch.mockResolvedValue({ status: 500, ok: false, json: { status: 1, msg: '服务器炸了' } });
    await expect(
      browseMyIssues({ visibility: 'private' }, { clientId: CID }),
    ).rejects.toBeInstanceOf(IssueRequestError);
  });
});

/* ================================================================== G2 */

describe('⭐⭐ G2 —— 老服务端静默忽略 clientId ⇒ 不拿错答案冒充 CID 结果', () => {
  it('200 但**没有口径标记** ⇒ 抛「不支持」⇒ 调用方回退', async () => {
    accountFetch.mockResolvedValue(ok({ items: [{ publicNo: 'CL-9' }], total: 1 }));
    await expect(
      listMyIssuesByClient({ clientId: CID }),
    ).rejects.toBeInstanceOf(IssueClientScopeUnsupportedError);
  });

  it('口径标记的各种写法都认（scope / clientScope / 回显 clientId）', () => {
    expect(resolveMyIssuesScope({ scope: 'client' }, null, CID)).toBe('client');
    expect(resolveMyIssuesScope({ clientScope: 'cid' }, null, CID)).toBe('client');
    expect(resolveMyIssuesScope(null, { scope: 'client' }, CID)).toBe('client');
    expect(resolveMyIssuesScope(null, { clientScope: 'client_id' }, CID)).toBe('client');
    expect(resolveMyIssuesScope(null, { clientId: CID }, CID)).toBe('client');
  });

  it('没有标记 / 回显的是别的 CID ⇒ 判定为「不是 CID 口径」', () => {
    expect(resolveMyIssuesScope(null, null, CID)).toBeNull();
    expect(resolveMyIssuesScope({ scope: 'user' }, null, CID)).toBeNull();
    expect(resolveMyIssuesScope(null, { clientId: 'other-cid' }, CID)).toBeNull();
  });
});

/* ================================================================== G3 */

describe('⭐⭐ G3 —— 401 与 403 必须分开：403 的服务端人话**原样透传**', () => {
  it('401 ⇒ IssueAuthRequiredError（游客态；界面显示「请先登录」）', async () => {
    accountFetch.mockResolvedValue({ status: 401, ok: false, json: { status: 1, msg: '请先登录' } });
    await expect(listMyIssuesByClient({ clientId: CID })).rejects.toBeInstanceOf(IssueAuthRequiredError);
  });

  it('403 ⇒ IssueRequestError(403) + 服务端 msg **逐字**保留', async () => {
    accountFetch.mockResolvedValue({
      status: 403,
      ok: false,
      json: { status: 1, msg: '这枚客户端标识不属于当前账号' },
    });
    const error = await listMyIssuesByClient({ clientId: CID }).catch(e => e);
    expect(error).toBeInstanceOf(IssueRequestError);
    expect(error).not.toBeInstanceOf(IssueAuthRequiredError);
    expect(error.status).toBe(403);
    expect(error.message).toBe('这枚客户端标识不属于当前账号');
  });

  it('⭐⭐ 403 **不**触发回退（回退会把服务端的人话吞掉）', async () => {
    accountFetch.mockResolvedValue({
      status: 403,
      ok: false,
      json: { status: 1, msg: '只有作者或已认领这条 issue 的人可以托管' },
    });
    const error = await browseMyIssues({ visibility: 'private' }, { clientId: CID }).catch(e => e);
    expect(error).toBeInstanceOf(IssueRequestError);
    expect(error.message).toBe('只有作者或已认领这条 issue 的人可以托管');
    // ⚠️ 只打了一次（没有回退到账号维度）。
    expect(accountFetch).toHaveBeenCalledTimes(1);
  });
});

/* ================================================================== G4 */

describe('⭐ G4 —— 本机托管单可见（网页端托管/排期 ⇒ 本机看得到）', () => {
  it('⭐⭐ 走 sidecar 的 issue_agent_list 且带 view=auto-managed', async () => {
    invoke.mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 });
    const result = await browseManagedIssues({ limit: 50 });

    expect(result.source).toBe('managed');
    expect(invoke).toHaveBeenCalledWith('issue_agent_list', { limit: 50, view: 'auto-managed' });
  });
});

/* ================================================================== G5 */

describe('⭐⭐ G5 —— 托管状态人话（排期 / 下发 / 执行 / 完成 / 阻塞）', () => {
  const now = new Date(2026, 11, 19, 10, 0, 0).getTime();
  const tomorrowNine = new Date(2026, 11, 20, 9, 0, 0).toISOString();

  it('未托管 ⇒ 「未托管」', () => {
    const view = resolveManagedView({ autoManage: null, now });
    expect(view.label).toBe('未托管');
  });

  it('⭐⭐ 排期 ⇒ 「已排期：明天 09:00 执行」', () => {
    const view = resolveManagedView({
      autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: tomorrowNine },
      now,
    });
    expect(view.label).toBe('已排期：明天 09:00 执行');
  });

  it('已托管但还没下发 ⇒ 「已下发 · 等本机启动」', () => {
    const view = resolveManagedView({ autoManage: { mgEnabled: true, mgMode: 'normal' }, now });
    expect(view.label).toBe('已下发 · 等本机启动');
  });

  it('本机执行态最具体：执行中 / 已完成 / 已阻塞', () => {
    expect(
      resolveManagedView({ local: { status: 'running', percent: 40 }, now }).label,
    ).toContain('本机执行中');
    expect(resolveManagedView({ local: { status: 'done' }, now }).label).toBe('本机已完成');
    expect(
      resolveManagedView({ local: { status: 'failed', error: '缺少复现步骤' }, now }).label,
    ).toContain('本机已阻塞');
  });

  it('⭐ 任何态都**不得**出现「已执行」（G19 守卫）', () => {
    const views = [
      resolveManagedView({ autoManage: null, now }),
      resolveManagedView({ autoManage: { mgEnabled: true }, now }),
      resolveManagedView({
        autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: tomorrowNine },
        now,
      }),
      resolveManagedView({ local: { status: 'running' }, now }),
      resolveManagedView({ local: { status: 'done' }, now }),
    ];
    for (const view of views) {
      expect(view.label).not.toContain('已执行');
      expect(view.badge).not.toContain('已执行');
    }
  });

  it('⭐⭐ 客户端**不判断「到点没到点」**：过去的排期时刻只被**显示**，不被裁决', () => {
    const past = new Date(2026, 11, 18, 9, 0, 0).toISOString();
    const view = resolveManagedView({
      autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: past },
      now,
    });
    expect(view.label).toContain('已排期');
    expect(view.label).not.toContain('已到点');
    expect(view.label).not.toContain('该执行了');
    expect(view.label).not.toContain('现在执行');
  });
});

/* ================================================================== G6 */

describe('⭐ G6 —— 计数口径（与服务端 total 一致；不许负数）', () => {
  it('「我的反馈」用服务端 total（不是本页命中数）', () => {
    const items = [makeIssue()];
    const stats = computeWorkbenchStats(items, new Date(2026, 11, 19));
    const cards = buildWorkbenchCards('mine', stats, false, 42);
    const mine = cards.find(card => card.key === 'private-total');
    expect(mine?.value).toBe(42);
    expect(String(mine?.hint)).toContain('服务端共 42 条');
  });

  it('⭐ 「未托管」不许是负数（托管数 > 本页命中数时）', () => {
    const items = [makeIssue({ autoManage: { mgEnabled: true } }), makeIssue({ autoManage: { mgEnabled: true } })];
    const stats = computeWorkbenchStats(items, new Date(2026, 11, 19));
    const cards = buildWorkbenchCards('mine', stats, false, 2);
    const unmanaged = cards.find(card => card.key === 'private-unmanaged');
    expect(Number(unmanaged?.value)).toBeGreaterThanOrEqual(0);
  });

  it('「本机托管」作用域有 4 张卡（下发 / 排期 / 执行中 / 已结束）', () => {
    const stats = computeWorkbenchStats([], new Date(2026, 11, 19));
    const cards = buildWorkbenchCards('managed', stats, false, 3);
    expect(cards.map(card => card.key)).toEqual([
      'managed-pushed',
      'managed-scheduled',
      'managed-running',
      'managed-terminal',
    ]);
  });
});

/* ================================================================== G7 */

describe('⭐⭐ G7 —— 单一机制（不复制第二份请求实现 / 不复制判据）', () => {
  it('CID 维度路径在**代码**里只有一处（注释不算）', () => {
    const files = listSourceFiles(join(WEB_SRC, 'features', 'feedback')).concat(
      listSourceFiles(ISSUES_DIR),
    );
    const hits: string[] = [];
    for (const file of files) {
      const stripped = stripSourceComments(readFileSync(file, 'utf-8'));
      const count = (stripped.match(/\/api\/v1\/client\/issues/g) ?? []).length;
      if (count > 0) hits.push(`${file} × ${count}`);
    }
    expect(hits).toHaveLength(1);
  });

  it('客户端**不裸 fetch** 站点（第二份请求实现）', () => {
    const files = listSourceFiles(join(WEB_SRC, 'features', 'feedback')).concat(
      listSourceFiles(ISSUES_DIR),
    );
    const offenders: string[] = [];
    for (const file of files) {
      const stripped = stripSourceComments(readFileSync(file, 'utf-8'));
      if (/(^|[^.\w])fetch\s*\(/.test(stripped)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('⭐⭐ 客户端**不判断「到点没到点」**（不许出现 notBefore 与「现在」的大小比较）', () => {
    const files = listSourceFiles(join(WEB_SRC, 'features', 'feedback')).concat(
      listSourceFiles(ISSUES_DIR),
    );
    const offenders: string[] = [];
    for (const file of files) {
      const stripped = stripSourceComments(readFileSync(file, 'utf-8'));
      for (const raw of stripped.split('\n')) {
        if (!raw.includes('notBefore')) continue;
        // ⚠️ 先去掉箭头函数（`=>` 里的 `>` 不是比较运算符）。
        const line = raw.replace(/=>/g, '');
        const comparesNow =
          /notBefore[^\n]*[<>][^\n]*(now|Date\.now)/i.test(line)
          || /(now|Date\.now)[^\n]*[<>][^\n]*notBefore/i.test(line)
          || /notBefore\s*[<>]=?/.test(line)
          || /[<>]=?\s*notBefore/.test(line);
        if (comparesNow) offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/* ================================================================== G8 */

describe('⭐⭐ plan 048 —— 本机托管「已结束」历史通道（只读，不喂 sidecar）', () => {
  it('活跃单 + 终态单合并；终态行标 managedHistory 且不丢失败原因', async () => {
    invoke.mockImplementation((name: string, args: Record<string, unknown>) => {
      if (name !== 'issue_agent_list') return {};
      if (args.view === 'auto-managed') {
        return { items: [ makeIssue({ publicNo: 'CL-9' }) ], total: 1, limit: 50, offset: 0 };
      }
      return {
        items: [ makeIssue({
          publicNo: 'CL-3',
          autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
          managedOutcome: { state: 'failed', error: 'LLM 请求失败: 404' },
        }) ],
        total: 1,
        limit: 50,
        offset: 0,
      };
    });

    const result = await browseManagedIssues({ limit: 50 });

    expect(result.items.map(item => item.publicNo)).toEqual([ 'CL-9', 'CL-3' ]);
    expect(result.items[1].managedHistory).toBe(true);
    expect(result.items[1].managedOutcome?.error).toContain('404');
    expect(result.total).toBe(2);
    expect(computeWorkbenchStats(result.items).terminalCount).toBe(1);
  });

  it('老服务端不认识 history view ⇒ 只收确实带终态事实的行（不拿可认领池冒充）', async () => {
    invoke.mockImplementation((name: string, args: Record<string, unknown>) => {
      if (name !== 'issue_agent_list') return {};
      if (args.view === 'auto-managed') return { items: [], total: 0, limit: 50, offset: 0 };
      return {
        items: [ makeIssue({ publicNo: 'CL-7' }), makeIssue({
          publicNo: 'CL-3',
          autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
        }) ],
        total: 2,
        limit: 50,
        offset: 0,
      };
    });

    const result = await browseManagedIssues({ limit: 50 });

    expect(result.items.map(item => item.publicNo)).toEqual([ 'CL-3' ]);
  });

  it('终态结果的 badge 说清成功/失败（不再只写「已结束」）', () => {
    const failed = resolveManagedView({
      autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
      outcome: { state: 'failed', error: 'LLM 404' },
    });
    expect(failed.badge).toBe('已结束 · 失败');
    expect(failed.label).toContain('LLM 404');

    const done = resolveManagedView({
      autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
      outcome: { state: 'done' },
    });
    expect(done.badge).toBe('已结束 · 完成');
    expect(done.label).toContain('待平台验收');
  });
});

/* ================================================================== G8 */

describe('⭐⭐ plan 183 —— 终态行「已结束」去重（用户批注①②）', () => {
  it('原因行只说细节，不带「已结束」前缀（badge 已说过一次）', () => {
    expect(
      describeTerminalOutcomeDetail({ state: 'failed', error: 'LLM 请求失败: 404' }),
    ).toBe('失败原因：LLM 请求失败: 404');
    expect(describeTerminalOutcomeDetail({ state: 'failed' })).toContain('执行失败');
    expect(describeTerminalOutcomeDetail({ state: 'done' })).toContain('待平台验收');
    expect(describeTerminalOutcomeDetail({ state: 'cancelled' })).toContain('重新打开托管');
    expect(describeTerminalOutcomeDetail(null)).toBe('服务端已结算');
    // G19：绝不出现「已执行」
    for (const outcome of [null, { state: 'done' }, { state: 'failed', error: 'x' }]) {
      expect(describeTerminalOutcomeDetail(outcome)).not.toContain('已执行');
    }
  });

  it('⭐ 源码守卫：终态行不渲染三态标记（已结束语义只由托管一句话 badge 说）', () => {
    const source = stripSourceComments(readFileSync(join(FEATURE_DIR, 'components', 'IssueTable.tsx'), 'utf8'));
    // 三态 badge 的渲染条件必须排除终态行
    expect(source).toMatch(/phase !== 'idle' && !managedTerminal/);
    // 原因行在终态时用细节函数，不再复述「已结束 · …」
    expect(source).toContain('describeTerminalOutcomeDetail(issue.managedOutcome)');
  });

  it('⭐⭐ 渲染守卫：终态**失败**行只出现一次「已结束」（badge），且给「重新托管」出口', () => {
    const issue = makeIssue({
      publicNo: 'CL-3',
      autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
      managedOutcome: { state: 'failed', error: 'LLM 请求失败: 404' },
      managedHistory: true,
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
    // 「已结束」只出现在托管一句话 badge（三态标记不再渲染）
    expect(screen.queryByTestId('dispatch-badge-CL-3')).toBeNull();
    expect(screen.getByTestId('managed-view-CL-3').textContent).toBe('已结束 · 失败');
    // 原因行说失败细节 + 出口，不带第二个「已结束」前缀
    const reason = screen.getByTestId('manage-reason-CL-3').textContent || '';
    expect(reason).toContain('失败原因：LLM 请求失败: 404');
    expect(reason).toContain('重新托管');
    // 终态行不给认领 / 处理 / 托管开关，但给「重新托管」
    expect(screen.queryByTestId('handle-CL-3')).toBeNull();
    expect(screen.queryByTestId('claim-CL-3')).toBeNull();
    expect(screen.getByTestId('rehost-CL-3')).toBeTruthy();
  });

  it('终态**完成**行不给「重新托管」（跑完的单不重跑）', () => {
    const issue = makeIssue({
      publicNo: 'CL-4',
      autoManage: { mgEnabled: true, terminalAt: '2026-12-11T00:03:00.933Z' },
      managedOutcome: { state: 'done' },
      managedHistory: true,
    });
    render(
      <IssueTable
        items={[issue]}
        now={Date.now()}
        onSelectIssue={() => {}}
        onClaim={() => {}}
        onHandle={() => {}}
      />,
    );
    expect(screen.queryByTestId('rehost-CL-4')).toBeNull();
    expect(screen.getByTestId('managed-view-CL-4').textContent).toBe('已结束 · 完成');
  });
});

/* ================================================================== G8 */

describe('⭐⭐ G8 —— 写入侧：创建 issue 必须带上本机 CID', () => {
  it('createIssue 自动带上本机 CID（否则 CID 维度永远是空的）', async () => {
    accountFetch.mockResolvedValue(ok({ publicNo: 'CL-42' }));
    await createIssue({ type: 'bug', title: '标题', bodyMd: '正文', visibility: 'private' });

    const body = accountFetch.mock.calls[0]?.[0]?.body as Record<string, unknown>;
    expect(body.clientId).toBe(CID);
  });

  it('⭐ 取不到 CID ⇒ 不带、**且不抛**（不能因此拦住用户提反馈）', async () => {
    getClientId.mockResolvedValue(null);
    accountFetch.mockResolvedValue(ok({ publicNo: 'CL-42' }));
    await expect(
      createIssue({ type: 'bug', title: '标题', bodyMd: '正文', visibility: 'private' }),
    ).resolves.toEqual({ publicNo: 'CL-42' });

    const body = accountFetch.mock.calls[0]?.[0]?.body as Record<string, unknown>;
    expect(body.clientId).toBeUndefined();
  });
});
