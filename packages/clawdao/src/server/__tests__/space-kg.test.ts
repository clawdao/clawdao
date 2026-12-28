/**
 * plan 166 W2-1 —— **持久化知识图谱**守卫。
 *
 * ## 它守的是六件事
 *
 * 1. **节点 / 边的来源都是既有真值**（文件 = `kb_file_index`；记忆 = `memory_kb_links`），
 *    不新造数据；⭐ **实体节点本轮不做**（无生产数据源，见模块头与 migration 177 表头）；
 * 2. **整表重建不留幽灵**：文件删了 / 链接失效了 / 记忆删了 ⇒ 再同步后节点与边都没了；
 * 3. **`created_at` 保留首次出现时间**（整表重建但节点「年龄」不丢）；
 * 4. `kg_graph` 的度数 / 孤立 / 截断（**边跟着节点收窄**）/ `syncedAt` 如实回报；
 * 5. ⭐ **单一机制**：链接解析只能调 `buildSpaceEdges`、索引读取只能调 `loadSpaceIndexRows`、
 *    成稿判定只能调 `deriveSpaceMaturity`；**不接 `root` 参数**；
 * 6. **重置会清图**（`reset_app_state`）—— 图是纯派生数据，不清就留幽灵节点；
 * 7. ⭐ **平行边收敛**（同一对节点只留一条）与 **换根新鲜度**（图必须记着自己为哪个根而建）。
 *
 * ⚠️ 本文件**自带 DB 隔离**（临时 `CLAWDAO_APP_DATA_DIR` + `_resetMainDbForTests`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import { spaceSetRoot } from '../commands/space';
import { spaceIndexScan } from '../commands/space-index';
import { SPACE_VECTOR_KB_ID } from '../commands/space-vector';
import { kgGraph, kgStatus, kgSync } from '../commands/space-kg';
import { resetAppState } from '../commands/app-reset';
import { stripComments } from './helpers/strip-comments';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;

function write(rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
}

function link(memoryId: string, kbId: string, docId: string, relationship = 'reference'): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memory_kb_links
         (memory_id, kb_id, doc_id, chunk_ids_json, relationship, summary, last_verified_at)
       VALUES (?, ?, ?, '[]', ?, '摘要', '2000-01-01T00:00:00.000Z')`,
    )
    .run(memoryId, kbId, docId, relationship);
}

function memory(id: string, subject: string | null, content = '记忆正文'): void {
  getMainDb()
    .prepare(
      `INSERT OR REPLACE INTO memories_v2 (
         id, mem_type, priority, scope, scope_owner, content, subject, predicate,
         tags_json, source, kb_source_ids_json, kb_source_summaries_json,
         importance_score, confidence, access_count, last_accessed_at,
         created_at, updated_at, expires_at, superseded_by, promoted_at
       ) VALUES (?, 'fact', 'short_term', 'global', NULL, ?, ?, NULL,
         '[]', 'extraction', '[]', '[]', 0.5, 0.7, 0, NULL,
         '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', NULL, NULL, NULL)`,
    )
    .run(id, content, subject);
}

function nodeIds(): string[] {
  return (
    getMainDb().prepare('SELECT id FROM kg_nodes ORDER BY id').all() as Array<{ id: string }>
  ).map((r) => r.id);
}

function edgeIds(): string[] {
  return (
    getMainDb().prepare('SELECT id FROM kg_edges ORDER BY id').all() as Array<{ id: string }>
  ).map((r) => r.id);
}

function createdAt(id: string): string {
  const row = getMainDb().prepare('SELECT created_at FROM kg_nodes WHERE id = ?').get(id) as
    | { created_at: string }
    | undefined;
  if (!row) throw new Error(`节点 ${id} 不存在`);
  return row.created_at;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-kg-'));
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

/* ───────────────────────────── 节点与边 ───────────────────────────── */

