/**
 * `kg_sync` / `kg_graph` / `kg_status` —— **持久化知识图谱**（plan 166 W2-1 / D7）。
 *
 * ## 它是什么
 *
 * plan §2 D7：「**不复活** `knowledgeGraph.ts` 内存版；新建持久化表，节点三类合一，
 * 图由 sidecar 维护、前端只渲染」。
 *
 * | 节点 | 来源（全部是**已有真值**，不新造数据） |
 * |---|---|
 * | `file` | W1-1 的 `kb_file_index`（当前空间根） |
 * | `memory` | `memory_kb_links` JOIN `memories_v2`（**只收有链接的记忆**） |
 *
 * | 边 | 来源 |
 * |---|---|
 * | `wiki` / `md` | `space-links.ts#buildSpaceEdges`（**唯一**的链接解析实现） |
 * | `memory-reference` / `memory-source` | `memory_kb_links.relationship` |
 *
 * ## ⚠️ 实体节点本轮不做（plan D7 字面写了「文件 / 记忆 / 实体」）
 *
 * **实体没有生产数据源**：旧的内存版图谱（`person` / `place` / `concept` / …）零写入方；
 * `kbBridge.ts#onKbDocumentCreated` 虽有 `entities?` 参数，但唯一的生产调用点
 * （`services/adapters/kbAdd.ts`）**不传它** ⇒ 永远走 `['(doc)']` 兜底。
 * 没有数据就不凭空造（造出来只会是一堆永远孤立的节点）。等 L2/L4 落地后有真实抽取通路再加。
 *
 * ## 为什么整表重建（不做增量）
 *
 * 图是**派生数据**。增量维护要处理「换根 / 删文件 / 删记忆 / 链接失效」四种删除，
 * 漏一种就是幽灵节点；整表重建是一次事务里的 `DELETE` + 批量 `INSERT`，
 * 成本与索引规模同阶。`created_at` 保留**首次出现**时间（读旧值再写回）。
 *
 * ## 单一机制
 *
 * · 链接解析只有 `buildSpaceEdges` 一份（本模块**不许**自己解析 `[[wiki]]`）；
 * · 成稿判定只有 `deriveSpaceMaturity` 一份；
 * · 索引读取只有 `loadSpaceIndexRows` 一份；
 * · 渲染侧只用 `kg_graph`。⚠️ 2026-12-07 / plan 167 W0-1：`space_link_graph` 已删除
 *   （实测零调用的僵尸）；反向链接面板读的是 `space_backlinks`，它与本模块**共用**
 *   同一份边实现 `buildSpaceEdges()` ⇒ 不是两份图。
 *
 * ## 两条容易踩的规矩
 *
 * 1. **平行边必须收敛**：`buildSpaceEdges` 按设计不去重（行号对反向链接面板有意义），
 *    而本表的边 id 是点对 ⇒ 同一文件里链到同一目标两行、或同一对（记忆, 文件）挂了
 *    两个库的行，都会撞 id。不收敛 ⇒ 度数虚高 + `kgSync().edges` 与 `kg_status().edges` 对不上。
 * 2. **图必须记着自己是为哪个根建的**：换根后 `synced_at` 仍然非空，只看它就会把旧根的
 *    节点画到新空间里 ⇒ `kg_meta` 同时存 `root_path`，不匹配一律当作没同步过（fail-closed）。
 *
 * @module server/commands/space-kg
 */

import { basename } from 'path';

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { resolveSpaceRoot } from './space';
import {
  buildSpaceEdges,
  loadSpaceIndexRows,
  SPACE_GRAPH_MAX_NODES,
  type SpaceIndexRow,
} from './space-links';
import { deriveSpaceMaturity } from './space-rating';

/** 节点 id 前缀（**不许**把根路径编进 id —— 与 `SPACE_VECTOR_KB_ID` 同一条教训）。 */
export const KG_FILE_PREFIX = 'file:';
export const KG_MEMORY_PREFIX = 'memory:';

export interface KgNode {
  id: string;
  kind: 'file' | 'memory';
  label: string;
  /** 文件节点才有：相对空间根的路径（点节点要打开它）。 */
  path: string | null;
  inDegree: number;
  outDegree: number;
  orphan: boolean;
  props: Record<string, unknown>;
}

export interface KgEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  weight: number;
}

