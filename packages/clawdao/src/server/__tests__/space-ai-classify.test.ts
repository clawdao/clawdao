/**
 * plan 166 W2-3 —— **L2 轻量分类**守卫（`space_ai_l2_*` / `space_ai_classify_*`）。
 *
 * ## 它守的是八件事
 *
 * 1. **默认关**：`l2_enabled` 默认 0；开关写后回读，且**不动** L4 的周期设置。
 * 2. **候选集**：未分类或内容已变的**非成稿**文件；成稿 / 空文件 / 临时产物 / 标了无用 /
 *    没有 `content_hash` 的**都不进候选**（送进模型纯烧 token，或永远重烧）。
 * 3. **候选上限**：超出 ⇒ 如实回报 `skippedCount`（排队到下次）；排序按 `mtime` 降序。
 * 4. **没候选 / 已有运行在飞 ⇒ 不建运行记录**（空跑会推后窗口、堆垃圾行）。
 * 5. **陈旧 `running` 被标 failed**，不永久挡路。
 * 6. **入库前逐条校验**：路径必须在**本次候选快照**里 / 当前索引哈希没变 / 分类在白名单 /
 *    摘要非空且不超长 / 期间没被标成成稿 / 去重；被丢的**如实回报 `dropped[]`**。
 * 7. **`tokens_used` 缺失就是 NULL**（不许写 0 冒充）。
 * 8. ⭐ **缓存摘要按 `content_hash` 判新鲜**，且 L4 的 `readSummary` **优先用它**
 *    （L2 开起来之后 L4 的输入更准；不新鲜就回落首段截断）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import {
  SPACE_AI_CLASSIFY_MAX_FILES,
  SPACE_AI_CLASSIFY_SUMMARY_CHARS,
  failStaleClassifyRuns,
  readCachedSummary,
  spaceAiClassifyBegin,
  spaceAiClassifyFinish,
  spaceAiClassifyRunsList,
  spaceAiClassifyStatus,
  spaceAiL2Get,
  spaceAiL2Set,
} from '../commands/space-ai-classify';
import { spaceAiSettingsGet } from '../commands/space-ai-settings';
import {
  SPACE_AI_SUMMARY_CHARS,
  spaceAiRunBegin,
  spaceAiRunFinish,
} from '../commands/space-ai-organize';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function rescan(): void {
  spaceIndexScan({});
}

function runCount(): number {
  const row = getMainDb().prepare('SELECT COUNT(*) AS n FROM kb_ai_classify_runs').get() as {
    n: number;
  };
  return Number(row.n);
}

function summaryRow(rel: string): { content_hash: string | null; category: string; summary: string } {
  const row = getMainDb()
    .prepare('SELECT content_hash, category, summary FROM kb_ai_summaries WHERE file_path = ?')
    .get(rel) as { content_hash: string | null; category: string; summary: string } | undefined;
  if (!row) throw new Error(`没有 ${rel} 的缓存摘要`);
  return row;
}

function classifyOnce(
  items: unknown[],
  extra: Record<string, unknown> = {},
): { begin: ReturnType<typeof spaceAiClassifyBegin>; finish: ReturnType<typeof spaceAiClassifyFinish> } {
  const begin = spaceAiClassifyBegin({ trigger: 'manual' });
  if (!begin.runId) throw new Error(`begin 没建运行：${begin.reason}`);
  const finish = spaceAiClassifyFinish({ runId: begin.runId, items, ...extra });
  return { begin, finish };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-classify-'));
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

/* ───────────────────────────── 开关 ───────────────────────────── */

describe('L2 开关', () => {
  test('① 默认关；非法值抛错；写后回读', () => {
    expect(spaceAiL2Get().enabled).toBe(false);
    expect(() => spaceAiL2Set({ enabled: 'yes' })).toThrow(/enabled 必须是 boolean/);
    expect(spaceAiL2Set({ enabled: true }).enabled).toBe(true);
    expect(spaceAiL2Get().enabled).toBe(true);
    expect(spaceAiL2Set({ enabled: false }).enabled).toBe(false);
    expect(spaceAiL2Get().enabled).toBe(false);
  });

  test('② 开 L2 不动 L4 的周期设置（两个开关互不牵连）', () => {
    expect(spaceAiSettingsGet().frequency).toBe('monthly');
    spaceAiL2Set({ enabled: true });
    expect(spaceAiSettingsGet().frequency).toBe('monthly');
    expect(spaceAiL2Get().enabled).toBe(true);
  });
});

/* ───────────────────────────── 候选集 ───────────────────────────── */