describe('节点与边都来自既有真值', () => {
  test('① 文件节点 + 显式链接边（wiki / md 两种）', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B\n\n[看 c](./sub/c.md)');
    write('sub/c.md', '# C');
    spaceIndexScan({});

    const r = kgSync({ derived: false });
    expect(r.fileNodes).toBe(3);
    expect(r.memoryNodes).toBe(0);
    expect(nodeIds()).toEqual(['file:a.md', 'file:b.md', 'file:sub/c.md']);
    expect(edgeIds()).toEqual(['link:a.md->b.md', 'link:b.md->sub/c.md']);

    const g = kgGraph({ maxNodes: 10 });
    const a = g.nodes.find((n) => n.id === 'file:a.md')!;
    expect(a.kind).toBe('file');
    expect(a.path).toBe('a.md');
    expect(a.label).toBe('a.md');
    expect(a.outDegree).toBe(1);
    expect(a.orphan).toBe(false);
    expect(g.edges.map((e) => e.relation).sort()).toEqual(['md', 'wiki']);
  });

  test('② 自环不进图（与 buildSpaceEdges 同一条规矩）', () => {
    write('self.md', '# 自环\n\n[[self]]');
    spaceIndexScan({});

    kgSync({ derived: false });
    expect(edgeIds()).toEqual([]);
    const g = kgGraph({ maxNodes: 10 });
    expect(g.nodes[0]!.orphan).toBe(true);
  });

  test('③ 未解析链接不进边集，但数量如实记在节点 props 上', () => {
    write('a.md', '# A\n\n[[以后要写的]]\n\n[[另一个]]');
    spaceIndexScan({});

    kgSync({ derived: false });
    const g = kgGraph({ maxNodes: 10 });
    expect(g.edges).toEqual([]);
    expect(g.unresolvedCount).toBe(2);
    expect(g.nodes[0]!.props.unresolvedCount).toBe(2);
  });

  test('④ ⭐ 记忆节点 + 记忆→文件边（只收目标文件真的在空间里的链接）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    memory('m1', '关于 A 的记忆');
    memory('m2', null, '没有 subject 的记忆正文');
    link('m1', SPACE_VECTOR_KB_ID, 'a.md', 'reference');
    link('m2', SPACE_VECTOR_KB_ID, 'a.md', 'source');
    link('m3', 'kb-other', '别的库的文档'); // 指向别的库 ⇒ 不进图

    const r = kgSync({ derived: false });
    expect(r.fileNodes).toBe(1);
    expect(r.memoryNodes).toBe(2);
    expect(r.skippedMemoryLinks).toBe(1);
    expect(nodeIds()).toEqual(['file:a.md', 'memory:m1', 'memory:m2']);
    expect(edgeIds()).toEqual(['mem:m1->a.md', 'mem:m2->a.md']);

    const g = kgGraph({ maxNodes: 10 });
    const m1 = g.nodes.find((n) => n.id === 'memory:m1')!;
    expect(m1.kind).toBe('memory');
    expect(m1.path).toBeNull(); // 记忆节点没有文件路径
    expect(m1.label).toBe('关于 A 的记忆');
    expect(m1.props.memoryType).toBe('fact');
    const m2 = g.nodes.find((n) => n.id === 'memory:m2')!;
    expect(m2.label).toBe('没有 subject 的记忆正文'); // 没 subject ⇒ 取正文前 40 字
    expect(g.edges.map((e) => e.relation).sort()).toEqual(['memory-reference', 'memory-source']);
    expect(g.memoryCount).toBe(2);
  });

  test('⑤ 成稿状态取自唯一实现（`rating` / frontmatter 都认）', () => {
    write('a.md', '---\nstatus: final\n---\n正文');
    write('b.md', '正文');
    spaceIndexScan({});
    getMainDb().prepare("UPDATE kb_file_index SET rating = 'useful' WHERE file_path = 'b.md'").run();

    kgSync({ derived: false });
    const g = kgGraph({ maxNodes: 10 });
    expect(g.nodes.find((n) => n.id === 'file:a.md')!.props.maturity).toBe('final');
    expect(g.nodes.find((n) => n.id === 'file:b.md')!.props.maturity).toBe('reviewed');
  });
});

/* ───────────────────────────── 整表重建不留幽灵 ───────────────────────────── */

