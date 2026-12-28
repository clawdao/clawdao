/**
 * skills/fallback-only.ts —— 「**只能当兜底**」的技能清单（注入给模型时的口径）。
 *
 * ## 要解决的问题（2026-12 用户批注 #2 / #3 / #4）
 *
 * 用户原话：
 *
 * > 「`image-understanding` 不是技能，是模型标签，告诉程序该模型能理解图片。
 * >  看来，逻辑上把标签当技能了，错误。」
 * > 「改用密钥调用视觉模型才真正的走进大模型，这一步能否直接调用，而不是兜底，
 * >  1/2/3 其实都是给这条兜底的才对。」
 *
 * 事实区分（这一点必须写清楚，否则下一个人还会搞混）：
 *
 * | 名字 | 是什么 | 该走的路径 |
 * |---|---|---|
 * | 能力标签 `image-understanding`（`CAPABILITY_CATALOG` 的一项） | **模型能力标签**：告诉程序「这个模型能理解图片」 ⇒ 翻成模型输入模态 `input: ['text','image']`（web 侧 `catalog.modelInputFromCapabilities`） | **主路径**：图片直接进模型 |
 * | 技能 `clawdao/skills@image-understanding` / `@image-understander` | **真技能**：带 `scripts/`，要 `pip install` + 外部 API 密钥（Dashscope / OpenAI） | **兜底**：模型读不了图时才用 |
 *
 * 两者**同名不同物**，于是模型看到技能目录里那条 `image-understanding`
 * 描述（"Analyze images using ... Vision models"）时，会把**兜底手段**当成
 * **首选手段** —— 真机就出现了这条反向顺序：
 *
 * ```
 * read 读图（模型不支持 → 失败）
 *   → 找 image-understanding 技能（pip install requests）
 *   → 没装 Python（用户批注 3：这一条其实是对的 —— 确实没装）
 *   → 才想到用密钥直调外部视觉模型（用户批注 4：这才是应该最先进大模型的一步）
 * ```
 *
 * ## 修法（只改「注入给模型的清单」口径，不删用户技能）
 *
 * 对这类「需要外部脚本 + 外部密钥」的视觉技能，在**按需层**注入时追加一句
 * 「兜底专用」注记 ⇒ 模型不会把它当首选，也不需要 sed/删目录。
 *
 * ⚠️ 刻意**不**按「技能 id 列表 = 模型能力标签列表」做过滤：`image-understanding`
 *   既是标签名也是**真技能目录名**（`packages/web/src/skills/image-understanding/`
 *   有 `SKILL.md` + `scripts/`）。把同名的都从注入里剔掉 = 把用户真能用的兜底
 *   手段一起剔掉（本任务明令不许）。判据只能是「这个技能的正文是不是要外部
 *   脚本/密钥」，而 SKILL.md 里没有这一位元数据 ⇒ 只能由这张**策展表**承担。
 *
 * ⚠️ 与 `pi-chat-utils.VISION_CAPABILITY_PATCH` 同类：**策展表，不是逻辑**
 *   （global-dev-rules §1 禁的是关键逻辑硬编码）。新增同类技能 ⇒ 往表里加一行。
 *
 * @module server/skills/fallback-only
 */

/**
 * 「只能当兜底」的技能（按 **basename** 比较 ⇒ 同时匹配
 * `image-understanding` 与 `clawdao/skills@image-understanding` 两种写法）。
 */
export const FALLBACK_ONLY_SKILL_BASENAMES: readonly string[] = [
  'image-understanding',
  'image-understander',
];

/** 追加到「按需层」技能描述后的注记。 */
export const FALLBACK_ONLY_SKILL_NOTE =
  '⚠️ 本条目是**能力兜底**，不是主路径，也不是「模型能读图」这件事本身：'
  + '① 当前模型声明能读图（input 含 image）⇒ **直接看图**，不要调用本技能；'
  + '② 模型读不了图 ⇒ **先用已配置密钥的视觉模型直调**（一次调用，一步到位），不要先装环境；'
  + '③ 只有用户明确要求本地处理时才装/跑脚本，且**先**告诉用户要装什么。';

/** 取技能 id 的 basename（`clawdao/skills@image-understanding` → `image-understanding`）。 */
export function skillBasename(skillId: string): string {
  const trimmed = (skillId ?? '').trim();
  if (!trimmed) return '';
  const at = trimmed.lastIndexOf('@');
  const tail = at >= 0 ? trimmed.slice(at + 1) : trimmed;
  const slash = tail.lastIndexOf('/');
  return slash >= 0 ? tail.slice(slash + 1) : tail;
}

/** 这个技能是不是「只能当兜底」。 */
export function isFallbackOnlySkill(skillId: string): boolean {
  const base = skillBasename(skillId);
  return base.length > 0 && FALLBACK_ONLY_SKILL_BASENAMES.includes(base);
}

/**
 * 这个技能在本轮**要不要下发**给模型（批注 #2 的落点）。
 *
 * ## 为什么光靠「注记」不够
 *
 * 上一轮只给这两个技能追加了一句「兜底专用」注记（`withFallbackOnlyNote`）。
 * 真机证明那不够：**模型声明能读图时，清单里仍然摆着一个叫
 * `image-understanding` 的技能**，描述还是"Analyze images using … Vision
 * models" ⇒ 模型自然把它当成「看图的正规手段」⇒ 用户看到的就是
 * 「把一个模型能力标签当成了技能」（批注 #2）。
 *
 * ⇒ 现在：**模型声明能读图 ⇒ 这一类兜底技能根本不进清单**（模型不需要它，
 *   它只会误导）；
 *   模型确实读不了图 ⇒ **照旧下发**（用户明令不许删真能用的兜底手段），
 *   并附上 `FALLBACK_ONLY_SKILL_NOTE` 的正确顺序。
 *
 * ⚠️ 只影响**按需层自动注入**。用户自己勾选的能力（`capabilityIds`）与
 *   `load_skill` 仍能拿到它们（用户显式选择优先于启发式）。
 *
 * 纯函数（无 I/O），便于单测。
 */
export function shouldInjectSkill(
  skillId: string,
  opts: { modelReadsImages: boolean },
): boolean {
  if (!isFallbackOnlySkill(skillId)) return true;
  // 模型自己能读图 ⇒ 兜底技能反而有害（诱导模型去跑脚本）。
  return !opts.modelReadsImages;
}

/**
 * 给「按需层」技能描述追加兜底注记；非兜底技能原样返回。
 *
 * ⚠️ 只在 `shouldInjectSkill()` 放行之后才有意义（模型能读图时这一条
 * 本就不该被注入，注记也就无从追加）。
 * 纯函数（无 I/O），便于单测。
 */
export function withFallbackOnlyNote(
  skillId: string,
  description: string | undefined,
): string | undefined {
  if (!isFallbackOnlySkill(skillId)) return description;
  const base = (description ?? '').trim();
  return base ? `${base}\n${FALLBACK_ONLY_SKILL_NOTE}` : FALLBACK_ONLY_SKILL_NOTE;
}
