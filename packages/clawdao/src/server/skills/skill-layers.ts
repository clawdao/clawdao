/**
 * skill-layers —— **恒定层 / 按需层** 的技能分层（侧写侧）。
 *
 * ⭐ v1.0.32 / plan 071 —— 修「真机 system prompt 里 skills 段占 96K（88%）」。
 *
 * ## 形态（074/075 的设计搬进侧写）
 *
 * | 层 | 内容 | 放哪 | 成本 |
 * |---|---|---|---|
 * | **恒定层** | 全部技能的**名字**（不含描述、不含路径） | system prompt（缓存前缀内） | 258 条 ≈ **30,296 字符**（vs 原 122,292，-75%） |
 * | **按需层** | 本轮**意图命中**的技能：完整描述 + SKILL.md 路径 | 每轮 prompt **尾部** | 每轮 +2~3K（未缓存） |
 * | **兜底** | `load_skill` 工具 | 工具调用 | 按名取任意技能全文 |
 *
 * ## 为什么恒定层只留名字
 *
 * 真机实测（2026-10-25）：skills 段 **96,004 字符 / 258 条**（平均 370/条），
 * 而其中 **244 条是 ClawDao 自带的大技能库**（`packages/web/src/skills/**`）。
 * ⇒ 整段塞进 system prompt ⇒ 每轮都白送（且技能库一变就整块缓存失效）。
 *
 * ⇒ 代价：模型看不到每个技能**做什么** ⇒ 必须靠**按需层**把本轮相关的补上。
 * ⇒ 这就是「召回率」要实测的原因（plan 071 §6 ④ 的判据链）。
 *
 * ## ⭐⭐ fix-41：本文件是**按需层预筛器的唯一实现**（镜像实现已删除）
 *
 * ⚠️ **历史**：这份实现与 FE 侧 `packages/web/src/services/skills/skillRelevance.ts`
 *   是两份**各自漂移**的算法（FE 用整类意图 `KEYWORD_HINTS`，sidecar 用
 *   `EXACT_ALIASES` + IDF tags）⇒ 同一份技能目录、两种召回结果。
 *
 * ⭐ fix-41 的取舍（真实目录 + 真实中文意图集实测，28 条）：
 *
 * | 打分器 | 召回率 |
 * |---|---|
 * | FE 侧（`skillRelevance.ts`） | **17/28 = 60.7%** |
 * | sidecar 侧（本文件） | **27/28 = 96.4%** |
 *
 * ⇒ sidecar 这套是 FE 那套的**严格超集**（无一条「FE 命中而 sidecar 漏」）
 *   ⇒ **保留本文件作为唯一实现，删除 FE 镜像**（召回不降，反升）。
 *
 * ⚠️ 本次合并同时**补齐了 FE 有而本文件没有的信号**（别名族 + 整类意图），
 *   并把 `tags` / `category` 纳入 bigram 文本 ⇒ 唯一实现的能力 ≥ 两侧之和。
 *
 * ## 打分器为什么不用 LLM / embedding
 *
 * 预筛每轮都要跑，**不能自己再烧 token**（那就白省了）；
 * embedding 模型要下载、要维护、多一层失败点。
 * ⇒ 用**零依赖的确定性打分**：中文别名表 + id 词段 + 字符 bigram 重合度。
 *
 * @module server/skills/skill-layers
 */
import { SKILL_CATALOG } from './skill-catalog.generated';

/** 技能（SDK 发现结果的最小形状）。 */
export interface SkillLike {
  name: string;
  description?: string;
  filePath?: string;
  baseDir?: string;
  /**
   * ⭐ 构建期推断出的**中文标签**（'浏览器' / '文件' / '搜索' …）。
   *
   * ⭐⭐ **这是中文意图召回的关键**：SDK 发现出来的 description 大多是**英文**
   *   ⇒ 纯 bigram 对中文意图几乎无效（真机实测：用真实 251 条目录测中文意图，
   *   命中率极低）⇒ 必须有**中文语义层**。
   *
   * ⭐ 来源：`server/skills/skill-catalog.generated.ts`（与前端 `scannedSkills.ts`
   *   **同一份生成器产出** ⇒ 不会漂移）。
   */
  tags?: string[];
  /**
   * ⭐ 构建期分类（'browser' / 'file-system' / 'ai' …）。
   *
   * ⭐⭐ **整类意图路由**靠它（「浏览器」「定时任务」「表格」⇒ 一整类技能）。
   *   同源于生成目录 ⇒ 不另建索引。
   */
  category?: string;
}

