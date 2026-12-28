/**
 * services/chat/onDemandInstructions.ts — v1.0.33 / plan 075 W1：**按需指令**
 *
 * ## 它解决什么
 *
 * 2026-10-21 实测：CEO system prompt 里除了技能目录，还常驻两块
 * **「按需指令」**：
 *
 * | 指令块 | 字符 | 什么时候才需要 |
 * |---|---:|---|
 * | `<<scheduled>>` 定时任务规范 | **2,034** | 只有用户要「定时/周期/每天…」时 |
 * | `memory_add` 记忆任务强制 | **1,755** | 只有用户说「记住/记一下/备忘…」时 |
 *
 * ⇒ **3,789 字符（占 system prompt 的 ~25%）在 99% 的轮次里是纯噪音**。
 *
 * ## 为什么放「每轮 prompt 尾部」而不是 system prompt
 *
 * ① system prompt 在 Pi SDK 里是**会话创建时钉死**且**进会话指纹**
 *    ⇒ 逐轮变它会每轮重建会话（丢对话）；
 * ② provider 的**前缀缓存**只认前缀 ⇒ 放尾部不影响命中；
 * ③ 与 074 W2 的「按需层（技能说明）」同一位置 ⇒ 机制统一，不新增第二套。
 *
 * ## ⭐ 匹配用「宽关键词」，不是精确匹配
 *
 * 宁可多给 2,034 字符，也**不能让「定时任务」功能失灵**（LLM 看不到标签规范
 * ⇒ 它就会去写 crontab / 直接说「已创建脚本」）。
 * ⇒ 关键词表刻意覆盖多种说法（含英文）。
 */

export type InstructionBlockId = 'scheduled' | 'memory';

/**
 * ⭐ 指令块的**标题**（唯一真值）。
 *
 * ⚠️ 为什么标题要单独导出：读侧剥离器（`services/chat/injectedBlocks.ts`）
 *   靠它认出「这条 user 消息尾部挂了系统注入块」⇒ **改标题必须同步改剥离器**，
 *   否则那块会漏进气泡（fix-41 的原始症状）。
 *   ⇒ 标题与正文都从这一处出 ⇒ 不可能漂移。
 *
 * ⭐ `INSTRUCTION_BLOCKS[x]` 的正文**必须以**对应标题开头
 *   （守卫 `injectedBlocks.test.ts` 会钉住这一条）。
 */
export const INSTRUCTION_BLOCK_TITLES: Record<InstructionBlockId, string> = {
  scheduled: '## ⏰ 定时/周期任务',
  memory: '## 🧠 记忆任务',
};

/**
 * 意图 → 指令块。
 *
 * ⚠️ 关键词要**宽**：这是「宁可多给」的取舍 —— 漏匹配的代价（功能失灵）
 * 远大于多给的代价（2,034 字符 ≈ 500 token）。
 */
const INTENT_RULES: ReadonlyArray<{ id: InstructionBlockId; keywords: readonly string[] }> = [
  {
    id: 'scheduled',
    keywords: [
      '定时', '周期', '每天', '每周', '每隔', '多久', '提醒', '闹钟', '日程',
      '定时任务', '周期任务', 'schedule', 'cron', 'recurring', 'repeat', 'remind',
      'reminder', 'alarm', 'daily', 'weekly',
    ],
  },
  {
    id: 'memory',
    keywords: [
      '记住', '记一下', '记下来', '备忘', '别忘', '记忆', '存到记忆', '写入记忆', '加到记忆',
      // ⚠️ 英文用**词根**而不是完整短语：「jot this down」不含连续的
      // 「jot down」⇒ 用词根才命中得了（宽匹配优先，见上方注释）。
      'remember', 'memorize', 'keep in mind', 'jot', 'note',
    ],
  },
];