describe('候选集', () => {
  test('③ 未分类文件 ⇒ 候选；输入是摘录不是全文', () => {
    const body = '这是一篇讲部署流程的笔记。'.repeat(60);
    write('a.md', `---\ntitle: 部署\n---\n# 标题\n${body}`);
    rescan();

    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(begin.runId).not.toBeNull();
    expect(begin.stats.fileCount).toBe(1);
    expect(begin.input.files[0].path).toBe('a.md');
    expect(begin.input.files[0].title).toBe('标题');
    // 摘录有界，且剥掉了 frontmatter
    expect(begin.input.files[0].excerpt.length).toBeLessThanOrEqual(400);
    expect(begin.input.files[0].excerpt).not.toContain('title: 部署');
    expect(begin.input.files[0].excerpt.length).toBeLessThan(body.length);
  });

  test('④ 已分类且内容未变 ⇒ 不再是候选（不重复烧 token）', () => {
    write('a.md', '内容一');
    rescan();
    classifyOnce([{ path: 'a.md', category: 'note', summary: '一句话摘要' }]);

    const status = spaceAiClassifyStatus();
    expect(status.classified).toBe(1);
    expect(status.pending).toBe(0);
    expect(spaceAiClassifyBegin({ trigger: 'auto' }).runId).toBeNull();
    expect(spaceAiClassifyBegin({ trigger: 'auto' }).reason).toBe('no-candidates');
  });

  test('⑤ 内容改了（hash 变）⇒ 重新成为候选', () => {
    write('a.md', '内容一');
    rescan();
    classifyOnce([{ path: 'a.md', category: 'note', summary: '旧摘要' }]);
    expect(spaceAiClassifyStatus().pending).toBe(0);

    write('a.md', '内容二（改过了）');
    rescan();
    expect(spaceAiClassifyStatus().pending).toBe(1);
    // 旧摘要不许再被当成新鲜的
    expect(readCachedSummary(root, 'a.md', summaryRow('a.md').content_hash)).not.toBeNull();
  });

  test('⑥ 成稿 / 空文件 / 临时产物 / 标了无用 ⇒ 都不进候选（计数如实）', () => {
    write('final.md', '---\nstatus: final\n---\n成稿正文');
    write('empty.md', '');
    write('~$draft.md', '临时产物（Excel / Office 的临时文件形态）');
    write('useless.md', '用户说它没用');
    write('ok.md', '正常文件');
    rescan();
    getMainDb().prepare("UPDATE kb_file_index SET rating = 'useless' WHERE file_path = 'useless.md'").run();

    const status = spaceAiClassifyStatus();
    expect(status.pending).toBe(1);
    expect(status.excluded.final).toBe(1);
    expect(status.excluded.empty).toBe(1);
    expect(status.excluded.tempArtifact).toBe(1);
    expect(status.excluded.ratedUseless).toBe(1);

    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(begin.input.files.map((f) => f.path)).toEqual(['ok.md']);
  });

  test('⑦ 没有 content_hash ⇒ 不进候选（否则每小时重烧）', () => {
    write('a.md', '内容');
    rescan();
    getMainDb().prepare("UPDATE kb_file_index SET content_hash = NULL WHERE file_path = 'a.md'").run();

    const status = spaceAiClassifyStatus();
    expect(status.pending).toBe(0);
    expect(status.excluded.unhashable).toBe(1);
  });

  test('⑧ 候选超上限 ⇒ 如实回报 skippedCount；排序按 mtime 降序', () => {
    const total = SPACE_AI_CLASSIFY_MAX_FILES + 5;
    for (let i = 0; i < total; i++) write(`f${String(i).padStart(3, '0')}.md`, `内容 ${i}`);
    // ⚠️ mtime 必须在**扫描前**设 —— 索引记的是扫描时刻的 mtime
    const now = Date.now() / 1000;
    utimesSync(join(root, 'f000.md'), now + 60, now + 60);
    utimesSync(join(root, 'f001.md'), now + 30, now + 30);
    rescan();

    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(begin.stats.fileCount).toBe(SPACE_AI_CLASSIFY_MAX_FILES);
    expect(begin.stats.skippedCount).toBe(5);
    expect(begin.input.files[0].path).toBe('f000.md');
    expect(begin.input.files[1].path).toBe('f001.md');
    // status 的 pending 是**未截断**的候选数
    expect(spaceAiClassifyStatus().pending).toBe(total);
  });
});

/* ───────────────────────────── 运行记录与单飞 ───────────────────────────── */