/* ── 构建期目录 → id 的标签 / 分类映射 ─────────────────────────────── */

/**
 * ⭐ id → 中文标签（构建期生成目录）。
 *
 * ⚠️ **同时按「全名」和「短名」建索引**：
 *   SDK 发现出来的 `name` 取自 SKILL.md frontmatter（实测与生成目录的 `id` 同形，
 *   如 `clawdao/skills@frontend-design`），但用户/工具也可能用短名
 *   ⇒ 两份 key 都建 ⇒ 任何一侧都能查到标签。
 */
const TAGS_BY_ID: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, readonly string[]>();
  for (const s of SKILL_CATALOG) {
    m.set(s.id, s.tags ?? []);
    const at = s.id.indexOf('@');
    if (at >= 0) m.set(s.id.slice(at + 1), s.tags ?? []);
  }
  return m;
})();

/** id → 分类（同源于生成目录）。 */
const CATEGORY_BY_ID: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const s of SKILL_CATALOG) {
    m.set(s.id, s.category);
    const at = s.id.indexOf('@');
    if (at >= 0) m.set(s.id.slice(at + 1), s.category);
  }
  return m;
})();

/**
 * ⭐ 取一个技能的**中文标签**（构建期目录里没有 ⇒ 空数组）。
 *
 * ⚠️ SDK 发现出来的技能**没有 tags**（`{name, description, filePath, baseDir}`）
 *   ⇒ 中文召回会整体失效（这正是 fix-41 修的「sidecar 按需层真机命中 0 次」
 *   的两个原因之一）⇒ **必须**在这里补上。
 */
export function tagsForSkillId(id: string): readonly string[] {
  return TAGS_BY_ID.get(id) ?? [];
}

/** 取一个技能的**分类**（构建期目录里没有 ⇒ 空串）。 */
export function categoryForSkillId(id: string): string {
  return CATEGORY_BY_ID.get(id) ?? '';
}

/**
 * ⭐⭐ 决定「哪一份技能清单是权威的」。
 *
 * ## 背景（fix-41 挖出来的根因）
 *
 * SDK 的 `resourceLoader.getSkills()` 返回的是 **`skillsOverride` 收窄之后**的副本
 * （`resource-loader.js`：`this.skills = resolvedSkills.skills`）⇒ 真机上
 * 那份副本**只剩「用户自建技能」0~3 条**。
 *
 * ⇒ 若用它覆盖 `trimSkillDescriptions` 捕获的**完整清单**：
 *   - 按需层对着近乎空的目录打分 ⇒ **真机命中 0 次**；
 *   - `load_skill` 也只能取到那几条 ⇒ 内置技能库（185 条）形同虚设。
 *
 * ## 规则
 *
 * **完整清单优先**；只有它为空（收窄钩子没跑到）才用兜底。
 * ⇒ **永不缩小**（收窄副本永远不能盖掉完整清单）。
 *
 * @param captured `trimSkillDescriptions` 捕获的完整清单
 * @param fallback 收窄后的副本（仅在 captured 为空时使用）
 */
export function pickAuthoritativeSkillCatalog<T>(
  captured: readonly T[],
  fallback: readonly T[],
): T[] {
  return captured.length > 0 ? [...captured] : [...fallback];
}