describe('⭐ 整表重建：删了就是删了', () => {
  test('⑥ 文件删掉 ⇒ 再同步后节点与边都没了', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B');
    spaceIndexScan({});
    kgSync({ derived: false });
    expect(nodeIds().length).toBe(2);

    rmSync(join(root, 'b.md'));
    spaceIndexScan({});
    kgSync({ derived: false });

    expect(nodeIds()).toEqual(['file:a.md']);
    expect(edgeIds()).toEqual([]);
  });

  test('⑦ 记忆链接被清（W2-5）⇒ 再同步后记忆节点与边都没了', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    memory('m1', '记忆');
    link('m1', SPACE_VECTOR_KB_ID, 'a.md');
    kgSync({ derived: false });
    expect(nodeIds()).toContain('memory:m1');

    getMainDb().prepare('DELETE FROM memory_kb_links').run();
    kgSync({ derived: false });
    expect(nodeIds()).toEqual(['file:a.md']);
    expect(edgeIds()).toEqual([]);
  });

  test('⑧ ⭐ created_at 保留首次出现时间（整表重建但节点「年龄」不丢）', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    kgSync({ derived: false });

    // ⚠️ 不许靠「两次同步恰好跨过毫秒边界」（AGENTS.md 量具纪律）—— 自己造时间差
    const sentinel = '1999-01-01T00:00:00+00:00';
    getMainDb().prepare('UPDATE kg_nodes SET created_at = ? WHERE id = ?').run(sentinel, 'file:a.md');

    write('a.md', '# A 改过');
    write('b.md', '# B 新增');
    spaceIndexScan({});
    kgSync({ derived: false });

    expect(createdAt('file:a.md')).toBe(sentinel);
    expect(createdAt('file:b.md')).not.toBe(sentinel); // 新节点拿当前时间
  });

  test('⑨ 换空间根 ⇒ 旧根的节点全没了', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    kgSync({ derived: false });
    expect(nodeIds()).toEqual(['file:a.md']);

    const other = join(base, 'other-space');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'z.md'), '# Z', 'utf-8');
    spaceSetRoot({ rootPath: other });
    spaceIndexScan({});
    kgSync({ derived: false });
    expect(nodeIds()).toEqual(['file:z.md']);
  });
});

/* ───────────────────────────── kg_graph / kg_status ───────────────────────────── */

describe('kg_graph / kg_status 如实回报', () => {
  test('⑩ 还没同步过 ⇒ syncedAt 为 null、图是空的', () => {
    const g = kgGraph({ maxNodes: 10 });
    expect(g.syncedAt).toBeNull();
    expect(g.nodes).toEqual([]);
    expect(kgStatus().syncedAt).toBeNull();
  });

  test('⑪ 截断如实回报，且边跟着节点收窄', () => {
    for (let i = 0; i < 5; i += 1) write(`n${i}.md`, `# N${i}\n\n[[n${(i + 1) % 5}]]`);
    spaceIndexScan({});
    kgSync({ derived: false });

    const g = kgGraph({ maxNodes: 2 });
    expect(g.nodes.length).toBe(2);
    expect(g.truncated).toBe(true);
    const kept = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) {
      expect(kept.has(e.from)).toBe(true);
      expect(kept.has(e.to)).toBe(true);
    }
    // 总数如实（不是被截断后的数）
    expect(g.fileCount).toBe(5);
  });

  test('⑫ kg_status 的规模与图一致', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B');
    spaceIndexScan({});
    memory('m1', '记忆');
    link('m1', SPACE_VECTOR_KB_ID, 'a.md');
    const r = kgSync({ derived: false });

    const s = kgStatus();
    expect(s.fileNodes).toBe(2);
    expect(s.memoryNodes).toBe(1);
    expect(s.nodes).toBe(3);
    expect(s.edges).toBe(r.edges);
    expect(s.syncedAt).toBe(r.syncedAt);
  });

  test('⑬ 排序确定性：非孤立在前 → 度数高在前 → id 字典序', () => {
    // ⚠️ 文件名故意让「字典序」与「度数序」**相反** —— 否则完全不排序也能碰巧通过
    write('z-hub.md', '# hub');
    write('a-leaf.md', '# l1\n\n[[z-hub]]');
    write('b-leaf.md', '# l2\n\n[[z-hub]]');
    write('a-lonely.md', '# lonely');
    spaceIndexScan({});
    kgSync({ derived: false });

    const ids = kgGraph({ maxNodes: 10 }).nodes.map((n) => n.id);
    expect(ids).toEqual([
      'file:z-hub.md', // 度数 2
      'file:a-leaf.md', // 度数 1，同度按 id
      'file:b-leaf.md',
      'file:a-lonely.md', // 孤立排最后
    ]);
    expect(JSON.stringify(kgGraph({ maxNodes: 10 }))).toBe(
      JSON.stringify(kgGraph({ maxNodes: 10 })),
    );
  });
});

