/**
 * promptTemplateData —— **提示词模板数据**（28 条 / 9 分类）。
 *
 * ⭐ v1.0.32 / plan 071 W4 —— 从 `PromptTemplatePicker.tsx` 里**拆出来**：
 * 数据（25 条模板）涨到 624 行 ⇒ 撞 `check-file-length` 的软门槛（500）
 * ⇒ 按仓库纪律（ChatBubble 当年同因被拆分）拆成「数据 / 组件」两个文件。
 *
 * 分类口径（用户 2026-10-25 定）：
 * 既有 5 类（writing / live / debug / role-play / polish）不动
 * + 新增 4 类（project 项目推进 / content 内容生产 / visual 视频图像 / publish 发布与复盘）。
 */

import {
  SKILL_CREATE_PROMPT,
  EMPLOYEE_CREATE_PROMPT,
  SKILL_CREATOR_SKILL_ID,
  EMPLOYEE_CREATOR_SKILL_ID,
} from '../../features/capabilities/aiCreateHandoff';

export type PromptCategory =
  | 'writing'
  | 'live'
  | 'debug'
  | 'role-play'
  | 'polish'
  // ⭐ v1.0.32 / plan 071 W4 —— 4 个新分类（用户 2026-10-25 拍板）。
  | 'project'
  | 'content'
  | 'visual'
  | 'publish';

export interface PromptTemplate {
  id: string;
  category: PromptCategory;
  title: string;
  description: string;
  /** Inserted into the chat input verbatim on pick. */
  prompt: string;
  /**
   * ⭐ 2026-11-29 批注：点模板时顺带选中的「能力」skill id。
   * 没有则不改现状（绝大多数模板不需要 skill）。
   */
  skillIds?: string[];
}


export const CATEGORY_LABELS: Record<PromptCategory, string> = {
  writing: '写作',
  live: '直播 / 短视频',
  debug: '调试 / Debug',
  'role-play': '角色扮演',
  polish: '润色 / 翻译',
  // ⭐ v1.0.32 / plan 071 W4 —— 4 个新分类（中文名由用户 2026-10-25 定）。
  project: '项目推进',
  content: '内容生产',
  visual: '视频图像',
  publish: '发布与复盘',
};

