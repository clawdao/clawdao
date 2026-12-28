/**
 * spaceAiClassify.test.ts —— plan 166 W2-3 **L2 轻量分类在渲染进程的唯一出口**守卫。
 *
 * 它守的是六件事（每一条都能被变异打红）：
 *
 * 1. **返回值必须校验**（React #31 的教训）：形状不对就抛错；
 * 2. **没凭据不建运行记录**：`resolveLlm()` 为空时 **`space_ai_classify_begin` 一次都不许调**；
 * 3. **任何一步失败都要 `classify_finish` 收口**（`begin` 之后抛异常也要），
 *    否则那条 `running` 会一直挡路；
 * 4. **`tokensUsed` 缺失就不传**（不是传 0）；
 * 5. **单飞**：cron tick 与手动按钮撞上时只跑一次；
 * 6. **开关与候选数在服务端**：渲染侧不许自己判「该不该跑」，只认 `space_ai_classify_status`。
 *
 * ⭐ 另外两条源码守卫：`invoke` 的第二个参数必须是对象字面量（传变量 / 展开会被 sidecar 的
 * 命令参数契约守卫整个漏掉，等于不查）；预算必须**原样透传**给脚本（不写死）。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

vi.mock('../../tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../scriptRunner', () => ({ scriptRunner: { run: vi.fn() } }));

import { invoke } from '../../tauri';
import {
  fetchClassifyRuns,
  fetchClassifyStatus,
  fetchL2Settings,
  maybeRunSpaceAiClassify,
  runSpaceAiClassify,
  setL2Enabled,
  __resetSpaceAiClassifyInFlightForTests,
} from '../spaceAiClassify';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const mockInvoke = vi.mocked(invoke);

const CREDS = {
  provider: 'openai',
  model: 'gpt-x',
  apiKey: 'sk-test',
  baseUrl: 'https://llm.example',
  api: 'openai-completions',
};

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
      files: [{ path: 'a.md', title: 'A', headings: ['A'], tags: [], excerpt: '开头一段' }],
    },
    stats: { fileCount: 1, skippedCount: 2, excluded: {} },
    budget: {
      maxFiles: 40,
      excerptChars: 400,
      summaryChars: 240,
      maxHeadings: 8,
      maxTags: 8,
      maxOutputTokens: 2000,
    },
    ...over,
  };
}

function statusResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    total: 10,
    classified: 4,
    pending: 6,
    excluded: { final: 1, empty: 2, tempArtifact: 0, ratedUseless: 1, unhashable: 0 },
    lastRun: null,
    ...over,
  };
}

const okScript = (data: unknown) => vi.fn(async () => ({ success: true, data }) as never);

beforeEach(() => {
  calls = [];
  mockInvoke.mockReset();
  __resetSpaceAiClassifyInFlightForTests();
});

/* ───────────────────────────── 读取与开关 ───────────────────────────── */

describe('读取与开关', () => {
  it('① fetchL2Settings / setL2Enabled：参数与返回值校验', async () => {
    route({
      space_ai_l2_get: () => ({ enabled: true, updatedAt: '2026-12-06T00:00:00Z' }),
      space_ai_l2_set: () => ({ enabled: false, updatedAt: '2026-12-06T00:01:00Z' }),
    });
    expect(await fetchL2Settings()).toEqual({ enabled: true, updatedAt: '2026-12-06T00:00:00Z' });
    expect(await setL2Enabled(false)).toEqual({
      enabled: false,
      updatedAt: '2026-12-06T00:01:00Z',
    });
    expect(argsOf('space_ai_l2_set')[0]).toStrictEqual({ enabled: false });
  });

  it('② 形状不对 ⇒ 抛错（不许把 undefined 塞进 state）', async () => {
    route({ space_ai_l2_get: () => null });
    await expect(fetchL2Settings()).rejects.toThrow(/non-object/);

    route({ space_ai_classify_status: () => ({ enabled: true, total: 1, classified: 0, pending: 0 }) });
    await expect(fetchClassifyStatus()).rejects.toThrow(/excluded/);
  });

  it('③ fetchClassifyStatus：候选 / 排除项 / lastRun 如实解析', async () => {
    route({
      space_ai_classify_status: () =>
        statusResult({
          lastRun: {
            id: 'r1',
            trigger: 'auto',
            status: 'done',
            model: 'm',
            tokensUsed: null,
            fileCount: 3,
            skippedCount: 1,
            savedCount: 3,
            droppedCount: 0,
            error: null,
            startedAt: '2026-12-06T00:00:00Z',
            finishedAt: '2026-12-06T00:01:00Z',
          },
        }),
    });
    const s = await fetchClassifyStatus();
    expect(s.pending).toBe(6);
    expect(s.excluded.empty).toBe(2);
    expect(s.lastRun?.tokensUsed).toBeNull();
    expect(s.lastRun?.savedCount).toBe(3);
  });

  it('④ fetchClassifyRuns：传 limit 就带键，不传就不带', async () => {
    route({ space_ai_classify_runs_list: () => ({ runs: [] }) });
    await fetchClassifyRuns(5);
    await fetchClassifyRuns();
    expect(argsOf('space_ai_classify_runs_list')[0]).toStrictEqual({ limit: 5 });
    expect(argsOf('space_ai_classify_runs_list')[1]).toStrictEqual({});
  });
});