/** id 词段 → 中文别名（覆盖「用户说的词压根没出现在技能里」的主场景）。 */
/**
 * ⭐⭐ **精确别名表**（EXACT）：某个中文说法**基本只指向一个能力** ⇒ 权重高。
 *
 * ⚠️ 这张表是**中文召回的主力信号** —— 因为构建期推断出来的 tags 质量有限
 *   （实测：`wechat-article` 的 tags 是 ['图片','消息']，跟「公众号文章」毫无关系）。
 *
 * ⭐⭐ 为什么必须和「族级别名」分开：
 *   - '文件' / '文档' / '浏览器' 这类词**一族技能都沾** ⇒ 权重必须低，
 *     否则它们会**霸榜**（实测：泛别名权重高时召回只有 71%）。
 *   - '公众号' / '润色' / '调研' 这类词**指向一个能力** ⇒ 权重必须高。
 */
const EXACT_ALIASES: ReadonlyArray<{ token: RegExp; alias: readonly string[] }> = [
  // ⭐ 中文动作词 → 英文 id 词段（把「用户说的话」翻译成「技能的 id 语言」）
  { token: /write/i, alias: ['写', '写入', '写到', '写进', '存到', '保存'] },
  { token: /read/i, alias: ['读', '读取', '读一下', '读读', '看看文件'] },
  { token: /edit/i, alias: ['改', '修改', '编辑', '改一下'] },
  { token: /delete/i, alias: ['删', '删除', '移除', '删掉'] },
  { token: /wechat|official/i, alias: ['公众号', '微信推文', '公众号文章'] },
  { token: /research|deep/i, alias: ['调研', '研究', '深度报告', '研究报告', '竞品分析', '行业分析'] },
  { token: /ocr|paddle/i, alias: ['识别', '文字提取', '图片转文字', '提取文字', '扫一下图'] },
  { token: /chinese|writing|copy/i, alias: ['润色', '中文表达', '标点', '排版文字'] },
  { token: /excel|xlsx|sheet/i, alias: ['表格', 'excel', '工作表', '单元格'] },
  { token: /subtitle|caption/i, alias: ['字幕'] },
  { token: /click/i, alias: ['点击', '点一下', '按按钮'] },
  { token: /image|generate-image|qwen/i, alias: ['出图', '生成图', '配图', '画一张', '生成一张'] },
  { token: /poster|design|canvas/i, alias: ['海报', '设计', '设计稿', '版式', '画布'] },
  { token: /video|seedance/i, alias: ['视频', '短视频', '生成视频'] },
  { token: /schedule|cron/i, alias: ['定时', '周期', '每天', '计划任务', '提醒我'] },
  { token: /memory|add-memory/i, alias: ['记忆', '记住', '记一下', '别忘', '备忘'] },
  { token: /publish/i, alias: ['发布', '上架', '发出去'] },
  { token: /translat/i, alias: ['翻译', '译成', '译文'] },
  { token: /scrape|crawl|apify/i, alias: ['抓取', '抓下来', '爬一下'] },
  { token: /screenshot/i, alias: ['截图', '截屏', '截个图', '拍图', '屏幕'] },
  { token: /navigate|open|browser/i, alias: ['网址', '打开页面', '打开这个网址', '访问', '链接'] },
  { token: /document|paddleocr-doc/i, alias: ['文档解析', '解析文档'] },
  { token: /infographic|chart|diagram/i, alias: ['图表', '出图', '信息图'] },
  { token: /music/i, alias: ['音乐', '背景音乐', 'bgm'] },
  { token: /git|github/i, alias: ['提交', '推送到', '推送', '仓库'] },
  { token: /pdf/i, alias: ['pdf 文件', '这个 pdf'] },
  // ⭐⭐ fix-41：以下三族是**从 FE 侧合并进来的**（FE 有、本文件原本没有）
  //   ⇒ 合并后唯一实现的能力 ≥ 两侧之和（实测召回不降）。
  { token: /todo/i, alias: ['待办', '待办事项', '任务清单'] },
  { token: /install|market/i, alias: ['安装', '卸载', '应用', '市场'] },
  { token: /download/i, alias: ['下载'] },
];

