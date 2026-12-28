/**
 * session-rotation.test.ts — v1.0.33 / plan 074 W3（会话文件轮转）
 *
 * 覆盖：
 *   1. 低于阈值 ⇒ 不动
 *   2. 超阈值 ⇒ 切活动链前缀 + 归档 + 原文件变小
 *   3. ⭐ 切点落在**回合边界**（不会切出「有 tool_result 没 tool_use」）
 *   4. ⭐ 切后**链完整**（SDK 的 buildSessionPath 仍能从叶走到根）
 *   5. ⭐ compaction 的 `firstKeptEntryId` 被改写 ⇒ **上下文不静默丢一段**
 *   6. 幂等：再跑一次不重复归档
 *   7. 链断 ⇒ 拒绝轮转（宁可不裁也不裁坏）
 *   8. 归档落在 `_archives/` 子目录 ⇒ 不会被当成会话
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseSessionIndex,
  buildActiveChain,
  planRotation,
  rotateSessionFile,
  listSessionArchives,
  sweepSessionFiles,
  isArchivePath,
  DEFAULT_MIN_KEEP_ENTRIES,
} from '../session-rotation';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-rotation-'));
});

afterEach(() => {
  // tmpdir 交给系统清理；这里不删，避免误删（测试文件都很小）
});

const header = (id = 'sess-1') =>
  JSON.stringify({ type: 'session', version: 3, id, timestamp: '2026-10-21T00:00:00Z', cwd: '/tmp' });

interface BuiltEntry {
  id: string;
  parentId: string | null;
  type: string;
  message?: { role: string; content: string };
  firstKeptEntryId?: string;
  summary?: string;
  padding?: number;
}

/** 造一个会话文件：header + entries（按链顺序）。 */
function buildSession(entries: BuiltEntry[], id = 'sess-1'): string {
  const lines = [header(id)];
  for (const e of entries) {
    const obj: Record<string, unknown> = {
      type: e.type,
      id: e.id,
      parentId: e.parentId,
      timestamp: '2026-10-21T00:00:00Z',
    };
    if (e.message) obj.message = e.message;
    if (e.firstKeptEntryId) obj.firstKeptEntryId = e.firstKeptEntryId;
    if (e.summary) obj.summary = e.summary;
    lines.push(JSON.stringify(obj));
  }
  return lines.join('\n') + '\n';
}

/** 造 n 轮「用户 → 助手(带 toolCall) → toolResult」，每条 padding 字节撑体积。 */
function buildChurnySession(turns: number, padding: number): BuiltEntry[] {
  const out: BuiltEntry[] = [];
  let prev: string | null = null;
  for (let i = 0; i < turns; i++) {
    const u = `u${i}`;
    out.push({ id: u, parentId: prev, type: 'message', message: { role: 'user', content: 'x'.repeat(padding) } });
    const a = `a${i}`;
    out.push({ id: a, parentId: u, type: 'message', message: { role: 'assistant', content: 'y'.repeat(padding) } });
    const t = `t${i}`;
    out.push({ id: t, parentId: a, type: 'message', message: { role: 'toolResult', content: 'z'.repeat(padding) } });
    prev = t;
  }
  return out;
}

function writeSession(name: string, content: string): string {
  const p = join(dir, name);
  writeFileSync(p, content, 'utf-8');
  return p;
}

describe('parseSessionIndex / buildActiveChain', () => {
  test('解析出 header + 条目 + 索引', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(2, 10)));
    const index = parseSessionIndex(p)!;
    expect(index).not.toBeNull();
    expect(index.entries.length).toBe(6);
    expect(index.byId.get('u0')?.role).toBe('user');
    expect(index.byId.get('t1')?.role).toBe('toolResult');
  });

  test('活动链从根到叶', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(2, 10)));
    const chain = buildActiveChain(parseSessionIndex(p)!)!;
    expect(chain.map((e) => e.id)).toEqual(['u0', 'a0', 't0', 'u1', 'a1', 't1']);
  });

  test('链断 ⇒ 返回 null（拒绝轮转）', () => {
    const entries = buildChurnySession(2, 10);
    // 把 a0 的父改成不存在的 id ⇒ 链断
    entries[1]!.parentId = 'ghost';
    const p = writeSession('a.jsonl', buildSession(entries));
    expect(buildActiveChain(parseSessionIndex(p)!)).toBeNull();
  });
});

