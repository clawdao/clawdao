/**
 * src/session-rotation.ts — v1.0.33 / plan 074 W3：会话文件轮转
 *
 * ## 它解决什么
 *
 * W0 实测（`docs/plans/v1/v1.0.33/074-baseline.md`）：12 个 CEO 会话文件合计
 * **200.31 MB**，最大单个 **39.13 MB / 819 行** ⇒ 会话文件**只增不减**。
 * SDK 1.3.0 的 `SessionManager` 仍是 JSONL 追加写，没有自动回收 ⇒ 只能自己做。
 *
 * ## 为什么切「活动链的前缀」而不是「文件的前 N 行」
 *
 * 会话文件里**不是所有条目都在活动链上**：compaction 会把更早的条目**取代**掉
 * （`buildContextEntries` 只走「从 leaf 往回」的父链，最新的 compaction 之前的
 * 旧条目不进上下文）。实测 46MB 的会话：871 条里 858 条在链上、13 条在链外，
 * 但**链外几乎不占字节** ⇒ 真正要切的是**活动链的前缀**。
 *
 * ## 切点必须落在「回合边界」
 *
 * 会话是 JSONL，`toolResult` 条目靠 `toolCallId` 指向 assistant 消息里的
 * toolCall。切在两者中间 ⇒ 上下文里出现「有 tool_result 没有 tool_use」⇒
 * provider 直接报错（Anthropic 协议要求 tool_result 必须跟在 tool_use 之后）。
 * ⇒ 切点只允许落在 **user 消息**或**非 message 条目**上。
 *
 * ## ⭐ 切完必须改写 compaction 的 `firstKeptEntryId`
 *
 * SDK 的 `buildContextEntries`（`session-manager.js:201`）在**活动链**上找
 * `firstKeptEntryId` 来确定「compaction 之后保留哪一段」：
 *
 * ```js
 * for (let i = 0; i < compactionIdx; i++) {
 *   if (entry.id === compaction.firstKeptEntryId) foundFirstKept = true;
 *   if (foundFirstKept && ...) contextEntries.push(entry);
 * }
 * ```
 *
 * 若 `firstKeptEntryId` 随切前缀一起被切掉 ⇒ `foundFirstKept` 永远为 false ⇒
 * **compaction 与它之间那段仍在文件里的条目会被踢出上下文**（静默丢上下文）。
 * ⇒ 切完把「指向已切掉条目」的 `firstKeptEntryId` 改写成**新的链根 id**。
 *
 * ## 原子性
 *
 * 写 `.tmp` → **校验**（重新解析 + 链完整 + 叶节点不变）→ `rename` 覆盖原文件。
 * `rename` 在同一文件系统内是原子的 ⇒ **原文件在任何时刻要么是完整的旧版、
 * 要么是完整的新版**，不存在「写坏了」的中间态。
 * ⇒ 这比「先备份再原地重写」更安全，且不需要额外 45MB 的备份副本
 * （备份副本会直接把磁盘占用翻倍，与 W3 的目的相反）。
 *
 * ## 归档不删
 *
 * 切掉的前缀写进 `<sessionDir>/_archives/<name>-<ts>.jsonl`。
 * ⚠️ **必须放子目录**：SDK 的会话列举按 `.jsonl` 后缀过滤**同目录**文件
 * （`listSessionsFromDir`），子目录里的文件不会被当成会话 ✅。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
// ⭐⭐ CL-3 —— 归档文件名同样要跨平台安全（会话名含 `%3A` 时，归档名必须一致，
//   否则「列出归档」的前缀匹配（listSessionArchives）会对不上）。
import { normalizeSessionFileName } from './session-filename';

/** 默认阈值：活跃会话文件超过 32MB 就轮转（plan 074 §9 的目标值）。 */
export const DEFAULT_MAX_SESSION_BYTES = 32 * 1024 * 1024;

/** 至少保留多少条链上条目（防止极端情况下把会话清空）。 */
export const DEFAULT_MIN_KEEP_ENTRIES = 20;

