/**
 * retired-dispatch-tags —— **已退役的派工标签**的剥除器。
 *
 * ⭐⭐ v1.0.33 / fix-39 —— 「CEO 派工只留一条链路」的实现底座。
 *
 * ## 为什么需要它
 *
 * 历史上 CEO 有**两套并行的派工机制**，同时被两段提示词要求使用：
 *
 * | 机制 | 提示词怎么说 | 结果 |
 * |---|---|---|
 * | sidecar 原生 `dispatch_to_employee` 工具 | 「第一步就该是 `dispatch_to_employee`」 | 真机上 20 次 |
 * | 前端 `<<tasks>>` 标签 | 「**必须**在回复末尾添加 `<<tasks>>` 标签……不可省略」 | 真机上 4 次 |
 *
 * ⇒ 模型**两条都照做** ⇒ 同一个任务被做两遍（真机：同一个目标被 sidecar 派了 9 次、
 * 被标签派了 3 次）。⇒ fix-39 保留 sidecar 那一条，**退役**标签那一条。
 *
 * ## 退役 ≠ 不管
 *
 * 模型仍可能输出旧标签（历史会话的上下文、肌肉记忆、别的技能在教它）。
 * ⇒ 标签**不能**裸露在用户可见的气泡里 ⇒ 这里**无条件**剥除。
 *
 * ⚠️ **无条件**是这个函数存在的全部理由：
 * 旧实现（`parseDelegateTags` / `parseEscalateTags`）是「**解析出员工才剥**」，
 * ⇒ 目标不存在时标签会**裸露在聊天气泡里**（fix-39 §1.3 记录的 latent bug）。
 * ⇒ 这里改成「**先剥、再看内容**」：剥标签与解析内容**彻底解耦**，
 * 标签退役后**根本不再需要解析**。
 *
 * ## 纯函数
 *
 * 无副作用、无依赖 ⇒ 可单测、可做 ABAB 变异。
 */

/** 已退役的派工标签名（**唯一**真相源：守卫 G1/G3 都以此为准）。 */
export const RETIRED_DISPATCH_TAGS = ['tasks', 'delegate', 'escalate'] as const;

export type RetiredDispatchTag = (typeof RETIRED_DISPATCH_TAGS)[number];

/** 剥除结果。 */
export interface StripRetiredDispatchTagsResult {
  /** 剥掉退役标签之后的正文（可直接展示给用户）。 */
  cleanText: string;
  /** 每个退役标签被剥掉的**次数**（用于可观测：模型仍在吐旧标签 = 提示词没改干净）。 */
  counts: Record<string, number>;
}

/**
 * 为单个标签构造「闭合块」正则。
 *
 * - 闭合块 = `<<tag>> … <</tag>>`（跨行、非贪婪）⇒ 整段删除。
 * - 单独的开标记（模型忘了闭合）⇒ **只删标记本身**，保留后面的正文。
 *   ⚠️ 刻意**不**「删标记 + 删到结尾」：那会吞掉用户真正想说的话。
 */
function buildTagPatterns(tag: string): { block: RegExp; lone: RegExp } {
  return {
    // <<tag>> … <</tag>>（非贪婪 ⇒ 多段也能逐个吃掉）
    block: new RegExp(`<<${tag}>>[\\s\\S]*?<</${tag}>>`, 'g'),
    // 落单的 <<tag>>（未闭合）
    lone: new RegExp(`<<${tag}>>`, 'g'),
  };
}

/**
 * 无条件剥除全部**已退役**的派工标签。
 *
 * - 三个标签**全部**处理，与 payload 是否合法、目标是否存在**无关**。
 * - 多个同名标签**全部**剥掉。
 * - 正文其余部分**原样保留**（含空行与缩进）。
 */
export function stripRetiredDispatchTags(text: string): StripRetiredDispatchTagsResult {
  if (!text) return { cleanText: text ?? '', counts: {} };

  let cleanText = text;
  const counts: Record<string, number> = {};

  for (const tag of RETIRED_DISPATCH_TAGS) {
    const { block, lone } = buildTagPatterns(tag);

    let n = 0;
    cleanText = cleanText.replace(block, () => {
      n++;
      return '';
    });
    // 落单开标记（未闭合）：只删标记本身
    cleanText = cleanText.replace(lone, () => {
      n++;
      return '';
    });

    if (n > 0) counts[tag] = n;
  }

  return { cleanText: cleanText.trim(), counts };
}