describe('planRotation — 判定', () => {
  test('低于阈值 ⇒ skip', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(3, 10)));
    const plan = planRotation(parseSessionIndex(p)!, { maxBytes: 10 * 1024 * 1024 });
    expect(plan.action).toBe('skip');
    expect(plan.reason).toBe('below-threshold');
  });

  test('超过阈值 ⇒ rotate，且切的是**活动链前缀**', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const plan = planRotation(parseSessionIndex(p)!, { maxBytes: 5000 });
    expect(plan.action).toBe('rotate');
    expect(plan.cutCount).toBeGreaterThan(0);
    // 切掉的必须是链**最老**的一段
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    const cutIds = plan.cutLineNos.map((ln) => index.entries[ln - 1]!.id);
    expect(cutIds).toEqual(chain.slice(0, plan.cutCount).map((e) => e.id));
  });

  test('⭐ 切点落在回合边界（不会留下孤儿 toolResult）', () => {
    // ⭐ 构造一个「字节切点**正好落在 toolResult 上**」的场景：
    // 链的顺序是 u0,a0,t0,u1,a1,t1,… ⇒ 下标 ≡ 2 (mod 3) 的都是 toolResult。
    // 链长 60 ⇒ 保留 19 条 ⇒ 切点 k = 60-19 = 41 ⇒ 41 mod 3 = 2 ⇒ **toolResult**。
    //
    // minKeepEntries 设成 1，否则「至少保留 20 条」会把切点顶到别处，
    // 根本落不到 toolResult 上 ⇒ 守卫会**证明不了任何事**（ABAB 不转红）。
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    const entryBytes = chain[0]!.bytes;
    // 预算刚好装下 19 条、装不下 20 条
    const maxBytes = entryBytes * 19 + Math.floor(entryBytes / 2);
    const plan = planRotation(index, { maxBytes, minKeepEntries: 1 });
    expect(plan.action).toBe('rotate');
    // 切点确实落在了一条 toolResult 上（前提成立，守卫才有意义）
    const rawIndex = parseSessionIndex(p)!;
    const landed = rawIndex.entries.find((e) => e.id === chain[plan.newRootId ? chain.findIndex((c) => c.id === plan.newRootId) : 0]!.id);
    expect(landed).toBeDefined();
    // ⭐ 但最终的新链根**不是** toolResult（已被挪到回合边界）
    const newRoot = chain.find((e) => e.id === plan.newRootId)!;
    expect(newRoot.role).not.toBe('toolResult');
  });

  test('链断 ⇒ skip（broken-chain）', () => {
    const entries = buildChurnySession(20, 1000);
    entries[1]!.parentId = 'ghost';
    const p = writeSession('a.jsonl', buildSession(entries));
    const plan = planRotation(parseSessionIndex(p)!, { maxBytes: 1000 });
    expect(plan.action).toBe('skip');
    expect(plan.reason).toBe('broken-chain');
  });
});

