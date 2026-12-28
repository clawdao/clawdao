/**
 * `store/sessionListMerge.ts` —— 会话列表的**合并语义**（纯函数 ⇒ 可单测）。
 *
 * ── 为什么需要它（v1.0.39 · 真机 2026-12-11 21:13）────────────────────────
 *
 * 用户现场：CEO 派了 3 单（Codey / Rusty / Arch）⇒ 老板页右栏「任务」Tab 里
 * **看得见**派工条目，但切到「员工」页（多 Agent 会话）左栏里**一条派工任务会话都没有**
 * （用户批注：「这里显示2个派工任务？但是没有看到任何1条」）。
 *
 * 取证（2026-12-11 真机）：
 *   · `~/ClawDao/sessions/employee%3A<owner>%3A<sid>.jsonl` —— 3 个派工任务会话文件**都在**；
 *   · `GET /api/sessions` —— **也返回**这 3 行（`role=employee` / 带 `projectId`）；
 *   · webview 的 localStorage —— **没有任何**这些任务会话的痕迹
 *     ⇒ 前端**从未**把它们入库（`ensureSessionLoaded` 那条副作用链没生效）。
 *
 * ⇒ 结构性缺口：**员工页的会话列表是「启动那一刻的快照」**
 *   （`loadSessions()` 只在 boot 跑一次）⇒ 运行期新建的会话
 *   （派工任务会话 / 定时任务会话 / 托管承接单会话）**默认看不见**，
 *   只能靠 `useDispatchFeed` 的副作用补；那条链任一环错过就永远看不见。
 *
 * ⇒ 修法（两条一起）：
 *   ① 列表的**数据源**回到后端 `/api/sessions`（唯一真值）⇒ 员工页每次进入都重新同步；
 *   ② 同步用**合并**而不是「整体替换」—— 否则会把「前端自建、还没落盘」的会话冲掉。
 *
 * ── 合并的三个判据 ────────────────────────────────────────────────────────
 *
 * 1. **主键**：后端行的 `key`（`clawdao:…`）与本地会话的 `id` 相同 ⇒ 同一会话。
 * 2. **形态归一**：前端自建会话的 id 是**裸 uuid**（`crypto.randomUUID()`），
 *    而它在磁盘上的文件名是 `<uuid>.jsonl` ⇒ 后端列表里它的 key 是
 *    **`clawdao:<uuid>`** ⇒ 同一个会话在两侧的 key **形态不同**。
 *    ⇒ 匹配时再试一次「去掉 `clawdao:` 前缀」⇒ 否则合并后侧栏会**出现两条**。
 * 3. **正文不倒退**：列表期**不水合正文**（plan 140）⇒ 后端行的 `messages` 恒为空
 *    ⇒ 合并时**保留本地正文**（本地可能更长：用户正在聊）。
 *
 * ⚠️ **只增不删**：后端列表里没有的本地会话**一律保留**
 *   （① 前端自建、还没落盘；② sidecar 不可达时 `retryListSessions()` 会返回空数组
 *   —— 那不是「磁盘上真没有」，删掉就是「网络抖一下整个列表清空」）。
 *   真正被删的会话由前端自己的 `deleteSession` 从 store 里摘掉（唯一删除出口）。
 *
 * @module store/sessionListMerge
 */

import type { Session } from './sessionSlice';

/** 后端 key 的统一前缀（`listAllSessionsFromDisk` 用文件名反拼 key ⇒ 必带前缀）。 */
const KEY_PREFIX = 'clawdao:';

/**
 * 「去掉 `clawdao:` 前缀」的 id（前端自建会话 ↔ 磁盘行的形态归一）。
 *
 * ⚠️ 只对**裸 uuid** 形态有意义：`clawdao:employee:<owner>:<sid>` 去掉前缀是
 * `employee:<owner>:<sid>` —— 本地不会有这个 id ⇒ 匹配不上（无害）。
 */
export function localIdOfKey(key: string): string {
  return key.startsWith(KEY_PREFIX) ? key.slice(KEY_PREFIX.length) : key;
}

/**
 * 找到「后端这一行」对应的本地会话（找不到 ⇒ `null`）。
 *
 * 判据顺序：① key 逐字相同 ② 去掉 `clawdao:` 前缀后相同（形态归一）
 * ③ `canonicalKey` 相同（新形态 `clawdao:session:<id>`）。
 */
export function matchLocalSession(
  incoming: Session,
  local: readonly Session[],
): Session | undefined {
  const byId = local.find((s) => s.id === incoming.id);
  if (byId) return byId;
  const byBareId = local.find((s) => s.id === localIdOfKey(incoming.id));
  if (byBareId) return byBareId;
  const canonical = (incoming as { canonicalKey?: string }).canonicalKey;
  if (canonical) {
    const byCanonical = local.find((s) => s.id === canonical);
    if (byCanonical) return byCanonical;
  }
  return undefined;
}

/**
 * 把后端同步回来的会话行**合并**进当前列表。
 *
 * @param current  当前 store 里的会话（前端自建的可能还没落盘）
 * @param incoming 后端 `/api/sessions` 映射出来的会话行
 */
export function mergeSessionList(
  current: readonly Session[],
  incoming: readonly Session[],
): Session[] {
  if (incoming.length === 0) return [...current];
  const merged: Session[] = [];
  const consumed = new Set<string>();

  for (const next of incoming) {
    const existing = matchLocalSession(next, current);
    if (existing) {
      consumed.add(existing.id);
      merged.push({
        ...existing,
        ...next,
        // ⚠️ 列表期不水合正文 ⇒ 后端行的 `messages` 恒空 ⇒ 保留本地那份（可能更长）。
        messages:
          existing.messages.length >= next.messages.length
            ? existing.messages
            : next.messages,
        // 本地自建会话的 id 才是前端真正在用的 key ⇒ 合并后**保持本地 id**。
        id: existing.id,
      });
    } else {
      merged.push(next);
    }
  }

  // 后端没提到的本地会话**保留**（前端自建 / 磁盘上还没落盘 / sidecar 不可达）。
  for (const s of current) {
    if (!consumed.has(s.id)) merged.push(s);
  }
  return merged;
}
