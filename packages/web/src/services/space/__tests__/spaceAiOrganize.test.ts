/**
 * spaceAiOrganize.test.ts —— plan 166 W2-6 **L4 AI 整理在渲染进程的唯一出口**守卫。
 *
 * 它守的是六件事（每一条都能被变异打红，见 plan §5）：
 *
 * 1. **返回值必须校验**（React #31 的教训）：形状不对就抛错，不把 `undefined` 塞进 state；
 * 2. **没凭据不建运行记录**：`resolveLlm()` 为空时 **`space_ai_run_begin` 一次都不许调**
 *    —— 否则每小时的 tick 会堆一条 `skipped`，而 `space_ai_due` 拿「上一次运行」当窗口起点，
 *    空跑会把真正的整理推迟一整个周期；
 * 3. **任何一步失败都要 `run_finish` 收口**：`begin` 之后抛异常（脚本 reject / 形状不对）
 *    必须把那条 `running` 记录结束掉，否则整理被 `already-running` 永久挡住；
 * 4. **`tokensUsed` 缺失就不传**（不是传 0）：上游不回报 usage 是常态；
 * 5. **单飞**：cron tick 与手动按钮撞上时只跑一次；
 * 6. **频率门在服务端**：渲染侧不许自己算「到没到期」，只认 `space_ai_due`。
 *
 * ⭐ 另外两条源码守卫：`invoke` 的第二个参数必须是对象字面量（传变量 / 展开会被 sidecar 的
 * 命令参数契约守卫整个漏掉，等于不查）；本模块**不许**出现任何写盘 API（只出提案）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../scriptRunner', () => ({ scriptRunner: { run: vi.fn() } }));

import { invoke } from '../../tauri';
import {
  applyAiProposal,
  decideAiProposal,
  fetchAiDue,
  fetchAiProposals,
  fetchAiRuns,
  fetchAiSettings,
  runSpaceAiOrganize,
  setAiFrequency,
  __resetSpaceAiInFlightForTests,
} from '../spaceAiOrganize';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const mockInvoke = vi.mocked(invoke);

const CREDS = {
  provider: 'openai',
  model: 'gpt-x',
  apiKey: 'sk-test',
  baseUrl: 'https://llm.example',
  api: 'openai-completions',
};

/** 记录每个命令收到的参数，并按表路由返回值。 */
let calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];

function route(handlers: Record<string, (args: Record<string, unknown>) => unknown>): void {
  mockInvoke.mockImplementation(async (cmd: unknown, args: unknown) => {
    calls.push({ cmd: cmd as string, args: (args ?? {}) as Record<string, unknown> });
    const h = handlers[cmd as string];
    if (!h) throw new Error(`unexpected command: ${String(cmd)}`);
    return h((args ?? {}) as Record<string, unknown>);
  });
}

function argsOf(cmd: string): Record<string, unknown>[] {
  return calls.filter((c) => c.cmd === cmd).map((c) => c.args);
}

function beginResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: 'run-1',
    rootPath: '/ws/demo',
    trigger: 'manual',
    input: {
      files: [
        {
          path: 'a.md',
          title: 'A',
          summary: '关于 A 的短摘要',
          headings: ['A'],
          tags: [],
          links: [],
          rating: null,
          maturity: 'draft',
          readOnly: false,
        },
      ],
    },
    stats: { fileCount: 1, finalCount: 0, skippedCount: 3 },
    budget: { maxFiles: 120, summaryChars: 160, maxOutputTokens: 4000 },
    ...over,
  };
}

function finishResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { runId: 'run-1', status: 'done', saved: 1, dropped: [], ...over };
}

const okScript = (data: unknown) =>
  vi.fn(async () => ({ success: true, data, durationMs: 1 }));

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  __resetSpaceAiInFlightForTests();
});

/* ───────────────────────────── wrapper ───────────────────────────── */

