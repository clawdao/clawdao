/**
 * services/memory/utils/hash.ts — recall 埋点的 query 归一化 + 哈希。
 *
 * 用途：memory_recall_events.query_hash —— 同一语义的 query（大小写 /
 * 首尾空白 / 连续空白差异）必须产生同一 hash，供梦境 Light 阶段用
 * COUNT(DISTINCT query_hash) 统计 query 多样性。
 *
 * FNV-1a 32-bit：同步、零依赖、确定性。只做去重统计，不做安全用途。
 */

/** 归一化：trim → lowercase → 连续空白折叠为单空格。 */
export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** 归一化后做 FNV-1a 32-bit，输出 8 位十六进制。 */
export function queryHash(query: string): string {
  const normalized = normalizeQuery(query);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    // hash *= 16777619 (FNV prime)，用位运算保持 32-bit 整数
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}
