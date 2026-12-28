/**
 * `mklink_verify` —— **记忆 ↔ 知识库链接的失效清理**（plan 166 W2-5）。
 *
 * ## 为什么需要它（plan §6 判据 7「记忆里指向已删文件的链接 → 被清理」）
 *
 * 记忆侧 `memory_kb_links` 记着「这条记忆引用了哪个库的哪个文档」。文档被删 / 改名 /
 * 空间里的文件被删之后，链接就**指向不存在的东西**了 —— 以前没人清（`verifyKbLinks`
 * 是渲染进程里的死代码，零生产调用）。
 *
 * ## ⭐ 旧实现（渲染进程 `services/memory/kbBridge.ts#verifyKbLinks`）有两个硬伤
 *
 * 1. **一接就误删活链**：它对每条失效链接调 `deleteKbLinksForMemory(memoryId)`
 *    —— 那是「按 `memory_id` 删**全部**链接」。一条记忆同时链着 d1（还在）与 d2（已删）时，
 *    d2 失效会把 **d1 一起删掉**。
 * 2. **真值要调用方给**（`existingDocIds: Set<string>`）：渲染进程拿不到「这个库现在有哪些文档」
 *    的权威清单 ⇒ 没人接得上（这正是它一直死着的原因）。
 *
 * ⇒ 本模块把这件事**下沉 sidecar**（真值都在同一个 SQLite 里），并**逐条删**。
 * 渲染侧那份已删除（单一机制，coding-standards §10）。
 *
 * ## ⭐ 三条安全护栏（fail-closed：判不出来就**不动**）
 *
 * | 情况 | 处置 |
 * |---|---|
 * | `kbId` 不是 `'space'` 且 `knowledge_bases` 里没有这一行 | **跳过**（`unknown-kb`）—— 库都没了，链接留着比瞎删好 |
 * | `kbId === 'space'` 但空间根读不出来 | **跳过**（`no-space-root`） |
 * | 真值集合**为空**（一个文档 / chunk / 索引文件都没有） | **跳过**（`no-docs`）—— 「真的没有文档」与「我们枚举不到」**不可区分**，绝不因为空集把链接全删了 |
 * | 链接的 `doc_id` 是空串 | **保留**并计入 `unverifiable` —— 无从判定，不删 |
 *
 * ⚠️ 第三条是本模块最重要的一条：**向量层默认关** ⇒ 空间库在 `knowledge_chunks` 里可能一行都没有，
 * 此时若把「chunk 表为空」当真相，会把用户所有空间链接删光。空集一律跳过。
 *
 * ## 真值从哪来（按 `kbId` 分两套）
 *
 * · **普通知识库**：`knowledge_documents`（`id` / `file_name` / `file_path`）+ `knowledge_chunks`
 *   （`document_id` / `file_path`）。链接里的 `doc_id` 可能是文档 id，也可能是老数据的文件名
 *   （`metadata.sourceDoc` 回落）⇒ 两种都放进身份集合。
 * · **空间（`'space'`）**：`kb_file_index.file_path`（W1-1 的索引，当前空间根）**加上** `knowledge_chunks`。
 *   空间向量块的 `document_id` 是 `null`、身份在 `file_path` 上。
 *
 * ## 顺带修的两件事
 *
 * 1. **`last_verified_at` 以前只在建链时写一次、从不刷新** ⇒ UI 上「最近校验」是假的。
 *    现在每次校验都刷新**活链**的时间戳（`refreshed`）。
 * 2. **镜像字段同步摘掉死掉的部分**：`memories_v2.kb_source_ids_json` /
 *    `kb_source_summaries_json` 只存 kbId / 摘要（**不存 docId**），所以只摘掉
 *    「死掉且没有活链顶着」的那部分 —— 精确清理，不误伤镜像里其它来源的条目。
 *    ⚠️ **故意不改 `updated_at`**：镜像字段不是记忆内容，改它会扰动衰减 / 整合的既有语义。
 *
 * @module server/commands/kb-link-verify
 */

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';
import { resolveSpaceRoot } from './space';
import { SPACE_VECTOR_KB_ID } from './space-vector';

/** 跳过原因（fail-closed）。 */
export type KbLinkVerifySkip = 'unknown-kb' | 'no-space-root' | 'no-docs';

export interface KbLinkVerifyResult {
  kbId: string;
  /** 是否真的做了校验（`false` ⇒ 被护栏跳过，什么都没改）。 */
  verified: boolean;
  skipped: KbLinkVerifySkip | null;
  /** 这个库的链接总数。 */
  checked: number;
  /** 删掉的失效链接数。 */
  removed: number;
  /** 刷新了 `last_verified_at` 的活链数。 */
  refreshed: number;
  /** `doc_id` 为空、无从判定而**保留**的链接数。 */
  unverifiable: number;
  /** 镜像字段被改动的记忆数。 */
  memoriesTouched: number;
  /** 参与判定的真值来源（如 `['kb_file_index', 'knowledge_chunks']`）。 */
  identitySources: string[];
}

