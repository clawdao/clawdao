/**
 * services/space/spaceKg —— **持久化知识图谱在渲染进程的唯一出口**（plan 166 W2-1 / W2-2）。
 *
 * ## 契约（sidecar `commands/space-kg.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `kg_sync` | 无 | `{ rootPath, fileNodes, memoryNodes, edges, skippedMemoryLinks, syncedAt }` |
 * | `kg_graph` | `{ maxNodes? }` | `{ rootPath, nodes, edges, fileCount, memoryCount, unresolvedCount, truncated, syncedAt }` |
 * | `kg_status` | 无 | `{ rootPath, nodes, edges, fileNodes, memoryNodes, syncedAt }` |
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **图由 sidecar 维护，渲染侧只渲染**（plan D7）—— 这里**不许**自己算度数、
 *    不许自己解析链接、不许把节点排序逻辑抄一份。
 * 2. **`syncedAt === null` 不是「空间是空的」**：它表示**当前空间根还没有图**
 *    （从没同步过 / 换根后还没重新同步 —— sidecar 用 `kg_meta.root_path` 判定）。
 *    调用方必须先 `syncKg()` 再读一次，**否则会把「还没同步」显示成「空间里没有文件」**。
 * 3. **返回值必须校验**（见 `guards.ts`）：形状不对就抛错，让调用方显示错误而不是白屏。
 *
 * ## 节点 id 与 path
 *
 * 节点 id 带前缀（`file:<相对路径>` / `memory:<记忆 id>`），**不是**文件路径；
 * 文件节点要点开时用 `path`（相对空间根），记忆节点的 `path` 恒为 `null`。
 *
 * @module services/space/spaceKg
 */

import { invoke } from '../tauri';
import { asArray, asRecord, asString } from './guards';

/** 节点种类 —— **实体节点本轮不存在**（无生产数据源，见 plan §4.19）。 */
export type KgNodeKind = 'file' | 'memory';

export interface KgNode {
  id: string;
  kind: KgNodeKind;
  label: string;
  /** 文件节点才有：相对空间根的路径；记忆节点为 `null`。 */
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
  /** `wiki` / `md` / `memory-reference` / `memory-source`。 */
  relation: string;
  weight: number;
}

export interface KgGraphResult {
  rootPath: string;
  nodes: KgNode[];
  edges: KgEdge[];
  fileCount: number;
  memoryCount: number;
  /** 未解析链接总数（`[[以后要写的]]` 这类；它们不是边）。 */
  unresolvedCount: number;
  truncated: boolean;
  /** 上次同步时间；`null` ⇒ 当前根还没有图，调用方应先 `syncKg()`。 */
  syncedAt: string | null;
}

export interface KgSyncResult {
  rootPath: string;
  fileNodes: number;
  memoryNodes: number;
  edges: number;
  /** 指向别的库 / 目标文件不在空间里的记忆链接数（不是错误）。 */
  skippedMemoryLinks: number;
  /** 本次写入的派生边数（同目录 / 同标签；用户 2026-12-06 裁决）。 */
  derivedEdges?: number;
  syncedAt: string;
}

export interface KgStatus {
  rootPath: string;
  nodes: number;
  edges: number;
  fileNodes: number;
  memoryNodes: number;
  syncedAt: string | null;
}

function asKind(raw: unknown, what: string): KgNodeKind {
  if (raw !== 'file' && raw !== 'memory') {
    throw new Error(`${what} returned an invalid kind field (${String(raw)})`);
  }
  return raw;
}

/** 读**已持久化**的图（不重建）。`maxNodes` 由调用方给（渲染侧自己的上限更小）。 */
export async function fetchKgGraph(maxNodes?: number): Promise<KgGraphResult> {
  const what = 'kg_graph';
  const r = asRecord(
    await invoke<unknown>('kg_graph', maxNodes === undefined ? {} : { maxNodes }),
    what,
  );
  const nodes = asArray<Record<string, unknown>>(r.nodes, 'nodes', what).map((n) => ({
    id: asString(n.id, 'nodes[].id', what),
    kind: asKind(n.kind, what),
    label: asString(n.label, 'nodes[].label', what),
    path: typeof n.path === 'string' ? n.path : null,
    inDegree: Number(n.inDegree ?? 0),
    outDegree: Number(n.outDegree ?? 0),
    orphan: n.orphan === true,
    props: n.props && typeof n.props === 'object' ? (n.props as Record<string, unknown>) : {},
  }));
  return {
    rootPath: asString(r.rootPath, 'rootPath', what),
    nodes,
    edges: asArray<KgEdge>(r.edges, 'edges', what),
    fileCount: Number(r.fileCount ?? 0),
    memoryCount: Number(r.memoryCount ?? 0),
    unresolvedCount: Number(r.unresolvedCount ?? 0),
    truncated: r.truncated === true,
    syncedAt: typeof r.syncedAt === 'string' ? r.syncedAt : null,
  };
}

/** 整表重建图（按当前索引 + 记忆链接）。**不接 root** —— 永远只对空间根生效。 */
export async function syncKg(): Promise<KgSyncResult> {
  const what = 'kg_sync';
  const r = asRecord(await invoke<unknown>('kg_sync', {}), what);
  return {
    rootPath: asString(r.rootPath, 'rootPath', what),
    fileNodes: Number(r.fileNodes ?? 0),
    memoryNodes: Number(r.memoryNodes ?? 0),
    edges: Number(r.edges ?? 0),
    skippedMemoryLinks: Number(r.skippedMemoryLinks ?? 0),
    derivedEdges: typeof r.derivedEdges === 'number' ? r.derivedEdges : undefined,
    syncedAt: asString(r.syncedAt, 'syncedAt', what),
  };
}

/** 图的规模与上次同步时间（诊断用）。 */
export async function fetchKgStatus(): Promise<KgStatus> {
  const what = 'kg_status';
  const r = asRecord(await invoke<unknown>('kg_status', {}), what);
  return {
    rootPath: asString(r.rootPath, 'rootPath', what),
    nodes: Number(r.nodes ?? 0),
    edges: Number(r.edges ?? 0),
    fileNodes: Number(r.fileNodes ?? 0),
    memoryNodes: Number(r.memoryNodes ?? 0),
    syncedAt: typeof r.syncedAt === 'string' ? r.syncedAt : null,
  };
}
