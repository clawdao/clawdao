/**
 * services/space/spaceLinks —— **空间链接 / 标签 / 大纲在渲染进程的唯一出口**（plan 166 W1-3）。
 *
 * ## 契约（sidecar `commands/space-links.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_backlinks` | `{ filePath }` | `{ rootPath, filePath, indexed, backlinks, outgoing, unresolvedOutgoing }` |
 * | `space_tags` | 无 | `{ rootPath, fileCount, tags: [{ tag, count, files, filesTruncated }] }` |
 * | `space_file_meta` | `{ filePath }` | `{ rootPath, filePath, indexed, headings, tags }` |
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **返回值必须校验**（React #31 的教训，见 `services/space/spaceRoot.ts`）：
 *    形状不对就抛错，让调用方显示错误，而不是把 `undefined` 塞进 state。
 * 2. **索引可能还没建过**（W1-2 的 boot 只挂监听、**不做首扫**）。
 *    所以 `ensureSpaceIndexed()` 是**显式**的一步：面板第一次打开时先看
 *    `space_index_status`，`fileCount === 0` 就触发一次 `space_index_scan`。
 *    ⭐ 不在每次查询里隐式扫 —— 读命令保持纯查询，行为可预测。
 * 3. **只对空间根有效**：这四条命令都不接 `root`（索引永远只对 `resolveSpaceRoot()` 生效）。
 *    调用方必须自己确认当前 FileManager 的 root 就是空间根（`scope === 'space'`），
 *    否则会把「当前应用」目录的文件当成空间文件去查 ⇒ 查不到 ⇒ 显示「未索引」而不是错的数据。
 */

import { invoke } from '../tauri';
import { asArray, asRecord, asString } from './guards';

/** 一条已解析的链接（边）。 */
export interface SpaceEdge {
  from: string;
  to: string;
  kind: 'wiki' | 'md';
  line: number;
  target: string;
  ambiguous: boolean;
  candidates: string[];
}

export interface SpaceUnresolvedLink {
  from: string;
  target: string;
  kind: 'wiki' | 'md';
  line: number;
  reason: 'missing' | 'outside-root';
}

export interface SpaceHeading {
  level: number;
  text: string;
  line: number;
}

export interface SpaceBacklinksResult {
  rootPath: string;
  filePath: string;
  indexed: boolean;
  backlinks: SpaceEdge[];
  outgoing: SpaceEdge[];
  unresolvedOutgoing: SpaceUnresolvedLink[];
}

export interface SpaceTagEntry {
  tag: string;
  count: number;
  files: string[];
  filesTruncated: boolean;
}

export interface SpaceTagsResult {
  rootPath: string;
  fileCount: number;
  tags: SpaceTagEntry[];
}

export interface SpaceFileMetaResult {
  rootPath: string;
  filePath: string;
  indexed: boolean;
  headings: SpaceHeading[];
  /** 本文件的标签（frontmatter `tags` + 行内 `#tag`，已去重）。 */
  tags: string[];
}

export interface SpaceIndexStatus {
  rootPath: string;
  fileCount: number;
  lastIndexedAt: string | null;
  ftsAvailable: boolean;
  extensions: string[];
}

/** 反向链接 + 出链。`filePath` 可以是相对根的路径，也可以是根内的绝对路径。 */
export async function fetchBacklinks(filePath: string): Promise<SpaceBacklinksResult> {
  const r = asRecord(await invoke<unknown>('space_backlinks', { filePath }), 'space_backlinks');
  return {
    rootPath: asString(r.rootPath, 'rootPath', 'space_backlinks'),
    filePath: asString(r.filePath, 'filePath', 'space_backlinks'),
    indexed: r.indexed === true,
    backlinks: asArray<SpaceEdge>(r.backlinks, 'backlinks', 'space_backlinks'),
    outgoing: asArray<SpaceEdge>(r.outgoing, 'outgoing', 'space_backlinks'),
    unresolvedOutgoing: asArray<SpaceUnresolvedLink>(
      r.unresolvedOutgoing,
      'unresolvedOutgoing',
      'space_backlinks',
    ),
  };
}

/** 全空间标签（按文件数降序）。 */
export async function fetchTags(): Promise<SpaceTagsResult> {
  const r = asRecord(await invoke<unknown>('space_tags', {}), 'space_tags');
  return {
    rootPath: asString(r.rootPath, 'rootPath', 'space_tags'),
    fileCount: Number(r.fileCount ?? 0),
    tags: asArray<SpaceTagEntry>(r.tags, 'tags', 'space_tags'),
  };
}

/** 本文件的解析元数据（大纲 + 标签；一次读出，避免两个面板拿到不同版本的索引）。 */
export async function fetchFileMeta(filePath: string): Promise<SpaceFileMetaResult> {
  const r = asRecord(await invoke<unknown>('space_file_meta', { filePath }), 'space_file_meta');
  return {
    rootPath: asString(r.rootPath, 'rootPath', 'space_file_meta'),
    filePath: asString(r.filePath, 'filePath', 'space_file_meta'),
    indexed: r.indexed === true,
    headings: asArray<SpaceHeading>(r.headings, 'headings', 'space_file_meta'),
    tags: asArray<string>(r.tags, 'tags', 'space_file_meta'),
  };
}

/**
 * ⚠️ **W2-2 起本模块不再提供图谱数据源** —— 图谱视图读的是 `services/space/spaceKg.ts`
 * 的 `kg_graph`（持久化图，含记忆节点）。sidecar 的 `space_link_graph` 命令已于
 * 2026-12-07 / plan 167 W0-1 **删除**（实测零调用的僵尸）；渲染侧**不许**再有
 * 第二个图数据源。
 */

/** 索引现状（**不触发扫描**）。 */
export async function fetchIndexStatus(): Promise<SpaceIndexStatus> {
  const r = asRecord(await invoke<unknown>('space_index_status', {}), 'space_index_status');
  return {
    rootPath: asString(r.rootPath, 'rootPath', 'space_index_status'),
    fileCount: Number(r.fileCount ?? 0),
    lastIndexedAt: typeof r.lastIndexedAt === 'string' ? r.lastIndexedAt : null,
    ftsAvailable: r.ftsAvailable === true,
    extensions: asArray<string>(r.extensions, 'extensions', 'space_index_status'),
  };
}

/**
 * 索引还没建过 ⇒ 触发一次扫描。
 *
 * ⭐ 为什么需要它：W1-2 的 boot **故意不做首扫**（首扫可能读整个空间 ⇒ 拖慢启动），
 * 于是「刚启动就打开右栏」会看到空索引。这里只在 `fileCount === 0` 时补一次扫描，
 * 之后由 watcher（变更后 ~0.8s）与 cron（每 10 分钟）保持新鲜。
 *
 * @returns 是否真的触发过扫描
 */
export async function ensureSpaceIndexed(): Promise<boolean> {
  const status = await fetchIndexStatus();
  if (status.fileCount > 0) return false;
  await invoke<unknown>('space_index_scan', {});
  return true;
}
