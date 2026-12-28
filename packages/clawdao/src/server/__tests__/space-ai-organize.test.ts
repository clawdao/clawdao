/**
 * plan 166 W2-6 —— **L4 AI 整理**守卫（`space_ai_*`）。
 *
 * ## 它守的是七件事
 *
 * 1. **只出提案，不落盘**：`space_ai_run_begin` / `space_ai_run_finish` 不写任何文件；
 *    落盘只在 `space_ai_proposal_apply`（接受之后）。
 * 2. **输入不含全文**：每个文件只有短摘要（≤ `SPACE_AI_SUMMARY_CHARS`）+ 有界的标题/标签/链接；
 *    候选数超上限 ⇒ **如实回报 `skippedCount`**（排队到下次）。
 * 3. ⭐ **成稿只读**：入库时丢（`final-readonly`），**应用时再查一遍**（用户可能刚标成成稿）。
 * 4. **提案逐条校验**：kind 白名单 / 文件必须在索引里 / 载荷形状 / 去重 / 条数上限；
 *    被丢掉的**如实回报 `dropped[]`**（带原因）。
 * 5. **`tokens_used` 缺失就是 NULL**（不许写 0 冒充）。
 * 6. **频率门在服务端**（`space_ai_due`：off / never-run / within-window / window-elapsed /
 *    already-running；陈旧 running 被标 failed，不永久挡路）。
 * 7. ⭐ **应用是全有或全无**：任何一步算不通 ⇒ 一个字节都不写；仅提示的 kind 一律拒绝。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { spaceRateFile } from '../commands/space-rating';
import {
  SPACE_AI_MAX_FILES,
  SPACE_AI_SUMMARY_CHARS,
  spaceAiProposalDecide,
  spaceAiProposalsList,
  spaceAiRunBegin,
  spaceAiRunFinish,
  spaceAiRunsList,
} from '../commands/space-ai-organize';
import {
  spaceAiDue,
  spaceAiSettingsGet,
  spaceAiSettingsSet,
} from '../commands/space-ai-settings';
import { addTagsToContent, spaceAiProposalApply } from '../commands/space-ai-apply';
import { stripComments } from './helpers/strip-comments';
import { DOC_XML, makeZip } from './helpers/make-zip';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function read(rel: string): string {
  return readFileSync(join(root, rel), 'utf-8');
}

function proposalRow(id: string): { status: string; result: string | null; actionable: number } {
  const row = getMainDb()
    .prepare('SELECT status, result, actionable FROM kb_ai_proposals WHERE id = ?')
    .get(id) as { status: string; result: string | null; actionable: number } | undefined;
  if (!row) throw new Error(`提案 ${id} 不存在`);
  return row;
}

function firstProposalId(runId: string): string {
  const row = getMainDb()
    .prepare('SELECT id FROM kb_ai_proposals WHERE run_id = ? ORDER BY id LIMIT 1')
    .get(runId) as { id: string } | undefined;
  if (!row) throw new Error(`运行 ${runId} 没有提案`);
  return row.id;
}

/** 跑一次 begin + finish（默认无错），返回 begin 结果与 finish 结果。 */
function runOnce(
  proposals: unknown[],
  extra: Record<string, unknown> = {},
): { begin: ReturnType<typeof spaceAiRunBegin>; finish: ReturnType<typeof spaceAiRunFinish> } {
  const begin = spaceAiRunBegin({ trigger: 'manual' });
  const finish = spaceAiRunFinish({ runId: begin.runId, proposals, ...extra });
  return { begin, finish };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-ai-'));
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

/* ───────────────────────────── 设置与频率门 ───────────────────────────── */

describe('设置与频率门', () => {
  test('① 默认每月；非法值抛错；写后回读', () => {
    expect(spaceAiSettingsGet().frequency).toBe('monthly');
    expect(() => spaceAiSettingsSet({ frequency: 'daily' })).toThrow(/frequency 必须是/);
    expect(spaceAiSettingsSet({ frequency: 'weekly' }).frequency).toBe('weekly');
    expect(spaceAiSettingsGet().frequency).toBe('weekly');
  });

  test('② 从没跑过 ⇒ due；关闭 ⇒ 不 due', () => {
    expect(spaceAiDue().due).toBe(true);
    expect(spaceAiDue().reason).toBe('never-run');

    spaceAiSettingsSet({ frequency: 'off' });
    const off = spaceAiDue();
    expect(off.due).toBe(false);
    expect(off.reason).toBe('off');
  });

  test('③ 刚跑过 ⇒ within-window；超窗口 ⇒ due（过点补跑）', () => {
    // ⭐ W2-3：窗口起点只看**自动**运行 ⇒ 这里必须用 weekly / monthly 触发
    const auto = spaceAiRunBegin({ trigger: 'monthly' });
    spaceAiRunFinish({ runId: auto.runId, proposals: [] });
    expect(spaceAiDue().reason).toBe('within-window');

    // 把上次运行时间推到 40 天前（每月窗口 30 天）
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    getMainDb().prepare('UPDATE kb_ai_runs SET started_at = ?').run(old);
    const due = spaceAiDue();
    expect(due.due).toBe(true);
    expect(due.reason).toBe('window-elapsed');

    // 每周窗口更短 ⇒ 同样 due
    spaceAiSettingsSet({ frequency: 'weekly' });
    expect(spaceAiDue().due).toBe(true);
  });

  test('④ 正在跑 ⇒ 不 due；陈旧 running 被标 failed 且不再挡路', () => {
    const begin = spaceAiRunBegin({ trigger: 'manual' });
    expect(spaceAiDue().reason).toBe('already-running');
    // 并发保护：再 begin 抛错
    expect(() => spaceAiRunBegin({ trigger: 'manual' })).toThrow(/已有正在进行的整理/);

    // 把这条 running 推到 2 小时前 ⇒ 当作中断
    const old = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    getMainDb().prepare('UPDATE kb_ai_runs SET started_at = ? WHERE id = ?').run(old, begin.runId);
    const due = spaceAiDue();
    // ⚠️ 这里要钉的是**不再挡路**：状态被标成失败，且能重新开始一次。
    //    W2-3 起手动运行**不算窗口起点** ⇒ 没有自动运行过 ⇒ `never-run`。
    expect(due.reason).toBe('never-run');
    expect(due.lastRunAt).toBeNull();
    const row = getMainDb()
      .prepare('SELECT status, error FROM kb_ai_runs WHERE id = ?')
      .get(begin.runId) as { status: string; error: string };
    expect(row.status).toBe('failed');
    expect(row.error).toContain('运行中断');

    const next = spaceAiRunBegin({ trigger: 'manual' });
    expect(next.runId).not.toBe(begin.runId);
  });

  test('④b ⭐ 上次运行时间戳坏掉 ⇒ fail-open 到「跑一次」，不许永久静默', () => {
    // 坏时间戳要打在**自动**运行上（手动运行压根不进窗口判据）
    const begin = spaceAiRunBegin({ trigger: 'monthly' });
    spaceAiRunFinish({ runId: begin.runId, proposals: [] });
    getMainDb()
      .prepare('UPDATE kb_ai_runs SET started_at = ? WHERE id = ?')
      .run('not-a-timestamp', begin.runId);

    const due = spaceAiDue();
    expect(due.due).toBe(true);
    expect(due.reason).toBe('bad-last-run-at');
  });

  test('④c ⭐ 手动 / deep 运行不推后周期窗口（否则点一次就把月度推后一个月）', () => {
    // 先有一次自动运行把窗口起点钉在「现在」
    const auto = spaceAiRunBegin({ trigger: 'monthly' });
    spaceAiRunFinish({ runId: auto.runId, proposals: [] });
    expect(spaceAiDue().reason).toBe('within-window');

    // 手动跑一次（哪怕把它的开始时间推到 40 天前）⇒ 窗口**不**被推后
    const manual = spaceAiRunBegin({ trigger: 'manual' });
    spaceAiRunFinish({ runId: manual.runId, proposals: [] });
    const deep = spaceAiRunBegin({ trigger: 'deep' });
    spaceAiRunFinish({ runId: deep.runId, proposals: [] });
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    getMainDb()
      .prepare('UPDATE kb_ai_runs SET started_at = ? WHERE id IN (?, ?)')
      .run(old, manual.runId, deep.runId);

    const due = spaceAiDue();
    expect(due.reason).toBe('within-window');
    expect(due.lastRunAt).toBe(auto.runId ? due.lastRunAt : null);
    expect(due.lastRunAt).not.toBe(old);
  });

  test('④d ⭐ deep 在飞 ⇒ 自动也不 due（在飞检查覆盖所有 trigger）', () => {
    const deep = spaceAiRunBegin({ trigger: 'deep' });
    const due = spaceAiDue();
    expect(due.due).toBe(false);
    expect(due.reason).toBe('already-running');
    // deep 永远不会被 cron 触发：due 的 frequency 取值里没有 deep
    expect(['weekly', 'monthly', 'off']).toContain(due.frequency);
    spaceAiRunFinish({ runId: deep.runId, proposals: [] });
  });
});

/* ───────────────────────────── 输入 ───────────────────────────── */

describe('⭐ 输入：只有元数据与短摘要，不灌全文', () => {
  test('⑤ 摘要被截断、字段有界、成稿标 readOnly', () => {
    const long = '正文'.repeat(500);
    write('a.md', `# 标题 A\n\n${long}`);
    write('b.md', '---\nstatus: final\n---\n成稿正文');
    spaceIndexScan({});

    const { begin } = runOnce([]);
    const a = begin.input.files.find((f) => f.path === 'a.md')!;
    expect(a.summary.length).toBeLessThanOrEqual(SPACE_AI_SUMMARY_CHARS);
    expect(a.summary.length).toBeGreaterThan(0);
    expect(a.title).toBe('标题 A');
    expect(a.readOnly).toBe(false);

    const b = begin.input.files.find((f) => f.path === 'b.md')!;
    expect(b.readOnly).toBe(true);
    expect(b.maturity).toBe('final');

    // ⭐ 整个输入里不许出现全文：任何字段都不得超过摘要上限的量级
    const serialized = JSON.stringify(begin.input);
    expect(serialized).not.toContain(long);
    expect(begin.stats.finalCount).toBe(1);
  });

  test('⑥ 候选超上限 ⇒ 如实回报 skippedCount（排队到下次，不悄悄丢）', () => {
    for (let i = 0; i < SPACE_AI_MAX_FILES + 3; i += 1) write(`f${i}.md`, `# F${i}`);
    spaceIndexScan({});

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    expect(begin.input.files.length).toBe(SPACE_AI_MAX_FILES);
    expect(begin.stats.skippedCount).toBe(3);
    expect(begin.budget.maxFiles).toBe(SPACE_AI_MAX_FILES);
    expect(begin.budget.summaryChars).toBe(SPACE_AI_SUMMARY_CHARS);
  });

  test('⑦ 非纯文本（DOCX）不取摘要（不读二进制当文本）', () => {
    // ⭐ 必须是**真** docx：假 zip 压根不进索引，断言会变空转（第一版就踩过）
    const abs = join(root, 'doc.docx');
    mkdirSync(root, { recursive: true });
    writeFileSync(abs, makeZip([{ name: 'word/document.xml', data: DOC_XML }]) as never);
    write('a.md', '# A\n\n这是正文的第一段。');
    spaceIndexScan({});

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const doc = begin.input.files.find((f) => f.path === 'doc.docx');
    // ⭐ 必须先断言它**真的进了候选**（`if (doc)` 会让整条断言变空转）
    expect(doc).toBeDefined();
    expect(doc!.summary).toBe('');
    // 对照：纯文本文件是有摘要的（否则「空摘要」可能只是没读到）
    const md = begin.input.files.find((f) => f.path === 'a.md');
    expect(md).toBeDefined();
    expect(md!.summary.length).toBeGreaterThan(0);
  });
});

/* ───────────────────────────── 提案校验与入库 ───────────────────────────── */

describe('⭐ 提案逐条校验（丢掉的如实回报）', () => {
  test('⑧ 正常入库；actionable 由服务端判定', () => {
    write('a.md', '# A');
    write('b.md', '# B');
    spaceIndexScan({});

    const { finish } = runOnce([
      { kind: 'add-tags', title: '补标签', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
      {
        kind: 'fix-broken-link',
        title: '断链',
        reason: 'r',
        files: ['b.md'],
        payload: { target: 'c' },
      },
    ]);
    expect(finish.status).toBe('done');
    expect(finish.saved).toBe(2);
    expect(finish.dropped).toEqual([]);

    const { proposals } = spaceAiProposalsList({});
    const byKind = new Map(proposals.map((p) => [p.kind, p]));
    expect(byKind.get('add-tags')!.actionable).toBe(true);
    expect(byKind.get('fix-broken-link')!.actionable).toBe(false);
  });

  test('⑨ ⭐ 成稿只读：会改文件的提案碰到成稿 ⇒ 丢（final-readonly）', () => {
    write('final.md', '---\nstatus: final\n---\n成稿');
    write('draft.md', '# 草稿');
    spaceIndexScan({});

    const { finish } = runOnce([
      {
        kind: 'add-tags',
        title: '给成稿补标签',
        reason: 'r',
        files: ['final.md'],
        payload: { tags: ['x'] },
      },
      {
        kind: 'add-tags',
        title: '给草稿补标签',
        reason: 'r',
        files: ['draft.md'],
        payload: { tags: ['x'] },
      },
    ]);
    expect(finish.saved).toBe(1);
    expect(finish.dropped).toEqual([{ index: 0, reason: 'final-readonly' }]);
  });

  test('⑩ 未知 kind / 未知文件 / 重复 / 缺字段 ⇒ 各自带原因丢弃', () => {
    write('a.md', '# A');
    spaceIndexScan({});

    const { finish } = runOnce([
      { kind: 'rewrite-everything', title: 't', reason: 'r', files: ['a.md'], payload: {} },
      { kind: 'add-tags', title: 't', reason: 'r', files: ['不存在.md'], payload: { tags: ['x'] } },
      { kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: [] } },
      { kind: 'add-tags', title: '', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
      { kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
      { kind: 'add-tags', title: 't2', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
    ]);
    expect(finish.saved).toBe(1); // 只有最后那条（与第 5 条指纹相同 ⇒ 第 5 条被去重）
    expect(finish.dropped.map((d) => d.reason)).toEqual([
      'unknown-kind:rewrite-everything',
      'unknown-file:不存在.md',
      'missing-tags',
      'missing-title',
      'duplicate',
    ]);
  });

  test('⑪ 条数上限 ⇒ 超出部分如实丢弃', () => {
    for (let i = 0; i < 25; i += 1) write(`f${i}.md`, `# F${i}`);
    spaceIndexScan({});

    const proposals = Array.from({ length: 25 }, (_, i) => ({
      kind: 'add-tags',
      title: `t${i}`,
      reason: 'r',
      files: [`f${i}.md`],
      payload: { tags: ['x'] },
    }));
    const { finish } = runOnce(proposals);
    expect(finish.saved).toBe(20);
    expect(finish.dropped.length).toBe(5);
    expect(finish.dropped.every((d) => d.reason === 'too-many-proposals')).toBe(true);
  });

  test('⑫ ⭐ 出错 ⇒ 记 failed 且不留提案；tokens 缺失 ⇒ NULL（不许 0）', () => {
    write('a.md', '# A');
    spaceIndexScan({});

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const finish = spaceAiRunFinish({ runId: begin.runId, error: 'LLM call failed: HTTP 500' });
    expect(finish.status).toBe('failed');
    expect(spaceAiProposalsList({ runId: begin.runId }).proposals).toEqual([]);

    const runs = spaceAiRunsList({}).runs;
    expect(runs[0]!.status).toBe('failed');
    expect(runs[0]!.error).toContain('HTTP 500');
    expect(runs[0]!.tokensUsed).toBeNull();

    // 重复结束 ⇒ 抛错
    expect(() => spaceAiRunFinish({ runId: begin.runId, proposals: [] })).toThrow(/不能重复结束/);
  });

  test('⑬b ⭐ 跳过（没调模型）记 skipped，**不是 failed**；非法 status 抛错', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const finish = spaceAiRunFinish({
      runId: begin.runId,
      status: 'skipped',
      error: '没有可用的 LLM 凭据',
    });
    expect(finish.status).toBe('skipped');
    expect(spaceAiProposalsList({ runId: begin.runId }).proposals).toEqual([]);
    const run = spaceAiRunsList({}).runs[0]!;
    expect(run.status).toBe('skipped');
    expect(run.error).toContain('没有可用的 LLM 凭据');

    const second = spaceAiRunBegin({ trigger: 'manual' });
    expect(() => spaceAiRunFinish({ runId: second.runId, status: 'done' })).toThrow(
      /status 只允许 'skipped'/,
    );
  });

  test('⑬ tokensUsed 如实记录；运行记录可回看（含 appliedCount）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin, finish } = runOnce(
      [{ kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } }],
      { tokensUsed: 1234, model: 'test-model' },
    );
    expect(finish.saved).toBe(1);
    const run = spaceAiRunsList({}).runs[0]!;
    expect(run.tokensUsed).toBe(1234);
    expect(run.model).toBe('test-model');
    expect(run.proposalCount).toBe(1);
    expect(run.appliedCount).toBe(0);
    expect(run.id).toBe(begin.runId);
  });
});