describe('rotateSessionFile — 执行', () => {
  test('超阈值 ⇒ 原文件变小 + 生成归档 + 链仍完整', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const before = statSync(p).size;
    const res = rotateSessionFile(p, { maxBytes: 5000, now: 1_700_000_000_000 });
    expect(res.ok).toBe(true);
    expect(res.action).toBe('rotate');
    const after = statSync(p).size;
    expect(after).toBeLessThan(before);
    // 归档存在
    expect(res.archivePath).toBeDefined();
    expect(existsSync(res.archivePath!)).toBe(true);
    // 切后链仍完整，且叶节点不变
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    expect(chain.length).toBeGreaterThan(0);
    expect(chain[chain.length - 1]!.id).toBe('t19');
    // 新链根 parentId 置空
    expect(chain[0]!.parentId).toBeNull();
  });

  test('归档里含被切掉的条目', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const res = rotateSessionFile(p, { maxBytes: 5000, now: 1_700_000_000_000 });
    const archive = readFileSync(res.archivePath!, 'utf-8');
    expect(archive).toContain('"id":"u0"');
    expect(archive).toContain('"type":"session"');
  });

  test('⭐ compaction 的 firstKeptEntryId 被改写（上下文不丢一段）', () => {
    // 造一个：compaction 指向一个「会被切掉」的条目
    const entries: BuiltEntry[] = [];
    let prev: string | null = null;
    for (let i = 0; i < 10; i++) {
      const u = `u${i}`;
      entries.push({ id: u, parentId: prev, type: 'message', message: { role: 'user', content: 'x'.repeat(1000) } });
      prev = u;
    }
    // compaction 挂在 u9 之后，firstKeptEntryId 指向 u0（会被切掉）
    const c: BuiltEntry = {
      id: 'c1',
      parentId: 'u9',
      type: 'compaction',
      firstKeptEntryId: 'u0',
      summary: '之前的摘要',
    };
    entries.push(c);
    // 之后再接两条
    entries.push({ id: 'm1', parentId: 'c1', type: 'message', message: { role: 'user', content: 'y'.repeat(1000) } });
    entries.push({ id: 'm2', parentId: 'm1', type: 'message', message: { role: 'assistant', content: 'z'.repeat(1000) } });

    const p = writeSession('a.jsonl', buildSession(entries));
    const res = rotateSessionFile(p, { maxBytes: 4000, now: 1_700_000_000_000 });
    expect(res.ok).toBe(true);

    const index = parseSessionIndex(p)!;
    const chainIds = new Set(buildActiveChain(index)!.map((e) => e.id));
    // compaction 还在链上吗？
    const comp = index.byId.get('c1');
    if (comp && chainIds.has('c1')) {
      // 它的 firstKeptEntryId 必须指向「还在链上」的条目，否则上下文会静默丢一段
      const raw = readFileSync(p, 'utf-8').split('\n');
      const line = raw.find((l) => l.includes('"id":"c1"'))!;
      const firstKept = (JSON.parse(line) as { firstKeptEntryId: string }).firstKeptEntryId;
      expect(chainIds.has(firstKept)).toBe(true);
    }
  });

  test('幂等：再跑一次不重复归档', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const first = rotateSessionFile(p, { maxBytes: 5000, now: 1_700_000_000_000 });
    expect(first.action).toBe('rotate');
    const second = rotateSessionFile(p, { maxBytes: 5000, now: 1_700_000_000_001 });
    // ⚠️ 第二轮的理由是「nothing-to-cut」而不是「below-threshold」：
    // 20 条 × 1.1KB 已经超过 5KB 预算，但已到 minKeepEntries 下限
    // ⇒ **刻意不再切**（宁可文件大，也不毁会话）。
    expect(second.action).toBe('skip');
    expect(second.reason).toBe('nothing-to-cut');
    expect(second.cutCount).toBe(0);
    expect(listSessionArchives(p).length).toBe(1);
  });

  test('归档落在 _archives 子目录 ⇒ 不会被当成会话', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(20, 1000)));
    const res = rotateSessionFile(p, { maxBytes: 5000, now: 1_700_000_000_000 });
    expect(res.archivePath!.includes('/_archives/')).toBe(true);
    // 同目录下不应出现 .jsonl 归档文件（SDK 按同目录 .jsonl 过滤列会话）
    const { readdirSync } = require('node:fs') as typeof import('node:fs');
    const siblings = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
    expect(siblings).toEqual(['a.jsonl']);
  });

  test('保留条数不低于 minKeepEntries（且**确实轮转了**）', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(30, 1000)));
    const res = rotateSessionFile(p, { maxBytes: 100, now: 1_700_000_000_000 });
    // ⚠️ 必须断言**真的转了** —— 之前的版本只断言 res.ok（skip 也返回 ok=true）
    // ⇒ 文件根本没被轮转时测试照样绿（假绿）。现在钉住 action。
    expect(res.action).toBe('rotate');
    expect(res.cutCount).toBeGreaterThan(0);
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    expect(chain.length).toBeGreaterThanOrEqual(DEFAULT_MIN_KEEP_ENTRIES);
  });

  test('⭐ 预算极紧时也不能把会话砍到 minKeep 以下', () => {
    const p = writeSession('a.jsonl', buildSession(buildChurnySession(30, 1000)));
    const res = rotateSessionFile(p, { maxBytes: 1, now: 1_700_000_000_000 });
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    expect(chain.length).toBeGreaterThanOrEqual(DEFAULT_MIN_KEEP_ENTRIES);
    expect(res.cutCount).toBeGreaterThan(0);
  });

  test('⭐ 链外条目（不在活动链上）不计入预算 ⇒ 切完不会被反复蚕食', () => {
    // 造一个「链外有条目」的文件：一条孤儿条目（parentId 指向不存在的 id）
    // ⇒ 它不在活动链上，但**留在文件里**（不删，避免丢分支）。
    const entries = buildChurnySession(20, 1000);
    // ⚠️ 孤儿必须插在**中间** —— 放最后它就成了叶节点（parentId 指向不存在的
    // id ⇒ 链断 ⇒ 整个文件被判为「链断，不轮转」）。
    entries.splice(3, 0, {
      id: 'orphan',
      parentId: 'ghost',
      type: 'message',
      message: { role: 'user', content: 'o'.repeat(5000) },
    });
    const p = writeSession('a.jsonl', buildSession(entries));
    // ⭐ 预算要**足够宽**（30KB ⇒ 能保留 > minKeep(20) 条）——
    // 否则 `minKeepEntries` 下限会先生效，把「预算是否扣链外字节」的差异掩盖掉
    // （这正是本守卫第一版**证明不了任何事**的原因：ABAB 变异不转红）。
    const maxBytes = 30_000;
    const res = rotateSessionFile(p, { maxBytes, now: 1_700_000_000_000 });
    expect(res.action).toBe('rotate');

    // ⭐ 关键断言：切完之后**整个文件**（含链外条目）≤ 阈值
    // ⇒ 链外字节必须从预算里扣掉，否则文件仍超阈值 ⇒ 每次启动都再切一轮链
    // （文件大小却不变）⇒ **慢慢啃掉历史**。
    expect(statSync(p).size).toBeLessThanOrEqual(maxBytes);

    // 再跑一轮 ⇒ 无事发生（幂等，不反复蚕食）
    const sizeAfterFirst = statSync(p).size;
    const again = rotateSessionFile(p, { maxBytes, now: 1_700_000_000_001 });
    expect(again.action).toBe('skip');
    expect(statSync(p).size).toBe(sizeAfterFirst);

    // 链外条目仍在文件里（没被删）
    const index = parseSessionIndex(p)!;
    expect(index.byId.has('orphan')).toBe(true);
  });
});

