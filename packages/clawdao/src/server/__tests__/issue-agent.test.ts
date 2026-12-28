import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { IssueAgentClient, IssueAgentApiError } from '../issue-agent/client';
import {
  IssueAgentRunner,
  buildManagedIssuePrompt,
  buildMissingInfoQuestion,
  parseManagedConclusion,
} from '../issue-agent/runner';
import {
  clearCredentials,
  credentialsStatus,
  loadCredentials,
  saveCredentials,
} from '../issue-agent/credentials';

let tmpHome: string;
let savedHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-issue-agent-'));
  savedHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

function response(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as any;
}

describe('issue-agent credentials', () => {
  test('save/load/status never exposes the token', () => {
    saveCredentials({
      schemaVersion: 1,
      serverUrl: 'https://hub.test',
      deviceId: 'dev-1',
      deviceName: 'fixer-1',
      deviceToken: 'cld_secret',
      agentRole: 'issue-fixer',
      capabilities: [ 'fix' ],
      repoScopes: [ 'clawdao' ],
      pairedAt: '2026-11-07T00:00:00Z',
    });
    expect(loadCredentials()?.deviceToken).toBe('cld_secret');
    const status = credentialsStatus();
    expect(status.paired).toBe(true);
    expect(JSON.stringify(status)).not.toContain('cld_secret');
    clearCredentials();
    expect(loadCredentials()).toBeNull();
    expect(credentialsStatus().paired).toBe(false);
  });
});