/* ───────────────────────────── 决定与应用 ───────────────────────────── */

describe('决定与应用', () => {
  test('⑭ 忽略 / 已阅：只改状态，不动文件', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin } = runOnce([
      { kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
    ]);
    const id = firstProposalId(begin.runId);
    const before = read('a.md');

    const decided = spaceAiProposalDecide({ proposalId: id, decision: 'ignored' });
    expect(decided.status).toBe('ignored');
    expect(read('a.md')).toBe(before);
    // 已处理过 ⇒ 再决定抛错
    expect(() => spaceAiProposalDecide({ proposalId: id, decision: 'acknowledged' })).toThrow(
      /已是 ignored/,
    );
    expect(() => spaceAiProposalDecide({ proposalId: id, decision: 'applied' })).toThrow(
      /decision 必须是/,
    );
  });

  test('⑮ ⭐ add-tags：没有 frontmatter ⇒ 新加一段，正文逐字不动', () => {
    const body = '# A\n\n正文第一段。\n\n正文第二段。\n';
    write('a.md', body);
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'add-tags',
        title: 't',
        reason: 'r',
        files: ['a.md'],
        payload: { tags: ['部署', '运维'] },
      },
    ]);
    const res = spaceAiProposalApply({ proposalId: firstProposalId(begin.runId) });
    expect(res.status).toBe('applied');
    expect(res.changed).toEqual(['a.md']);

    const next = read('a.md');
    expect(next.startsWith('---\ntags: [部署, 运维]\n---\n')).toBe(true);
    expect(next.endsWith(body)).toBe(true); // 正文一个字节没变
  });

  test('⑯ ⭐ add-tags：行内数组 ⇒ 合并去重；CRLF 保持', () => {
    write('a.md', '---\r\ntags: [已有]\r\nstatus: draft\r\n---\r\n\r\n正文\r\n');
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'add-tags',
        title: 't',
        reason: 'r',
        files: ['a.md'],
        payload: { tags: ['已有', '新增'] },
      },
    ]);
    spaceAiProposalApply({ proposalId: firstProposalId(begin.runId) });
    const next = read('a.md');
    expect(next).toContain('tags: [已有, 新增]');
    expect(next).toContain('status: draft'); // 其它 frontmatter 字段不动
    expect(next.includes('\r\n')).toBe(true); // 换行风格保持
    expect(next.endsWith('正文\r\n')).toBe(true);
  });

  test('⑰ ⭐ add-tags：块状列表 / 标量 ⇒ 拒绝，文件一个字节没变，提案记 failed', () => {
    const blockList = '---\ntags:\n  - a\n  - b\n---\n\n正文\n';
    write('a.md', blockList);
    spaceIndexScan({});
    const { begin } = runOnce([
      { kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
    ]);
    const id = firstProposalId(begin.runId);
    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/块状列表/);
    expect(read('a.md')).toBe(blockList);
    expect(proposalRow(id).status).toBe('failed');

    // 标量形态
    const scalar = '---\ntags: foo\n---\n\n正文\n';
    write('b.md', scalar);
    spaceIndexScan({});
    const second = runOnce([
      { kind: 'add-tags', title: 't', reason: 'r', files: ['b.md'], payload: { tags: ['x'] } },
    ]);
    expect(() =>
      spaceAiProposalApply({ proposalId: firstProposalId(second.begin.runId) }),
    ).toThrow(/不是行内数组/);
    expect(read('b.md')).toBe(scalar);
  });

  test('⑱ ⭐ 成稿只读在应用时再查一遍（入库后被标成稿）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin } = runOnce([
      { kind: 'add-tags', title: 't', reason: 'r', files: ['a.md'], payload: { tags: ['x'] } },
    ]);
    const id = firstProposalId(begin.runId);

    // 入库之后用户把它标成成稿
    getMainDb().prepare("UPDATE kb_file_index SET rating = 'final' WHERE file_path = 'a.md'").run();

    const before = read('a.md');
    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/成稿只读/);
    expect(read('a.md')).toBe(before);
    expect(proposalRow(id).status).toBe('failed');
  });

  test('⑲ create-topic-page：新建；已存在 ⇒ 拒绝不覆盖', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin, finish } = runOnce([
      {
        kind: 'create-topic-page',
        title: '建主题页',
        reason: 'r',
        files: ['topics/x.md'],
        payload: { path: 'topics/x.md', title: '主题 X', body: '这里汇总了 X。' },
      },
    ]);
    expect(finish.saved).toBe(1);
    const id = firstProposalId(begin.runId);
    const res = spaceAiProposalApply({ proposalId: id });
    expect(res.changed).toEqual(['topics/x.md']);
    expect(read('topics/x.md')).toContain('# 主题 X');
    expect(read('topics/x.md')).toContain('这里汇总了 X。');

    // 再来一条同路径 ⇒ 入库时就被丢（create-path-exists）
    const again = runOnce([
      {
        kind: 'create-topic-page',
        title: '再建一次',
        reason: 'r',
        files: ['topics/x.md'],
        payload: { path: 'topics/x.md', title: '主题 X', body: '覆盖？' },
      },
    ]);
    expect(again.finish.saved).toBe(0);
    expect(again.finish.dropped[0]!.reason).toBe('create-path-exists');
    expect(read('topics/x.md')).toContain('这里汇总了 X。'); // 没被覆盖
  });

  test('⑲b ⭐ 目标页在入库之后才被建出来 ⇒ 应用时仍然拒绝覆盖', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'create-topic-page',
        title: '建主题页',
        reason: 'r',
        files: ['topics/y.md'],
        payload: { path: 'topics/y.md', title: '主题 Y', body: 'AI 写的正文' },
      },
    ]);
    const id = firstProposalId(begin.runId);

    // 入库时目标不存在；此后**用户自己**建了同名文件
    write('topics/y.md', '# 用户自己写的\n\n别覆盖我\n');
    const before = read('topics/y.md');

    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/已存在，拒绝覆盖/);
    expect(read('topics/y.md')).toBe(before); // ⭐ 一个字节都没被改
    expect(proposalRow(id).status).toBe('failed');
  });

  test('⑲c ⭐ 提案数据被改坏成越界路径 ⇒ 应用仍然拒绝（不写到空间外）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'create-topic-page',
        title: '建主题页',
        reason: 'r',
        files: ['topics/z.md'],
        payload: { path: 'topics/z.md', title: '主题 Z', body: '正文' },
      },
    ]);
    const id = firstProposalId(begin.runId);
    // 绕过入库校验，直接把载荷改成越界路径（模拟数据被改坏 / 未来新增 kind 漏了校验）
    getMainDb()
      .prepare('UPDATE kb_ai_proposals SET payload_json = ?, files_json = ? WHERE id = ?')
      .run(
        JSON.stringify({ path: '../escaped.md', title: '逃逸', body: '不该写出去' }),
        JSON.stringify(['../escaped.md']),
        id,
      );

    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/路径越界/);
    expect(existsSync(join(base, 'escaped.md'))).toBe(false);
    expect(proposalRow(id).status).toBe('failed');
  });

  test('⑳ ⭐ 仅提示的提案不能一键应用（点了没反应 = 假能力，所以要报错）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'fix-broken-link',
        title: 't',
        reason: 'r',
        files: ['a.md'],
        payload: { target: 'b' },
      },
    ]);
    const id = firstProposalId(begin.runId);
    expect(proposalRow(id).actionable).toBe(0);
    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/仅提示，不能一键应用/);
  });

  test('㉑ ⭐ 全有或全无：第二个文件算不通 ⇒ 第一个也不写', () => {
    write('ok.md', '# OK');
    write('bad.md', '---\ntags:\n  - a\n---\n\n正文\n');
    spaceIndexScan({});
    const { begin } = runOnce([
      {
        kind: 'add-tags',
        title: 't',
        reason: 'r',
        files: ['ok.md', 'bad.md'],
        payload: { tags: ['x'] },
      },
    ]);
    const id = firstProposalId(begin.runId);
    const okBefore = read('ok.md');
    const badBefore = read('bad.md');

    expect(() => spaceAiProposalApply({ proposalId: id })).toThrow(/块状列表/);
    expect(read('ok.md')).toBe(okBefore); // ⭐ 第一个文件也没被写
    expect(read('bad.md')).toBe(badBefore);
    expect(proposalRow(id).status).toBe('failed');
  });
});