/**
 * ⭐ **族级别名表**（CATEGORY）：一个中文说法指向**一族**技能 ⇒ 权重低。
 *
 * ⚠️ 它们的唯一作用是「别让整族被完全漏掉」；绝不能压过精确信号。
 */
const CATEGORY_ALIASES: ReadonlyArray<{ token: RegExp; alias: readonly string[] }> = [
  { token: /file/i, alias: ['文件'] },
  { token: /doc|word/i, alias: ['文档'] },
  { token: /browser/i, alias: ['浏览器', '网页'] },
  { token: /pdf/i, alias: ['pdf'] },
  { token: /image|picture|photo/i, alias: ['图片', '图像', '照片'] },
  { token: /audio|voice|speech/i, alias: ['音频', '语音', '配音', '朗读'] },
  { token: /video/i, alias: ['视频', '影片'] },
  { token: /data|analytics/i, alias: ['数据', '分析'] },
  { token: /search/i, alias: ['搜索', '查找', '资料'] },
  { token: /code/i, alias: ['代码'] },
  { token: /build|deploy|release/i, alias: ['构建', '编译', '部署'] },
  { token: /message|mail|sms/i, alias: ['消息', '邮件', '短信'] },
];

/** 精确别名的权重（一个中文说法只指向一个能力 ⇒ 信号很强）。 */
const EXACT_ALIAS_WEIGHT = 8;
/** 族级别名的权重（一族技能都沾 ⇒ 信号很弱）。 */
const CATEGORY_ALIAS_WEIGHT = 1.5;