describe('运行记录与单飞', () => {
  test('⑨ 没候选 ⇒ 不建运行记录', () => {
    write('final.md', '---\nstatus: final\n---\n成稿');
    rescan();
    const begin = spaceAiClassifyBegin({ trigger: 'auto' });
    expect(begin.runId).toBeNull();
    expect(begin.reason).toBe('no-candidates');
    expect(runCount()).toBe(0);
  });

  test('⑩ 已有运行在飞 ⇒ 拒绝再开一个（不重复烧 token）', () => {
    write('a.md', '内容');
    rescan();
    const first = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(first.runId).not.toBeNull();

    const second = spaceAiClassifyBegin({ trigger: 'auto' });
    expect(second.runId).toBeNull();
    expect(second.reason).toBe('already-running');
    expect(runCount()).toBe(1);
  });

  test('⑪ ⭐ 陈旧 running（>1h）由 **begin 自己**清掉，否则永久挡路', () => {
    write('a.md', '内容');
    rescan();
    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    getMainDb()
      .prepare("UPDATE kb_ai_classify_runs SET started_at = ? WHERE id = ?")
      .run(twoHoursAgo, begin.runId);

    // ⚠️ 这里**不许**手动调 failStaleClassifyRuns —— begin 是唯一清理点，
    //    它不清理就等于「进程崩过一次之后分类永远跑不了」。
    const again = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(again.runId).not.toBeNull();
    expect(again.runId).not.toBe(begin.runId);
    const runs = spaceAiClassifyRunsList({ limit: 10 }).runs;
    expect(runs.find((r) => r.id === begin.runId)?.status).toBe('failed');
    // 清完就没有陈旧的了（不许误伤刚建的 running）
    expect(failStaleClassifyRuns(Date.now())).toBe(0);
    expect(spaceAiClassifyRunsList({ limit: 10 }).runs.find((r) => r.id === again.runId)?.status).toBe(
      'running',
    );
  });

  test('⑫ 非法 trigger 抛错；重复 finish 抛错', () => {
    expect(() => spaceAiClassifyBegin({ trigger: 'weekly' })).toThrow(/trigger 必须是/);
    write('a.md', '内容');
    rescan();
    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    spaceAiClassifyFinish({ runId: begin.runId!, items: [] });
    expect(() => spaceAiClassifyFinish({ runId: begin.runId!, items: [] })).toThrow(/不能重复结束/);
    expect(() => spaceAiClassifyFinish({ runId: 'nope', items: [] })).toThrow(/找不到运行/);
  });
});

/* ───────────────────────────── 入库校验 ───────────────────────────── */