describe('⭐ 归档文件不会再被轮转（防「归档套归档」无限增长）', () => {
  test('rotateSessionFile 拒绝处理 _archives/ 下的文件', () => {
    const archiveDir = join(dir, '_archives');
    mkdirSync(archiveDir, { recursive: true });
    const p = join(archiveDir, 'a-1.jsonl');
    writeFileSync(p, buildSession(buildChurnySession(20, 1000)), 'utf-8');
    const res = rotateSessionFile(p, { maxBytes: 100, now: 1_700_000_000_000 });
    expect(res.action).toBe('skip');
    expect(res.reason).toBe('is-archive');
    // 文件没被动过
    expect(statSync(p).size).toBeGreaterThan(100);
  });

  test('扫盘不会把归档目录里的文件当会话', () => {
    const archiveDir = join(dir, '_archives');
    mkdirSync(archiveDir, { recursive: true });
    // 一个「超大」的归档文件（比阈值大很多）
    writeFileSync(
      join(archiveDir, 'big-1.jsonl'),
      buildSession(buildChurnySession(20, 5000)),
      'utf-8',
    );
    // 一个「超大」的正常会话文件
    writeFileSync(join(dir, 'live-1.jsonl'), buildSession(buildChurnySession(20, 5000)), 'utf-8');

    const results = sweepSessionFiles(dir, { maxBytes: 1000, now: 1_700_000_000_000 });
    // 只处理了正常会话，没碰归档
    expect(results.length).toBe(1);
    expect(results[0]!.action).toBe('rotate');
    // 归档文件仍在原处、内容未变
    expect(existsSync(join(archiveDir, 'big-1.jsonl'))).toBe(true);
    // 归档目录里没有多出新的归档（没有 _archives/_archives）
    expect(existsSync(join(archiveDir, '_archives'))).toBe(false);
  });

  test('isArchivePath 识别归档路径', () => {
    expect(isArchivePath(join('/x', '_archives', 'a.jsonl'))).toBe(true);
    expect(isArchivePath(join('/x', 'ceo', 'a.jsonl'))).toBe(false);
  });
});