/** 归一化：小写 + 去标点 + 压空白。 */
function normalize(text: string): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/[\s　]+/g, ' ')
    .replace(/[，。！？、；：""''（）()【】\[\]{}<>《》…·~`!@#$%^&*_+=|\\/,.;:?-]/g, ' ')
    .trim();
}

/** 字符 bigram 集合（中文按字对，英文按 2 字母）。 */
function bigrams(text: string): Set<string> {
  const t = normalize(text).replace(/\s+/g, '');
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 交集大小（带归一，避免长描述天然占优）。 */
function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hit = 0;
  for (const x of a) if (b.has(x)) hit++;
  return hit / Math.sqrt(a.size * b.size);
}

/**
 * 参与 bigram 匹配的全部文本。
 *
 * ⭐⭐ fix-41：**并入 tags 与 category**（FE 侧那版有、这边原本没有）
 *   ⇒ 中文语义层不只靠别名表，描述里的中文标签也参与重合度计算。
 */
function semanticText(s: SkillLike): string {
  const tags = Array.isArray(s.tags) ? s.tags.join(' ') : '';
  const category = s.category ? ` ${s.category}` : '';
  return `${s.name} ${s.description ?? ''}${category} ${tags}`;
}

/**
 * ⭐⭐ **词的稀有度权重（IDF）**。
 *
 * ## 为什么需要
 *
 * 真机/真实目录实测：意图「把这个**内容**写进文件里」里，tags 含 '内容' 的技能
 * **一大片**（doc-coauthoring / docx / warm-needs-doc …）⇒ 若每个 tag 命中都 +3，
 * 它们**同分霸榜** ⇒ 真正的 `write-file` 被挤出前 6 ⇒ 召回率只有 71%。
 *
 * ⇒ 用 **IDF**（越常见的词权重越低）：
 *   - '内容' 出现在几十条技能里 ⇒ 权重低；
 *   - '公众号' / '浏览器' 出现在一两条 ⇒ 权重高。
 *
 * ⭐ 这与搜索引擎的 IDF 是同一个道理：**泛词不该主导排序**。
 */
export function buildTagIdf(pool: readonly SkillLike[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const s of pool) {
    for (const t of new Set((s.tags ?? []).map((x) => x.trim()).filter(Boolean))) {
      df.set(t, (df.get(t) ?? 0) + 1);
    }
  }
  const n = pool.length || 1;
  const idf = new Map<string, number>();
  for (const [tag, count] of df) {
    // log(1 + N/df)：df 越大（越常见）权重越低；只出现一次的 tag 权重最高。
    idf.set(tag, Math.log(1 + n / count));
  }
  return idf;
}

/**
 * ⭐ **词级中文命中**（IDF 加权，取**最强**的一个 tag 而不是累加）。
 *
 * ⚠️ 为什么不能用 bigram 做这件事：'浏览器' 与 '打开这个网址' **没有共同二字组**
 *   ⇒ bigram 恒为 0 ⇒ 中文意图召回不了 ⇒ 必须做**子串包含**判断。
 *
 * ⚠️ 为什么**不累加**多个 tag：意图里的一个泛词（'内容'）会同时点亮一大批技能
 *   ⇒ 累加 ⇒ 泛词技能霸榜 ⇒ 真正的目标被挤出 topN（实测召回 71%）。
 */
export function tagHitScore(
  normIntent: string,
  tags: readonly string[] | undefined,
  idf?: Map<string, number>,
): number {
  if (!tags || tags.length === 0) return 0;
  let best = 0;
  for (const raw of tags) {
    const t = raw.trim();
    if (t.length < 2) continue;
    if (!normIntent.includes(t)) continue;
    const weight = idf ? (idf.get(t) ?? 1) : 1;
    // ⭐ **泛 tag 封顶**：太常见的词（'文件'/'文档'/'内容'，df 几十 ⇒ idf < 1.5）
    //   几乎不携带区分度 ⇒ 最多给一点点分，否则它们会霸榜。
    const capped = weight < 1.5 ? 0.3 : weight;
    const s = 3 * capped;
    if (s > best) best = s;
  }
  return best;
}

/** 一个技能的匹配分数（0 = 不相关）。 */
export function scoreSkill(
  intent: string,
  skill: SkillLike,
  idf?: Map<string, number>,
): number {
  const norm = normalize(intent ?? '');
  if (!norm) return 0;
  let score = 0;

  // ⓪ 中文标签命中（**中文召回的主力信号**，IDF 加权）
  score += tagHitScore(norm, skill.tags, idf);

  // ① **精确别名**（EXACT）：'公众号' ⇒ 只可能是 wechat-article ⇒ 权重高
  for (const alias of EXACT_ALIASES) {
    if (!alias.token.test(skill.name)) continue;
    if (alias.alias.some((w) => norm.includes(w))) score += EXACT_ALIAS_WEIGHT;
  }
  // ①b **族级别名**（CATEGORY）：'文件' ⇒ 一族技能都沾 ⇒ 权重低（只防整族漏召）
  for (const alias of CATEGORY_ALIASES) {
    if (!alias.token.test(skill.name)) continue;
    if (alias.alias.some((w) => norm.includes(w))) score += CATEGORY_ALIAS_WEIGHT;
  }
  // ② id 直接出现在意图里（英文 id 最强信号）
  const id = skill.name.toLowerCase();
  if (id.length >= 3 && norm.includes(id)) score += 8;
  for (const part of id.split(/[-_./@]/)) {
    if (part.length >= 4 && norm.includes(part)) score += 2;
  }
  // ③ 字符 bigram 重合（中文主信号）
  score += overlap(bigrams(intent), bigrams(semanticText(skill))) * 3;
  return score;
}

/** 按需层最多带几个技能的完整说明（默认 8 —— 与 FE 旧实现的 `SKILL_DETAIL_TOP_N` 一致）。 */
export const SKILL_DETAIL_TOP_N = 8;

/** `selectRelevantSkills` 的可调参数。 */
export interface SelectRelevantOptions {
  /** 最多选几个（默认 `SKILL_DETAIL_TOP_N` = 8）。 */
  topN?: number;
  /** 命中分数下限（默认 1 ⇒ 光靠 bigram 噪声进不来）。 */
  minScore?: number;
  /**
   * ⭐ **要排除的技能 id**（用户显式禁用的那些）。
   *
   * ⚠️ 用户的「启用/禁用」是**偏好状态**，归前端（UI 状态）；
   *   「怎么召回」是**机制**，归侧写 ⇒ 前端把禁用清单随请求下发，
   *   侧写在这里排除 ⇒ **一份预筛器 + 一处排除口径**。
   */
  excludeIds?: readonly string[];
}

/**
 * 选出与当前意图最相关的技能。
 *
 * @param intent 用户这一轮说的话
 * @param skills 候选（**完整**清单）
 * @param options topN / minScore / excludeIds
 */
export function selectRelevantSkills(
  intent: string,
  skills: readonly SkillLike[],
  options: SelectRelevantOptions = {},
): SkillLike[] {
  if (!skills || skills.length === 0) return [];
  const norm = normalize(intent ?? '');
  if (!norm) return [];
  const topN = options.topN ?? SKILL_DETAIL_TOP_N;
  const minScore = options.minScore ?? 1;
  // ⭐ 排除清单按「短名」也认一份（前端可能传全名或短名）。
  const excluded = new Set<string>();
  for (const id of options.excludeIds ?? []) {
    excluded.add(id);
    const at = id.indexOf('@');
    if (at >= 0) excluded.add(id.slice(at + 1));
  }
  // ⭐ IDF：从**本次候选池**现算（每轮一次，N≈200 ⇒ 可忽略开销）
  const idf = buildTagIdf(skills);
  const scored: Array<{ skill: SkillLike; score: number }> = [];
  for (const skill of skills) {
    if (excluded.has(skill.name)) continue;
    const score = scoreSkill(intent, skill, idf);
    if (score > minScore) scored.push({ skill, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.skill.name < b.skill.name ? -1 : 1));
  return scored.slice(0, topN).map((s) => s.skill);
}

/**
 * ⭐⭐ fix-41：**按需层正文的构造已迁到 `shared/skill-detail-block.ts`**。
 *
 * ⚠️ 原因：块的**标题**必须与 web 侧读侧剥离器（`services/chat/injectedBlocks.ts`）
 *   引用**同一个常量** ⇒ 否则改一边不改另一边 ⇒ 块会漏进气泡
 *   （fix-41 的原始症状）。
 *
 * ⇒ 本文件**不再**提供块构造函数（避免第二份格式实现）。
 *   调用方：`server/pi-runtime.ts` 用 `buildSkillDetailBlock(...)`。
 */

/* ------------------------------------------------- 恒定层：哪些技能常驻 */

/**
 * ⭐ 判定一个技能是不是「**核心技能**」= 用户自己装 / 自己建的。
 *
 * **口径**（2026-10-25 拍板的可执行版本，替代「按高频分类」的模糊说法）：
 * - 路径在**用户技能根**下（`~/.clawdao/skills`、`~/.clawdao/config/skills`）
 *   ⇒ 用户明确要的能力 ⇒ **恒定层常驻**（名字 + 描述）。
 * - 其余（ClawDao 自带的大技能库、第三方技能）⇒ **不进恒定层**，
 *   靠**每轮按需层**（意图命中）+ `load_skill`（按名取全文）发现。
 *
 * ⭐ 为什么这样切：
 * - 真机 258 条里只有极少数是用户自己装的 ⇒ 恒定层立刻瘦到几十条；
 * - 而「用户明确要的能力」正是**最不该被藏起来**的那批。
 */
export function isCoreSkillPath(filePath: string | undefined, userSkillRoots: readonly string[]): boolean {
  if (!filePath) return false;
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const target = norm(filePath);
  return userSkillRoots.some((root) => {
    const r = norm(root);
    return r.length > 0 && target.startsWith(`${r}/`);
  });
}

/** 把清单切成「恒定层（核心）」与「按需层候选（其余）」。 */
export function partitionSkills(
  skills: readonly SkillLike[],
  userSkillRoots: readonly string[],
): { core: SkillLike[]; library: SkillLike[] } {
  const core: SkillLike[] = [];
  const library: SkillLike[] = [];
  for (const s of skills) {
    if (isCoreSkillPath(s.filePath, userSkillRoots)) core.push(s);
    else library.push(s);
  }
  return { core, library };
}
