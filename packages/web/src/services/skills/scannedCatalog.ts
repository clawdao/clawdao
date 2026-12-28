/**
 * scannedCatalog.ts — 基于 src/skills/ 扫描结果的技能目录（Catalog）构建器
 *
 * 负责把 SCANNED_SKILLS（由 scripts/generate-skill-catalog.ts 扫描 SKILL.md 生成的数组）
 * 转成可注入 LLM 系统提示词的 Markdown 文本。
 *
 * 设计要点：
 * 1. 不再依赖任何历史硬编码数组；唯一数据源是 SCANNED_SKILLS
 * 2. 支持传入过滤后的技能列表（SkillService.init() 后只导出 enabled 技能）
 * 3. 分类可由调用方注入（用于显示中文/英文标签）
 *
 * v1.0.33 / plan 075 W3 —— browser 类技能（browser-*）的工具名：
 *   以前这里有一张「browser-* → mcp__playwright__*」映射表，
 *   用来纠正 SKILL.md frontmatter 里写错的旧工具名（`browser_open`）。
 *   现在**直接把 11 个 browser 技能的 frontmatter 改对**
 *   （`tool-name: mcp__playwright__playwright_navigate` 等）
 *   ⇒ 映射表成了重复真值，已删除。
 */

import type { Skill } from './skills';
import { SCANNED_SKILLS } from './scannedSkills';

const DEFAULT_CATEGORY_EMOJI: Record<string, string> = {
  'file-system': '📁',
  'browser': '🌐',
  'ai': '🤖',
  'developer': '🛠️',
  'productivity': '⚡',
  'communication': '💬',
  'memory': '🧠',
  'mcp': '🔌',
  'scheduled-tasks': '⏰',
  'desktop': '🖥️',
  'plan': '📋',
  'im-channel': '💬',
  'system': '⚙️',
  'agent-package': '🤖',
  'skills-management': '🧩',
  'development': '💻',
  'user-profile': '👤',
  'platform': '🌍',
  'web-search': '🔍',
  'web': '🌐',
  'skill-store': '🏪',
  'persona': '🎭',
  'uncategorized': '📦',
};

const DEFAULT_CATEGORY_NAMES: Record<string, string> = {
  'file-system': '文件系统',
  'browser': '浏览器',
  'ai': 'AI 能力',
  'developer': '开发者工具',
  'productivity': '效率工具',
  'communication': '通讯',
  'memory': '记忆',
  'mcp': 'MCP 工具',
  'scheduled-tasks': '定时任务',
  'desktop': '桌面操作',
  'plan': '计划',
  'im-channel': '即时通讯',
  'system': '系统',
  'agent-package': 'Agent',
  'skills-management': '技能管理',
  'development': '开发',
  'user-profile': '用户档案',
  'platform': '平台',
  'web-search': '网络搜索',
  'web': 'Web',
  'skill-store': '技能市场',
  'persona': '角色',
  'uncategorized': '其他',
};

/**
 * ⭐ v1.0.33 / plan 075 W3 —— browser 类的「实际 MCP 工具名」**已内聚回技能文档**。
 *
 * ## 背景
 *
 * v1.0.27-pi 引入时，这里有一张 `BROWSER_SKILL_TO_MCP_TOOL` 映射表
 * （browser-navigate → `mcp__playwright__playwright_navigate` …），
 * 用来纠正**技能文档里写错的旧工具名**（`tool-name: browser_navigate`）。
 *
 * ## 为什么不留这张表（重复真值）
 *
 * `tool-name` / `handler` 这两个 frontmatter 字段**全仓没有任何代码读取**
 * （grep 零命中）⇒ 它们**只是给 LLM 看的文档**。
 * ⇒ 那就**直接改对文档**（plan 075 W3 改了 11 个 browser 技能的 frontmatter），
 * 映射表就成了**同一件事的第二份真值** ⇒ 删掉。
 *
 * ⚠️ 代价：技能文档里的工具名必须**真的对**。已加守卫
 * （`scannedCatalogShort.test.ts`：browser 技能的 frontmatter 必须写真实 MCP 工具名）。
 */

/**
 * ⭐ v1.0.33 / plan 075 W5 —— **短 id**（去掉命名空间前缀）。
 *
 * ## 为什么
 *
 * 第三方技能的 id 带命名空间：`clawdao/skills@baidu-deep-research`、
 * `obra/superpowers@finishing-a-development-branch`。
 * 实测：**76 个技能**共用 `clawdao/skills@` 前缀 ⇒ 恒定层里光前缀就
 * 占 **1,140 字符（id 清单的 19%）** —— 纯噪音。
 *
 * ## 为什么零召回损失
 *
 * 前缀对 LLM 也没有信息量（`clawdao/skills@` 对每个第三方技能都一样），
 * 而 **`load_skill` 走前缀匹配** ⇒ 短 id 同样能命中唯一技能
 * （实测：短名无重复、互不为前缀 ⇒ 匹配无歧义）。
 *
 * ⇒ 恒定层用短 id，`load_skill` 同时接受「原名」与「短名」。
 */