describe('命令 wrapper（形状校验 + 参数键）', () => {
  it('⭐ 设置读写：参数键显式，非法 frequency ⇒ 抛错', async () => {
    route({
      space_ai_settings_get: () => ({ frequency: 'monthly', updatedAt: null }),
      space_ai_settings_set: () => ({ frequency: 'weekly', updatedAt: '2026-12-06T00:00:00Z' }),
    });
    const s = await fetchAiSettings();
    expect(s.frequency).toBe('monthly');
    expect(s.updatedAt).toBeNull();
    expect(argsOf('space_ai_settings_get')[0]).toEqual({});

    const w = await setAiFrequency('weekly');
    expect(w.frequency).toBe('weekly');
    expect(argsOf('space_ai_settings_set')[0]).toEqual({ frequency: 'weekly' });

    route({ space_ai_settings_get: () => ({ frequency: 'daily', updatedAt: null }) });
    await expect(fetchAiSettings()).rejects.toThrow(/invalid frequency field \(daily\)/);
  });

  it('⭐ 频率门原样透传（due / reason / frequency / lastRunAt）', async () => {
    route({
      space_ai_due: () => ({
        due: false,
        reason: 'within-window',
        frequency: 'monthly',
        lastRunAt: '2026-12-01T00:00:00Z',
      }),
    });
    const d = await fetchAiDue();
    expect(argsOf('space_ai_due')[0]).toEqual({});
    expect(d).toEqual({
      due: false,
      reason: 'within-window',
      frequency: 'monthly',
      lastRunAt: '2026-12-01T00:00:00Z',
    });
  });

  it('⭐ runs_list：不传 limit 就不带这个键；tokensUsed null 如实保留', async () => {
    route({
      space_ai_runs_list: () => ({
        runs: [
          {
            id: 'r1',
            trigger: 'manual',
            status: 'done',
            model: 'gpt-x',
            tokensUsed: null,
            fileCount: 2,
            skippedCount: 0,
            finalCount: 1,
            proposalCount: 3,
            droppedCount: 1,
            appliedCount: 2,
            error: null,
            note: null,
            startedAt: '2026-12-06T00:00:00Z',
            finishedAt: '2026-12-06T00:01:00Z',
          },
        ],
      }),
    });
    const runs = await fetchAiRuns();
    // ⚠️ 必须用 toStrictEqual / 显式查键：`toEqual` 会把 `{ limit: undefined }` 当成 `{}`
    expect(argsOf('space_ai_runs_list')[0]).toStrictEqual({});
    expect('limit' in argsOf('space_ai_runs_list')[0]!).toBe(false);
    expect(runs[0]!.tokensUsed).toBeNull(); // 「没回报」不许被吞成 0
    expect(runs[0]!.appliedCount).toBe(2);

    calls = [];
    await fetchAiRuns(10);
    expect(argsOf('space_ai_runs_list')[0]).toStrictEqual({ limit: 10 });
  });

  it('⭐ proposals_list：筛选键显式传（不筛 ⇒ null）；actionable 用服务端真值', async () => {
    route({
      space_ai_proposals_list: () => ({
        proposals: [
          {
            id: 'p1',
            runId: 'r1',
            kind: 'fix-broken-link',
            actionable: false,
            status: 'pending',
            title: '断链',
            reason: '',
            files: ['a.md'],
            payload: {},
            result: null,
            createdAt: '2026-12-06T00:00:00Z',
            decidedAt: null,
          },
        ],
      }),
    });
    const list = await fetchAiProposals({ status: 'pending' });
    expect(argsOf('space_ai_proposals_list')[0]).toEqual({ runId: null, status: 'pending' });
    expect(list[0]!.actionable).toBe(false); // 服务端说不可一键应用 ⇒ 就是不可
    expect(list[0]!.files).toEqual(['a.md']);
  });

  it('⭐ decide / apply：参数键显式；apply 回 changed / result / proposal', async () => {
    const proposal = {
      id: 'p1',
      runId: 'r1',
      kind: 'add-tags',
      actionable: true,
      status: 'applied',
      title: '补标签',
      reason: '缺标签',
      files: ['a.md'],
      payload: { tags: ['x'] },
      result: '已写入 a.md',
      createdAt: '2026-12-06T00:00:00Z',
      decidedAt: '2026-12-06T00:02:00Z',
    };
    route({
      space_ai_proposal_decide: () => ({ ...proposal, status: 'ignored' }),
      space_ai_proposal_apply: () => ({
        proposalId: 'p1',
        status: 'applied',
        changed: ['a.md'],
        result: '已写入 a.md',
        proposal,
      }),
    });
    const d = await decideAiProposal('p1', 'ignored');
    expect(argsOf('space_ai_proposal_decide')[0]).toEqual({ proposalId: 'p1', decision: 'ignored' });
    expect(d.status).toBe('ignored');

    const a = await applyAiProposal('p1');
    expect(argsOf('space_ai_proposal_apply')[0]).toEqual({ proposalId: 'p1' });
    expect(a.changed).toEqual(['a.md']);
    expect(a.proposal.status).toBe('applied');
  });

  it('⭐ 形状不对 ⇒ 抛错（不许把 undefined / 错形状塞进 state）', async () => {
    route({ space_ai_settings_get: () => undefined });
    await expect(fetchAiSettings()).rejects.toThrow(/returned a non-object value/);

    route({ space_ai_runs_list: () => ({ runs: 'nope' }) });
    await expect(fetchAiRuns()).rejects.toThrow(/invalid runs field/);

    route({ space_ai_proposals_list: () => ({ proposals: [{ id: 'p1' }] }) });
    await expect(fetchAiProposals()).rejects.toThrow(/invalid proposals\[\]\.runId field/);

    route({ space_ai_proposal_apply: () => ({ proposalId: 'p1', status: 'applied', changed: [] }) });
    await expect(applyAiProposal('p1')).rejects.toThrow(/invalid result field/);
  });
});

