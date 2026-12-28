/**
 * image-fallback-plan.ts —— 「这一轮的图片**该怎么进模型**」的执行顺序（用户批注 #4）。
 *
 * ## 要解决的问题
 *
 * 用户原话（2026-12）：
 *
 * > 「改用密钥调用视觉模型才真正的走进大模型，这一步能否**直接调用**，
 * >  而不是兜底，1/2/3 其实都是给这条兜底的才对」
 *
 * 也就是说：**直调（已配置密钥的）视觉模型**才是真正有价值的动作，
 * 「换模型 / 装本地脚本 / 其它」都只是它不可用时的退路。
 *
 * 而真机当时跑出来的顺序是**反的**：
 *
 * ```
 * read 工具读图（模型声明 text-only ⇒ 返回「Current model does not support images」）
 *   → 找 image-understanding 技能 → pip install scripts（批注 2 / 3）
 *   → 没装 Python
 *   → 才想到用密钥直调外部视觉模型（批注 4：这一步本该最先做）
 * ```
 *
 * ## 本模块的定位
 *
 * **只有这一处**定义「顺序」。提示词里的措辞（`capability-warning.ts`
 * 的 `<system-warning>` 块）与代码里的分支（`pi-runtime.ts` 里对技能注入的
 * 取舍）都读同一个 plan ⇒ 不可能一边说「先直调」、一边又把脚本排在前面
 * （coding-standards §10 单一机制）。
 *
 * ⚠️ **零模型名 / 零 provider 名硬编码**（global-dev-rules §1）：
 *   「哪些视觉模型可用」由调用方按**真实配置**（`models.json` 里声明含
 *   image 且 provider 有密钥）传进来，本模块只按**能力**排序。
 *
 * ⚠️ 只做**规划**，不发起网络请求：真正「调视觉模型」这一步仍由模型用
 *   技能/工具执行（ClawDao 侧不替它花钱）。见 plan 文档的「未做项」。
 *
 * @module server/image-fallback-plan
 */

/** 一条可执行的步骤种类。 */
export type ImageHandlingStepKind =
  /** 模型自己就能读图 ⇒ 图片直接进上下文（**唯一的主路径**）。 */
  | 'direct'
  /** 用**已配置密钥**的视觉模型直调（兜底第一名）。 */
  | 'external-vision-model'
  /** 换一个声明能读图的模型（免安装、免外部调用）。 */
  | 'switch-model'
  /** 装/跑本地脚本（**最后一步**，且必须先告诉用户要装什么）。 */
  | 'local-script';

/** 规划出的一步。`text` 是给人/模型看的一句话。 */
export interface ImageHandlingStep {
  kind: ImageHandlingStepKind;
  text: string;
}

/** 本轮图片处理计划。 */
export interface ImageHandlingPlan {
  /** 模型是否声明能读图（`input` 含 `image`）。 */
  modelReadsImages: boolean;
  /** 按**执行顺序**排列的步骤；`modelReadsImages` 时只有 `direct` 一步。 */
  steps: ImageHandlingStep[];
}

/** 一个「已配置、且声明能读图」的模型（调用方从 models.json 取）。 */
export interface ConfiguredVisionModel {
  provider: string;
  id: string;
}

/** 提示词里最多列出几个候选（够模型直接挑一个，又不至于把块撑长）。 */
const MAX_LISTED_VISION_MODELS = 3;

function describeVisionModels(models: readonly ConfiguredVisionModel[]): string {
  return models
    .slice(0, MAX_LISTED_VISION_MODELS)
    .map((m) => `${m.provider}/${m.id}`)
    .join('、');
}

/**
 * 算出本轮的执行顺序。纯函数（无 I/O、无时钟、无环境变量）。
 *
 * ### 顺序（用户批注 #4 定稿）
 *
 * 1. 模型能读图 ⇒ **只有** `direct`（图片直喂模型，不经过任何技能）。
 * 2. 模型读不了图 ⇒
 *    ① `external-vision-model`（已配置密钥的视觉模型直调 —— 一步到位）
 *    ② `switch-model`（换一个声明能读图的模型）
 *    ③ `local-script`（装本地脚本；**永远最后**）
 *
 * 若一个已配置的视觉模型都没有，①仍然保留（措辞改成「先配一个视觉模型」），
 * 因为「配置 + 直调」仍然比「装 Python 脚本」便宜得多。
 */
export function resolveImageHandlingPlan(opts: {
  modelReadsImages: boolean;
  visionModels?: readonly ConfiguredVisionModel[];
}): ImageHandlingPlan {
  if (opts.modelReadsImages) {
    return {
      modelReadsImages: true,
      steps: [{ kind: 'direct', text: '图片直接进上下文 —— 直接看图，不要调用任何视觉技能、不要装环境。' }],
    };
  }
  const models = opts.visionModels ?? [];
  const externalText = models.length
    ? `用**已配置密钥**且**声明能读图**的视觉模型直接读图（一次调用即可，一步到位）。可选：${describeVisionModels(models)}。`
      + `若某个回报“不支持图片”（声明元数据可能会错），就换下一个，**不要**因此转去装环境。`
    : '用**已配置密钥**的视觉模型直接读图（一次调用即可，一步到位）。若还没有配置，先在「设置 → 模型」里加一个声明能读图的模型并填好密钥。';
  return {
    modelReadsImages: false,
    steps: [
      { kind: 'external-vision-model', text: externalText },
      { kind: 'switch-model', text: '换一个声明支持图片输入（input 含 image）的模型，图片就能直接进上下文。' },
      {
        kind: 'local-script',
        text: '只有在用户明确要求本地处理时才装/跑脚本环境 —— 且**先**告诉用户要装什么（例如 Python 与依赖）。',
      },
    ],
  };
}

/** 把计划渲染成有序列表（`1. …` / `2. …`），尾部自带换行。 */
export function formatImageHandlingPlan(plan: ImageHandlingPlan, indent = '  '): string {
  return plan.steps.map((s, i) => `${indent}${i + 1}. ${s.text}\n`).join('');
}