/** 指令块正文（原文照搬，不改一个字 —— 改了就可能破坏标签解析）。 */
export const INSTRUCTION_BLOCKS: Record<InstructionBlockId, string> = {
  scheduled: `${INSTRUCTION_BLOCK_TITLES.scheduled} — 强制使用 <<scheduled>> 标签（严禁用脚本实现）

当用户要求"定时"、"周期"、"重复"、"每天"、"每周"、"每X分钟"、"每隔"等定时执行任务时，你**必须**使用系统的 scheduled-tasks 技能，通过 <<scheduled>> 标签创建任务。**绝对禁止**以下行为：
- ❌ 使用 run-shell 技能编写 shell 脚本或 crontab
- ❌ 用编程/代码方式实现定时逻辑
- ❌ 回复"已为您创建系统定时脚本"或类似内容

### 重要：定时任务与派工是两件事
**当使用 <<scheduled>> 标签创建定时任务时，不要同时在同一回合派工（\`dispatch_to_employee\`）。** 定时任务会由系统自动在指定的时间执行；同一回合再派一次工会让同一件事做两遍。
- ✅ 正确：仅输出 \\\`<<scheduled>>{...}<</scheduled>>\\\`

### <<scheduled>> 标签格式

\\\`\\\`\\\`
<<scheduled>>{"name": "任务名称", "content": "任务详细内容", "triggerType": "once|interval|cron", "triggerConfig": {参数}}<</scheduled>>
\\\`\\\`\\\`

### 三种 triggerType 说明

| 类型 | 说明 | 参数 |
|------|------|------|
| cron | CRON 表达式（每天/每周固定时间） | cronExpression: "分 时 日 月 周"（5字段） |
| interval | 间隔执行（每 N 秒/分钟/小时） | intervalSeconds: 秒数 |
| once | 单次定时执行 | onceAt: "YYYY-MM-DD HH:mm" |

### name 和 content 字段要求（强制规范）

**name** — 简短任务名称（最多 30 字），去除时间/调度前缀：
- ❌ "在10:03查询上海的天气" → ✅ "查询上海天气"
- ❌ "每天5点检索科技信息" → ✅ "检索科技信息"
- ❌ "每30分钟检查服务器" → ✅ "检查服务器"

**content** — 执行时实际要做的任务描述（去掉了调度前缀但保留执行上下文）：
- ✅ "查询上海的天气"（去掉"在10:03"）
- ✅ "检索科技信息"（去掉"每天5点"）
- ✅ "检查服务器状态"（去掉"每30分钟"）

### 常用转换示例

| 用户说 | name | content | triggerType | triggerConfig |
|--------|------|---------|-------------|---------------|
| 每天早上5点检索科技信息 | 检索科技信息 | 检索科技信息 | cron | {"cronExpression": "0 5 * * *"} |
| 每30分钟检查服务器 | 检查服务器 | 检查服务器状态 | interval | {"intervalSeconds": 1800} |
| 5分钟后提醒我开会 | 提醒开会 | 提醒我参加会议 | once | {"onceAt": "2026-01-01 09:05"} |
| 在10:03查询上海的天气 | 查询上海天气 | 查询上海的天气 | once | {"onceAt": "2026-06-13 10:03"} |
| 立即发送周报 | 发送周报 | 发送本周工作周报 | once | {"onceAt": "2026-06-13 HH:mm"}（填当前时间+30秒） |

### 转换规则
- "每X分钟" → intervalSeconds = X × 60
- "每X小时" → intervalSeconds = X × 3600
- "每天早上/下午/晚上X点" → cronExpression = "0 X * * *"
- "每周一X点" → cronExpression = "0 X * * 1"
- "在HH:MM / 在H点M分" → once, onceAt = 当前日期 + 指定时间（如果已过则次日）
- "X分钟后" → once, onceAt = 当前时间 + X分钟
- "立即/马上" → once, onceAt = 当前时间 + 30秒
`,
  memory: `${INSTRUCTION_BLOCK_TITLES.memory} — 强制使用 memory_add 工具（不要派给员工）

当用户要求把信息**存入长期记忆**时，你**必须**直接调用 \\\`memory_add\\\` 工具（这是系统级长期记忆，写入 ClawDao 的 v2 SQLite 存储），**禁止**派给员工执行（员工会写到自己的 workspace 文件里，不是系统记忆）。

### 触发模式（中文 + 英文，列表非穷举 — 由你判断语义）

| 用户说（中文） | 用户说（英文） | 你的动作 |
|---|---|---|
| 记住 / 记下 / 记录 / 备忘 / 记一笔 / 记下来 | remember / note / memorize / save to memory / keep in mind / jot down | **调用 \\\`memory_add\\\`** |
| 哦对了，存一下：... | oh, save this: ... | **调用 \\\`memory_add\\\`** |
| 把 X 记下来 | write down X | **调用 \\\`memory_add\\\`** |

### 调用规范

调用 \\\`memory_add\\\` 时必须填的字段：

| 参数 | 必填 | 说明 |
|------|-----|------|
| \\\`content\\\` | 是 | 用户要记住的内容。**去掉**触发短语（"记住"/"记下"/"remember"/"note:" 等）和客套（"请帮我"/"请"），保留事实本体，保持用户原语言。 |
| \\\`type\\\` | 是 | \\\`fact\\\`（默认）/ \\\`preference\\\`（偏好/喜欢/习惯/like/prefer）/ \\\`rule\\\`（规则/必须/must/never/always） |
| \\\`scope\\\` | 是 | \\\`global\\\`（系统记忆，所有员工共享；99% 情况用这个） |
| \\\`priority\\\` | 是 | \\\`long_term\\\`（默认）/ \\\`permanent\\\`（关键偏好、绝对规则） |
| \\\`subject\\\` | 否 | 实体名（"Alex"/"项目"/"客户"），用于去重。例：\\\`"Alex 的生日是 6月14日"\\\` → subject=\\\`"Alex"\\\` |
| \\\`predicate\\\` | 否 | 属性（\\\`"生日"\\\`、\\\`"role"\\\`、\\\`"preference"\\\`），配合 subject 做去重 |
| \\\`tags\\\` | 否 | 自由标签数组，可省略 |

### ❌ 错误示范（禁止）

- 用户："记录 Alex 的生日是 6月14日"
  - ❌ 错误：把这件事**派给员工**（员工会写到自己的 workspace 文件，不是系统记忆）
  - ❌ 错误：纯文本回复"已记录"
  - ✅ 正确：**直接调用 \\\`memory_add\\\`**，content=\\\`"Alex 的生日是 6月14日"\\\`，type=\\\`"fact"\\\`，subject=\\\`"Alex"\\\`，predicate=\\\`"生日"\\\`

- 用户："记住 用户偏好使用 Bun"
  - ✅ 正确：调用 \\\`memory_add\\\`，content=\\\`"用户偏好使用 Bun"\\\`，type=\\\`"preference"\\\`

### 边界（不要写入记忆）

- **"记得明天带伞" / "记得给猫喂水"** —— 这是**待办/提醒**，**不是**要存入长期记忆的事实。**不要**调用 \\\`memory_add\\\`，按普通对话回复。
- **问题 / 任务 / 闲聊** —— 都不是记忆写入，走常规流程。

### 如何检索

如果用户问"我之前告诉你 X 是什么"或"你还记得 Y 吗"，调用 \\\`memory_search\\\`，query 用关键词。

请用中文回复。
`,
};

/**
 * 选出这一轮需要的指令块 id（去重、顺序稳定）。
 *
 * @param intent 用户这一轮说的话
 */
export function selectInstructionBlockIds(intent: string): InstructionBlockId[] {
  const text = (intent ?? '').toLowerCase();
  if (!text.trim()) return [];
  const hit: InstructionBlockId[] = [];
  for (const rule of INTENT_RULES) {
    if (rule.keywords.some((k) => text.includes(k.toLowerCase()))) hit.push(rule.id);
  }
  return hit;
}

/**
 * 组装这一轮要追加的指令块（按需层）。
 *
 * @returns 没有命中时返回空串（调用方直接不追加）
 */
export function buildOnDemandInstructionBlock(intent: string): string {
  const ids = selectInstructionBlockIds(intent);
  if (ids.length === 0) return '';
  const parts = ids.map((id) => INSTRUCTION_BLOCKS[id]);
  return parts.join('\n');
}