/* ───────────────────────────── 跑一次 ───────────────────────────── */

describe('跑一次分类', () => {
  it('⑤ ⭐ 没凭据 ⇒ begin 一次都不调（空跑会堆垃圾行、推后窗口）', async () => {
    route({});
    const out = await runSpaceAiClassify({ trigger: 'auto', resolveLlm: () => null });
    expect(out).toEqual({ ran: false, reason: 'no-llm-credentials' });
    expect(calls).toEqual([]);
  });

  it('⑥ begin 回 runId=null ⇒ 不调脚本、不调 finish', async () => {
    route({ space_ai_classify_begin: () => beginResult({ runId: null, reason: 'no-candidates' }) });
    const runScript = vi.fn();
    const out = await runSpaceAiClassify({
      trigger: 'auto',
      resolveLlm: () => CREDS,
      runScript: runScript as never,
    });
    expect(out).toEqual({ ran: false, reason: 'no-candidates' });
    expect(runScript).not.toHaveBeenCalled();
    expect(argsOf('space_ai_classify_finish')).toEqual([]);
  });

  it('⑦ 正常路径：begin → 脚本 → finish；预算原样透传；tokensUsed 缺失就不传', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'done', saved: 1, dropped: [] }),
    });
    const runScript = okScript({
      items: [{ path: 'a.md', category: 'note', summary: '摘要' }],
      usage: null,
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: runScript as never,
    });
    expect(out.ran).toBe(true);
    expect(out.saved).toBe(1);
    expect(out.tokensUsed).toBeNull();

    const scriptInput = runScript.mock.calls[0][1] as Record<string, unknown>;
    expect(scriptInput.budget).toEqual({
      maxHeadings: 8,
      maxTags: 8,
      excerptChars: 400,
      maxOutputTokens: 2000,
    });
    expect(scriptInput.model).toBe('gpt-x');
    // ⭐ tokensUsed 缺失 ⇒ finish 的参数里**没有这个键**（不是 0）
    const finishArgs = argsOf('space_ai_classify_finish')[0];
    expect('tokensUsed' in finishArgs).toBe(false);
    expect(finishArgs.items).toEqual([{ path: 'a.md', category: 'note', summary: '摘要' }]);
  });

  it('⑧ 上游回报了 usage ⇒ tokensUsed 如实传', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'done', saved: 1, dropped: [] }),
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ items: [], usage: { totalTokens: 4321 } }) as never,
    });
    expect(out.tokensUsed).toBe(4321);
    expect(argsOf('space_ai_classify_finish')[0].tokensUsed).toBe(4321);
  });

  it('⑨ 脚本失败 ⇒ finish 带 error（收口那条 running）', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'failed', saved: 0, dropped: [] }),
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: vi.fn(async () => ({ success: false, error: '脚本炸了' })) as never,
    });
    expect(out.status).toBe('failed');
    expect(out.error).toBe('脚本炸了');
    expect(argsOf('space_ai_classify_finish')[0].error).toBe('脚本炸了');
  });

  it('⑨b ⭐⭐ 脚本回 `error`（模型输出解析不出来）⇒ 记 failed 并**保留 token**，不许写成「完成 + 0 条」', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'failed', saved: 0, dropped: [] }),
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({
        items: [],
        usage: { totalTokens: 2782 },
        error: 'unable to parse LLM response',
      }) as never,
    });
    const fin = argsOf('space_ai_classify_finish')[0];
    expect(fin).toStrictEqual({
      runId: 'run-1',
      error: 'unable to parse LLM response',
      model: CREDS.model,
      tokensUsed: 2782,
    });
    expect('items' in fin).toBe(false);
    expect(out).toMatchObject({
      ran: true,
      runId: 'run-1',
      status: 'failed',
      saved: 0,
      tokensUsed: 2782,
      error: 'unable to parse LLM response',
    });
  });

  it('⑨c 脚本回 `error` 且没回报 usage ⇒ 不传 tokensUsed（不许传 0）', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'failed', saved: 0, dropped: [] }),
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: okScript({ items: [], usage: null, error: 'unable to parse LLM response' }) as never,
    });
    expect('tokensUsed' in argsOf('space_ai_classify_finish')[0]).toBe(false);
    expect(out.tokensUsed).toBeNull();
    expect(out.status).toBe('failed');
  });

  it('⑩ ⭐ begin 之后抛异常（脚本 reject）⇒ 也要 finish 收口', async () => {
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'failed', saved: 0, dropped: [] }),
    });
    const out = await runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: vi.fn(async () => {
        throw new Error('模型超时');
      }) as never,
    });
    expect(out.status).toBe('failed');
    expect(argsOf('space_ai_classify_finish')[0].error).toBe('模型超时');
  });

  it('⑪ begin 自己抛错 ⇒ 没有 running 要收口，直接回报 begin-failed', async () => {
    route({
      space_ai_classify_begin: () => {
        throw new Error('已有正在进行的分类');
      },
    });
    const out = await runSpaceAiClassify({ trigger: 'auto', resolveLlm: () => CREDS });
    expect(out.ran).toBe(false);
    expect(out.reason).toBe('begin-failed');
    expect(argsOf('space_ai_classify_finish')).toEqual([]);
  });

  it('⑫ 单飞：第二次并发调用直接被挡', async () => {
    const gate: { release?: () => void } = {};
    route({
      space_ai_classify_begin: () => beginResult(),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'done', saved: 0, dropped: [] }),
    });
    const runScript = vi.fn(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve({ success: true, data: { items: [] } } as never);
        }),
    );
    const first = runSpaceAiClassify({
      trigger: 'manual',
      resolveLlm: () => CREDS,
      runScript: runScript as never,
    });
    // 等第一次真的进到脚本（否则还没到「在飞」那一步）
    await vi.waitFor(() => expect(runScript).toHaveBeenCalledTimes(1));
    const second = await runSpaceAiClassify({ trigger: 'auto', resolveLlm: () => CREDS });
    expect(second).toEqual({ ran: false, reason: 'already-running' });
    gate.release!();
    await first;
    expect(argsOf('space_ai_classify_begin')).toHaveLength(1);
  });
});