/* ───────────────────────────── 平行边收敛 / 换根新鲜度 ───────────────────────────── */

describe('⭐ 平行边收敛与换根新鲜度', () => {
  test('⑰ 同一文件链到同一目标三行（md / wiki / md）⇒ 只留一条边，wiki 优先，度数不虚高', () => {
    // ⚠️ 强弱关系**交替**出现：只留先到的会留 md，只留最后一条也会留 md ——
    //    只有「按关系强度挑」才得到 wiki ⇒ 两个方向都有牙齿。
    write('a.md', '# A\n\n先 [b](./b.md)\n\n再 [[b]]\n\n最后又 [b](./b.md)');
    write('b.md', '# B');
    spaceIndexScan({});

    const r = kgSync({ derived: false });
    expect(r.edges).toBe(1);
    expect(edgeIds()).toEqual(['link:a.md->b.md']);
    expect(kgStatus().edges).toBe(r.edges); // 计数不许与落库行数对不上

    const g = kgGraph({ maxNodes: 10 });
    expect(g.edges.map((e) => e.relation)).toEqual(['wiki']);
    expect(g.nodes.find((n) => n.id === 'file:a.md')!.outDegree).toBe(1);
  });

  test('⑱ 同一对（记忆, 文件）挂了三个库 ⇒ 只留一条边，source 优先', () => {
    // `memory_kb_links` 主键是 (memory_id, kb_id, doc_id) ⇒ 同一对可以有多行。
    // ⚠️ 强关系（source）夹在两条弱关系中间（kb_id 字典序 kb-aaa < space < zzz-kb）⇒
    //    只留先到的 / 只留最后一条都会留 reference，只有「按强度挑」才得到 source。
    write('a.md', '# A');
    spaceIndexScan({});
    memory('m1', '记忆');
    link('m1', 'kb-aaa', 'a.md', 'reference');
    link('m1', SPACE_VECTOR_KB_ID, 'a.md', 'source');
    link('m1', 'zzz-kb', 'a.md', 'reference');

    const r = kgSync({ derived: false });
    expect(r.memoryNodes).toBe(1);
    expect(r.edges).toBe(1);
    expect(edgeIds()).toEqual(['mem:m1->a.md']);
    expect(kgStatus().edges).toBe(r.edges);

    const g = kgGraph({ maxNodes: 10 });
    expect(g.edges.map((e) => e.relation)).toEqual(['memory-source']);
  });

  test('⑲ ⭐ 换根后还没重新同步 ⇒ 报「还没同步」，不许把旧根的图画到新空间里', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B');
    spaceIndexScan({});
    kgSync({ derived: false });
    expect(kgGraph({ maxNodes: 10 }).nodes.length).toBe(2);

    const other = join(base, 'other-space');
    mkdirSync(other, { recursive: true });
    spaceSetRoot({ rootPath: other }); // 故意**不**再同步

    const g = kgGraph({ maxNodes: 10 });
    expect(g.rootPath).toBe(other);
    expect(g.syncedAt).toBeNull();
    expect(g.nodes).toEqual([]);
    expect(g.edges).toEqual([]);
    expect(g.fileCount).toBe(0);
    expect(g.truncated).toBe(false);
    const s = kgStatus();
    expect(s.syncedAt).toBeNull();
    expect(s.nodes).toBe(0);
    expect(s.edges).toBe(0);

    // 重新同步后恢复新鲜（新根是空的 ⇒ 空图但 syncedAt 有值）
    spaceIndexScan({});
    kgSync({ derived: false });
    const g2 = kgGraph({ maxNodes: 10 });
    expect(g2.syncedAt).not.toBeNull();
    expect(g2.nodes).toEqual([]);
  });

  test('⑳ kg_meta 缺 root_path（老库形态）⇒ fail-closed 当作没同步过', () => {
    write('a.md', '# A');
    spaceIndexScan({});
    kgSync({ derived: false });
    expect(kgGraph({ maxNodes: 10 }).syncedAt).not.toBeNull();

    getMainDb().prepare("DELETE FROM kg_meta WHERE key = 'root_path'").run();
    const g = kgGraph({ maxNodes: 10 });
    expect(g.syncedAt).toBeNull();
    expect(g.nodes).toEqual([]);
    expect(kgStatus().syncedAt).toBeNull();
  });
});

/* ───────────────────────────── 单一机制 / 重置 ───────────────────────────── */