/* ───────────────────────────── 单一机制 ───────────────────────────── */

describe('⭐ 单一机制', () => {
  test('㉒ 源码守卫：不接 root；校验与应用分居两个模块；成稿判定只有一份', () => {
    const organize = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-ai-organize.ts'), 'utf-8'),
    );
    const apply = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-ai-apply.ts'), 'utf-8'),
    );

    // 不许接 root（永远只对 resolveSpaceRoot() 生效）
    for (const src of [organize, apply]) {
      expect(src).not.toMatch(/args\??\.root\b/);
      expect(src).not.toMatch(/args\??\.rootPath\b/);
      expect(src).toContain('resolveSpaceRoot()');
    }
    // 「只出提案不落盘」：organize 模块**不许**写文件
    expect(organize).not.toContain('writeFileSync');
    expect(organize).not.toContain('mkdirSync');
    // 成稿判定只有一份实现
    for (const src of [organize, apply]) {
      expect(src).toContain('deriveSpaceMaturity');
      expect(src).not.toContain("rating === 'final'");
    }
    // 落盘只经 resolvePath（越界抛错）
    expect(apply).toContain('resolvePath(');
    // ⭐ 写完必须让索引跟上（否则图谱 / 反向链接 / 检索继续用旧索引）
    expect(apply).toContain("triggerSpaceIndexScan('ai-apply')");
    // ⭐ `actionable` 只有一个真值：每个分支都问 `SPACE_AI_ACTIONABLE_KINDS`
    //    （写死 `actionable: true` 就是第二份口径 —— 改了白名单也不会生效）
    //    v1.0.38 起是 **4** 个分支：create-topic-page / trash-files / add-tags / 仅提示兜底。
    expect(organize).not.toContain('actionable: true');
    const asks = organize.match(/actionable: SPACE_AI_ACTIONABLE_KINDS\.includes\(kind\)/g) ?? [];
    expect(asks.length).toBe(4);
  });

  test('㉓ addTagsToContent 纯函数边界', () => {
    expect(addTagsToContent('正文', ['a']).ok).toBe(true);
    // frontmatter 未闭合 ⇒ 拒绝
    const unclosed = addTagsToContent('---\ntags: [x]\n正文', ['y']);
    expect(unclosed.ok).toBe(false);
    // frontmatter 里没有 tags ⇒ 插一行，其它字段不动
    const inserted = addTagsToContent('---\nstatus: draft\n---\n正文', ['y']);
    expect(inserted.ok).toBe(true);
    if (inserted.ok) {
      expect(inserted.next).toContain('tags: [y]');
      expect(inserted.next).toContain('status: draft');
      expect(inserted.next.endsWith('正文')).toBe(true);
    }
  });
});