/* ───────────────────────────── cron 入口 ───────────────────────────── */

describe('cron 入口（开关与候选数在服务端）', () => {
  it('⑬ 默认关 / 没候选 ⇒ 一次 begin 都不调', async () => {
    route({ space_ai_classify_status: () => statusResult({ enabled: false }) });
    expect(await maybeRunSpaceAiClassify({ resolveLlm: () => CREDS })).toEqual({
      ran: false,
      reason: 'disabled',
    });

    route({ space_ai_classify_status: () => statusResult({ pending: 0 }) });
    expect(await maybeRunSpaceAiClassify({ resolveLlm: () => CREDS })).toEqual({
      ran: false,
      reason: 'no-candidates',
    });
    expect(calls.filter((c) => c.cmd === 'space_ai_classify_begin')).toEqual([]);
  });

  it('⑭ 开着且有候选 ⇒ 用 trigger=auto 跑', async () => {
    route({
      space_ai_classify_status: () => statusResult(),
      space_ai_classify_begin: () => beginResult({ trigger: 'auto' }),
      space_ai_classify_finish: () => ({ runId: 'run-1', status: 'done', saved: 1, dropped: [] }),
    });
    const out = await maybeRunSpaceAiClassify({
      resolveLlm: () => CREDS,
      runScript: okScript({ items: [], usage: null }) as never,
    });
    expect(out.ran).toBe(true);
    expect(argsOf('space_ai_classify_begin')[0]).toStrictEqual({ trigger: 'auto' });
  });
});

/* ───────────────────────────── 源码守卫 ───────────────────────────── */

describe('源码守卫', () => {
  const src = stripSourceComments(
    readFileSync(path.resolve(__dirname, '..', 'spaceAiClassify.ts'), 'utf-8'),
  );

  it('⑮ ⭐ invoke 的第二个参数必须是对象字面量（传变量会被契约守卫整个漏掉）', () => {
    const sites = [...src.matchAll(/invoke<unknown>\(\s*'([a-z_0-9]+)'\s*,\s*([^\n)]*)/g)];
    expect(sites.length).toBeGreaterThan(0);
    for (const m of sites) {
      expect(m[2].trim().startsWith('{')).toBe(true);
    }
    // 展开 / 变量一律不许
    expect(src).not.toMatch(/invoke<unknown>\([^)]*\.\.\./);
  });

  it('⑯ 不许出现写盘 API（分类只写 DB，不写文件）', () => {
    expect(src).not.toMatch(/writeFile|appendFile|unlink|rmSync|mkdir/);
  });
});
