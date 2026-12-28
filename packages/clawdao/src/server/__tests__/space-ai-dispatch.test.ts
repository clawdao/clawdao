/**
 * plan 166 §4.29（S2/S3）—— AI 整理改走**派工会话**的守卫（`space_ai_dispatch`）。
 *
 * ## 它守的是六件事
 *
 * 1. **参数闸门**：trigger 白名单 / originSessionKey 必填；
 * 2. **空空间不派工**：没有候选 ⇒ 运行记 `skipped`（不烧模型）；
 * 3. **固定整理员**：不存在 ⇒ 用 `employeeCreate` 建（同一条落库路径，不另写 INSERT）；
 * 4. ⭐ **单一机制**：候选来自 `spaceAiRunBegin`、提案校验来自
 *    `spaceAiRunFinish`（经 `space_tidy_submit` 工具）⇒ 提示词里不许出现
 *    「自己算候选」或「直接落盘」的承诺；
 * 5. ⭐ **收口**：回合结束但提案没提交 ⇒ 运行如实记 `failed`（绝不留假成功）；
 * 6. **定时才发 CEO 摘要**：`scheduled: true` ⇒ persistReport 被调；
 *    手动 ⇒ 不调（用户拍板：手动=会话可见即可）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`），
 *    与 `space-ai-organize.test.ts` 同款。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { spaceAiRunBegin, spaceAiRunsList } from '../commands/space-ai-organize';
import {
  buildTidyDispatchPrompt,
  ensureTidier,
  spaceAiDispatch,
  TIDY_EMPLOYEE_NAME,
  type SpaceAiDispatchDeps,
} from '../commands/space-ai-dispatch';
import { execSpaceTidySubmit, SPACE_TIDY_SUBMIT_TOOL_NAME } from '../extensions/space-tidy-submit';
import type { RosterEmployee } from '../extensions/employee-roster';
import type { DispatchPromptRequest, DispatchPromptResponse } from '../extensions/dispatch-types';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function runStatus(runId: string): string | undefined {
  const row = getMainDb()
    .prepare('SELECT status FROM kb_ai_runs WHERE id = ?')
    .get(runId) as { status: string } | undefined;
  return row?.status;
}

/** 轮询等运行离开 running（收口是异步的）。 */
async function waitForSettle(runId: string, timeoutMs = 3000): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = runStatus(runId);
    if (status && status !== 'running') return status;
    await new Promise((r) => setTimeout(r, 10));
  }
  return runStatus(runId);
}

function fakeEmployee(partial: Partial<RosterEmployee> & { id: string; name: string }): RosterEmployee {
  return {
    title: '',
    role: 'member',
    status: 'created',
    orgId: 'org-test',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: '',
    personality: '',
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: '',
    modelName: '',
    canDelegate: false,
    canEscalate: true,
    isFallback: false,
    toolAccess: 'readwrite',
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...partial,
  } as RosterEmployee;
}