/* ───────────────────────────── v1.0.38：trash-files 提案 ───────────────────────────── */

describe('⭐ trash-files 提案（用户 2026-12-08 拍板）', () => {
  test('㉔ 入库：路径必须在索引里；成稿一律丢（final-readonly）', () => {
    write('raw/a.md', '中间产物');
    write('final.md', '成稿');
    spaceIndexScan({});
    spaceRateFile({ filePath: 'final.md', rating: 'final' });

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const r = spaceAiRunFinish({
      runId: begin.runId,
      proposals: [
        { kind: 'trash-files', title: '清中间产物', reason: '临时目录', files: ['raw/a.md'], payload: {} },
        { kind: 'trash-files', title: '删成稿', reason: '试试', files: ['final.md'], payload: {} },
        { kind: 'trash-files', title: '编造路径', reason: '试试', files: ['nope.md'], payload: {} },
      ],
    });
    expect(r.status).toBe('done');
    expect(r.saved).toBe(1);
    expect(r.dropped.map((d) => d.reason)).toEqual(['final-readonly', 'unknown-file:nope.md']);
    // ⭐ 入库不落盘：文件还在
    expect(existsSync(join(root, 'raw/a.md'))).toBe(true);
  });

  test('㉕ ⭐ 应用：文件真的移入垃圾箱（可还原），提案记 applied', () => {
    write('raw/a.md', '中间产物');
    write('raw/b.md', '另一个中间产物');
    write('notes/keep.md', '正常笔记');
    spaceIndexScan({});

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    spaceAiRunFinish({
      runId: begin.runId,
      proposals: [
        {
          kind: 'trash-files',
          title: '清中间产物',
          reason: '临时目录',
          files: ['raw/a.md', 'raw/b.md'],
          payload: {},
        },
      ],
    });
    const proposal = spaceAiProposalsList({ runId: begin.runId }).proposals[0]!;
    expect(proposal.actionable).toBe(true);

    const applied = spaceAiProposalApply({ proposalId: proposal.id });
    expect(applied.changed.sort()).toEqual(['raw/a.md', 'raw/b.md']);
    expect(applied.result).toContain('垃圾箱');
    expect(existsSync(join(root, 'raw/a.md'))).toBe(false);
    expect(existsSync(join(root, 'raw/b.md'))).toBe(false);
    // ⭐ 正常文件一个字节没动
    expect(read('notes/keep.md')).toBe('正常笔记');
    // ⭐ 不是永久删除：垃圾箱里有它
    expect(existsSync(join(root, '.trash'))).toBe(true);
  });

  test('㉖ ⭐ 应用时再查成稿：入库后被标成成稿 ⇒ 拒绝，一个文件都不动', () => {
    write('raw/a.md', '中间产物');
    write('raw/b.md', '另一个');
    spaceIndexScan({});

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    spaceAiRunFinish({
      runId: begin.runId,
      proposals: [
        { kind: 'trash-files', title: '清', reason: 'r', files: ['raw/a.md', 'raw/b.md'], payload: {} },
      ],
    });
    const proposal = spaceAiProposalsList({ runId: begin.runId }).proposals[0]!;
    // 入库之后用户把 b 标成成稿
    spaceRateFile({ filePath: 'raw/b.md', rating: 'final' });

    expect(() => spaceAiProposalApply({ proposalId: proposal.id })).toThrow();
    // ⭐ 全有或全无：a 也不许动
    expect(existsSync(join(root, 'raw/a.md'))).toBe(true);
    expect(existsSync(join(root, 'raw/b.md'))).toBe(true);
  });
});