interface LinkRow {
  memory_id: string;
  kb_id: string;
  doc_id: string;
  summary: string;
}

function str(value: unknown, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/**
 * 读镜像列。
 *
 * ⚠️ 返回 `ok: false` 表示**这一列本身是坏的**（不是合法 JSON 数组）。
 * 校验不会因此抛错（一条脏数据不该把整次校验打挂），但既然这条记忆的镜像本来就要动，
 * 就顺手把它**写回合法 JSON**（自愈）—— 否则那列会永远坏下去。
 */
function parseJsonArray(raw: unknown): { values: string[]; ok: boolean } {
  if (typeof raw !== 'string' || raw.length === 0) return { values: [], ok: true };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { values: [], ok: false };
  }
  if (!Array.isArray(v)) return { values: [], ok: false };
  const out: string[] = [];
  for (const item of v) if (typeof item === 'string') out.push(item);
  return { values: out, ok: true };
}

type IdentityResult =
  | { ok: true; ids: Set<string>; sources: string[] }
  | { ok: false; reason: KbLinkVerifySkip };

/**
 * 收集「这个库里现在真的存在哪些文档身份」。
 *
 * ⚠️ 返回 `ok: false` 时**调用方必须一个链接都不动**（见模块头的护栏表）。
 */
export function collectKbIdentities(kbId: string): IdentityResult {
  const db = getMainDb();
  const ids = new Set<string>();
  const sources: string[] = [];

  if (kbId === SPACE_VECTOR_KB_ID) {
    let root: string;
    try {
      root = resolveSpaceRoot();
    } catch {
      return { ok: false, reason: 'no-space-root' };
    }
    const rows = db
      .prepare('SELECT file_path FROM kb_file_index WHERE root_path = ?')
      .all(root) as Array<{ file_path: string | null }>;
    for (const r of rows) {
      if (r.file_path) ids.add(r.file_path);
    }
    if (rows.length > 0) sources.push('kb_file_index');
  } else {
    const kb = db.prepare('SELECT id FROM knowledge_bases WHERE id = ?').get(kbId);
    if (!kb) return { ok: false, reason: 'unknown-kb' };
    const docs = db
      .prepare(
        'SELECT id, file_name, file_path FROM knowledge_documents WHERE knowledge_base_id = ?',
      )
      .all(kbId) as Array<{ id: string | null; file_name: string | null; file_path: string | null }>;
    for (const d of docs) {
      if (d.id) ids.add(d.id);
      if (d.file_name) ids.add(d.file_name);
      if (d.file_path) ids.add(d.file_path);
    }
    if (docs.length > 0) sources.push('knowledge_documents');
  }

  const chunks = db
    .prepare(
      'SELECT DISTINCT document_id, file_path FROM knowledge_chunks WHERE knowledge_base_id = ?',
    )
    .all(kbId) as Array<{ document_id: string | null; file_path: string | null }>;
  for (const c of chunks) {
    if (c.document_id) ids.add(c.document_id);
    if (c.file_path) ids.add(c.file_path);
  }
  if (chunks.length > 0) sources.push('knowledge_chunks');

  // ⭐ 空集一律跳过：「真的没有文档」与「我们枚举不到」不可区分。
  if (ids.size === 0) return { ok: false, reason: 'no-docs' };
  return { ok: true, ids, sources };
}

function emptyResult(kbId: string): KbLinkVerifyResult {
  return {
    kbId,
    verified: false,
    skipped: null,
    checked: 0,
    removed: 0,
    refreshed: 0,
    unverifiable: 0,
    memoriesTouched: 0,
    identitySources: [],
  };
}

/**
 * `mklink_verify` —— 校验一个库的全部记忆链接。
 *
 * 参数：`{ kbId }`（`'space'` = 空间知识库）。
 *
 * **逐条删**失效链接（不按 `memory_id` 整条清）、刷新活链的 `last_verified_at`、
 * 精确摘掉镜像字段里死掉的部分。判不出来 ⇒ 什么都不改（`verified: false` + `skipped`）。
 */