/** 全注入依赖 + 调用记录（每个用例自己配 promptEmployee 行为）。 */
function makeDeps(opts?: {
  roster?: RosterEmployee[];
  submitInPrompt?: boolean;
}) {
  let roster = opts?.roster ? [...opts.roster] : [];
  const created: string[] = [];
  const prompts: string[] = [];
  const published: Array<{ topic: string; type: string }> = [];
  const persisted: Array<{ sessionKey: string; text: string }> = [];
  const deps: SpaceAiDispatchDeps = {
    readRoster: () => roster,
    createEmployee: (args) => {
      const input = (args.input ?? {}) as { name?: string; modelProvider?: string; modelName?: string };
      created.push(input.name ?? '');
      roster = [
        ...roster,
        fakeEmployee({
          id: `tidier-${created.length}`,
          name: input.name ?? TIDY_EMPLOYEE_NAME,
          ...(input.modelProvider ? { modelProvider: input.modelProvider } : {}),
          ...(input.modelName ? { modelName: input.modelName } : {}),
        }),
      ];
      return { ok: true } as never;
    },
    promptEmployee: async (_employeeId: string, req: DispatchPromptRequest): Promise<DispatchPromptResponse> => {
      prompts.push(req.prompt);
      const m = req.prompt.match(/runId=([^\s」】]+)/);
      if (opts?.submitInPrompt && m) {
        const r = execSpaceTidySubmit({
          runId: m[1],
          proposals: [
            {
              kind: 'add-tags',
              title: '补标签',
              reason: '有明确主题词',
              files: ['notes/a.md'],
              payload: { tags: ['测试'] },
            },
          ],
          model: 'test-model',
        });
        if (r.isError) throw new Error(String((r.content[0] as { text: string }).text));
      }
      return { success: true, reply: '结论：提交了提案' };
    },
    publish: (topic: string, event: Record<string, unknown>) => {
      published.push({ topic, type: String(event.type ?? '') });
    },
    persistReport: (sessionKey: string, text: string) => {
      persisted.push({ sessionKey, text });
    },
  };
  return { deps, roster: () => roster, created, prompts, published, persisted };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-dispatch-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  mkdirSync(root, { recursive: true });
  spaceSetRoot({ rootPath: root });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* ───────────────────────────── 提示词（纯函数） ───────────────────────────── */

describe('buildTidyDispatchPrompt', () => {
  const files = [
    {
      path: 'notes/a.md',
      title: '会议记录',
      summary: '关于发布排期的记录',
      headings: ['排期'],
      tags: ['发布'],
      links: [],
      rating: null,
      maturity: 'draft',
      readOnly: false,
      size: 120,
      ageDays: 3,
      tempDir: false,
      inLinks: 0,
      outLinks: 0,
    },
    {
      path: 'final/spec.md',
      title: '规格书',
      summary: '',
      headings: [],
      tags: [],
      links: [],
      rating: 'final',
      maturity: 'final',
      readOnly: true,
      size: 2048,
      ageDays: 30,
      tempDir: false,
      inLinks: 1,
      outLinks: 0,
    },
  ];
  const budget = {
    mode: 'standard' as const,
    maxFiles: 120,
    summaryChars: 160,
    maxHeadings: 5,
    maxLinks: 8,
    maxTags: 8,
    maxOutputTokens: 4000,
  };

  test('① 包含 runId / 候选 / 模型 / 提交指示与空数组指示', () => {
    const p = buildTidyDispatchPrompt({
      runId: 'r-1',
      trigger: 'manual',
      rootPath: '/tmp/space',
      files,
      budget,
      model: 'test-model',
    });
    expect(p).toContain('runId=r-1');
    expect(p).toContain('notes/a.md');
    expect(p).toContain('test-model');
    expect(p).toContain('space_tidy_submit');
    expect(p).toContain('空数组');
    // ⭐ 收口指示：提交后总结结论即可结束（不给模型留「继续干别的事」的空间）
    expect(p).toContain('总结你的结论');
  });

  test('② 成稿文件带只读锚点标记；铁律明说「只提案、不动文件」', () => {
    const p = buildTidyDispatchPrompt({
      runId: 'r-1',
      trigger: 'deep',
      rootPath: '/tmp/space',
      files,
      budget,
      model: null,
    });
    expect(p).toContain('final/spec.md');
    expect(p).toContain('成稿');
    expect(p).toContain('只提案、不动文件');
    expect(p).toContain('深度整理');
  });
});

/* ───────────────────────────── 整理员解析 / 创建 ───────────────────────────── */

describe('ensureTidier', () => {
  test('③ 已存在 ⇒ 直接用，不新建', () => {
    const { deps, created } = makeDeps({
      roster: [fakeEmployee({ id: 't-1', name: TIDY_EMPLOYEE_NAME })],
    });
    const r = ensureTidier(deps);
    expect(r.employee.id).toBe('t-1');
    expect(r.created).toBe(false);
    expect(created).toEqual([]);
  });

  test('④ 不存在 ⇒ 用 employeeCreate 建（同一条落库路径）', () => {
    const { deps, created } = makeDeps({ roster: [] });
    const r = ensureTidier(deps);
    expect(r.created).toBe(true);
    expect(created).toEqual([TIDY_EMPLOYEE_NAME]);
    expect(r.employee.id).toBe('tidier-1');
  });
});

/* ───────────────────────────── 派工命令 ───────────────────────────── */

describe('spaceAiDispatch', () => {
  test('⑤ 参数闸门：trigger 白名单 / originSessionKey 必填', () => {
    const { deps } = makeDeps();
    expect(spaceAiDispatch({ trigger: 'daily', originSessionKey: 'clawdao:ceo:x' }, deps).ok).toBe(false);
    expect(spaceAiDispatch({ trigger: 'manual' }, deps).ok).toBe(false);
    expect(spaceAiDispatch({ trigger: 'manual', originSessionKey: '' }, deps).ok).toBe(false);
  });

  test('⑥ 空空间 ⇒ skipped（不派工、不烧模型）', () => {
    const { deps, prompts } = makeDeps();
    const r = spaceAiDispatch({ trigger: 'manual', originSessionKey: 'clawdao:ceo:x' }, deps);
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(true);
    expect(runStatus(r.runId!)).toBe('skipped');
    expect(prompts.length).toBe(0);
  });

  test('⑦ 有候选 + 全链路：建整理员 / 派工 / 提案经工具入库', async () => {
    write('notes/a.md', '# 会议记录\n\n关于发布排期的记录。');
    spaceIndexScan({});
    const { deps, prompts, published, created } = makeDeps({ submitInPrompt: true });
    const r = spaceAiDispatch(
      { trigger: 'manual', originSessionKey: 'clawdao:ceo:ceo-1' },
      deps,
    );
    expect(r.ok).toBe(true);
    expect(r.createdEmployee).toBe(true);
    expect(created).toEqual([TIDY_EMPLOYEE_NAME]);
    expect(r.employeeSessionKey).toBe(`clawdao:employee:${r.employeeId}`);
    // ⭐ 派工事件真的发出来了（任务中心/前端列表靠它）
    expect(published.some((e) => e.type === 'dispatch.started')).toBe(true);
    // ⭐ 提示词来自真实候选（spaceAiRunBegin 的输出，不是另算的）
    expect(prompts[0]).toContain('notes/a.md');
    expect(prompts[0]).toContain(`runId=${r.runId}`);
    // 收口：整理员提交了提案 ⇒ done + 提案入库
    expect(await waitForSettle(r.runId!)).toBe('done');
    const runs = spaceAiRunsList({ limit: 5 });
    expect(runs.runs[0]?.proposalCount).toBe(1);
    expect(runs.runs[0]?.model).toBe('test-model');
  });

  test('⑧ ⭐ 收口：回合结束但没提交提案 ⇒ 运行如实记 failed', async () => {
    write('notes/a.md', '# 会议记录\n\n关于发布排期的记录。');
    spaceIndexScan({});
    const { deps } = makeDeps({ submitInPrompt: false });
    const r = spaceAiDispatch({ trigger: 'manual', originSessionKey: 'clawdao:ceo:ceo-1' }, deps);
    expect(r.ok).toBe(true);
    expect(await waitForSettle(r.runId!)).toBe('failed');
  });

  test('⑨ ⭐ 定时才发 CEO 摘要；手动不发', async () => {
    write('notes/a.md', '# 会议记录\n\n关于发布排期的记录。');
    spaceIndexScan({});
    // ⚠️ 收口（ensureRunSettled）先于 persist 一拍 ⇒ waitForSettle 后再留 50ms
    const manual = makeDeps({ submitInPrompt: true });
    const rm = spaceAiDispatch({ trigger: 'manual', originSessionKey: 'clawdao:ceo:ceo-1' }, manual.deps);
    await waitForSettle(rm.runId!);
    await new Promise((r) => setTimeout(r, 50));
    expect(manual.persisted).toEqual([]);

    const scheduled = makeDeps({ submitInPrompt: true });
    const rs = spaceAiDispatch(
      { trigger: 'monthly', originSessionKey: 'clawdao:ceo:ceo-1', scheduled: true },
      scheduled.deps,
    );
    await waitForSettle(rs.runId!);
    await new Promise((r) => setTimeout(r, 50));
    expect(scheduled.persisted.length).toBe(1);
    expect(scheduled.persisted[0].sessionKey).toBe('clawdao:ceo:ceo-1');
  });
});

/* ───────────────────────────── space_tidy_submit 工具 ───────────────────────────── */

describe('execSpaceTidySubmit', () => {
  test('⑩ 缺 runId ⇒ 可读错误；未知 runId ⇒ 可读错误', () => {
    const noRun = execSpaceTidySubmit({ proposals: [] });
    expect(noRun.isError).toBe(true);
    const bad = execSpaceTidySubmit({ runId: 'no-such-run', proposals: [] });
    expect(bad.isError).toBe(true);
    expect(String((bad.content[0] as { text: string }).text)).toContain('找不到运行');
  });

  test('⑪ 合法提交：提案入库；重复提交被拒（运行已结束）', () => {
    write('notes/a.md', '# 会议记录\n\n关于发布排期的记录。');
    spaceIndexScan({});
    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const ok = execSpaceTidySubmit({
      runId: begin.runId,
      proposals: [
        { kind: 'add-tags', title: '补标签', reason: '主题明确', files: ['notes/a.md'], payload: { tags: ['排期'] } },
      ],
    });
    expect(ok.isError).toBe(false);
    expect(String((ok.content[0] as { text: string }).text)).toContain('保存 1 条提案');
    // 重复提交 ⇒ spaceAiRunFinish 拒绝 ⇒ 工具如实回错（不是静默吞掉）
    const dup = execSpaceTidySubmit({ runId: begin.runId, proposals: [] });
    expect(dup.isError).toBe(true);
    expect(String((dup.content[0] as { text: string }).text)).toContain('已是 done');
    // ⭐ 工具名进入门控常驻集（任务说明承诺了它，缺席 = 假能力）
    expect(SPACE_TIDY_SUBMIT_TOOL_NAME).toBe('space_tidy_submit');
  });
});