export function shortSkillId(id: string): string {
  const at = id.indexOf('@');
  return at >= 0 ? id.slice(at + 1) : id;
}

export interface CatalogOptions {
  /** 分类中文名覆盖 */
  categoryNames?: Record<string, string>;
  /** 分类 emoji 覆盖 */
  categoryEmoji?: Record<string, string>;
  /** 是否在标题前加 emoji */
  showEmoji?: boolean;
}

/**
 * 构建**完整**技能目录（Markdown 格式）。
 *
 * ⚠️⚠️ **不要用于 LLM 提示词。**
 *
 * 实测（W0，`docs/plans/v1/v1.0.33/074-baseline.md`）：全量渲染 **48,205 字符**
 * （185 条）= CEO system prompt（P50 56,110）的 **86%** ⇒ 每轮白送 ~12,000 token，
 * 而且它在 system prompt 里 ⇒ 上下文裁剪裁不到它。
 *
 * ⇒ LLM 提示词请走 `services/skills/skillCatalogInjection.ts`
 *   （恒定层 id 清单 + 按需层 + sidecar 的 `load_skill` 工具）。
 *
 * 本函数保留的**唯一**理由：作为「恒定层省了多少」的对照基线
 * （`scannedCatalogShort.test.ts` 的体积断言拿它当分母）。
 *
 * @param skills 候选技能列表；不传则使用 SCANNED_SKILLS 全量
 */