describe('issue-agent client', () => {
  test('claim returns null on 204', async () => {
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      token: 'cld_x',
      fetchImpl: (async () => response(204, undefined)) as any,
    });
    expect(await client.claim({ capabilities: [ 'triage' ], repoScopes: [ 'clawdao' ] })).toBeNull();
  });

  test('claim returns issue and sends Bearer token', async () => {
    let seenAuth = '';
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      token: 'cld_x',
      fetchImpl: (async (_url: string, init: any) => {
        seenAuth = init.headers.Authorization;
        return response(200, { status: 0, data: { issue: { publicNo: 'CL-1' }, leaseToken: 'l1', leaseExpiresAt: 'x' } });
      }) as any,
    });
    const claim = await client.claim({ capabilities: [ 'triage' ], repoScopes: [ 'clawdao' ] });
    expect(claim?.issue.publicNo).toBe('CL-1');
    expect(seenAuth).toBe('Bearer cld_x');
  });

  test('heartbeat returns cancel flag', async () => {
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      token: 'cld_x',
      fetchImpl: (async () => response(200, { status: 0, data: { cancel: true } })) as any,
    });
    expect((await client.heartbeat('CL-1', 'l1')).cancel).toBe(true);
  });

  test('non-2xx maps to IssueAgentApiError with status', async () => {
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      token: 'cld_x',
      fetchImpl: (async () => response(409, { status: 1, msg: 'lease lost' })) as any,
    });
    await expect(client.comment('CL-1', 'l1', 'hi')).rejects.toMatchObject({
      name: 'IssueAgentApiError',
      status: 409,
    } as Partial<IssueAgentApiError>);
  });

  test('runner prompts in issueMode, comments the result, releases', async () => {
    const claim = {
      issue: { publicNo: 'CL-1', type: 'bug', status: 'ready', title: 'x', bodyMd: 'b' },
      leaseToken: 'l1',
      leaseExpiresAt: 'x',
    };
    let seen: any = null;
    const calls: string[] = [];
    const client = {
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => { calls.push('release'); },
      comment: async (_no: string, _lease: string, body: string) => { calls.push(`comment:${body}`); },
      requestClose: async () => { calls.push('close'); },
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      prompt: async input => { seen = input; return { success: true, reply: 'fixed it' }; },
    });
    await runner.runClaim(claim as any);
    expect(seen.issueMode).toBe(true);
    expect(seen.sessionId).toBe('issue-CL-1');
    expect(calls).toContain('comment:fixed it');
    expect(calls).not.toContain('close');
    expect(calls).toContain('release');
  });

  test('triage mode claims triage capability and uses the triage prompt', async () => {
    const claim = {
      issue: { publicNo: 'CL-4', type: 'crash', status: 'new', title: 'triage me' },
      leaseToken: 'l4', leaseExpiresAt: 'x',
    };
    let capabilities: string[] = [];
    let prompt = '';
    const client = {
      claim: async (input: any) => { capabilities = input.capabilities; return claim; },
      heartbeat: async () => ({}),
      release: async () => {},
      comment: async () => {},
      requestClose: async () => {},
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      mode: 'triage',
      prompt: async input => { prompt = input.prompt; return { success: true, reply: 'triaged' }; },
    });
    await runner.runOnce();
    expect(capabilities).toEqual([ 'triage' ]);
    expect(prompt).toContain('分诊助手');
    expect(prompt).toContain('issue_triage');
  });

  test('runner attaches artifact evidence and draft MR link', async () => {
    const claim = {
      issue: { publicNo: 'CL-3', type: 'bug', status: 'ready', title: 'z' },
      leaseToken: 'l3',
      leaseExpiresAt: 'x',
    };
    const calls: Array<{ body: string; visibility?: string }> = [];
    const client = {
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => {},
      comment: async (_no: string, _lease: string, body: string, visibility?: string) => {
        calls.push({ body, visibility });
      },
      requestClose: async () => {},
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      artifact: async () => ({
        publicNo: 'CL-3', branch: 'dev', head: 'h', changedFiles: [ 'a.ts' ],
        diffStat: ' a.ts | 1 +', patch: 'diff', patchPath: '/tmp/p.patch', createdAt: 'x',
      }),
      draftMr: async () => ({ webUrl: 'https://git/mr/3', branch: 'issue/CL-3' }),
      prompt: async () => ({ success: true, reply: 'fixed' }),
    });
    await runner.runClaim(claim as any);
    expect(calls.some(c => c.visibility === 'internal' && c.body.includes('a.ts'))).toBe(true);
    expect(calls.some(c => c.visibility !== 'internal' && c.body.includes('https://git/mr/3'))).toBe(true);
    expect(calls.some(c => c.visibility !== 'internal' && c.body === 'fixed')).toBe(true);
  });

  test('runner comments the failure and does not request close', async () => {
    const claim = {
      issue: { publicNo: 'CL-2', type: 'bug', status: 'ready', title: 'y' },
      leaseToken: 'l2',
      leaseExpiresAt: 'x',
    };
    const calls: string[] = [];
    const client = {
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => { calls.push('release'); },
      comment: async (_no: string, _lease: string, body: string) => { calls.push(body); },
      requestClose: async () => { calls.push('close'); },
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      prompt: async () => ({ success: false, error: 'boom' }),
    });
    await runner.runClaim(claim as any);
    expect(calls.some(c => c.includes('修复中止：boom'))).toBe(true);
    expect(calls).not.toContain('close');
    expect(calls).toContain('release');
  });

  // ── ⭐⭐ plan 047 §9（用户 2026-12-10 确认）—— 托管回合收尾规则 ──────────

  test('plan 047 §9 —— parseManagedConclusion / buildMissingInfoQuestion（纯函数）', () => {
    expect(parseManagedConclusion('[结论:已完成]\n根因是 x')).toEqual({ kind: 'done', body: '根因是 x' });
    expect(parseManagedConclusion('[结论:需补充信息]\n需要补充：版本号').kind).toBe('need_info');
    expect(parseManagedConclusion('[结论:执行失败]\n构建失败').kind).toBe('failed');
    // 无标记 ⇒ unknown（保守：只评论，不自动结案/追问）
    expect(parseManagedConclusion('修好了').kind).toBe('unknown');
    // 标记必须独占一行 —— 带后缀不算
    expect(parseManagedConclusion('[结论:已完成] 搞定').kind).toBe('unknown');
    // 提示词必须包含结论标记要求（对齐解析器）
    expect(buildManagedIssuePrompt({ issue: { publicNo: 'CL-9', type: 'bug', title: 't' } } as any, '/w'))
      .toContain('[结论:已完成]');
  });

  test('plan 047 §9 —— 需补充信息 ⇒ 提取为单个 missing_info 问题（服务端形状）', () => {
    const q = buildMissingInfoQuestion('结论如下。\n需要补充：\n- 复现步骤\n- 版本号');
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ key: 'missing_info', type: 'text' });
    expect(String(q[0].label)).toContain('复现步骤');
    // 无「需要补充」小节 ⇒ 整段兜底
    expect(buildMissingInfoQuestion('缺环境信息')[0]).toMatchObject({ key: 'missing_info' });
    // 空文本 ⇒ 默认话术
    expect(String(buildMissingInfoQuestion('')[0].label)).toContain('请补充');
  });

  test('plan 047 §9 —— 托管单成功 ⇒ 自动申请结案（不直接置已完成）', async () => {
    const claim = {
      issue: { publicNo: 'CL-20', type: 'bug', status: 'in_progress', title: 'managed' },
      leaseToken: 'l20',
      leaseExpiresAt: 'x',
    };
    const calls: Array<{ op: string; body?: string; visibility?: string; evidence?: any }> = [];
    const client = {
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => { calls.push({ op: 'release' }); },
      comment: async (_no: string, _lease: string, body: string, visibility?: string) => {
        calls.push({ op: 'comment', body, visibility });
      },
      ask: async () => { calls.push({ op: 'ask' }); },
      requestClose: async (_no: string, _lease: string, evidence: any) => {
        calls.push({ op: 'close', evidence });
      },
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      artifact: async () => null,
      prompt: async () => ({ success: true, reply: '[结论:已完成]\n根因 / 改动 / 测试都齐了' }),
    });
    const result = await runner.runManagedClaim(claim as any, { workdir: '/tmp/repo', lease: true });
    expect(result.success).toBe(true);
    // 评论里不再重复标记行
    expect(calls.some(c => c.op === 'comment' && c.body === '根因 / 改动 / 测试都齐了' && !c.visibility)).toBe(true);
    // 自动申请结案（→ 待验证），带证据
    const close = calls.find(c => c.op === 'close');
    expect(close).toBeTruthy();
    expect(close?.evidence).toMatchObject({ source: 'managed-runner', hasArtifact: false });
    expect(String(close?.evidence?.summary)).toContain('根因');
    // 不该触发 ask
    expect(calls.some(c => c.op === 'ask')).toBe(false);
  });

  test('plan 047 §9 —— 需补充信息 ⇒ 自动 ask；失败/无标记 ⇒ 只评论', async () => {
    const claim = {
      issue: { publicNo: 'CL-21', type: 'bug', status: 'in_progress', title: 'managed-2' },
      leaseToken: 'l21',
      leaseExpiresAt: 'x',
    };
    const ops: string[] = [];
    const makeClient = () => ({
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => {},
      comment: async () => { ops.push('comment'); },
      ask: async (_no: string, _lease: string, questions: any[]) => { ops.push(`ask:${questions[0]?.key}`); },
      requestClose: async () => { ops.push('close'); },
    });

    // 需补充信息 ⇒ ask（→ 待补充），绝不自动结案
    const r1 = new IssueAgentRunner({
      client: makeClient() as any,
      repoPath: '/tmp/repo',
      artifact: async () => null,
      prompt: async () => ({ success: true, reply: '[结论:需补充信息]\n需要补充：日志文件' }),
    });
    await r1.runManagedClaim(claim as any, { workdir: '/tmp/repo', lease: true });
    expect(ops).toContain('ask:missing_info');
    expect(ops).not.toContain('close');

    // 执行失败 ⇒ 只评论失败原因，不结案不追问
    ops.length = 0;
    const r2 = new IssueAgentRunner({
      client: makeClient() as any,
      repoPath: '/tmp/repo',
      artifact: async () => null,
      prompt: async () => ({ success: true, reply: '[结论:执行失败]\n测试没过，原因是 xxx' }),
    });
    await r2.runManagedClaim(claim as any, { workdir: '/tmp/repo', lease: true });
    expect(ops).toEqual([ 'comment' ]);

    // 无标记（旧版提示词 / 模型没守规矩）⇒ 保守：只评论
    ops.length = 0;
    const r3 = new IssueAgentRunner({
      client: makeClient() as any,
      repoPath: '/tmp/repo',
      artifact: async () => null,
      prompt: async () => ({ success: true, reply: '看起来修好了' }),
    });
    await r3.runManagedClaim(claim as any, { workdir: '/tmp/repo', lease: true });
    expect(ops).toEqual([ 'comment' ]);
  });

  test('plan 047 §9 —— 结案申请失败不阻塞（服务端拒绝重复申请时只记 internal 评论）', async () => {
    const claim = {
      issue: { publicNo: 'CL-22', type: 'bug', status: 'in_progress', title: 'managed-3' },
      leaseToken: 'l22',
      leaseExpiresAt: 'x',
    };
    const calls: Array<{ body: string; visibility?: string }> = [];
    const client = {
      claim: async () => claim,
      heartbeat: async () => ({}),
      release: async () => {},
      comment: async (_no: string, _lease: string, body: string, visibility?: string) => {
        calls.push({ body, visibility });
      },
      ask: async () => {},
      requestClose: async () => {
        throw new Error('closure_request already exists');
      },
    };
    const runner = new IssueAgentRunner({
      client: client as any,
      repoPath: '/tmp/repo',
      artifact: async () => null,
      prompt: async () => ({ success: true, reply: '[结论:已完成]\n修好了' }),
    });
    const result = await runner.runManagedClaim(claim as any, { workdir: '/tmp/repo', lease: true });
    expect(result.success).toBe(true);
    // 结论评论已保留，失败原因记 internal
    expect(calls.some(c => !c.visibility && c.body === '修好了')).toBe(true);
    expect(calls.some(c => c.visibility === 'internal' && c.body.includes('自动结案申请未成功'))).toBe(true);
  });

  test('pair posts the code without requiring auth', async () => {
    let body: any = null;
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      fetchImpl: (async (_url: string, init: any) => {
        body = JSON.parse(init.body);
        return response(200, { status: 0, data: { deviceId: 'd1', deviceToken: 'cld_new', agentRole: 'issue-fixer' } });
      }) as any,
    });
    const result = await client.pair({ code: '1234', deviceName: 'fixer-1' });
    expect(body.code).toBe('1234');
    expect(result.deviceToken).toBe('cld_new');
  });
});