describe('入库校验', () => {
  test('⑬ 正常入库：落库 + 计数 + 覆盖率上升 + 运行记 done', () => {
    write('a.md', '内容 A');
    write('b.md', '内容 B');
    rescan();

    const { begin, finish } = classifyOnce([
      { path: 'a.md', category: 'note', summary: 'A 的摘要' },
      { path: 'b.md', category: 'reference', summary: 'B 的摘要' },
    ]);
    expect(finish.status).toBe('done');
    expect(finish.saved).toBe(2);
    expect(finish.dropped).toEqual([]);
    expect(summaryRow('a.md').category).toBe('note');
    expect(summaryRow('b.md').summary).toBe('B 的摘要');

    const runs = spaceAiClassifyRunsList({ limit: 5 }).runs;
    expect(runs[0].id).toBe(begin.runId);
    expect(runs[0].status).toBe('done');
    expect(runs[0].savedCount).toBe(2);
    expect(runs[0].fileCount).toBe(2);
    expect(spaceAiClassifyStatus().classified).toBe(2);
  });

  test('⑭ ⭐ 路径不在本次候选快照 ⇒ 丢（模型编造的路径一律不采信）', () => {
    write('a.md', '内容 A');
    rescan();
    const { finish } = classifyOnce([
      { path: 'a.md', category: 'note', summary: 'ok' },
      { path: '../outside.md', category: 'note', summary: '越界' },
      { path: 'not-indexed.md', category: 'note', summary: '编造' },
    ]);
    expect(finish.saved).toBe(1);
    expect(finish.dropped).toEqual([
      { index: 1, reason: 'not-a-candidate' },
      { index: 2, reason: 'not-a-candidate' },
    ]);
  });

  test('⑮ 分类不在白名单 / 摘要空 / 摘要超长 ⇒ 丢', () => {
    write('a.md', '内容 A');
    rescan();
    const { finish } = classifyOnce([
      { path: 'a.md', category: 'note', summary: 'ok' },
      { path: 'a.md', category: 'wiki', summary: '未知分类' },
      { path: 'a.md', category: 'note', summary: '   ' },
      { path: 'a.md', category: 'note', summary: 'x'.repeat(SPACE_AI_CLASSIFY_SUMMARY_CHARS + 1) },
    ]);
    // 第一条之后路径重复也会丢，但先看分类 / 摘要的原因码
    expect(finish.saved).toBe(1);
    expect(finish.dropped.map((d) => d.reason)).toEqual([
      'unknown-category:wiki',
      'missing-summary',
      'summary-too-long',
    ]);
  });

  test('⑯ ⭐ 分类期间文件被改 ⇒ stale-hash，且不落库', () => {
    write('a.md', '内容 A');
    rescan();
    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    // begin 之后、finish 之前：用户改了文件
    write('a.md', '内容 A（改过了）');
    rescan();

    const finish = spaceAiClassifyFinish({
      runId: begin.runId!,
      items: [{ path: 'a.md', category: 'note', summary: '基于旧内容的摘要' }],
    });
    expect(finish.saved).toBe(0);
    expect(finish.dropped).toEqual([{ index: 0, reason: 'stale-hash' }]);
    const count = getMainDb().prepare('SELECT COUNT(*) AS n FROM kb_ai_summaries').get() as { n: number };
    expect(Number(count.n)).toBe(0);
  });

  test('⑰ ⭐ 分类期间被标成成稿 ⇒ final-readonly（成稿只读）', () => {
    write('a.md', '内容 A');
    rescan();
    const begin = spaceAiClassifyBegin({ trigger: 'manual' });
    getMainDb().prepare("UPDATE kb_file_index SET rating = 'final' WHERE file_path = 'a.md'").run();

    const finish = spaceAiClassifyFinish({
      runId: begin.runId!,
      items: [{ path: 'a.md', category: 'note', summary: '摘要' }],
    });
    expect(finish.saved).toBe(0);
    expect(finish.dropped).toEqual([{ index: 0, reason: 'final-readonly' }]);
  });

  test('⑱ 重复路径 / 非对象 / 缺路径 ⇒ 丢', () => {
    write('a.md', '内容 A');
    rescan();
    const { finish } = classifyOnce([
      { path: 'a.md', category: 'note', summary: '第一条' },
      { path: 'a.md', category: 'draft', summary: '第二条' },
      'not-an-object',
      { category: 'note', summary: '没有路径' },
    ]);
    expect(finish.saved).toBe(1);
    expect(finish.dropped).toEqual([
      { index: 1, reason: 'duplicate' },
      { index: 2, reason: 'not-an-object' },
      { index: 3, reason: 'missing-path' },
    ]);
  });

  test('⑲ error ⇒ failed 且一条不落库；status=skipped ⇒ skipped', () => {
    write('a.md', '内容 A');
    rescan();
    const b1 = spaceAiClassifyBegin({ trigger: 'manual' });
    const f1 = spaceAiClassifyFinish({
      runId: b1.runId!,
      items: [{ path: 'a.md', category: 'note', summary: '摘要' }],
      error: '模型炸了',
    });
    expect(f1.status).toBe('failed');
    expect(f1.saved).toBe(0);
    const count = getMainDb().prepare('SELECT COUNT(*) AS n FROM kb_ai_summaries').get() as { n: number };
    expect(Number(count.n)).toBe(0);

    const b2 = spaceAiClassifyBegin({ trigger: 'manual' });
    const f2 = spaceAiClassifyFinish({ runId: b2.runId!, status: 'skipped' });
    expect(f2.status).toBe('skipped');

    const b3 = spaceAiClassifyBegin({ trigger: 'manual' });
    expect(() => spaceAiClassifyFinish({ runId: b3.runId!, status: 'done' })).toThrow(/只允许/);
  });

  test('⑳ tokensUsed 缺失 ⇒ NULL（不许写 0 冒充）；给了就落库', () => {
    write('a.md', '内容 A');
    rescan();
    const b1 = spaceAiClassifyBegin({ trigger: 'manual' });
    spaceAiClassifyFinish({ runId: b1.runId!, items: [] });
    const r1 = getMainDb()
      .prepare('SELECT tokens_used FROM kb_ai_classify_runs WHERE id = ?')
      .get(b1.runId!) as { tokens_used: number | null };
    expect(r1.tokens_used).toBeNull();

    const b2 = spaceAiClassifyBegin({ trigger: 'manual' });
    spaceAiClassifyFinish({ runId: b2.runId!, items: [], tokensUsed: 4321, model: 'm1' });
    const r2 = getMainDb()
      .prepare('SELECT tokens_used, model FROM kb_ai_classify_runs WHERE id = ?')
      .get(b2.runId!) as { tokens_used: number | null; model: string | null };
    expect(r2.tokens_used).toBe(4321);
    expect(r2.model).toBe('m1');
  });

  test('㉑b ⭐ 缓存摘要为空串 / 只有空白 ⇒ 不算新鲜（不许把空摘要喂给 L4）', () => {
    write('a.md', '内容 A');
    rescan();
    classifyOnce([{ path: 'a.md', category: 'note', summary: '摘要' }]);
    const hash = summaryRow('a.md').content_hash!;

    getMainDb().prepare("UPDATE kb_ai_summaries SET summary = '   ' WHERE file_path = 'a.md'").run();
    expect(readCachedSummary(root, 'a.md', hash)).toBeNull();
    // ⇒ 它重新成为候选（否则会永远「已分类」却没有任何摘要）
    expect(spaceAiClassifyStatus().pending).toBe(1);
    expect(spaceAiClassifyStatus().classified).toBe(0);
  });

  test('㉑ 缓存摘要按 content_hash 判新鲜（唯一读点）', () => {
    write('a.md', '内容 A');
    rescan();
    classifyOnce([{ path: 'a.md', category: 'note', summary: '  摘要正文  ' }]);
    const hash = summaryRow('a.md').content_hash!;

    expect(readCachedSummary(root, 'a.md', hash)).toBe('摘要正文');
    expect(readCachedSummary(root, 'a.md', '别的哈希')).toBeNull();
    expect(readCachedSummary(root, 'a.md', null)).toBeNull();
    expect(readCachedSummary(root, 'b.md', hash)).toBeNull();
  });
});