describe('⭐ 单一机制与重置', () => {
  test('⑭ 源码守卫：链接解析 / 索引读取 / 成稿判定都只有一份实现，且不接 root', () => {
    const src = stripComments(
      readFileSync(join(import.meta.dir, '..', 'commands', 'space-kg.ts'), 'utf-8'),
    );
    expect(src).toContain('buildSpaceEdges');
    expect(src).toContain('loadSpaceIndexRows');
    expect(src).toContain('deriveSpaceMaturity');
    // 不许自己解析链接
    expect(src).not.toContain('resolveSpaceLinkTarget');
    expect(src).not.toContain('[[');
    // 不许自己读索引表
    expect(src).not.toContain('FROM kb_file_index');
    // 不许接 root 参数（永远只对 resolveSpaceRoot() 生效）
    expect(src).not.toMatch(/args\??\.root/);
    expect(src).not.toMatch(/args\??\.rootPath/);
  });

  test('⑮ ⭐ 渲染侧那份内存版图谱已删（不许留第二份实现）', () => {
    const path = join(
      import.meta.dir,
      '..',
      '..',
      '..',
      '..',
      'web',
      'src',
      'services',
      'memory',
      'knowledgeGraph.ts',
    );
    expect(() => readFileSync(path, 'utf-8')).toThrow();
  });

  test('⑯ ⭐ 重置会清图（纯派生数据，不清就留幽灵节点）', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B');
    spaceIndexScan({});
    memory('m1', '记忆');
    link('m1', SPACE_VECTOR_KB_ID, 'a.md');
    kgSync({ derived: false });
    expect(nodeIds().length).toBe(3);

    const res = resetAppState({ level: 1 });
    expect(res.cleared_db_tables).toContain('kg_nodes');
    expect(res.cleared_db_tables).toContain('kg_edges');
    expect(nodeIds()).toEqual([]);
    expect(edgeIds()).toEqual([]);
  });
});

describe('⭐ 派生边（用户 2026-12-06 裁决：让孤立文件自然连起来）', () => {
  test('① 同目录相邻文件连成链（不是两两连）', () => {
    write('a.md', '# A');
    write('b.md', '# B');
    write('c.md', '# C');
    write('sub/x.md', '# X');
    write('sub/y.md', '# Y');
    spaceIndexScan({});

    const r = kgSync();
    expect(r.derivedEdges).toBe(3);
    expect(edgeIds().filter((id) => id.startsWith('derived:dir:')).sort()).toEqual([
      'derived:dir::a.md->b.md',
      'derived:dir::b.md->c.md',
      'derived:dir:sub:sub/x.md->sub/y.md',
    ]);
  });

  test('② 共享标签的文件两两连（不同目录，避免与同目录链重叠）', () => {
    write('a.md', '---\ntags: [项目]\n---\n\nA');
    write('sub/b.md', '---\ntags: [项目]\n---\n\nB');
    write('other/c.md', '---\ntags: [项目]\n---\n\nC');
    spaceIndexScan({});

    kgSync();
    expect(edgeIds().filter((id) => id.startsWith('derived:tag:')).sort()).toEqual([
      'derived:tag:项目:a.md->other/c.md',
      'derived:tag:项目:a.md->sub/b.md',
      'derived:tag:项目:other/c.md->sub/b.md',
    ]);
  });

  test('③ 显式链接已连上的点对不再重复加派生边', () => {
    write('a.md', '# A\n\n[[b]]');
    write('b.md', '# B');
    spaceIndexScan({});

    const r = kgSync();
    expect(r.derivedEdges).toBe(0);
    expect(edgeIds()).toEqual(['link:a.md->b.md']);
  });

  test('④ 派生边随文件删除消失（整表重建不留幽灵）', () => {
    write('a.md', '# A');
    write('b.md', '# B');
    spaceIndexScan({});
    kgSync();
    expect(edgeIds()).toHaveLength(1);

    rmSync(join(root, 'b.md'));
    spaceIndexScan({});
    kgSync();
    expect(edgeIds()).toEqual([]);
  });

  test('⑤ derived:false 关掉派生边（既有守卫的隔离开关）', () => {
    write('a.md', '# A');
    write('b.md', '# B');
    spaceIndexScan({});
    const r = kgSync({ derived: false });
    expect(r.derivedEdges).toBe(0);
    expect(edgeIds()).toEqual([]);
  });
});