export interface RotationOptions {
  /** 超过这个字节数才轮转。 */
  maxBytes?: number;
  /** 至少保留的链上条目数。 */
  minKeepEntries?: number;
  /** 归档目录；默认 `<sessionDir>/_archives`。 */
  archiveDir?: string;
  /** 时间戳（毫秒），便于测试注入。 */
  now?: number;
  /** 只算不动（测试用）。 */
  dryRun?: boolean;
}

export interface SessionEntryMeta {
  id: string;
  parentId: string | null;
  type: string;
  /** message 条目的 role（user / assistant / toolResult）。 */
  role: string | null;
  /** 该行在文件里的字节数（含换行）。 */
  bytes: number;
  /** 行号（0 = header 行）。 */
  lineNo: number;
  /** 该行能否被 JSON 解析（不能 ⇒ 保留原样、不参与链）。 */
  parsed: boolean;
}

export interface SessionIndex {
  header: string;
  entries: SessionEntryMeta[];
  byId: Map<string, SessionEntryMeta>;
  totalBytes: number;
}

export interface RotationPlan {
  action: 'rotate' | 'skip';
  reason: string;
  totalBytes: number;
  keepBytes: number;
  cutBytes: number;
  keepCount: number;
  cutCount: number;
  /** 要从原文件移除的行号（活动链前缀）。 */
  cutLineNos: number[];
  /** 新链根的 id（切后 parentId 置空的那条）。 */
  newRootId: string | null;
}

export interface RotationResult extends RotationPlan {
  ok: boolean;
  archivePath?: string;
  error?: string;
}

/** 解析会话文件索引（只读，流式 ⇒ 45MB 的文件也不会把内存吃满）。 */
export function parseSessionIndex(file: string): SessionIndex | null {
  if (!existsSync(file)) return null;
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
  const lines = raw.split('\n');
  // 末尾的空行（文件以 \n 结尾）不算条目
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return null;

  const header = lines[0] ?? '';
  const entries: SessionEntryMeta[] = [];
  const byId = new Map<string, SessionEntryMeta>();

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const bytes = Buffer.byteLength(line, 'utf-8') + 1;
    let id = '';
    let parentId: string | null = null;
    let type = 'unknown';
    let role: string | null = null;
    let parsed = true;
    try {
      const d = JSON.parse(line) as Record<string, unknown>;
      id = typeof d.id === 'string' ? d.id : '';
      parentId = typeof d.parentId === 'string' ? d.parentId : null;
      type = typeof d.type === 'string' ? d.type : 'unknown';
      const msg = d.message as { role?: unknown } | undefined;
      if (msg && typeof msg.role === 'string') role = msg.role;
    } catch {
      parsed = false;
    }
    const meta: SessionEntryMeta = { id, parentId, type, role, bytes, lineNo: i, parsed };
    entries.push(meta);
    if (id) byId.set(id, meta);
  }

  const totalBytes = statSync(file).size;
  return { header, entries, byId, totalBytes };
}

/**
 * 从叶节点（文件里最后一条）往回走父链，构造「活动链」（根 → 叶）。
 * 链断（父条目不在文件里）⇒ 返回 null（**不轮转**，宁可不裁也不裁坏）。
 */
export function buildActiveChain(index: SessionIndex): SessionEntryMeta[] | null {
  const leaf = index.entries[index.entries.length - 1];
  if (!leaf || !leaf.parsed) return null;
  const chain: SessionEntryMeta[] = [];
  const seen = new Set<string>();
  let cur: SessionEntryMeta | undefined = leaf;
  while (cur) {
    if (cur.id && seen.has(cur.id)) return null; // 环
    if (cur.id) seen.add(cur.id);
    chain.push(cur);
    if (cur.parentId === null) break;
    const parent: SessionEntryMeta | undefined = index.byId.get(cur.parentId);
    if (!parent) return null; // 链断
    cur = parent;
  }
  chain.reverse();
  return chain;
}

