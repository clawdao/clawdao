/**
 * measure-recall —— **A10 的真实召回率测量**（plan 071）。
 *
 * ## 为什么要有它
 *
 * ⚠️ 之前的 A10 取证用的是**自造夹具**（11 条技能 + 13 条意图）⇒ 13/13 是**自证**。
 * 换成**真实技能目录**（185 条）后中文意图命中明显下降 ⇒ 结论不成立。
 *
 * ⇒ 这里用**真实产物**（`skill-catalog.generated.ts`，与前端同一份生成逻辑）
 * + **真实中文意图集**测召回率。
 *
 * ## 口径（与 `skill-layers.ts` 同源，不复制打分逻辑）
 *
 * - 预筛参数：`topN=8`（= `SKILL_DETAIL_TOP_N`，与 `selectRelevantSkills` 默认值一致）；
 * - 「命中」= 期望技能出现在**本轮按需层**（前 8 名）；
 * - 每个意图**可以有多组期望**（例如「截图」对应 browser-screenshot / desktop-screenshot）⇒ 任一命中即算命中。
 *
 * ⭐ **目录里根本没有的能力**（如「语音转文字」「做游戏」）**不算召回失败**，
 *   而是**单列**成「目录缺该能力」⇒ 那是产品事实（要补能力），不是匹配器的锅。
 *
 * @module server/skills/measure-recall
 */

import { SKILL_CATALOG, type GeneratedSkill } from './skill-catalog.generated';
import { selectRelevantSkills, type SkillLike } from './skill-layers';

/** 一条真实意图 + 它期望命中的技能 id 片段（任一命中即算命中）。 */
export interface RecallCase {
  intent: string;
  /** 期望命中的技能 id 片段（子串匹配）。 */
  expect: string[];
  /**
   * ⭐ 该能力在**真实目录里不存在** ⇒ 不计入召回率分母
   * （记到 `missingCapability`，那是「要补能力」，不是「匹配器不行」）。
   */
  capabilityMissing?: boolean;
}

/**
 * ⭐ **真实中文意图集**（取自 ClawDao 的真实使用场景 + 真实技能目录）。
 *
 * ⚠️ **不许**为了提高数字而挑容易的 ⇒ 这批覆盖浏览器 / 文件 / 搜索 / 出图 / 设计 /
 *   视频 / 公众号 / 发布 / 定时 / 记忆 / 翻译 / PDF / 表格 / 图表 / GitHub / OCR …
 */
export const REAL_INTENTS: RecallCase[] = [
  { intent: '帮我打开这个网址看看里面写了什么', expect: ['browser-navigate', 'browser-open'] },
  { intent: '帮我截个图看看这个页面', expect: ['browser-screenshot', 'desktop-screenshot'] },
  { intent: '把这个网页的内容抓下来', expect: ['browser-get-content', 'apify-scraper'] },
  { intent: '点一下页面上的登录按钮', expect: ['browser-click'] },
  { intent: '读一下这个文件的内容', expect: ['read-file'] },
  { intent: '把这个内容写进文件里', expect: ['write-file'] },
  { intent: '改一下这个文件里的第三段', expect: ['edit-file'] },
  { intent: '把这个文件删掉', expect: ['delete-file'] },
  { intent: '帮我搜一下最新的行业资料', expect: ['news-search', 'search-hub-agents'] },
  { intent: '做一份深度调研报告', expect: ['baidu-deep-research'] },
  { intent: '生成一张产品海报图', expect: ['generate-image'] },
  { intent: '帮我设计一个画布版式', expect: ['canvas-design'] },
  { intent: '帮我写一段前端界面设计', expect: ['frontend-design'] },
  { intent: '生成一段短视频', expect: ['seedance-video'] },
  { intent: '写一篇公众号文章', expect: ['wechat-article'] },
  { intent: '把这篇稿子发布出去', expect: ['publish-agent'] },
  { intent: '记住这个，别忘了', expect: ['add-memory'] },
  { intent: '每天早上八点提醒我开会', expect: ['schedule-task'] },
  { intent: '把这张 PDF 翻译成中文', expect: ['translate-pdf'] },
  // ⚠️ 开源版移除了 Anthropic ARR 许可的文档技能（docx / pdf / pptx / xlsx）
  //    ⇒ 这几条对应的能力不在公开目录里，按 capabilityMissing 机制不计分。
  { intent: '帮我处理一下这个 PDF 文件', expect: ['pdf'], capabilityMissing: true },
  { intent: '写一个 Word 文档', expect: ['docx'], capabilityMissing: true },
  { intent: '把这个表格的数据汇总一下', expect: ['xlsx'], capabilityMissing: true },
  { intent: '分析一下这份数据，出个图表', expect: ['infographic', 'xlsx'] },
  { intent: '帮我找首背景音乐', expect: ['netease-music'] },
  { intent: '帮我把这个仓库的提交推上去', expect: ['github-automation', 'git'] },
  { intent: '把这张图片里的文字识别出来', expect: ['paddleocr', 'ocr'] },
  { intent: '帮我做一份内容研究报告', expect: ['content-research-writer'] },
  { intent: '帮我把这段文字润色一下', expect: ['chinese-writing', 'writing'] },
  // ⚠️ 下面两条：**真实目录里没有该能力** ⇒ 不计入召回率分母（记到 missingCapability）
  { intent: '把这段音频转成文字', expect: ['audio', 'speech'], capabilityMissing: true },
  { intent: '做一个小游戏', expect: ['game'], capabilityMissing: true },
];

/** 测量结果。 */
export interface RecallReport {
  catalogSize: number;
  total: number;
  scored: number;
  hit: number;
  rate: number;
  misses: Array<{ intent: string; expect: string[]; got: string[] }>;
  missingCapability: string[];
}

function toSkillLike(s: GeneratedSkill): SkillLike {
  return {
    name: s.id,
    description: s.description,
    tags: s.tags,
    category: s.category,
  };
}

/** 跑一次测量（可注入目录与意图集，便于单测）。 */
export function measureRecall(
  catalog: readonly GeneratedSkill[] = SKILL_CATALOG,
  cases: readonly RecallCase[] = REAL_INTENTS,
  topN = 8,
): RecallReport {
  const pool = catalog.map(toSkillLike);
  const misses: RecallReport['misses'] = [];
  const missingCapability: string[] = [];
  let hit = 0;
  let scored = 0;

  for (const c of cases) {
    const matched = selectRelevantSkills(c.intent, pool, { topN });
    const names = matched.map((m) => m.name);
    const ok = c.expect.some((e) => names.some((n) => n.toLowerCase().includes(e)));
    if (c.capabilityMissing) {
      if (!ok) missingCapability.push(c.intent);
      continue;
    }
    scored++;
    if (ok) hit++;
    else misses.push({ intent: c.intent, expect: c.expect, got: names.slice(0, topN) });
  }

  return {
    catalogSize: catalog.length,
    total: cases.length,
    scored,
    hit,
    rate: scored === 0 ? 0 : hit / scored,
    misses,
    missingCapability,
  };
}
