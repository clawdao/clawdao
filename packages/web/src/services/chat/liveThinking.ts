/**
 * services/chat/liveThinking.ts —— v1.0.33 / fix-44
 *
 * 「实时路径」的思考块 / 正文累加 —— **纯函数**。
 *
 * ── 为什么单独一个文件 ────────────────────────────────────────────────
 *   这两条规则被三处消费：
 *     ① `ceoChat.slice` 的 reducer（写实时状态）
 *     ② 守卫测试（断言「实时 = 重载」）
 *     ③ 将来 chatSession.slice 打开统一 store 后复用
 *   ⇒ 放在 slice 里会变成「只有 reducer 能用」的私有逻辑 ⇒ 测起来必须起 store
 *   ⇒ 这里做成纯函数 ⇒ 守卫可以直接喂夹具、断言语义。
 *
 * ── 语义（必须与重载路径对齐）──────────────────────────────────────────
 *   重载路径（`hydrateFromSidecar`）从 JSONL 的助手消息 content 数组里读
 *   `thinking` 块：**一条助手消息里的 thinking 块 = 一个 ThinkingBlock**。
 *   ⇒ 实时路径必须复刻这条规则，否则「实时 1 段 / 重载 3 段」会漂移：
 *     · 增量落在**当前未收尾**的块上（收尾 = 助手消息结束）；
 *     · 没有可落脚的块 ⇒ 新开一块。
 *
 * @module services/chat/liveThinking
 */
import type { ThinkingBlock } from './types';

/** 一条消息上已有的思考块（可缺省）。 */
export type ThinkingBlocks = ThinkingBlock[] | undefined;

/**
 * 追加一段思考增量。
 *
 * - 有**未收尾**的块 ⇒ 落到那一块上（续写）；
 * - 否则 ⇒ 新开一块。
 *
 * @param blocks 现有的思考块
 * @param delta  增量文本（空串 ⇒ 原样返回）
 * @param now    块的时间戳（默认现在）—— 测试可注入
 */
export function appendThinkingDelta(
  blocks: ThinkingBlocks,
  delta: string,
  now: string = new Date().toISOString(),
): ThinkingBlock[] {
  if (!delta) return blocks ? [...blocks] : [];
  const list = blocks ? [...blocks] : [];
  const last = list[list.length - 1];
  if (last && !last.finishedAt) {
    list[list.length - 1] = { ...last, text: last.text + delta };
    return list;
  }
  list.push({ id: `tb-${list.length + 1}-${now}`, text: delta, startedAt: now });
  return list;
}

/**
 * 收尾当前未收尾的思考块（助手消息结束 ⇒ 这段思考结束）。
 *
 * @returns 收尾后的块数组；没有可收尾的块时**原样返回**（引用不变）。
 */
export function closeThinkingBlock(
  blocks: ThinkingBlocks,
  now: string = new Date().toISOString(),
): ThinkingBlock[] {
  if (!blocks || blocks.length === 0) return blocks ? [...blocks] : [];
  const last = blocks[blocks.length - 1];
  if (last.finishedAt) return [...blocks];
  const next = [...blocks];
  next[next.length - 1] = { ...last, finishedAt: now };
  return next;
}

/**
 * 追加正文增量。
 *
 * ⭐ 回合结束时正文会被 `result.reply` **覆盖**（既有行为）⇒
 *   这里只管「过程中的流式显示」，**不需要**自己去重。
 */
export function appendAssistantText(content: string, delta: string): string {
  if (!delta) return content;
  return content + delta;
}