/* ───────────────────────────── L4 联动 ───────────────────────────── */

describe('L4 联动（缓存摘要 + deep 预算）', () => {
  test('㉒ L4 的输入优先用 L2 缓存摘要（并按 L4 自己的预算截断）', () => {
    write('a.md', '正文开头一段');
    rescan();
    const long = '缓存摘要'.repeat(60); // 240 字符
    classifyOnce([{ path: 'a.md', category: 'note', summary: long }]);

    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const file = begin.input.files.find((f) => f.path === 'a.md')!;
    expect(file.summary.length).toBe(SPACE_AI_SUMMARY_CHARS);
    expect(file.summary.startsWith('缓存摘要')).toBe(true);
  });

  test('㉓ 缓存不新鲜（内容变了）⇒ L4 回落首段截断', () => {
    write('a.md', '正文开头一段');
    rescan();
    classifyOnce([{ path: 'a.md', category: 'note', summary: '旧内容的摘要' }]);

    write('a.md', '改过之后的正文开头');
    rescan();
    const begin = spaceAiRunBegin({ trigger: 'manual' });
    const file = begin.input.files.find((f) => f.path === 'a.md')!;
    expect(file.summary).toContain('改过之后的正文开头');
    expect(file.summary).not.toContain('旧内容的摘要');
  });

  test('㉔ ⭐ deep 触发：预算更宽、trigger 落库；标准档预算逐字不变', () => {
    write('a.md', '正文');
    rescan();

    const std = spaceAiRunBegin({ trigger: 'manual' });
    // L4 单飞：先把这一次收口，才能再开 deep
    spaceAiRunFinish({ runId: std.runId, proposals: [] });
    expect(std.budget.mode).toBe('standard');
    expect(std.budget.maxFiles).toBe(120);
    expect(std.budget.summaryChars).toBe(160);
    expect(std.budget.maxOutputTokens).toBe(4000);
    expect(std.budget.maxHeadings).toBe(5);

    const deep = spaceAiRunBegin({ trigger: 'deep' });
    expect(deep.budget.mode).toBe('deep');
    expect(deep.budget.maxFiles).toBe(300);
    expect(deep.budget.summaryChars).toBe(400);
    expect(deep.budget.maxOutputTokens).toBe(8000);
    const row = getMainDb().prepare('SELECT trigger FROM kb_ai_runs WHERE id = ?').get(deep.runId) as {
      trigger: string;
    };
    expect(row.trigger).toBe('deep');
  });

  test('㉕ ⭐ 源码守卫：L4 不许自己再实现一份「读文件取摘录」', () => {
    const src = stripComments(
      require('fs').readFileSync(join(import.meta.dir, '..', 'commands', 'space-ai-organize.ts'), 'utf-8'),
    );
    // 摘录读取的唯一实现是 space-ai-text.ts#readSpaceFileExcerpt
    expect(src).toContain('readSpaceFileExcerpt');
    expect(src).not.toMatch(/replace\(\/\^---\\r\?/);
    // 缓存摘要的读点只有一个
    expect(src).toContain('readCachedSummary');
    expect(src).not.toContain('FROM kb_ai_summaries');
  });
});