/* ───────────────────────────── 编排 ───────────────────────────── */

describe('runSpaceAiOrganize（begin → 脚本 → finish）', () => {
  it('⭐ 正常路径：凭据透传给脚本，提案与 token 如实回报', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () =>
        finishResult({ saved: 2, dropped: [{ index: 3, reason: 'unknown-kind:zzz' }] }),
    });
    const runScript = okScript({
      proposals: [{ kind: 'add-tags', title: 't', files: ['a.md'], payload: { tags: ['x'] } }],
      usage: { totalTokens: 123 },
      notes: '只看了短摘要',
    });

    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript,
    });

    expect(argsOf('space_ai_run_begin')[0]).toEqual({ trigger: 'manual' });
    expect(runScript).toHaveBeenCalledTimes(1);
    const [name, input, options] = runScript.mock.calls[0]!;
    expect(name).toBe('space-ai-organize');
    expect(input).toMatchObject({
      provider: CREDS.provider,
      model: CREDS.model,
      apiKey: CREDS.apiKey,
      baseUrl: CREDS.baseUrl,
      api: CREDS.api,
    });
    expect((input as { files: unknown[] }).files).toHaveLength(1);
    expect(options).toEqual({ timeoutMs: 5 * 60_000 });

    const fin = argsOf('space_ai_run_finish')[0]!;
    expect(fin).toMatchObject({ runId: 'run-1', model: 'gpt-x', note: '只看了短摘要', tokensUsed: 123 });
    expect(Array.isArray(fin.proposals)).toBe(true);

    expect(out).toMatchObject({
      ran: true,
      runId: 'run-1',
      status: 'done',
      saved: 2,
      tokensUsed: 123,
    });
    expect(out.dropped).toEqual([{ index: 3, reason: 'unknown-kind:zzz' }]);
  });

  it('⭐ 上游没回报 usage ⇒ 不传 tokensUsed（**不许传 0**）', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [], usage: null }),
    });
    const fin = argsOf('space_ai_run_finish')[0]!;
    expect('tokensUsed' in fin).toBe(false);
    expect(out.tokensUsed).toBeNull();
  });

  it('⭐ 没凭据 ⇒ 不建运行记录（begin 一次都不许调）', async () => {
    route({});
    const runScript = okScript({ proposals: [] });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => null,
      runScript,
    });
    expect(out).toEqual({ ran: false, reason: 'no-llm-credentials' });
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(runScript).not.toHaveBeenCalled();
  });

  it('⭐ 脚本失败 ⇒ finish 记 error，不留提案', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ status: 'failed', saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: vi.fn(async () => ({ success: false, error: 'LLM 502', durationMs: 1 })),
    });
    const fin = argsOf('space_ai_run_finish')[0]!;
    expect(fin).toEqual({ runId: 'run-1', error: 'LLM 502', model: 'gpt-x' });
    expect(out).toMatchObject({ ran: true, status: 'failed', saved: 0, error: 'LLM 502' });
  });

  it('⭐⭐ 脚本回 `error`（模型输出解析不出来）⇒ 记 failed 并**保留 token**，不许写成「完成 + 0 条」', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ status: 'failed', saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({
        proposals: [],
        usage: { totalTokens: 4806 },
        error: 'unable to parse LLM response',
      }),
    });
    const fin = argsOf('space_ai_run_finish')[0]!;
    // ⭐ 必须是 error 分支（不是 proposals 分支），且 token 如实带过去（模型真跑了）
    expect(fin).toEqual({
      runId: 'run-1',
      error: 'unable to parse LLM response',
      model: 'gpt-x',
      tokensUsed: 4806,
    });
    expect('proposals' in fin).toBe(false);
    expect(out).toMatchObject({
      ran: true,
      runId: 'run-1',
      status: 'failed',
      saved: 0,
      tokensUsed: 4806,
      error: 'unable to parse LLM response',
    });
  });

  it('⭐ 脚本回 `error` 且没回报 usage ⇒ 不传 tokensUsed（不许传 0）', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ status: 'failed', saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [], usage: null, error: 'unable to parse LLM response' }),
    });
    const fin = argsOf('space_ai_run_finish')[0]!;
    expect('tokensUsed' in fin).toBe(false);
    expect(out.tokensUsed).toBeNull();
    expect(out.status).toBe('failed');
  });

  it('⭐ begin 之后抛异常 ⇒ 必须 finish 收口（否则 running 永久挡住下一次）', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ status: 'failed', saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: vi.fn(async () => {
        throw new Error('脚本炸了');
      }),
    });
    expect(argsOf('space_ai_run_finish')[0]).toEqual({ runId: 'run-1', error: '脚本炸了' });
    expect(out).toMatchObject({ ran: true, runId: 'run-1', status: 'failed', error: '脚本炸了' });
  });

  it('⭐ begin 之后的返回值形状不对 ⇒ 也要收口（同一类风险）', async () => {
    route({
      space_ai_run_begin: () => ({ runId: 'run-1' }), // 缺 input
      space_ai_run_finish: () => finishResult({ status: 'failed', saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [] }),
    });
    expect(argsOf('space_ai_run_finish')[0]).toMatchObject({ runId: 'run-1' });
    expect(out.status).toBe('failed');
  });

  it('⭐ begin 自己就抛 ⇒ 没有 running 记录要收口（不许瞎调 finish）', async () => {
    route({});
    mockInvoke.mockRejectedValueOnce(new Error('已有正在进行的整理'));
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [] }),
    });
    expect(out).toEqual({ ran: false, reason: 'begin-failed', error: '已有正在进行的整理' });
    expect(argsOf('space_ai_run_finish')).toHaveLength(0);
  });

  it('⭐ 收口也失败 ⇒ 原始错误照实回报，不吞', async () => {
    route({ space_ai_run_begin: () => beginResult() });
    mockInvoke.mockImplementation(async (cmd: unknown) => {
      calls.push({ cmd: cmd as string, args: {} });
      if (cmd === 'space_ai_run_begin') return beginResult();
      throw new Error('finish 也炸了');
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: vi.fn(async () => {
        throw new Error('原始错误');
      }),
    });
    expect(out.error).toBe('原始错误');
    expect(out.status).toBe('failed');
  });

  it('⭐ 单飞：第二次并发调用直接被挡（cron tick 与手动按钮会撞）', async () => {
    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ saved: 0 }),
    });
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const runScript = vi.fn(async () => {
      await gate;
      return { success: true, data: { proposals: [] }, durationMs: 1 };
    });

    const first = runSpaceAiOrganize({ trigger: 'manual', resolveLlm: () => CREDS, runScript });
    const second = await runSpaceAiOrganize({
      trigger: 'weekly',
      resolveLlm: () => CREDS,
      runScript,
    });
    expect(second).toEqual({ ran: false, reason: 'already-running' });

    release!();
    const out = await first;
    expect(out.ran).toBe(true);
    expect(argsOf('space_ai_run_begin')).toHaveLength(1);

    // ⭐ 跑完之后锁必须释放（否则第二次手动永远点不动）
    const third = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [] }),
    });
    expect(third.ran).toBe(true);
  });

  it('⭐ 抛异常之后锁也要释放（finally）', async () => {
    route({});
    mockInvoke.mockRejectedValueOnce(new Error('boom'));
    await runSpaceAiOrganize({ trigger: 'manual', resolveLlm: () => CREDS, runScript: okScript({}) });

    route({
      space_ai_run_begin: () => beginResult(),
      space_ai_run_finish: () => finishResult({ saved: 0 }),
    });
    const out = await runSpaceAiOrganize({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ proposals: [] }),
    });
    expect(out.ran).toBe(true);
  });
});