export function buildSkillCatalog(
  skills?: Skill[],
  options: CatalogOptions = {}
): string {
  const pool = skills && skills.length > 0 ? skills : SCANNED_SKILLS;
  const categoryEmoji = { ...DEFAULT_CATEGORY_EMOJI, ...(options.categoryEmoji || {}) };
  const categoryNames = { ...DEFAULT_CATEGORY_NAMES, ...(options.categoryNames || {}) };
  const showEmoji = options.showEmoji !== false;

  // 按分类分组
  const grouped: Record<string, Skill[]> = {};
  for (const skill of pool) {
    const cat = skill.category || 'uncategorized';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push(skill);
  }

  const lines: string[] = [
    '## 可用技能 (Skills)',
    '',
    '以下是你可以使用的系统技能。当用户的需求匹配某个技能时，你应该使用对应的能力。',
    '',
  ];

  for (const [catId, catSkills] of Object.entries(grouped)) {
    const emoji = showEmoji ? categoryEmoji[catId] || '📦' : '';
    const catName = categoryNames[catId] || catId;
    lines.push(`### ${emoji} ${catName}`.trim());
    lines.push('');
    for (const skill of catSkills) {
      lines.push(`- **${skill.id}**: ${skill.description}`);
      // ⭐ v1.0.33 / plan 075 W3：不再追加 browser 工具名标注 ——
      //   技能文档自己的 frontmatter 已写真实工具名（根因修复），
      //   这里再写一遍就是重复真值。
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('');
  lines.push('> 使用提示：当你需要执行某项任务时，先从以上技能中找匹配的能力。');
  lines.push('> 定时/周期任务使用 scheduled-tasks 技能。');
  lines.push('> 搜索信息使用 web-search 技能。');
  lines.push('> 浏览器类技能（browser-*）由 playwright / chrome-devtools MCP server 暴露；实际工具名写在技能说明里（frontmatter 的 tool-name）。');

  return lines.join('\n');
}

// ⚠️ v1.0.33 / plan 074 W2：**已删除** `getSkillDescriptionMap()`。
//
// 它与 `SkillService.getSkillMap()` 是同一件事（id → 描述）⇒ 两份实现。
// 且 plan 074 的「按需层」直接用技能对象拿描述，不再需要这张表。
// ⇒ 保留 `SkillService.getSkillMap()` 一处即可（coding-standards §10）。

/**
 * v1.0.33 / plan 074 W2 —— **恒定层**：技能目录的紧凑版。
 *
 * ## 为什么需要
 *
 * W0 实测（`docs/plans/v1/v1.0.33/074-baseline.md`）：完整技能目录
 * **48,205 字符**（185 条），占 CEO system prompt（P50 56,110）的 **86%**
 * ⇒ 每轮白送 ~12,000 token，而且**裁不掉**（它在 system prompt 里，
 * 不在 messages 里 ⇒ plan 074 W1 的上下文裁剪管不到它）。
 *
 * ## 形态（实测对比，见 §W2 选型）
 *
 * | 形态 | 字符数 | 相对完整目录 |
 * |---|---|---|
 * | 完整目录（改前） | 48,205 | — |
 * | 逐条 + 60 字摘要 | 17,476 | -64% |
 * | 逐条 + 24 字摘要 | 10,837 | -78% |
 * | ⭐ **分类 + 每行 id 清单** | **5,051** | ⭐ **-89.5%** |
 *
 * ⇒ 默认走「分类 + 每行 id 清单」：id 本身自解释（`browser-navigate`、
 * `schedule-task`、`add-memory`），LLM 看得见**有哪些能力**；完整说明
 * 交给「按需层」与 `load_skill` 工具。
 *
 * ## 两条硬约束（别破坏）
 *
 * 1. **逐轮不变**：本函数的输出进 system prompt，而 system prompt 在 Pi
 *    SDK 里是**会话创建时钉死**的、且**进了会话指纹**
 *    （`pi-runtime.ts:sessionFingerprint(tools, cwd, systemPrompt, shellKey)`）。
 *    ⇒ 输出只要逐轮有变化，就会**每轮重建会话**（丢对话）⇒
 *    **必须按 id 排序、不含时间戳/计数等易变字段**。
 * 2. **只追加、不重排**（provider 前缀缓存）：恒定层永远在最前面。
 *
 * @param skills 候选技能列表；不传则用 SCANNED_SKILLS 全量
 * @param options.mode `'ids'`（默认，分类 + id 清单）| `'summary'`（逐条 + 摘要）
 */
export function buildSkillCatalogShort(
  skills?: Skill[],
  options: { mode?: 'ids' | 'summary'; summaryChars?: number } = {},
): string {
  // ⭐ 池语义：`undefined` = 「没传 ⇒ 用全量」；`[]` = 「显式一个都没有」
  //   （技能全被禁用时必须真的空，不能回落到全量 —— 否则用户禁用了技能，
  //    它照样出现在 LLM 面前）。
  const pool = skills === undefined ? SCANNED_SKILLS : skills;
  const mode = options.mode ?? 'ids';
  const summaryChars = options.summaryChars ?? 60;
  const categoryEmoji = DEFAULT_CATEGORY_EMOJI;
  const categoryNames = DEFAULT_CATEGORY_NAMES;

  // ⭐ 池为空 ⇒ 连表头都不给（技能全被禁用时，提示词里就不该有「可用技能」
  //   这一节 —— 否则 LLM 会去找一个根本不存在的技能）。
  if (pool.length === 0) return '';

  // ⭐ 按 id 排序 ⇒ 逐轮稳定（前缀缓存 + 会话指纹都靠它）。
  const sorted = [...pool].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const grouped = new Map<string, Skill[]>();
  for (const skill of sorted) {
    const cat = skill.category || 'uncategorized';
    const list = grouped.get(cat) ?? [];
    list.push(skill);
    grouped.set(cat, list);
  }

  const lines: string[] = [
    '## 可用技能 (Skills)',
    '',
    '以下是系统技能的 id 清单（按分类）。',
    '需要某个技能的完整说明时：',
    '- 若它出现在本轮消息末尾的「技能详解」段，直接按那段做；',
    '- 否则调用 `load_skill` 工具传入技能 id 取完整说明。',
    '',
  ];
  for (const catId of orderCategories(grouped.keys())) {
    const catSkills = grouped.get(catId)!;
    const emoji = categoryEmoji[catId] || '📦';
    const catName = categoryNames[catId] || catId;
    lines.push(`### ${emoji} ${catName}`.trim());
    if (mode === 'ids') {
      // ⭐ 用短 id（去掉命名空间前缀）——省 1,140 字符，零召回损失。
      lines.push(catSkills.map((s) => shortSkillId(s.id)).join(', '));
    } else {
      for (const skill of catSkills) {
        lines.push(`- **${skill.id}**: ${truncateSummary(skill.description, summaryChars)}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 分类的稳定顺序：**先按内置分类表里的顺序，未知分类排最后并按 id 排序**。
 *
 * ⭐ 为什么要固定顺序：分类顺序若跟着「谁先被遍历到」变，恒定层的内容
 * 就会逐轮漂移 ⇒ provider 前缀缓存失效 + 会话指纹变化 ⇒ 重建会话。
 * （技能**集合**变化本来就会变，但**顺序**不该随机。）
 */
function orderCategories(catIds: Iterable<string>): string[] {
  const known = Object.keys(DEFAULT_CATEGORY_NAMES);
  const knownRank = new Map(known.map((id, i) => [id, i]));
  return [...catIds].sort((a, b) => {
    const ra = knownRank.has(a) ? knownRank.get(a)! : known.length;
    const rb = knownRank.has(b) ? knownRank.get(b)! : known.length;
    if (ra !== rb) return ra - rb;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/**
 * ⭐⭐ v1.0.33 / fix-41 —— **按需层正文已迁到 `shared/skill-detail-block.ts`**。
 *
 * ⚠️ 原因：按需层的**标题**必须与 web 侧读侧剥离器
 *   （`services/chat/injectedBlocks.ts`）引用**同一个常量** ⇒ 否则改一边
 *   不改另一边 ⇒ 块会漏进气泡（fix-41 的原始症状）。
 *
 * ⇒ 本文件**不再**提供按需层正文构造（避免第二份格式实现）。
 *   生产方：`server/pi-runtime.ts` 用 `buildSkillDetailBlock(...)`。
 */

/** 摘要截断：按字符数硬切，超出部分用省略号收尾。 */
function truncateSummary(text: string, maxChars: number): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (maxChars <= 0) return t;
  if (t.length <= maxChars) return t;
  return `${t.slice(0, Math.max(1, maxChars - 1))}…`;
}