export function mklinkVerify(args: Record<string, unknown>): KbLinkVerifyResult {
  const kbId = str(args.kbId);
  if (!kbId) throw new Error('mklink_verify: kbId 不能为空');

  const db = getMainDb();
  const links = db
    .prepare('SELECT memory_id, kb_id, doc_id, summary FROM memory_kb_links WHERE kb_id = ?')
    .all(kbId) as LinkRow[];

  const result = emptyResult(kbId);
  result.checked = links.length;
  if (links.length === 0) {
    // 没有链接 ⇒ 没什么可校验的（**不是**跳过：确实校验过了）
    result.verified = true;
    return result;
  }

  const identities = collectKbIdentities(kbId);
  if (!identities.ok) {
    result.skipped = identities.reason;
    return result;
  }
  result.verified = true;
  result.identitySources = identities.sources;

  const now = nowRfc3339();
  const dead: LinkRow[] = [];
  const live: LinkRow[] = [];
  for (const l of links) {
    const docId = str(l.doc_id);
    if (!docId) {
      result.unverifiable++;
      continue;
    }
    if (identities.ids.has(docId)) live.push(l);
    else dead.push(l);
  }

  db.exec('BEGIN');
  try {
    // ① 逐条删失效链接（⚠️ 不是 delete-for-memory —— 那会把活链一起删掉）
    const del = db.prepare(
      'DELETE FROM memory_kb_links WHERE memory_id = ? AND kb_id = ? AND doc_id = ?',
    );
    for (const l of dead) del.run(l.memory_id, l.kb_id, l.doc_id);

    // ② 刷新活链的校验时间（UI 的「最近校验」从此是真的）
    const touch = db.prepare(
      'UPDATE memory_kb_links SET last_verified_at = ? WHERE memory_id = ? AND kb_id = ? AND doc_id = ?',
    );
    for (const l of live) touch.run(now, l.memory_id, l.kb_id, l.doc_id);

    // ③ 镜像字段：只摘掉「死掉且没有活链顶着」的那部分
    const byMemory = new Map<string, LinkRow[]>();
    for (const l of dead) {
      const bucket = byMemory.get(l.memory_id);
      if (bucket) bucket.push(l);
      else byMemory.set(l.memory_id, [l]);
    }
    for (const [memoryId, deadLinks] of byMemory) {
      const remaining = db
        .prepare('SELECT kb_id, summary FROM memory_kb_links WHERE memory_id = ?')
        .all(memoryId) as Array<{ kb_id: string; summary: string }>;
      const liveKbIds = new Set(remaining.map((r) => str(r.kb_id)));
      const liveSummaries = new Set(remaining.map((r) => str(r.summary)));

      const mem = db
        .prepare('SELECT kb_source_ids_json, kb_source_summaries_json FROM memories_v2 WHERE id = ?')
        .get(memoryId) as
        | { kb_source_ids_json: string | null; kb_source_summaries_json: string | null }
        | undefined;
      if (!mem) continue; // 记忆本身已删 ⇒ 没有镜像可清

      const dropIds = new Set<string>();
      const dropSummaries = new Set<string>();
      for (const l of deadLinks) {
        if (!liveKbIds.has(str(l.kb_id))) dropIds.add(str(l.kb_id));
        if (!liveSummaries.has(str(l.summary))) dropSummaries.add(str(l.summary));
      }

      const idsCol = parseJsonArray(mem.kb_source_ids_json);
      const summariesCol = parseJsonArray(mem.kb_source_summaries_json);
      const curIds = idsCol.values;
      const curSummaries = summariesCol.values;
      const nextIds = curIds.filter((x) => !dropIds.has(x));
      const nextSummaries = curSummaries.filter((x) => !dropSummaries.has(x));
      const unchanged =
        nextIds.length === curIds.length && nextSummaries.length === curSummaries.length;
      // 镜像里本来就没有这些 **且** 两列都合法 ⇒ 不写库
      if (unchanged && idsCol.ok && summariesCol.ok) continue;

      // ⚠️ 故意不改 updated_at：镜像字段不是记忆内容，改它会扰动衰减 / 整合的既有语义。
      db.prepare(
        'UPDATE memories_v2 SET kb_source_ids_json = ?, kb_source_summaries_json = ? WHERE id = ?',
      ).run(JSON.stringify(nextIds), JSON.stringify(nextSummaries), memoryId);
      result.memoriesTouched++;
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  result.removed = dead.length;
  result.refreshed = live.length;
  return result;
}

/**
 * `mklink_verify_all` —— 对**所有**有链接的库跑一遍校验（cron 用）。
 *
 * 「所有」= `memory_kb_links` 里出现过的 `kb_id`（不是 `knowledge_bases` 全表 ——
 * 没有链接的库没什么可校验的）。
 */
export function mklinkVerifyAll(): KbLinkVerifyResult[] {
  const db = getMainDb();
  const rows = db
    .prepare('SELECT DISTINCT kb_id FROM memory_kb_links ORDER BY kb_id')
    .all() as Array<{ kb_id: string }>;
  const out: KbLinkVerifyResult[] = [];
  for (const r of rows) {
    const kbId = str(r.kb_id);
    if (!kbId) continue;
    out.push(mklinkVerify({ kbId }));
  }
  return out;
}
