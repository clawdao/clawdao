/**
 * shared/skill-detail-block.ts — v1.0.33 / fix-41：**按需层技能块的唯一格式与标记**
 *
 * ## 为什么它存在（fix-41 的核心问题）
 *
 * fix-41 之前，「按需层」（本轮命中技能的完整说明）有**两套实现**：
 *
 * | | 位置 | 标记 | 状态 |
 * |---|---|---|---|
 * | FE 侧 | `services/skills/skillCatalogInjection.ts` | `## 本轮相关技能详解` | 真机命中 47/958 条 |
 * | sidecar 侧 | `server/skills/skill-layers.ts` | `[本轮相关技能]` | 真机命中 **0** 条 |
 *
 * ⭐ 两套**不是镜像**而是**各自漂移的算法**（FE 用 `KEYWORD_HINTS` 整类意图表，
 *   sidecar 用 `EXACT_ALIASES` + IDF tags）⇒ 同一份技能目录、两种召回结果。
 *
 * ⇒ fix-41 把按需层**收敛成一条**（sidecar 侧注入，FE 侧注入点删除），
 *   而**块格式与标记**必须让两侧都能引用同一个常量 ⇒ 住在 `shared/`。
 *
 * ## 为什么是 `shared/` 而不是某一侧
 *
 * ⭐ 本仓已有先例（plan 077）：`shared/exec-summary.ts`（人话层）就是
 *   「web 与 CLI 共用一份实现」的落点 —— 纯 TS / 零 DOM / 零 Bun API。
 *
 * ⚠️ 本模块**必须**保持纯函数（不碰 DOM、不碰 Bun API）⇒ web（浏览器）
 *   与 sidecar（Bun/Node）都能 import ⇒ 不可能漂移。
 *
 * ## 为什么「标记」也要共享
 *
 * 读侧剥离器（web `services/chat/injectedBlocks.ts`）要靠标记认出
 * 「尾部注入块」并把它从用户气泡里剥掉。
 * ⇒ 若标记在两边各写一份，改一边不改另一边 ⇒ **块会漏进气泡**
 *   （这正是 fix-41 要修的 bug）⇒ 标记必须是**同一个常量**。
 *
 * @module shared/skill-detail-block
 */

/**
 * ⭐ 按需层技能块的标题（**唯一真值**）。
 *
 * ⚠️ 改这里等于同时改：sidecar 的注入块、web 的剥离器、
 *   以及 web 恒定层提示词里那句「技能详解」段的措辞 ⇒ 三处一起动。
 */
export const SKILL_DETAIL_BLOCK_TITLE = '## 本轮相关技能详解';

/**
 * ⭐ 「用户为本轮消息显式选择了以下能力」块的标题（唯一真值）。
 *
 * ⚠️ 生产方是 sidecar（`buildSelectedSkillsBlock`），消费方是 web 的读侧
 *   剥离器 ⇒ 跨包 ⇒ 必须住在 `shared/`（否则又是一份会漂移的字面量）。
 */
export const SELECTED_SKILLS_BLOCK_TITLE = '[本轮指定能力]';

/** 一条待注入的技能说明。 */
export interface SkillDetailEntry {
  /** 技能 id（与恒定层清单里的 id 同形）。 */
  id: string;
  /** 完整说明（frontmatter 的 description）。 */
  description: string;
  /** SKILL.md 路径（可选）—— 给了模型就能直接 read 原文。 */
  path?: string;
}

/**
 * ⭐ 构造按需层正文。
 *
 * ⚠️ **格式是契约**：读侧剥离器靠 `SKILL_DETAIL_BLOCK_TITLE` 之后的
 *   `'\n\n### '` 认出「这确实是一个注入块、不是用户正文里恰好写了同样的字」。
 *   ⇒ 改格式必须同步改剥离器的探针，否则**剥离会静默失效**（bug 复现）。
 *
 * @param entries 本轮命中的技能（按相关性降序）
 * @returns 追加到每轮 prompt 尾部的文本；没有命中时返回空串
 */
export function buildSkillDetailBlock(entries: readonly SkillDetailEntry[]): string {
  if (!entries || entries.length === 0) return '';
  const lines: string[] = [SKILL_DETAIL_BLOCK_TITLE, ''];
  let wrote = 0;
  for (const e of entries) {
    if (!e || !e.id) continue;
    lines.push(`### ${e.id}`);
    lines.push(e.description ?? '');
    // ⭐ 给了路径就一并给 —— 模型可以直接 read 原文（恒定层之外的兜底）。
    if (e.path) lines.push(`路径：${e.path}`);
    lines.push('');
    wrote++;
  }
  return wrote > 0 ? lines.join('\n') : '';
}