export const CATEGORY_ORDER: PromptCategory[] = [
  'writing',
  'live',
  'debug',
  'role-play',
  'polish',
  // ⭐ 新分类**追加在末尾** ⇒ 默认选中项仍是「写作」（`CATEGORY_ORDER[0]`）。
  'project',
  'content',
  'visual',
  'publish',
];
export const PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: 'tpl-write-blog',
    category: 'writing',
    title: '博客文章大纲',
    description: '基于主题生成结构清晰、可直接发布的博客大纲',
    prompt:
      '请帮我写一篇关于【{{topic}}】的博客文章大纲。\n' +
      '- 目标读者：{{audience}}\n' +
      '- 字数：约 {{length}} 字\n' +
      '- 风格：{{tone}}\n' +
      '- 输出格式：分章节标题 + 每节要点（3-5 条）',
  },
  {
    id: 'tpl-write-needs-article',
    // ⭐ v1.0.32 / plan 071 W4 —— 从「写作」移入「项目推进」（用户 2026-10-25 指定）。
    category: 'project',
    title: '撰写我的需求文章',
    description: '把一个模糊的想法，写成一篇讲清楚「给谁用、解决什么」的需求文章',
    prompt:
      '帮我写一篇需求文章，把我下面这个模糊的想法讲清楚。\n\n' +
      '我的想法：{{idea}}\n\n' +
      '动笔前先问我 2-3 个最关键的问题（比如主要给谁用、我最想解决哪件事），' +
      '我回答完你再动笔。',
  },
  {
    id: 'tpl-project-meta',
    // ⭐ v1.0.32 / plan 071 W4 —— 从「写作」移入「项目推进」（用户 2026-10-25 指定）。
    category: 'project',
    title: '给应用写简介和标签',
    description: '为新应用生成一段中文简介 + 关键词标签',
    prompt:
      '帮我给这个应用写一段简介和几个标签：\n\n' +
      '应用名称：{{name}}\n' +
      '它主要做：{{what_it_does}}\n\n' +
      '给我 2-3 句中文简介 + 1-5 个关键词标签。',
  },
  {
    id: 'tpl-install-project',
    category: 'debug',
    title: '安装一个 ClawDao 应用',
    description: '帮你在 ClawDao 里搜索并安装一个应用',
    prompt:
      '帮我在 ClawDao 里装一个应用。\n\n' +
      '我想装的是：{{app}}\n\n' +
      '先告诉我在哪能找得到、有没有这个名字，确认后再动手。',
  },
  {
    id: 'tpl-live-script',
    category: 'live',
    title: '直播脚本 / 口播稿',
    description: '生成带 hook / 卖点 / 行动号召的直播口播稿',
    prompt:
      '请帮我写一段直播带货/讲解口播稿：\n' +
      '产品：{{product}}\n' +
      '时长：约 {{minutes}} 分钟\n' +
      '观众：{{audience}}\n' +
      '包含：开场 hook + 产品 3 大卖点 + 限时优惠 + 行动号召',
  },
  {
    id: 'tpl-debug-error',
    category: 'debug',
    title: '报错诊断',
    description: '贴上报错信息，让 LLM 分析根因 + 修复建议',
    prompt:
      '我遇到一个 bug，请帮我定位根因并给出修复方案。\n\n' +
      '【现象】\n{{现象}}\n\n' +
      '【报错信息】\n```\n{{error}}\n```\n\n' +
      '【已尝试】\n{{尝试}}\n\n' +
      '【环境】{{env}}',
  },
  {
    id: 'tpl-role-persona',
    category: 'role-play',
    title: '设定角色 + 开场',
    description: '定义 AI 角色 / 性格 / 开场白，便于多轮对话',
    prompt:
      '请扮演【{{role}}】。\n' +
      '背景：{{background}}\n' +
      '性格：{{personality}}\n' +
      '说话风格：{{style}}\n' +
      '约束：{{constraints}}\n\n' +
      '用一段自我介绍开场，然后等我的输入。',
  },
  {
    id: 'tpl-polish-translate',
    category: 'polish',
    title: '润色短文 / 中英互译',
    description: '保持原意，提升表达；支持中→英 / 英→中',
    prompt:
      '请润色以下文本，保持原意，但让表达更{{tone}}。\n\n' +
      '【原文】\n{{text}}\n\n' +
      '【方向】{{direction}}',
  },

  // ── ⭐ v1.0.32 / plan 071 W4 —— 项目推进（3 条新增）────────────────
  {
    id: 'tpl-project-scan-next',
    category: 'project',
    title: '扫描项目并给出下一步',
    description: '读项目现状，给出可执行的下一步清单',
    prompt:
      '请扫描当前项目，告诉我下一步该做什么。\n\n' +
      '要求：\n' +
      '1. 先读 AGENTS.md / README 与目录结构，再看关键源码；\n' +
      '2. 输出**可执行**的下一步清单（每条：做什么 + 在哪个文件 + 怎么验收）；\n' +
      '3. 按「先做什么收益最大」排序，不要泛泛而谈；\n' +
      '4. 遇到需要我拍板的地方，单独列出来。',
  },
  {
    id: 'tpl-project-breakdown',
    category: 'project',
    title: '拆解为可执行任务清单',
    description: '把需求拆成带验收标准的任务',
    prompt:
      '请把下面这个需求拆解成可执行的任务清单。\n\n' +
      '【需求】{{requirement}}\n\n' +
      '每个任务要写清：\n' +
      '- 目标（做完之后什么变成真的）\n' +
      '- 涉及的文件 / 模块\n' +
      '- 验收标准（怎么算做完了）\n' +
      '- 依赖关系（哪些必须先做）\n' +
      '先列任务，不要直接开始改代码。',
  },
  {
    id: 'tpl-project-progress-review',
    category: 'project',
    title: '复盘当前进度与阻塞',
    description: '对照计划快照标出卡点与偏差',
    prompt:
      '请复盘当前项目的进度与阻塞。\n\n' +
      '1. 对照最近的计划快照 / 会话记录，列出**已完成**、**进行中**、**未开始**；\n' +
      '2. 标出偏离计划的地方与原因；\n' +
      '3. 列出真正的阻塞点（不是「还没做」而是「做不了」的那些），并给出绕过办法；\n' +
      '4. 最后给出「现在最该做的一件事」。',
  },
  {
    id: 'tpl-project-new-app',
    category: 'project',
    title: '开发新应用',
    description: '从想法到可运行首屏：澄清 → 立项 → 脚手架 → 跑起来',
    prompt:
      '我要开发一个新应用。\n\n' +
      '【应用名】{{app_name}}\n' +
      '【一句话目标】{{app_goal}}\n\n' +
      '请按四步走，每步做完再进下一步：\n' +
      '1. **需求澄清**：先问我 2-3 个最关键的问题（给谁用 / 解决什么 / 什么算成功）；\n' +
      '2. **立项**：给出技术栈、目录结构、数据模型与最小功能范围；\n' +
      '3. **脚手架**：把项目骨架真的建出来（目录 + 配置 + 依赖清单）；\n' +
      '4. **可运行首屏**：做出第一个能跑起来的界面，并告诉我怎么启动。\n' +
      '不要跳过第 1 步直接写代码。',
  },
  // ── ⭐ 用户 2026-11-29 批注：让 AI 创建技能 / 员工（归「项目推进」）──
  {
    id: 'tpl-project-create-skill',
    category: 'project',
    // ⭐ 2026-11-29 批注：名称按图上红字「创建技能」
    title: '创建技能',
    description: '用 skill-creator 生成一个新技能（对话里点「让AI帮我创建」也用这条）',
    prompt: SKILL_CREATE_PROMPT,
    skillIds: [SKILL_CREATOR_SKILL_ID],
  },
  {
    id: 'tpl-project-create-employee',
    category: 'project',
    // ⭐ 2026-11-29 批注：名称按图上红字「创建员工」
    title: '创建员工',
    description: '用 employee-creator 生成一个新数字员工（员工页「让AI帮我创建」也用这条）',
    prompt: EMPLOYEE_CREATE_PROMPT,
    skillIds: [EMPLOYEE_CREATOR_SKILL_ID],
  },
  // ── 版本发布（归「项目推进」；点模板顺带选中 version-release 技能）──
  {
    id: 'tpl-version-release',
    category: 'project',
    title: '版本发布',
    description: '把一个版本的变化写成两篇给人看的文字（更新说明 + 资讯文章），并配一张封面图',
    prompt:
      '帮我发布【{{软件名称}}】的 {{版本号}}。\n\n' +
      '动笔前先确认三件事，缺哪个就问我：项目路径、发布渠道（官网 / 应用商店 / 资讯站 / 公众号）、这次改动的素材在哪。\n' +
      '然后写两篇给用户看的文字：更新说明先一句话概括，再分 6~8 小节、每节 2~4 条，每条只答「以前什么样、现在什么样」；' +
      '资讯文章开头用一个具体的使用场景，不要从「本次更新包含」开始，末尾写清怎么升级。\n' +
      '两篇都只说用户能感觉到的结果，不写原因、机制、代码路径和字段名。\n' +
      '封面图用本地生图工具生成一张 16:9 的横图（图上不要生成文字），存到项目 outputs/ 下，插到文章最前面。\n' +
      '不许用绝对化的说法；确实要说「以前必现、现在好了」，先核实是哪个版本、哪个平台、什么条件下，写成能核对的说法。\n' +
      '没做完、没验证、需要我点头才能动的，用 ⚠️ 明写出来，不要算进「已修复」。',
    skillIds: ['version-release'],
  },

  // ── ⭐ 内容生产（5 条）──────────────────────────────────────────────
  {
    id: 'tpl-content-longform',
    category: 'content',
    title: '写一篇公众号长文',
    description: '长文结构 + 风格 + 标题候选',
    prompt:
      '请写一篇公众号长文。\n\n' +
      '【主题】{{topic}}\n' +
      '【读者画像】{{audience}}\n' +
      '【目标】{{goal}}\n\n' +
      '要求：\n' +
      '- 开头 3 行内给出「为什么值得读下去」；\n' +
      '- 结构清晰（分小节，每节一个论点 + 一个例子）；\n' +
      '- 给出 3 个标题候选（不同钩子类型）；\n' +
      '- 不要编造数据；需要数据的地方标注「待补」。',
  },
  {
    id: 'tpl-content-shortvideo-script',
    category: 'content',
    title: '写短视频口播脚本',
    description: '分镜 / 口播 / BGM / 字幕一次给全',
    prompt:
      '请写一条短视频口播脚本。\n\n' +
      '【主题】{{topic}}\n' +
      '【时长】{{duration}}\n' +
      '【平台】{{platform}}\n\n' +
      '按这四段输出：\n' +
      '1. **钩子**（前 3 秒，一句话）；\n' +
      '2. **正文**（分镜：画面 + 口播 + 字幕，每段 5-8 秒）；\n' +
      '3. **BGM 建议**（风格 + 节奏点）；\n' +
      '4. **行动号召**（结尾一句话）。',
  },
  {
    id: 'tpl-content-titles',
    category: 'content',
    title: '生成 10 个标题备选',
    description: '不同钩子类型各若干，选一个最稳',
    prompt:
      '请为下面这个主题生成 10 个标题备选。\n\n' +
      '【主题】{{topic}}\n' +
      '【平台】{{platform}}\n\n' +
      '覆盖这几类钩子：数字清单型 / 反常识型 / 提问型 / 收益型 / 悬念型（每类 2 个）。\n' +
      '每个标题后用一句话说明它为什么有效，最后挑**一个**你认为最稳的并说明理由。',
  },
  {
    id: 'tpl-content-research-report',
    category: 'content',
    title: '撰写调研报告',
    description: '多源取证 + 逐条标注来源，禁止无源断言',
    prompt:
      '请写一份调研报告。\n\n' +
      '【调研问题】{{question}}\n' +
      '【受众与用途】{{audience}}\n' +
      '【篇幅】{{length}}\n\n' +
      '要求：\n' +
      '1. 先把调研问题拆成 3-5 个子问题；\n' +
      '2. **多源取证**（≥3 个来源，优先一手资料），每条结论**标注来源**；\n' +
      '3. 区分「事实」与「推断」，推断要写明依据；\n' +
      '4. 查不到就写「未找到证据」，**不要编造**；\n' +
      '5. 结尾给结论 + 对该受众的行动建议。',
  },
  {
    id: 'tpl-content-topic-feature',
    category: 'content',
    title: '制作文章专题',
    description: '主题拆子题 → 每节成文 → 交叉引用 → 行动清单',
    prompt:
      '请做一个文章专题。\n\n' +
      '【主题】{{topic}}\n' +
      '【子题数】{{sections}}\n' +
      '【读者画像】{{audience}}\n\n' +
      '要求：\n' +
      '1. 先把主题拆成子题清单（给我确认后再写）；\n' +
      '2. 每个子题独立成节：节内要点 + 节末小结；\n' +
      '3. 节与节之间有过渡与**交叉引用**（相关处互相指路）；\n' +
      '4. 最后一节给「读完就能做的清单」。',
  },

  // ── ⭐ 视频图像（5 条）──────────────────────────────────────────────
  {
    id: 'tpl-visual-poster',
    category: 'visual',
    title: '生成产品海报',
    description: '主图 + 详情页成套，卖点前置',
    prompt:
      '请生成产品海报。\n\n' +
      '【产品】{{product}}\n' +
      '【卖点】{{selling_points}}\n' +
      '【平台/比例】{{platform}}\n' +
      '【风格】{{style}}\n\n' +
      '要求：\n' +
      '1. **真的调用出图工具**产出文件（不要只给文字描述）；\n' +
      '2. 主图与详情页成套，卖点前置，主图要有明确视觉焦点；\n' +
      '3. 画面里**不要**出现违禁词与价格承诺；\n' +
      '4. 交付时说明素材是否**可再编辑**（分层 / 源文件是否留存）；\n' +
      '5. 文案与合规请让「合规审核」同事过一遍。',
  },
  {
    id: 'tpl-visual-style-guide',
    category: 'visual',
    title: '统一系列视觉风格',
    description: '抽取 style-guide 并套用到整套素材',
    prompt:
      '请把下面这批素材统一成一套视觉风格。\n\n' +
      '【素材目录】{{assets}}\n' +
      '【参考风格】{{reference}}\n\n' +
      '要求：\n' +
      '1. 先从参考里抽一份 **style-guide**（配色 / 字体层级 / 构图语言 / 留白比例）给我确认；\n' +
      '2. 再按 style-guide 逐张处理，输出到统一目录；\n' +
      '3. 保持各图的**信息位一致**（标题位置、logo 位、安全区）；\n' +
      '4. 最后给一份对照表（原图 → 处理后 → 改了哪几处）。',
  },
  {
    id: 'tpl-visual-editability-check',
    category: 'visual',
    title: '检查素材可编辑性',
    description: 'A 生成的图能不能在 D 里继续改',
    prompt:
      '请检查这批素材的**可编辑性**。\n\n' +
      '【素材目录】{{assets}}\n' +
      '【要在哪个工具里继续编辑】{{editor}}\n\n' +
      '逐张回答：\n' +
      '1. 是不是**分层/带源文件**（能改字、改色、改布局）？\n' +
      '2. 如果只是一张合成图，哪些部分**改不动**？\n' +
      '3. 要让它可编辑，最省事的做法是什么（重新出图 / 保留分层 / 导出可编辑格式）？\n' +
      '4. 给一条结论：**这批素材能不能直接在目标工具里继续改**。',
  },
  {
    id: 'tpl-visual-live-room',
    category: 'visual',
    title: '生成直播间装修图',
    description: '横竖两版 + 场景分区 + 留话术位',
    prompt:
      '请生成直播间装修图。\n\n' +
      '【直播间类型】{{room_type}}\n' +
      '【主推品】{{product}}\n' +
      '【品牌色】{{brand_color}}\n' +
      '【平台/比例】{{platform}}\n\n' +
      '要求：\n' +
      '1. **横版 + 竖版两套**（各出一张）；\n' +
      '2. 场景分区：**主推品区 / 氛围区 / 福利位 / 数据位**，比例自定但要说明；\n' +
      '3. **预留话术位**（放贴片 / 关键词的位置，标注它在哪）；\n' +
      '4. 风格与已有品牌视觉一致；\n' +
      '5. 真的出图，并说明哪些区域是**可替换**的。',
  },
  {
    id: 'tpl-visual-shop-product',
    category: 'visual',
    title: '生成视频小店商品图',
    description: '主图/详情页成套 + 规格 + 合规提示',
    prompt:
      '请生成视频小店商品图。\n\n' +
      '【商品名】{{product}}\n' +
      '【卖点】{{selling_points}}\n' +
      '【规格】{{spec}}\n' +
      '【平台】{{platform}}\n\n' +
      '要求：\n' +
      '1. **主图 + 详情页成套**（详情页按「痛点 → 卖点 → 规格 → 场景 → 行动」分段）；\n' +
      '2. 卖点前置，规格信息清晰可读；\n' +
      '3. 画面与文案**不出现**违禁词、绝对化用语与效果承诺；\n' +
      '4. 真的出图，交付时列出每张图的用途（主图 / 详情第几屏）；\n' +
      '5. 合规部分请让「合规审核」同事复核后再上架。',
  },

  // ── ⭐ 发布与复盘（2 条）────────────────────────────────────────────
  {
    id: 'tpl-publish-calendar',
    category: 'publish',
    title: '排一周内容日历',
    description: '按渠道拆分发计划',
    prompt:
      '请排一周内容日历。\n\n' +
      '【主题/目标】{{goal}}\n' +
      '【渠道】{{channels}}\n' +
      '【可用素材】{{assets}}\n\n' +
      '输出一张表：日期 | 渠道 | 内容主题 | 素材来源 | 负责人 | 状态。\n' +
      '要求：\n' +
      '- 同一天不要排超过 1 条**重头内容**（轻量内容可叠加）；\n' +
      '- 素材不足的格子标「缺素材」并写清缺什么；\n' +
      '- 最后列出本周**最关键的一条**并说明理由。',
  },
  {
    id: 'tpl-publish-compliance',
    category: 'publish',
    title: '检查平台合规红线',
    description: '对照平台类目红线逐条扫，按语义判（不是关键词匹配）',
    prompt:
      '请做一次发布前的合规审校。\n\n' +
      '【要发布的内容】{{content}}\n' +
      '【目标平台/类目】{{platform}}\n\n' +
      '要求：\n' +
      '1. 逐条对照目标平台的**类目红线**审，**按语义判**（不要只做关键词匹配）；\n' +
      '2. 命中风险时给出**具体改写建议**（改哪句、改成什么），不要只说「不合规」；\n' +
      '3. 单独标出「表述上像违规但实际没问题」的项，避免误伤；\n' +
      '4. 核对事实与数据来源，标注每条的出处；\n' +
      '5. 输出三段：**必须改** / **建议改** / **可以通过**。\n' +
      '说明：你只审不改，改写由上游同事负责。',
  },
  {
    id: 'tpl-publish-weekly-review',
    category: 'publish',
    title: '生成本周数据复盘',
    description: '指标 + 结论 + 下周动作',
    prompt:
      '请生成本周数据复盘。\n\n' +
      '【数据来源】{{data}}\n' +
      '【对比周期】{{baseline}}\n\n' +
      '按三段输出：\n' +
      '1. **指标**：曝光 / 点击 / 转化 / 留存等（没数据就写「无数据」，**不要编**）；\n' +
      '2. **结论**：哪几件事造成了变化（区分相关与因果）；\n' +
      '3. **下周动作**：3 条可执行的动作，每条写清负责人与验收标准。\n' +
      '最后标出**最需要立刻处理**的一个异常。',
  },
];