/* ───────────────────────────── 源码守卫 ───────────────────────────── */

describe('源码守卫', () => {
  const SRC = stripSourceComments(
    readFileSync(path.join(__dirname, '..', 'spaceAiOrganize.ts'), 'utf8'),
  );

  it('⭐ 每个 invoke 调用点的第二个参数都是对象字面量（传变量会被契约守卫漏掉）', () => {
    const all = SRC.match(/invoke<unknown>\(\s*'space_ai_[a-z_]+'/g) ?? [];
    const literal = SRC.match(/invoke<unknown>\(\s*'space_ai_[a-z_]+',\s*\{/g) ?? [];
    expect(all.length).toBeGreaterThan(0);
    expect(literal.length).toBe(all.length);
  });

  it('⭐ 没有任何展开参数（展开会被当 opaque 跳过对账）', () => {
    const calls = SRC.match(/invoke<unknown>\([^;]*?\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c).not.toContain('...');
  });

  it('⭐ 本模块不写任何文件（只出提案；落盘只在 space_ai_proposal_apply 里）', () => {
    for (const banned of ['writeTextFile', 'writeFile', 'mkdir', 'remove(', 'rename(', 'node:fs', '@tauri-apps/api/fs']) {
      expect(SRC).not.toContain(banned);
    }
  });

  it('⭐ 渲染侧不自己判「哪些 kind 可一键应用」（actionable 是服务端真值）', () => {
    // 本模块若出现 kind 字面量 ⇒ 说明它在自己算 actionable（两套口径）
    for (const kind of ['add-tags', 'create-topic-page', 'fix-broken-link', 'merge-files']) {
      expect(SRC).not.toContain(`'${kind}'`);
    }
  });
});