export interface KgSyncResult {
  rootPath: string;
  fileNodes: number;
  memoryNodes: number;
  edges: number;
  /** 本次没进图的记忆链接数（指向别的库 / 目标文件不在空间里）。 */
  skippedMemoryLinks: number;
  /** 本次实际写入的派生边数（同目录 / 同标签）。 */
  derivedEdges: number;
  syncedAt: string;
}

export interface KgSyncOptions {
  /**
   * 是否生成派生边（默认 true）。
   * ⭐ 仅供守卫测试关掉、精确校验显式链接 / 记忆边；生产调用一律用默认值。
   */
  derived?: boolean;
}

/** 同标签派生边：一个标签最多取这么多个文件两两连（防热门标签把图撑爆）。 */
const KG_DERIVED_TAG_FILES = 16;
/** 派生边总量硬上限（同目录链优先，标签团在后）。 */
const KG_DERIVED_MAX_EDGES = 4000;

export interface KgGraphResult {
  rootPath: string;
  nodes: KgNode[];
  edges: KgEdge[];
  fileCount: number;
  memoryCount: number;
  /** 未解析链接总数（存在文件节点的 `props.unresolvedCount` 里）。 */
  unresolvedCount: number;
  truncated: boolean;
  /** 上次同步时间；`null` ⇒ 还没同步过（前端据此自动补一次）。 */
  syncedAt: string | null;
}

export interface KgStatus {
  rootPath: string;
  nodes: number;
  edges: number;
  fileNodes: number;
  memoryNodes: number;
  syncedAt: string | null;
}

/**
 * **同一对节点只留一条边** —— 图里平行边只会让度数虚高、渲染成重叠线。
 *
 * `buildSpaceEdges` 按设计**不去重**（行号对反向链接面板有意义），但持久化图的边 id
 * 是 `link:<from>-><to>` / `mem:<memory_id>-><doc_id>`（主键）⇒ 不收敛就会
 * ① `INSERT OR REPLACE` 悄悄吃掉重复行 ② `kgSync().edges` 与 `kg_status().edges` 对不上。
 *
 * 留哪条是**确定性**的：`wiki` 强于 `md`（显式双链强于普通相对链接）；
 * `memory-source` 强于 `memory-reference`（出处强于引用）。同强度保留先到的。
 */
const EDGE_RANK: Record<string, number> = {
  wiki: 2,
  md: 1,
  'memory-source': 2,
  'memory-reference': 1,
};

function strongerRelation(current: string, next: string): boolean {
  return (EDGE_RANK[next] ?? 0) > (EDGE_RANK[current] ?? 0);
}

interface NodeRow {
  id: string;
  kind: string;
  label: string;
  props_json: string;
  created_at: string;
}

interface EdgeRow {
  id: string;
  from_id: string;
  to_id: string;
  relation: string;
  weight: number;
}

