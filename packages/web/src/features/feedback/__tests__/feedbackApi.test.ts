/**
 * features/feedback/__tests__/feedbackApi.test.ts —— 反馈工作台的数据层单测（plan 099 / §22 W-C · plan 113）
 *
 * 覆盖：
 * - `agentApi`：每个动作打到**哪条 sidecar 命令**、带什么参数（命令名错了前端就静默失联）；
 * - `format`：相对时间 / 时长（渲染层最难测的部分，单独拎出来）；
 * - `sessionBinding`：绑定任务 + `#CL-1234` 引用解析（纯本地，不打服务端）；
 * - `ideasApi`：票数与推进状态的推算（阈值必须来自服务端，不许前端造）；
 * - ⭐ plan 113：**自动连接**（登录态 → `issue_agent_auto_pair`）、**创意认领**
 *   （打的是**源帖 id**）、本地项目文件夹名净化。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@/services/tauri', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauriMode: () => false,
}));
vi.mock('@/services/accountBridge', () => ({
  getDdnHubAuthHeaders: async () => ({ Authorization: 'Bearer user-jwt' }),
  accountBridgeService: { handleAuthFailure: vi.fn() },
}));

import {
  autoPairDevice,
  claimIssueByNo,
  claimNextIssue,
  fetchDeviceStatus,
  fetchIssueDetail,
  heartbeat,
  listIssues,
  postComment,
  releaseLease,
  reportProgress,
  requestClose,
  triageIssue,
  unpairDevice,
} from '../agentApi';
import { formatDateTime, formatDuration, formatRelativeTime, remainingSeconds } from '../format';
import { bindIssue, clearBoundIssue, getBoundIssue, parseIssueRefs } from '../sessionBinding';
import {
  ClaimApprovalRequiredError,
  claimIdea,
  deriveIdeaStatus,
  fetchIdeas,
  fetchIdeaSpec,
  fetchMyClaimRequests,
  flattenCategoryNames,
  ideaVoteCount,
  isClaimApprovalRequired,
  submitClaimRequest,
} from '../ideasApi';
import { createIdeaProject, ideaFolderName } from '../ideaProject';
import { refreshIdeaSpecIfNeeded } from '../ideaExecution';

describe('agentApi —— sidecar 命令面', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue({});
  });

  it('列表走 issue_agent_list，空筛选参数不带出去', async () => {
    invoke.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    await listIssues({ limit: 20 });
    expect(invoke).toHaveBeenCalledWith('issue_agent_list', { limit: 20 });
  });

  it('列表把筛选条件原样传给 sidecar', async () => {
    invoke.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    await listIssues({ type: 'feature', priority: 1, keyword: 'CL-1', limit: 50, offset: 0 });
    expect(invoke).toHaveBeenCalledWith('issue_agent_list', {
      type: 'feature',
      priority: 1,
      keyword: 'CL-1',
      limit: 50,
      offset: 0,
    });
  });

  it('列表把非数组 items 归一成空数组（不让脏数据炸渲染）', async () => {
    invoke.mockResolvedValue({ items: null, total: 3 });
    const result = await listIssues();
    expect(result.items).toEqual([]);
    expect(result.total).toBe(3);
  });

  it('详情走 issue_agent_detail + 编号', async () => {
    invoke.mockResolvedValue({ issue: { publicNo: 'CL-1' }, context: {} });
    await fetchIssueDetail('CL-1');
    expect(invoke).toHaveBeenCalledWith('issue_agent_detail', { publicNo: 'CL-1' });
  });

  it('抢单走 issue_agent_claim（长轮询），按编号认领走 issue_agent_claim_by_no', async () => {
    await claimNextIssue(5);
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_claim', { wait: 5 });

    await claimIssueByNo('CL-9');
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_claim_by_no', { publicNo: 'CL-9' });
  });

  it('租约内动作只传编号，不传任何令牌（令牌在 sidecar）', async () => {
    await heartbeat('CL-1');
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_heartbeat', { publicNo: 'CL-1' });

    await releaseLease('CL-1', 'manual');
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_release', { publicNo: 'CL-1', reason: 'manual' });

    await postComment('CL-1', 'hello', 'internal');
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_comment', {
      publicNo: 'CL-1',
      bodyMd: 'hello',
      visibility: 'internal',
    });

    await reportProgress('CL-1', { percent: 60, phase: '定位根因', summary: '已定位' });
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_progress', {
      publicNo: 'CL-1',
      percent: 60,
      phase: '定位根因',
      summary: '已定位',
    });

    await requestClose('CL-1', { summary: '已修复' });
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_request_close', {
      publicNo: 'CL-1',
      evidence: { summary: '已修复' },
    });

    await triageIssue('CL-1', { priority: 1, type: 'bug' });
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_triage', {
      publicNo: 'CL-1',
      payload: { priority: 1, type: 'bug' },
    });
  });

  it('⭐ plan 113：自动连接走 issue_agent_auto_pair（带登录态，不带配对码）', async () => {
    invoke.mockResolvedValue({ paired: true, alreadyPaired: true, deviceId: 'dev-1' });
    await autoPairDevice('user-jwt');
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_auto_pair', { userToken: 'user-jwt' });

    await autoPairDevice('user-jwt', { force: true });
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_auto_pair', { userToken: 'user-jwt', force: true });
  });

  it('解除配对 / 状态', async () => {
    invoke.mockResolvedValue({ paired: true, deviceId: 'dev-1' });

    await unpairDevice();
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_unpair');

    await fetchDeviceStatus();
    expect(invoke).toHaveBeenLastCalledWith('issue_agent_status');
  });
});

describe('format —— 时间与时长', () => {
  const now = new Date('2026-11-12T10:00:00Z').getTime();

  it('相对时间：空值 → 未响应；分钟 / 小时 / 天', () => {
    expect(formatRelativeTime(null, now)).toBe('未响应');
    expect(formatRelativeTime('2026-11-12T09:59:30Z', now)).toBe('刚刚');
    expect(formatRelativeTime('2026-11-12T09:30:00Z', now)).toBe('30 分钟前');
    expect(formatRelativeTime('2026-11-12T07:00:00Z', now)).toBe('3 小时前');
    expect(formatRelativeTime('2026-11-09T10:00:00Z', now)).toBe('3 天前');
  });

  it('时长与剩余秒', () => {
    expect(formatDuration(96)).toBe('1 分 36 秒');
    expect(formatDuration(30)).toBe('30s');
    expect(remainingSeconds(96_400)).toBe(97);
    expect(remainingSeconds(-5)).toBe(0);
  });

  it('绝对时间：空值 → —', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('2026-11-12T02:00:00Z')).not.toBe('—');
  });
});

describe('sessionBinding —— 当前会话任务（客户端本地状态）', () => {
  afterEach(() => clearBoundIssue());

  it('绑定后可读，清除后为空', () => {
    const bound = bindIssue({
      publicNo: 'CL-1',
      type: 'bug',
      status: 'ready',
      priority: 1,
      title: 't',
    });
    expect(bound.publicNo).toBe('CL-1');
    expect(getBoundIssue()?.publicNo).toBe('CL-1');
    clearBoundIssue();
    expect(getBoundIssue()).toBeNull();
  });

  it('#CL-1234 引用解析（纯本地，不打服务端）', () => {
    expect(parseIssueRefs('帮我修一下 #CL-1284 的白屏')).toEqual(['#CL-1284']);
    expect(parseIssueRefs('#cl-12 和 #CL-12')).toEqual(['#CL-12']);
    expect(parseIssueRefs('没有编号')).toEqual([]);
  });
});

describe('ideasApi —— 创意的票数与推进状态（阈值来自服务端）', () => {
  it('展示票数 = 票数基数 + 带权票数', () => {
    expect(ideaVoteCount({ voteBaseCount: 10, likes: 5 })).toBe(15);
    expect(ideaVoteCount({})).toBe(0);
  });

  it('推进状态按服务端达标线推算', () => {
    expect(deriveIdeaStatus({ voteBaseCount: 10, likes: 90, voteThreshold: 100 })).toBe('hit');
    expect(deriveIdeaStatus({ voteBaseCount: 10, likes: 10, voteThreshold: 100 })).toBe('voting');
    expect(deriveIdeaStatus({ status: 'archived' })).toBe('archived');
    expect(deriveIdeaStatus({ status: 'published' })).toBe('shipped');
  });

  it('分类名映射展平分类树', () => {
    const map = flattenCategoryNames([
      { id: 1, name: '体验优化', children: [ { id: 2, name: '子类' } ] },
    ]);
    expect(map['1']).toBe('体验优化');
    expect(map['2']).toBe('子类');
  });
});

describe('⭐ plan 113 —— 创意认领（复用既有端点，产物是项目）', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('⭐ 列表把「源帖 id」单独带出来（认领端点要的是它，不是 publishedPostId）', async () => {
    invoke.mockResolvedValue({
      status: 200,
      body: JSON.stringify({
        status: 0,
        data: {
          items: [
            {
              publishedPostId: 5,
              sourcePostId: 42,
              title: '示例创意',
              likes: 10,
              voteBaseCount: 2,
              voteThreshold: 100,
              status: 'published',
            },
          ],
          total: 1,
        },
      }),
    });

    const result = await fetchIdeas();
    expect(result.items[0].id).toBe('5');         // 公开帖 id（列表 key）
    expect(result.items[0].sourceId).toBe('42');  // ⭐ 源帖 id（认领要用）
  });

  it('打的是**源帖 id** + 实现计划（不是公开帖 id）', async () => {
    invoke.mockResolvedValue({
      status: 200,
      body: JSON.stringify({
        status: 0,
        data: { application: { id: 1 }, project: { uuid: 'proj-1', name: '实现：某创意' } },
      }),
    });

    const result = await claimIdea('42', '打算先做一个最小可用版本');

    const [command, payload] = invoke.mock.calls[0];
    expect(command).toBe('proxy_http_request');
    expect(payload.req.url).toContain('/api/v1/cms/posts/42/claim');
    expect(payload.req.method).toBe('POST');
    expect(payload.req.bodyJson).toEqual({ plan: '打算先做一个最小可用版本' });
    expect(payload.req.headers.Authorization).toBe('Bearer user-jwt');
    expect(result.project.uuid).toBe('proj-1');
  });

  it('服务端的拒绝原因**原样抛出**（客户端不自己判达标）', async () => {
    invoke.mockResolvedValue({
      status: 200,
      body: JSON.stringify({ status: 1, msg: '票数未达标（15/100），无法直接认领。可提交申请，由平台审批认领' }),
    });

    await expect(claimIdea('42', '计划')).rejects.toThrow(/票数未达标/);
  });

  it('★ 票数未达标 ⇒ 抛 ClaimApprovalRequiredError，界面可给出申请入口', async () => {
    invoke.mockResolvedValue({
      status: 422,
      body: JSON.stringify({ status: 1, msg: '票数未达标（1/50），无法直接认领。可提交申请，由平台审批认领' }),
    });

    let caught: unknown;
    try {
      await claimIdea('42', '计划');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ClaimApprovalRequiredError);
    expect(isClaimApprovalRequired(caught)).toBe(true);
    expect((caught as Error).message).toContain('可提交申请');
  });

  it('★ 其它失败（已被认领）不误判成「要走审批」', async () => {
    invoke.mockResolvedValue({
      status: 422,
      body: JSON.stringify({ status: 1, msg: '该需求已被他人认领' }),
    });

    let caught: unknown;
    try {
      await claimIdea('42', '计划');
    } catch (err) {
      caught = err;
    }
    expect(isClaimApprovalRequired(caught)).toBe(false);
    expect(caught).not.toBeInstanceOf(ClaimApprovalRequiredError);
  });

  it('★ 提交认领申请打 /claim-request（源帖 id + 计划 + 登录态）', async () => {
    invoke.mockResolvedValue({
      status: 201,
      body: JSON.stringify({
        status: 0,
        data: { id: 9, postId: 42, status: 'pending', claimMode: 'approval' },
      }),
    });

    const result = await submitClaimRequest('42', '先做最小可用版本');

    const [command, payload] = invoke.mock.calls[0];
    expect(command).toBe('proxy_http_request');
    expect(payload.req.url).toContain('/api/v1/cms/posts/42/claim-request');
    expect(payload.req.method).toBe('POST');
    expect(payload.req.bodyJson).toEqual({ plan: '先做最小可用版本' });
    expect(payload.req.headers.Authorization).toBe('Bearer user-jwt');
    expect(result.status).toBe('pending');
  });

  it('★ 我的认领申请走 GET /mine，并只保留真实申请行', async () => {
    invoke.mockResolvedValue({
      status: 200,
      body: JSON.stringify({
        status: 0,
        data: {
          items: [
            { id: 9, postId: 42, status: 'pending', claimMode: 'approval' },
            { publishedPostId: 5, sourcePostId: 42, title: '不是申请行' },
          ],
          total: 2,
        },
      }),
    });

    const items = await fetchMyClaimRequests();

    const [command, payload] = invoke.mock.calls[0];
    expect(command).toBe('proxy_http_request');
    expect(payload.req.method).toBe('GET');
    expect(payload.req.url).toContain('/api/v1/cms/post-implementation-applications/mine');
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(9);
  });

  it('没写实现计划 ⇒ 客户端直接拦（服务端也必填）', async () => {
    await expect(claimIdea('42', '   ')).rejects.toThrow(/实现计划/);
    await expect(submitClaimRequest('42', '   ')).rejects.toThrow(/实现计划/);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('⭐ plan 113 —— 本地项目文件夹名净化', () => {
  it('去掉路径分隔符与非法字符', () => {
    expect(ideaFolderName('做/a:b*c?d')).toBe('做-a-b-c-d');
    expect(ideaFolderName('  多  空格  ')).toBe('多-空格');
  });

  it('空标题 ⇒ 兜底名', () => {
    expect(ideaFolderName('')).toBe('创意项目');
    expect(ideaFolderName('///')).toBe('创意项目');
  });
});

describe('⭐ plan 113 —— 认领后建本地项目（文件夹 + 绑定远端 uuid）', () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => {
      if (command === 'home_directory') return '/Users/tester';
      return undefined;
    });
  });

  it('建目录 + 写绑定文件（远端 uuid 落进 .clawdao/source.json）', async () => {
    const result = await createIdeaProject({
      title: '做/a:b',
      plan: '先做一个最小可用版本',
      ideaId: '77',
      remoteProjectUuid: 'proj-9',
      specMarkdown: '## 创意正文\n完整方案',
      author: 'devuser',
      votes: 15,
    });

    expect(result.name).toBe('做-a-b');
    expect(result.path).toContain('做-a-b');

    const calls = invoke.mock.calls;
    expect(calls.some(call => call[0] === 'ensure_directory')).toBe(true);

    const binding = calls.find(
      call => call[0] === 'write_text_file' && (call[1] as { path?: string })?.path === '.clawdao/source.json',
    );
    expect(binding).toBeTruthy();
    const content = String((binding?.[1] as { content?: string })?.content || '');
    expect(content).toContain('proj-9');
    expect(content).toContain('77');

    const readme = calls.find(
      call => call[0] === 'write_text_file' && (call[1] as { path?: string })?.path === 'README.md',
    );
    expect(readme).toBeTruthy();
    expect(String((readme?.[1] as { content?: string })?.content || '')).toContain('先做一个最小可用版本');
  });

  it('★ 把创意方案写进 docs/创意方案.md（含正文 / 实现计划 / 远端项目）', async () => {
    await createIdeaProject({
      title: '公众号自动生产线',
      plan: '先做选题与排版',
      ideaId: '77',
      remoteProjectUuid: 'proj-9',
      applicationId: 12,
      specMarkdown: '## 远程正文\n把公众号从作者与工具拆开。',
      summary: '一句话交付一篇文章',
    });

    const spec = invoke.mock.calls.find(
      call => call[0] === 'write_text_file' && (call[1] as { path?: string })?.path === 'docs/创意方案.md',
    );
    expect(spec).toBeTruthy();
    const content = String((spec?.[1] as { content?: string })?.content || '');
    expect(content).toContain('把公众号从作者与工具拆开');
    expect(content).toContain('先做选题与排版');
    expect(content).toContain('proj-9');
    expect(content).toContain('12');
  });
});

describe('⭐ 创意正文下载（供执行员工读取完整方案）', () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it('★ 按 publishedPostId 取详情，原样取回 data.renderInput.content 正文', async () => {
    invoke.mockImplementation(async (command: string, args?: any) => {
      expect(command).toBe('proxy_http_request');
      expect(String(args?.req?.url || '')).toContain('/api/v1/cms/public/posts/159');
      return {
        status: 200,
        body: JSON.stringify({
          status: 0,
          data: {
            publishedPostId: 159,
            renderInput: {
              title: '创意001：一个人，一篇文章，一杯深夜咖啡',
              content: '# 需求：内容创作者一站式 AI 助手\n\n## 一、背景与问题\n完整正文',
            },
          },
        }),
      };
    });
    expect(await fetchIdeaSpec({ postId: '159' })).toBe(
      '# 需求：内容创作者一站式 AI 助手\n\n## 一、背景与问题\n完整正文',
    );
  });

  it('按 publishedPostId 取不到正文 ⇒ 用 /ideas/:categorySlug/:slug 的 slug 兜底', async () => {
    invoke.mockImplementation(async (_command: string, args?: any) => {
      const url = String(args?.req?.url || '');
      if (url.includes('/public/posts/by-slug')) {
        expect(url).toContain('slug=001-ai');
        expect(url).toContain('categorySlug=office');
        return {
          status: 200,
          body: JSON.stringify({ status: 0, data: { renderInput: { content: '## 兜底正文' } } }),
        };
      }
      return { status: 404, body: JSON.stringify({ status: 1, msg: 'not found' }) };
    });
    expect(await fetchIdeaSpec({ postId: '159', slug: '001-ai', categorySlug: 'office' })).toBe('## 兜底正文');
  });

  it('详情接口与 slug 兜底都不可用 ⇒ 返回 null', async () => {
    invoke.mockResolvedValue({ status: 404, body: JSON.stringify({ status: 1, msg: 'not found' }) });
    expect(await fetchIdeaSpec({ postId: '42', slug: 'missing' })).toBeNull();
  });

  it('没有正文时 createIdeaProject 直接拒绝，绝不写「详情接口未提供正文」的假方案', async () => {
    await expect(createIdeaProject({
      title: '公众号自动生产线',
      plan: '先做选题与排版',
      ideaId: '77',
      remoteProjectUuid: 'proj-9',
    })).rejects.toThrow('未能获取创意正文');
    expect(invoke.mock.calls.filter(call => call[0] === 'ensure_directory')).toHaveLength(0);
  });

  it('★ 自愈历史项目：旧「详情接口未提供正文」方案被真实正文覆盖', async () => {
    invoke.mockReset();
    invoke.mockImplementation(async (command: string, args?: any) => {
      if (command === 'read_text_file') return '## 创意正文\n（详情接口未提供正文，以上面简介与下方实现计划为准）';
      if (command === 'proxy_http_request') {
        return {
          status: 200,
          body: JSON.stringify({ status: 0, data: { renderInput: { content: '## 一、背景与问题\n真实正文' } } }),
        };
      }
      return {};
    });
    const healed = await refreshIdeaSpecIfNeeded({
      idea: { id: '159', sourceId: '159', title: '创意001', slug: '001-ai', categorySlug: 'office' },
      plan: '直接开发',
      remoteProjectUuid: 'proj-9',
    }, '/tmp/idea-001');
    expect(healed).toBe(true);
    const write = invoke.mock.calls.find(
      call => call[0] === 'write_text_file' && (call[1] as { path?: string })?.path === 'docs/创意方案.md',
    );
    expect(String((write?.[1] as { content?: string })?.content || '')).toContain('## 一、背景与问题\n真实正文');
  });
});
