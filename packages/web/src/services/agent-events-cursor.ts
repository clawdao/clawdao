/**
 * services/agent-events-cursor.ts —— SSE **游标缓存**（topic → `lastSeq`）。
 *
 * ⭐ v1.0.36 / plan 137 —— 独立于 `agent-events.ts` 的 `topics` 表。
 *
 * ## 为什么必须独立
 *
 * `evictDormantTopics()` 会 `topics.delete(topic)` ⇒ 若游标住在条目里，
 * 淘汰就连游标一起丢 ⇒ 下次重订阅 `lastSeq` 回到 -1 ⇒ URL 带 `since=0`
 * ⇒ **服务端全量重放**（上限 8 MB / 次，实测最重的一条 5.59 MB / 2463 帧）。
 *
 * ⇒ 游标放进一个**独立的、有界**的 Map ⇒ 淘汰条目不再丢游标。
 * 上限 256 条（LRU）⇒ 内存有界（每条 ~50 B ⇒ ~13 KB）。
 *
 * ⚠️ **2026-11-21 订正**：本文件原注释写「这就是『webview 10 小时 ~6 GB』的
 * **唯一**可能来源」⇒ 该归因已被实测证伪（心跳只有 13 B / 5 s ⇒ 6 条 × 10 h
 * 仅 0.54 MB；那 6 GB 的真因是**启动期的会话正文全量水合**，≈ 2.3 GB/启动，
 * 见 plan 139）⇒ 本缓存修掉的是**真实存在**的放大链（每次冷订阅全量重放），
 * 但**不是** 6 GB 那一桶。
 *
 * ⭐ v1.0.39 —— 抽成独立文件（单一机制 + 让 `agent-events.ts` 守住 800 行硬门槛）：
 * 游标单调性正是「一轮新指令只渲染本轮新增的事件」的另一半（另一半是
 * `agent-events-anchor.ts` 的水位线）。
 */
const MAX_CACHED_CURSORS = 256;
const cursorCache = new Map<string, number>();

/** 记下某 topic 的最新游标（并维持 LRU 有界）。 */
export function rememberCursor(topic: string, seq: number): void {
  // 先删再插 ⇒ 让 Map 的插入顺序 = 最近使用顺序（LRU）。
  cursorCache.delete(topic);
  cursorCache.set(topic, seq);
  while (cursorCache.size > MAX_CACHED_CURSORS) {
    const oldest = cursorCache.keys().next();
    if (oldest.done) break;
    cursorCache.delete(oldest.value);
  }
}

/** 取某 topic 记住的游标（没有 ⇒ -1 = 「全都不要」由调用方解释）。 */
export function recallCursor(topic: string): number {
  const seq = cursorCache.get(topic);
  return typeof seq === 'number' ? seq : -1;
}

/** Test-only：清空游标缓存。 */
export function resetCursorCache(): void {
  cursorCache.clear();
}