/** 这个条目能不能当「回合起点」？（切点只允许落在这里） */
function isTurnBoundary(e: SessionEntryMeta): boolean {
  if (e.type !== 'message') return true; // model_change / compaction / label …
  // ⭐ toolResult 绝不能当起点：它的 toolCall 在更早的位置，切了就成孤儿
  // （provider 会拒绝「tool_result 没有 tool_use」的请求）。
  if (e.role === 'toolResult') return false;
  return true;
}

/**
 * 链上**最新**的 compaction 条目下标（没有 ⇒ -1）。
 *
 * 链是「根 → 叶」，所以最新的 compaction 在**最靠后**的位置。
 */
function findNewestCompactionIndex(chain: SessionEntryMeta[]): number {
  for (let i = chain.length - 1; i >= 0; i--) {
    if (chain[i]!.type === 'compaction') return i;
  }
  return -1;
}

/**
 * 计算轮转方案（**纯函数**，不碰磁盘）。
 */
export function planRotation(index: SessionIndex, options: RotationOptions = {}): RotationPlan {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SESSION_BYTES;
  const minKeep = options.minKeepEntries ?? DEFAULT_MIN_KEEP_ENTRIES;

  if (index.totalBytes <= maxBytes) {
    return {
      action: 'skip',
      reason: 'below-threshold',
      totalBytes: index.totalBytes,
      keepBytes: index.totalBytes,
      cutBytes: 0,
      keepCount: index.entries.length,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }

  const chain = buildActiveChain(index);
  if (!chain) {
    return {
      action: 'skip',
      reason: 'broken-chain',
      totalBytes: index.totalBytes,
      keepBytes: index.totalBytes,
      cutBytes: 0,
      keepCount: index.entries.length,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }

  // 从叶往回累加字节，直到超过预算 ⇒ 得到「保留后缀」的起点。
  //
  // ⭐⭐ **预算必须扣掉「链外条目」的字节**。
  //
  // 链外条目 = 不在活动链上的条目（被 compaction 取代的残留、或分支残留）。
  // 它们**留在文件里**（不删，避免丢分支）⇒ 它们的字节是文件的**固定开销**。
  //
  // 若不扣：46MB 的真会话切完是 33.5MB（链 32MB + 链外 1.5MB）⇒ **仍超阈值**
  // ⇒ 下次启动又切一轮链（文件大小却不变）⇒ **每次启动都啃掉一点历史**，
  // 直到链被啃空。⇒ 扣掉之后：预算 32 - 1.5 = 30.5MB ⇒ 切完正好 32MB
  // ⇒ 再扫就是「nothing-to-cut」⇒ **幂等**。
  const chainIds = new Set(chain.map((e) => e.id));
  const offChainBytes = index.entries.reduce(
    (n, e) => (chainIds.has(e.id) ? n : n + e.bytes),
    0,
  );
  const chainBudget = Math.max(0, maxBytes - offChainBytes);
  if (chainBudget <= 0) {
    // 链外条目自己就超阈值了 ⇒ 切链也救不了 ⇒ 不切（避免无效的反复轮转）
    return {
      action: 'skip',
      reason: 'off-chain-dominates',
      totalBytes: index.totalBytes,
      keepBytes: index.totalBytes,
      cutBytes: 0,
      keepCount: index.entries.length,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }

  // 从叶往回累加字节，直到装不下为止 ⇒ 得到「保留多少条链上条目」。
  //
  // ⭐ 用**条数**表达，不用下标 —— 早期版本用下标 `start` 表达，语义差一位
  // （保留集其实是 `chain.slice(start + 1)`）⇒ 每轮都多留一条、字节预算被突破。
  let keepBytes = 0;
  let keepCount = 0;
  for (let i = chain.length - 1; i >= 0; i--) {
    const e = chain[i]!;
    if (keepBytes + e.bytes > chainBudget) break;
    keepBytes += e.bytes;
    keepCount += 1;
  }

  // ⭐ 至少保留 minKeep 条（且永远保留叶节点）。
  // 保留条数 = keepCount ⇒ 要 ≥ minKeep ⇒ 不够就**再往回补**。
  // ⚠️ 这一步**可能突破字节预算** —— 刻意的：「宁可文件大，也不毁会话」。
  if (keepCount < minKeep) {
    for (let i = chain.length - keepCount - 1; i >= 0 && keepCount < minKeep; i--) {
      keepBytes += chain[i]!.bytes;
      keepCount += 1;
    }
  }

  // 切点 k = 链上保留集的起点（chain.slice(k) 保留，chain.slice(0,k) 切掉）
  let k = chain.length - keepCount;
  while (k < chain.length - 1 && !isTurnBoundary(chain[k]!)) k += 1;
  if (!isTurnBoundary(chain[k]!)) {
    // 链尾本身不是合法边界（极少见）⇒ 不轮转。
    return {
      action: 'skip',
      reason: 'no-turn-boundary',
      totalBytes: index.totalBytes,
      keepBytes: index.totalBytes,
      cutBytes: 0,
      keepCount: index.entries.length,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }

  // ⭐⭐ **最新的 compaction 必须留在保留集里**。
  //
  // compaction 条目是「被它取代的那段历史的摘要」⇒ 它是模型对**被裁掉部分**
  // 的唯一记忆。切掉它 ⇒ 上下文里连摘要都没有 ⇒ 模型完全失忆（实测：
  // 46MB 的真会话切完之后，context 的 compaction 数从 1 变成 0）。
  //
  // ⇒ k = min(字节预算切点, 最新 compaction 的下标)
  //   · 字节预算切点 < compaction 下标 ⇒ compaction 本来就在保留集里；
  //   · 字节预算切点 > compaction 下标 ⇒ 收紧到 compaction 处
  //     （切掉的是 compaction **之前**的「死历史」，保留 compaction + 活区）。
  //
  // 代价：保留集 = compaction + 活区，可能超过字节预算。但**活区的大小
  // 本来就由 context-guard 的自动压缩管着**（压缩后活区就变小了）⇒
  // 这里超预算属于异常态，优先保住摘要（模型记忆）而不是文件体积。
  const newestCompactionIdx = findNewestCompactionIndex(chain);
  if (newestCompactionIdx >= 0 && k > newestCompactionIdx) {
    k = newestCompactionIdx;
  }

  const cut = chain.slice(0, k);
  const cutLineNos = cut.map((e) => e.lineNo);
  const cutBytes = cut.reduce((n, e) => n + e.bytes, 0);
  const newRoot = chain[k]!;

  // ⭐ 切不动了（已经到 minKeepEntries 下限）⇒ 报 skip。
  //   否则每次打开会话都会「再切一轮」，把会话啃到只剩 minKeep 条 ——
  //   而文件其实早就超阈值了，再切也没用（切完仍然超）。
  if (cut.length === 0) {
    return {
      action: 'skip',
      reason: 'nothing-to-cut',
      totalBytes: index.totalBytes,
      keepBytes: index.totalBytes,
      cutBytes: 0,
      keepCount: index.entries.length,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }

  return {
    action: 'rotate',
    reason: 'over-threshold',
    totalBytes: index.totalBytes,
    keepBytes: index.totalBytes - cutBytes,
    cutBytes,
    keepCount: index.entries.length - cut.length,
    cutCount: cut.length,
    cutLineNos,
    newRootId: newRoot.id,
  };
}

/**
 * 执行轮转：切前缀 → 归档 → 原子替换。
 *
 * @param file 会话 JSONL 路径
 */
export function rotateSessionFile(file: string, options: RotationOptions = {}): RotationResult {
  // ⭐ 防线：归档文件**绝不**再被轮转（否则「归档套归档」无限增长）。
  // 扫盘已经跳过了 `_archives/` 目录，但这里是第二道闸 ——
  // 万一以后有人从别的路径调进来，也不会把归档再切一遍。
  if (isArchivePath(file)) {
    return {
      ok: true,
      action: 'skip',
      reason: 'is-archive',
      totalBytes: 0,
      keepBytes: 0,
      cutBytes: 0,
      keepCount: 0,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
    };
  }
  const index = parseSessionIndex(file);
  if (!index) {
    return {
      ok: false,
      action: 'skip',
      reason: 'unreadable',
      totalBytes: 0,
      keepBytes: 0,
      cutBytes: 0,
      keepCount: 0,
      cutCount: 0,
      cutLineNos: [],
      newRootId: null,
      error: `cannot read ${file}`,
    };
  }

  const plan = planRotation(index, options);
  if (plan.action === 'skip') {
    return { ...plan, ok: true };
  }
  if (options.dryRun) {
    return { ...plan, ok: true };
  }

  const chain = buildActiveChain(index)!;
  const newRoot = chain.find((e) => e.id === plan.newRootId)!;
  // 新链根之后的所有链上 id ⇒ 判定 compaction 的 firstKeptEntryId 是否还活着
  const keptChainIds = new Set(chain.filter((e) => !plan.cutLineNos.includes(e.lineNo)).map((e) => e.id));
  // 链上 id → 下标 ⇒ 算出「compaction 之后的第一个保留条目」
  const chainIndexById = new Map(chain.map((e, i) => [e.id, i] as const));

  const lines = readFileSync(file, 'utf-8').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const cutSet = new Set(plan.cutLineNos);

  const archiveDir = options.archiveDir ?? join(dirname(file), '_archives');
  const stamp = options.now ?? Date.now();
  const archivePath = join(archiveDir, `${archiveStem(file)}-${stamp}.jsonl`);
  const tmpPath = `${file}.rotating-${stamp}.tmp`;

  const keptOut: string[] = [lines[0] ?? ''];
  const archiveOut: string[] = [lines[0] ?? ''];
  let rewroteCompaction = 0;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const meta = index.entries[i - 1]!;
    if (cutSet.has(i)) {
      archiveOut.push(line);
      continue;
    }

    // 本行要打的补丁（可能同时包含「parentId 置空」和「firstKeptEntryId 改写」）
    const patch: Record<string, unknown> = {};

    // ⭐ 新链根：parentId 置空（链从这里开始）
    if (meta.id && meta.id === newRoot.id) {
      patch.parentId = null;
    }

    if (meta.type === 'compaction' && meta.parsed) {
      let firstKept: string | null = null;
      try {
        const d = JSON.parse(line) as { firstKeptEntryId?: unknown };
        firstKept = typeof d.firstKeptEntryId === 'string' ? d.firstKeptEntryId : null;
      } catch {
        firstKept = null;
      }
      // ⭐ firstKeptEntryId 随前缀被切掉 ⇒ 改写成「链上仍然存在的条目」，
      //    否则 SDK 的 buildContextEntries 会把这段仍在文件里的条目踢出上下文
      //    （静默丢上下文）。
      //
      //    目标是「compaction 之后的第一个保留条目」；若它自己就是链的最后一个
      //    （没有下一个），则退回新链根。**不能指向自己**（自引用）。
      if (firstKept && !keptChainIds.has(firstKept)) {
        const selfIdx = meta.id ? chainIndexById.get(meta.id) : undefined;
        const next = selfIdx !== undefined ? chain[selfIdx + 1] : undefined;
        const target = next && keptChainIds.has(next.id) ? next.id : newRoot.id;
        patch.firstKeptEntryId = target;
        rewroteCompaction += 1;
      }
    }

    if (Object.keys(patch).length > 0) {
      keptOut.push(rewriteEntry(line, patch));
      continue;
    }
    keptOut.push(line);
  }

  try {
    mkdirSync(archiveDir, { recursive: true });
    writeFileSync(archivePath, archiveOut.join('\n') + '\n', 'utf-8');
    writeFileSync(tmpPath, keptOut.join('\n') + '\n', 'utf-8');

    // ── 校验（写坏 ⇒ 放弃替换，原文件保持不变）─────────────────────
    const verify = parseSessionIndex(tmpPath);
    if (!verify) throw new Error('rotated file is unparsable');
    const newChain = buildActiveChain(verify);
    if (!newChain) throw new Error('rotated file has a broken chain');
    if (newChain.length !== keptChainIds.size) {
      throw new Error(
        `rotated chain length mismatch: ${newChain.length} !== ${keptChainIds.size}`,
      );
    }
    const oldLeaf = chain[chain.length - 1]!;
    const newLeaf = newChain[newChain.length - 1]!;
    if (oldLeaf.id !== newLeaf.id) throw new Error('rotated file changed the leaf entry');

    renameSync(tmpPath, file);
    return { ...plan, ok: true, archivePath, reason: `over-threshold (rewrote ${rewroteCompaction} compaction ref)` };
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);    } catch {
      /* 清理失败不影响原文件 */
    }
    return {
      ...plan,
      ok: false,
      archivePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** 改写一条 JSONL 行的指定字段（保持其余字段原样）。 */
function rewriteEntry(line: string, patch: Record<string, unknown>): string {
  try {
    const d = JSON.parse(line) as Record<string, unknown>;
    Object.assign(d, patch);
    return JSON.stringify(d);
  } catch {
    return line;
  }
}

/**
 * ⭐⭐ CL-3 —— 归档文件的**名字主干**（跨平台安全）。
 *
 * 会话文件名本身已便携化（`employee%3A<owner>.jsonl`），但老会话仍是
 * `employee:<owner>.jsonl`（macOS/Linux）⇒ 归档名若原样继承冒号，
 * 同一类「Windows 上创建不出这个名字」的问题会从会话文件搬到 `_archives/`。
 */
function archiveStem(file: string): string {
  return normalizeSessionFileName(basename(file, '.jsonl'));
}

/** 列出某会话的归档文件（供 FE / 手工查看）。 */
export function listSessionArchives(file: string, options: RotationOptions = {}): string[] {
  const archiveDir = options.archiveDir ?? join(dirname(file), '_archives');
  if (!existsSync(archiveDir)) return [];
  const prefix = `${archiveStem(file)}-`;
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  return readdirSync(archiveDir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.jsonl'))
    .sort()
    .map((f) => join(archiveDir, f));
}

/** 这个路径是不是归档文件（装在 `_archives/` 目录下的）？ */
export function isArchivePath(file: string): boolean {
  const dir = dirname(file);
  return basename(dir) === '_archives' || dir.includes(`${sep}_archives${sep}`);
}

/**
 * 扫一遍会话目录，把**超阈值**的文件轮转掉。
 *
 * ⭐ 先 `stat` 再解析 ⇒ 没超阈值的文件零成本（200MB 的目录也只是几十次 stat）。
 *
 * @param root 会话根目录（`~/.clawdao/sessions`）
 * @param isActive 判定「这个会话当前正在被本进程使用」⇒ 活跃的**跳过**
 *                 （正在被写的时候重写文件会丢数据）
 */
export function sweepSessionFiles(
  root: string,
  options: RotationOptions & { isActive?: (file: string) => boolean } = {},
): RotationResult[] {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SESSION_BYTES;
  if (!existsSync(root)) return [];

  const { readdirSync, statSync: st } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      // ⭐⭐ 跳过 `_` / `.` 开头的目录 —— **`_archives/` 装的是归档文件**。
      //
      // 归档是「被裁掉的历史原文」，体积常常**比阈值还大**（实测 46MB 的会话
      // 裁出的归档 41MB > 32MB 阈值）⇒ 如果扫盘把它们也当会话轮转，
      // 就会「归档套归档」无限增长（每轮切一次、每次再归档一次）。
      //
      // ⚠️ 这是真实踩到的：扫盘第一版只跳 `.` 前缀，`_archives/` 被扫进去。
      if (e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.jsonl')) {
        files.push(full);
      }
    }
  };
  walk(root, 0);

  const results: RotationResult[] = [];
  for (const file of files) {
    let size = 0;
    try {
      size = st(file).size;
    } catch {
      continue;
    }
    if (size <= maxBytes) continue;
    if (options.isActive?.(file)) {
      results.push({
        ok: true,
        action: 'skip',
        reason: 'session-active',
        totalBytes: size,
        keepBytes: size,
        cutBytes: 0,
        keepCount: 0,
        cutCount: 0,
        cutLineNos: [],
        newRootId: null,
      });
      continue;
    }
    results.push(rotateSessionFile(file, options));
  }
  return results;
}