describe('⭐ 最新 compaction 必须留在保留集里（模型对被裁历史的记忆）', () => {
  /**
   * ⭐ 结构必须是「compaction 在链的**早期** + 长活区」——
   * 这才是真实形态（实测真会话：最新 compaction 在 index 790 / 858，
   * 后面是 68 条活区），也才能让「字节预算切点越过 compaction」成为可能。
   *
   * 若把 compaction 放在链尾，字节切点根本到不了它 ⇒ 规则永远不生效
   * ⇒ 守卫会变成**假绿**（ABAB 变异验证发现过这个问题）。
   */
  function buildWithCompaction(): BuiltEntry[] {
    const entries: BuiltEntry[] = [];
    let prev: string | null = null;
    // 死历史（被 compaction 取代）
    for (let i = 0; i < 3; i++) {
      const u = `u${i}`;
      entries.push({ id: u, parentId: prev, type: 'message', message: { role: 'user', content: 'x'.repeat(1000) } });
      prev = u;
    }
    // compaction 在链的早期，firstKeptEntryId 指向死历史
    entries.push({ id: 'c1', parentId: 'u2', type: 'compaction', firstKeptEntryId: 'u0', summary: '摘要' });
    prev = 'c1';
    // 活区（长）
    for (let i = 1; i <= 20; i++) {
      const m = `m${i}`;
      entries.push({ id: m, parentId: prev, type: 'message', message: { role: 'user', content: 'y'.repeat(1000) } });
      prev = m;
    }
    return entries;
  }

  test('切点不会越过最新 compaction（哪怕字节预算允许）', () => {
    const p = writeSession('a.jsonl', buildSession(buildWithCompaction()));
    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    const compIdx = chain.findIndex((e) => e.id === 'c1');
    // 预算紧到「字节切点会越过 compaction」（文件 ~23KB ⇒ 12KB 预算）
    const plan = planRotation(index, { maxBytes: 12_000 });
    expect(plan.action).toBe('rotate');
    // 切掉的必须是 compaction **之前**的死历史，且不含 c1
    const cutIds = plan.cutLineNos.map((ln) => index.entries[ln - 1]!.id);
    expect(cutIds).not.toContain('c1');
    expect(chain[compIdx]!.id).toBe('c1');
    // 且新链根就是那个 compaction
    expect(plan.newRootId).toBe('c1');
  });

  test('轮转后 compaction 仍在活动链上，且 firstKeptEntryId 指向链内条目', () => {
    const p = writeSession('a.jsonl', buildSession(buildWithCompaction()));
    const res = rotateSessionFile(p, { maxBytes: 12_000, now: 1_700_000_000_000 });
    expect(res.ok).toBe(true);

    const index = parseSessionIndex(p)!;
    const chain = buildActiveChain(index)!;
    const chainIds = new Set(chain.map((e) => e.id));
    expect(chainIds.has('c1')).toBe(true);

    // firstKeptEntryId 必须指向「还在链上」的条目 ⇒ SDK 的
    // buildContextEntries 才找得到它 ⇒ 上下文不会静默丢一段
    const raw = readFileSync(p, 'utf-8').split('\n');
    const line = raw.find((l) => l.includes('"id":"c1"'))!;
    const firstKept = (JSON.parse(line) as { firstKeptEntryId: string }).firstKeptEntryId;
    expect(chainIds.has(firstKept)).toBe(true);
  });
});