function parseProps(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * ⭐ 2026-12-06 用户裁决：**派生边** —— 除显式 `[[wiki]]` / markdown 链接外，
 * 再把「同目录相邻文件」与「共享标签的文件」连起来。
 *
 * plan D7 原先只收显式链接 + 记忆；实测空间里 1212 个文件只有 11 条显式边
 * ⇒ 图谱几乎全是孤立点，用户判为「不可用」。这是用户明确要求覆盖该裁决，
 * **不是**擅自扩大数据源 —— 两条派生边的输入仍然只有索引里已有的
 * `filePath` / `tags`，不新造节点、不调模型。
 *
 * 规模控制（确定性、无随机）：
 * - 同目录：按路径排序后只连**相邻兄弟**（链，O(n)），不两两连（O(n²)）；
 * - 同标签：每个标签最多取 16 个文件两两连（≤120 条/标签）；
 * - 总量硬上限 4000 条，同目录链优先。
 *
 * id 带 `derived:` 前缀，绝不与显式边 / 记忆边撞主键。
 */
function buildDerivedEdges(rows: readonly SpaceIndexRow[]): KgEdge[] {
  const out: KgEdge[] = [];

  const byDir = new Map<string, string[]>();
  for (const row of rows) {
    const slash = row.filePath.lastIndexOf('/');
    const dir = slash < 0 ? '' : row.filePath.slice(0, slash);
    const list = byDir.get(dir) ?? [];
    list.push(row.filePath);
    byDir.set(dir, list);
  }
  for (const [dir, list] of byDir) {
    if (list.length < 2) continue;
    list.sort();
    for (let i = 1; i < list.length; i += 1) {
      if (out.length >= KG_DERIVED_MAX_EDGES) return out;
      const from = list[i - 1]!;
      const to = list[i]!;
      out.push({
        id: `derived:dir:${dir}:${from}->${to}`,
        from: KG_FILE_PREFIX + from,
        to: KG_FILE_PREFIX + to,
        relation: 'directory',
        weight: 0.5,
      });
    }
  }

  const byTag = new Map<string, string[]>();
  for (const row of rows) {
    for (const raw of row.tags) {
      const tag = String(raw).trim().toLowerCase();
      if (!tag) continue;
      const list = byTag.get(tag) ?? [];
      list.push(row.filePath);
      byTag.set(tag, list);
    }
  }
  for (const [tag, paths] of byTag) {
    const picked = [...new Set(paths)].sort().slice(0, KG_DERIVED_TAG_FILES);
    for (let i = 0; i < picked.length; i += 1) {
      for (let j = i + 1; j < picked.length; j += 1) {
        if (out.length >= KG_DERIVED_MAX_EDGES) return out;
        const from = picked[i]!;
        const to = picked[j]!;
        out.push({
          id: `derived:tag:${tag}:${from}->${to}`,
          from: KG_FILE_PREFIX + from,
          to: KG_FILE_PREFIX + to,
          relation: 'shared-tag',
          weight: 0.35,
        });
      }
    }
  }
  return out;
}

/**
 * `kg_sync` —— 按当前索引与记忆链接**整表重建**图。
 *
 * **不接 `root` 参数**（与索引同一条规矩：永远只对 `resolveSpaceRoot()` 生效）。
 */
export function kgSync(options: KgSyncOptions = {}): KgSyncResult {
  const root = resolveSpaceRoot();
  const db = getMainDb();
  const now = nowRfc3339();

  const rows = loadSpaceIndexRows(root);
  const { edges: linkEdges, unresolved } = buildSpaceEdges(rows);

  // 文件节点（未解析链接按来源文件计数，存进 props —— 它们不是边）
  const unresolvedByFile = new Map<string, number>();
  for (const u of unresolved) {
    unresolvedByFile.set(u.from, (unresolvedByFile.get(u.from) ?? 0) + 1);
  }

  const fileIds = new Set<string>();
  const nodes: Array<{ id: string; kind: string; label: string; props: Record<string, unknown> }> =
    [];
  for (const row of rows) {
    const id = KG_FILE_PREFIX + row.filePath;
    fileIds.add(id);
    nodes.push({
      id,
      kind: 'file',
      label: basename(row.filePath),
      props: {
        path: row.filePath,
        size: row.size,
        mtimeMs: row.mtimeMs,
        tags: row.tags,
        maturity: deriveSpaceMaturity(row.rating, row.frontmatterStatus),
        rating: row.rating,
        unresolvedCount: unresolvedByFile.get(row.filePath) ?? 0,
      },
    });
  }

  // 记忆节点 + 记忆 → 文件边（只收**目标文件真的在空间里**的链接）
  const linkRows = db
    .prepare(
      `SELECT l.memory_id, l.kb_id, l.doc_id, l.relationship,
              m.mem_type, m.priority, m.scope, m.subject, m.content
         FROM memory_kb_links l
         LEFT JOIN memories_v2 m ON m.id = l.memory_id
        ORDER BY l.memory_id, l.doc_id, l.kb_id`,
    )
    .all() as Array<{
    memory_id: string;
    kb_id: string;
    doc_id: string;
    relationship: string;
    mem_type: string | null;
    priority: string | null;
    scope: string | null;
    subject: string | null;
    content: string | null;
  }>;

  const edgesById = new Map<string, KgEdge>();
  const addEdge = (e: KgEdge): void => {
    const prev = edgesById.get(e.id);
    if (!prev || strongerRelation(prev.relation, e.relation)) edgesById.set(e.id, e);
  };
  const memoryNodes = new Map<string, { id: string; kind: string; label: string; props: Record<string, unknown> }>();
  let skippedMemoryLinks = 0;

  for (const l of linkRows) {
    const targetId = KG_FILE_PREFIX + l.doc_id;
    if (!fileIds.has(targetId)) {
      // 指向别的库 / 目标文件已不在空间里 ⇒ 不进这张图（不是错误）
      skippedMemoryLinks++;
      continue;
    }
    const memoryId = KG_MEMORY_PREFIX + l.memory_id;
    if (!memoryNodes.has(memoryId)) {
      const content = (l.content ?? '').replace(/\s+/g, ' ').trim();
      memoryNodes.set(memoryId, {
        id: memoryId,
        kind: 'memory',
        label: (l.subject ?? '').trim() || content.slice(0, 40) || l.memory_id,
        props: {
          memoryId: l.memory_id,
          memoryType: l.mem_type,
          priority: l.priority,
          scope: l.scope,
        },
      });
    }
    addEdge({
      id: `mem:${l.memory_id}->${l.doc_id}`,
      from: memoryId,
      to: targetId,
      relation: l.relationship === 'source' ? 'memory-source' : 'memory-reference',
      weight: 1,
    });
  }
  for (const n of memoryNodes.values()) nodes.push(n);

  // 显式链接边（自环不进图 —— 与 `space_backlinks` / `buildSpaceEdges()` 同一条规矩）
  for (const e of linkEdges) {
    if (e.from === e.to) continue;
    addEdge({
      id: `link:${e.from}->${e.to}`,
      from: KG_FILE_PREFIX + e.from,
      to: KG_FILE_PREFIX + e.to,
      relation: e.kind,
      weight: 1,
    });
  }
  // ⭐ 派生边（用户 2026-12-06 裁决）：显式 / 记忆边已经连上的点对不再重复连，
  // 否则度数虚高、同一对文件在图上叠两条线。派生边之间按 id 收敛（addEdge）。
  let derivedEdges = 0;
  if (options.derived !== false) {
    const connected = new Set(
      [...edgesById.values()].map((e) => [e.from, e.to].sort().join('|')),
    );
    for (const e of buildDerivedEdges(rows)) {
      const key = [e.from, e.to].sort().join('|');
      if (connected.has(key)) continue;
      connected.add(key);
      addEdge(e);
      derivedEdges += 1;
    }
  }
  const edges = [...edgesById.values()];

  db.exec('BEGIN');
  try {
    // created_at 保留首次出现时间（整表重建但节点「年龄」不丢）
    const oldCreated = new Map<string, string>();
    for (const r of db.prepare('SELECT id, created_at FROM kg_nodes').all() as NodeRow[]) {
      oldCreated.set(r.id, r.created_at);
    }

    db.prepare('DELETE FROM kg_edges').run();
    db.prepare('DELETE FROM kg_nodes').run();

    const insNode = db.prepare(
      'INSERT INTO kg_nodes (id, kind, label, props_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const n of nodes) {
      insNode.run(n.id, n.kind, n.label, JSON.stringify(n.props), oldCreated.get(n.id) ?? now, now);
    }

    const insEdge = db.prepare(
      'INSERT OR REPLACE INTO kg_edges (id, from_id, to_id, relation, weight, props_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const e of edges) {
      insEdge.run(e.id, e.from, e.to, e.relation, e.weight, '{}', now, now);
    }

    // 同步时间 + **这份图是为哪个根建的**（专用键值表：塞进 kg_nodes 会让节点数失真，
    // 塞进 space_settings 会把「空间根真值」与「派生数据新鲜度」混在一起）
    const upsertMeta = db.prepare(
      `INSERT INTO kg_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    upsertMeta.run('synced_at', now);
    upsertMeta.run('root_path', root);

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    rootPath: root,
    fileNodes: rows.length,
    memoryNodes: memoryNodes.size,
    edges: edges.length,
    skippedMemoryLinks,
    derivedEdges,
    syncedAt: now,
  };
}

interface KgMeta {
  syncedAt: string | null;
  /** 这份图是为哪个空间根建的；`null` ⇒ 老库形态 / 没同步过。 */
  rootPath: string | null;
}

function readMeta(): KgMeta {
  try {
    const rows = getMainDb().prepare('SELECT key, value FROM kg_meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return { syncedAt: map.get('synced_at') ?? null, rootPath: map.get('root_path') ?? null };
  } catch {
    return { syncedAt: null, rootPath: null }; // 老库没有 kg_meta ⇒ 当作没同步过
  }
}

/**
 * 这份图对**当前**空间根是否新鲜。
 *
 * ⭐ **换根后不许把旧根的图当新根的渲染**：`kg_meta.synced_at` 只说明「同步过」，
 * 不说明「是为谁同步的」⇒ 必须同时比对 `root_path`。**fail-closed**：缺 `root_path`
 * （老库形态）一律当作没同步过 —— 代价只是前端多补一次 `kg_sync`，
 * 而反过来会把另一个目录的节点画到当前空间里。
 */
function isFreshFor(root: string): boolean {
  const meta = readMeta();
  return meta.syncedAt !== null && meta.rootPath === root;
}

/**
 * `kg_graph` —— 读**已持久化**的图（前端只渲染，不重建）。
 *
 * `syncedAt === null` ⇒ 当前根还没有图（没同步过 / **换根后还没重新同步**），
 * 前端应先调一次 `kg_sync`。此时**返回空图** —— 库里那份是别的根的，绝不能画到当前空间里。
 */
export function kgGraph(args?: Record<string, unknown>): KgGraphResult {
  const root = resolveSpaceRoot();
  const db = getMainDb();

  if (!isFreshFor(root)) {
    return {
      rootPath: root,
      nodes: [],
      edges: [],
      fileCount: 0,
      memoryCount: 0,
      unresolvedCount: 0,
      truncated: false,
      syncedAt: null,
    };
  }

  const rawMax = args?.maxNodes;
  const maxNodes =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
      ? Math.min(Math.floor(rawMax), SPACE_GRAPH_MAX_NODES)
      : SPACE_GRAPH_MAX_NODES;

  const nodeRows = db.prepare('SELECT * FROM kg_nodes').all() as NodeRow[];
  const edgeRows = db.prepare('SELECT * FROM kg_edges').all() as EdgeRow[];

  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  const graphEdges = edgeRows.filter((e) => e.from_id !== e.to_id);
  for (const e of graphEdges) {
    outDeg.set(e.from_id, (outDeg.get(e.from_id) ?? 0) + 1);
    inDeg.set(e.to_id, (inDeg.get(e.to_id) ?? 0) + 1);
  }

  let fileCount = 0;
  let memoryCount = 0;
  let unresolvedCount = 0;
  const all: KgNode[] = nodeRows.map((r) => {
    const props = parseProps(r.props_json);
    const i = inDeg.get(r.id) ?? 0;
    const o = outDeg.get(r.id) ?? 0;
    if (r.kind === 'file') {
      fileCount++;
      unresolvedCount += Number(props.unresolvedCount ?? 0);
    } else {
      memoryCount++;
    }
    return {
      id: r.id,
      kind: r.kind === 'memory' ? 'memory' : 'file',
      label: r.label,
      path: typeof props.path === 'string' ? props.path : null,
      inDegree: i,
      outDegree: o,
      orphan: i === 0 && o === 0,
      props,
    };
  });

  all.sort((a, b) => {
    if (a.orphan !== b.orphan) return a.orphan ? 1 : -1;
    const da = a.inDegree + a.outDegree;
    const db2 = b.inDegree + b.outDegree;
    if (da !== db2) return db2 - da;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const nodes = all.slice(0, maxNodes);
  const kept = new Set(nodes.map((n) => n.id));
  return {
    rootPath: root,
    nodes,
    edges: graphEdges
      .filter((e) => kept.has(e.from_id) && kept.has(e.to_id))
      .map((e) => ({
        id: e.id,
        from: e.from_id,
        to: e.to_id,
        relation: e.relation,
        weight: Number(e.weight ?? 1),
      })),
    fileCount,
    memoryCount,
    unresolvedCount,
    truncated: all.length > nodes.length,
    syncedAt: readMeta().syncedAt,
  };
}

/** `kg_status` —— **当前根**这张图的规模与上次同步时间（面板 / 诊断用）。 */
export function kgStatus(): KgStatus {
  const root = resolveSpaceRoot();
  const db = getMainDb();
  if (!isFreshFor(root)) {
    return { rootPath: root, nodes: 0, edges: 0, fileNodes: 0, memoryNodes: 0, syncedAt: null };
  }
  const nodes = db.prepare('SELECT COUNT(*) AS n FROM kg_nodes').get() as { n: number };
  const edges = db.prepare('SELECT COUNT(*) AS n FROM kg_edges').get() as { n: number };
  const files = db
    .prepare("SELECT COUNT(*) AS n FROM kg_nodes WHERE kind = 'file'")
    .get() as { n: number };
  const memories = db
    .prepare("SELECT COUNT(*) AS n FROM kg_nodes WHERE kind = 'memory'")
    .get() as { n: number };
  return {
    rootPath: root,
    nodes: nodes.n,
    edges: edges.n,
    fileNodes: files.n,
    memoryNodes: memories.n,
    syncedAt: readMeta().syncedAt,
  };
}
