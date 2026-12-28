/**
 * services/llm/chatParams.ts — LLM 推理参数域（单文件收拢）
 *
 * 037-C 合并自 5 个同主题文件：
 *   - services/chatParams.ts            标准 chatParams 键名（vendor-neutral）
 *   - services/chatParamsMeta.ts        UI 元数据表（chatParams 渲染规则）
 *   - services/resolveChatParams.ts     4 段合并纯函数
 *   - services/llm/chatParamDefaults.ts per-call 业务意图常量
 *   - services/llm/chatParamErrorPatterns.ts  vendor 400/422 错误模式库
 *
 * ── 键名与 map（原 chatParams.ts）──────────────────────────────────
 *
 * v1.0.25 fix-llm-chat-params：把 LLM 推理参数从「代码写死」升级为「数据驱动」。
 *
 * Why a free-form map (not a typed interface):
 *   - 新 vendor 参数不需要改 schema
 *   - 侧车 (pi-ai) 已经用 `samplingParams: Record<string, unknown>`，我们镜像保持一致
 *   - UI 渲染由 `CHAT_PARAM_META` 查表驱动，TS 类型不强约束值
 *
 * 嵌套 key（如 `thinking.budget_tokens`）按字面 key 处理，不做 deep merge。
 *
 * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
 */
export const CHAT_PARAM_KEYS = {
  // sampling
  TEMPERATURE: 'temperature',
  TOP_P: 'top_p',
  TOP_K: 'top_k',
  FREQUENCY_PENALTY: 'frequency_penalty',
  PRESENCE_PENALTY: 'presence_penalty',
  SEED: 'seed',

  // length
  MAX_TOKENS: 'max_tokens',
  STOP_SEQUENCES: 'stop_sequences',

  // reasoning (OpenAI o-series / GPT-5 / Doubao)
  REASONING_EFFORT: 'reasoning.effort',           // 'low' | 'medium' | 'high'

  // thinking (Anthropic / QwQ / DeepSeek-R1 / Kimi K-Reasoning)
  THINKING_ENABLED: 'thinking.enabled',           // boolean
  THINKING_BUDGET_TOKENS: 'thinking.budget_tokens', // number

  // verbosity (GPT-5)
  VERBOSITY: 'verbosity',                          // 'low' | 'medium' | 'high'

  // pass-through
  TOOLS: 'tools',
  TOOL_CHOICE: 'tool_choice',
  RESPONSE_FORMAT: 'response_format',
  METADATA: 'metadata',
} as const;

/** Canonical chat param key (literal union of CHAT_PARAM_KEYS values). */
export type ChatParamKey = (typeof CHAT_PARAM_KEYS)[keyof typeof CHAT_PARAM_KEYS];

/** Free-form chat params map. */
export type ChatParamsMap = Record<string, unknown>;

// ── UI 元数据表（原 chatParamsMeta.ts）───────────────────────────────
//
// v1.0.25 fix-llm-chat-params:UI 渲染由 `CHAT_PARAM_META` 查表驱动，不写一堆
// `if (param === 'temperature')`。
//
// - kind: 决定控件类型（slider / number / select / toggle / text）
// - group: 决定分组（sampling / length / reasoning / tools / advanced）
// - locked: vendor 硬限制时锁字段，UI 显示 tooltip 解释
//
// 任意 vendor 私有参数（不在 META 注册的）走"高级"折叠区，用 RawKVEditor 简化编辑。

export type ParamUIKind = 'slider' | 'number' | 'select' | 'toggle' | 'text';
export type ParamGroup = 'sampling' | 'length' | 'reasoning' | 'tools' | 'advanced';

export interface ChatParamMeta {
  /** Canonical key from CHAT_PARAM_KEYS (or any vendor-private key for advanced). */
  key: string;
  /** UI kind */
  kind: ParamUIKind;
  /** Human-readable label (zh-CN) */
  label: string;
  /** Hint text under the field */
  hint?: string;
  /** Min/max for slider/number */
  min?: number;
  max?: number;
  /** Step for slider */
  step?: number;
  /** Options for select */
  options?: Array<{ value: string | number | boolean; label: string }>;
  /** Group for UI tabbing */
  group: ParamGroup;
  /** If true, field is locked at this default (vendor hard-restricts it) */
  locked?: boolean;
  /** Reason for lock (tooltip) */
  lockReason?: string;
}

/** Registered param UI metadata. Keys are the canonical CHAT_PARAM_KEYS values. */
export const CHAT_PARAM_META: Record<string, ChatParamMeta> = {
  [CHAT_PARAM_KEYS.TEMPERATURE]: {
    key: 'temperature',
    kind: 'slider',
    label: 'Temperature',
    hint: '控制输出随机性。0=确定性，1=平衡，2=高随机',
    min: 0, max: 2, step: 0.1,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.TOP_P]: {
    key: 'top_p',
    kind: 'slider',
    label: 'Top P',
    hint: '核采样阈值',
    min: 0, max: 1, step: 0.05,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.TOP_K]: {
    key: 'top_k',
    kind: 'number',
    label: 'Top K',
    hint: '限制每步候选 token 数量',
    min: 1, max: 200,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.FREQUENCY_PENALTY]: {
    key: 'frequency_penalty',
    kind: 'slider',
    label: 'Frequency Penalty',
    hint: '重复 token 惩罚（-2 ~ 2）',
    min: -2, max: 2, step: 0.1,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.PRESENCE_PENALTY]: {
    key: 'presence_penalty',
    kind: 'slider',
    label: 'Presence Penalty',
    hint: '已出现 token 惩罚（-2 ~ 2）',
    min: -2, max: 2, step: 0.1,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.SEED]: {
    key: 'seed',
    kind: 'number',
    label: 'Random Seed',
    hint: '随机种子（保证可复现）',
    min: 0, max: 2147483647,
    group: 'sampling',
  },
  [CHAT_PARAM_KEYS.MAX_TOKENS]: {
    key: 'max_tokens',
    kind: 'number',
    label: 'Max Tokens',
    hint: '单次响应最大 token',
    min: 1, max: 128000,
    group: 'length',
  },
  [CHAT_PARAM_KEYS.STOP_SEQUENCES]: {
    key: 'stop_sequences',
    kind: 'text',
    label: 'Stop Sequences',
    hint: '触发停止的字符串（多个用换行分隔）',
    group: 'length',
  },
  [CHAT_PARAM_KEYS.REASONING_EFFORT]: {
    key: 'reasoning.effort',
    kind: 'select',
    label: '推理深度',
    hint: '仅 reasoning 模型生效（OpenAI o-series / GPT-5 / Doubao）',
    options: [
      { value: 'low', label: '低（快速）' },
      { value: 'medium', label: '中（平衡）' },
      { value: 'high', label: '高（深度）' },
    ],
    group: 'reasoning',
  },
  [CHAT_PARAM_KEYS.THINKING_ENABLED]: {
    key: 'thinking.enabled',
    kind: 'toggle',
    label: '启用思考',
    hint: '启用模型内置思考能力（DeepSeek-R1 / QwQ / Claude extended thinking）',
    group: 'reasoning',
  },
  [CHAT_PARAM_KEYS.THINKING_BUDGET_TOKENS]: {
    key: 'thinking.budget_tokens',
    kind: 'number',
    label: '思考预算',
    hint: '思考过程最大 token',
    min: 0, max: 100000,
    group: 'reasoning',
  },
  [CHAT_PARAM_KEYS.VERBOSITY]: {
    key: 'verbosity',
    kind: 'select',
    label: '输出详细度',
    hint: '仅 GPT-5 生效',
    options: [
      { value: 'low', label: '简洁' },
      { value: 'medium', label: '标准' },
      { value: 'high', label: '详尽' },
    ],
    group: 'sampling',
  },
};

/**
 * Look up metadata for a key. Returns `undefined` for vendor-private params
 * (which the UI renders in the "Advanced" section as a raw key/value editor).
 */
export function getChatParamMeta(key: string): ChatParamMeta | undefined {
  return CHAT_PARAM_META[key];
}

/** Group registered params by their `group` field. Stable order. */
export function groupChatParamMeta(): Record<ParamGroup, ChatParamMeta[]> {
  const result: Record<ParamGroup, ChatParamMeta[]> = {
    sampling: [], length: [], reasoning: [], tools: [], advanced: [],
  };
  for (const meta of Object.values(CHAT_PARAM_META)) {
    result[meta.group].push(meta);
  }
  return result;
}

// ── 4 段合并（原 resolveChatParams.ts）───────────────────────────────
//
// per-call > session-override > user-settings > model-default
//
// v1.0.25 fix-llm-chat-params: 把 LLM 推理参数从「代码写死 + 自由 map」升级为
// 「ModelEntry 数据驱动 + 三段合并 + 自适应兜底」。
//
// v1.0.27 — 新增 L4 per-session override（"以本会话为准" toggle 控制）。
// L4 清空（null）= 走 L2 L3 L1 链路（"以员工为准" toggle）。
//
// ⚠️⚠️ Δ183 更正：上面两句描述的是一个**并不存在**的接线。
//   本函数第 4 个参数（`sessionOverride`）**有实现、有 12 条用例**，
//   但**唯一的生产调用方 `client.ts::buildRequest` 只传 3 个参数**，
//   `ChatOptions` 也没有对应字段 ⇒ **L4 没有任何生产喂入点**。
//   而"以本会话为准"那个 toggle **既没有 UI，写它的 action 也从未被 dispatch**。
//   ⇒ 结论：**L4 是已实现但未接线的一层**，不是"打开就能用"。
//   登记与守卫见 `store/__tests__/perSessionOverrideWiring.test.ts`。
//   （本轮**刻意不删**：它是设计好的能力，接通与否是产品/交互面取舍，
//     而删掉要连带 6 条用例；先把「比代码更自信的注释」改成真相。）
//
// 合并优先级（lowest → highest）:
//   1. entry.chatParams           per-model 安全值
//   2. userOverrides              用户在 ModelTab / 员工卡片覆盖的偏好
//   3. sessionOverride            v1.0.27 — 当前 session 抽屉「参数」tab 写入
//   4. perCallOptions             调用方业务意图（cron 想确定性 → 0）
//
// 纯函数，无副作用。`undefined` 在 perCallOptions / sessionOverride 表示
// "无意见，下沉"；与显式 `null`（设为 null / 走 fallback）不同。
//
// 嵌套 key（如 `thinking.budget_tokens`）按字面 key 处理，不做 deep merge。
//
// @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
// @see docs/plans/v1/v1.0.27/session-input-redesign.md（v1.0.27 L4 新增）

import type { ModelEntry } from './catalog';

/**
 * 合并一层覆盖：**跳过值为 `undefined` 的键**。
 *
 * ── 为什么需要它（Δ58）──────────────────────────────────────────────────
 * `ChatOptions.chatParams` / `userOverrides` 的类型注释白纸黑字写着
 * （`services/llm/types.ts:125`）：
 *
 *   > Undefined defers to the next layer; explicit `false` / `0` / `""` does override.
 *
 * 但原先只有 Layer 4（perCall）用 `if (value !== undefined)` 实现了这句话，
 * Layer 2 / Layer 3 用的是对象展开：
 *
 *   { ...userLayer, ...userOverrides }        // ← undefined 键被**复制过去**
 *
 * 展开**不做过滤**，于是「键存在但值是 undefined」会把低层的默认值
 * **整个擦掉**。实测：`{ ...{temperature:0.3}, ...{temperature: undefined} }`
 * 的结果里根本没有 `temperature` 这个键。
 *
 * 后果不是报错，是**静默的行为漂移**：模型配好的 `temperature: 1`
 * （Kimi Coding 这类模型的安全默认值）被抹掉，厂商退回自己的默认。
 *
 * 而 `{ temperature: settings.temperature }`（用户没设过 → 值是 undefined）
 * 是最常见的对象构造方式 —— 也就是说「用户从没手动调过温度」
 * 恰好就会触发「模型的温度默认值丢失」。
 *
 * 顺带一个真实场景：`SessionPanel` 把**同一个对象**同时传给
 * `chatParams`（Layer 4，安全）与 `userOverrides`（Layer 2，不安全），
 * Layer 2 已经擦掉的键，Layer 4 的 `undefined` 跳过**补不回来**。
 *
 * 三层现在统一走这个函数：契约只写一遍，不会再有某一层漏实现。
 */
function mergeDefinedLayer(base: ChatParamsMap, overlay?: ChatParamsMap | null): ChatParamsMap {
  if (!overlay) return { ...base };
  const out: ChatParamsMap = { ...base };
  for (const [ key, value ] of Object.entries(overlay)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function resolveChatParams(
  entry: Pick<ModelEntry, 'chatParams'> | null | undefined,
  userOverrides: ChatParamsMap | undefined,
  perCallOptions: ChatParamsMap | undefined,
  /**
   * v1.0.27 — L4 per-session override。可选。`null` / `undefined` =
   * "以员工为准"，跳过本层走 L2。
   */
  sessionOverride?: ChatParamsMap | null,
): ChatParamsMap {
  // Layer 1: model defaults (lowest priority)
  const modelDefaults: ChatParamsMap = entry?.chatParams ? { ...entry.chatParams } : {};

  // Layer 2: user settings override (employee / character level)
  const userLayer: ChatParamsMap = mergeDefinedLayer(modelDefaults, userOverrides);

  // Layer 3: per-session override (v1.0.27 — chat-input 4 toggle + 「…」)
  // sessionOverride === null / undefined → 跳过本层（"以员工为准"）
  const sessionLayer: ChatParamsMap = mergeDefinedLayer(userLayer, sessionOverride);

  // Layer 4: per-call options (highest priority; undefined defers to lower layers)
  return mergeDefinedLayer(sessionLayer, perCallOptions);
}

// ── Per-call 业务意图常量（原 chatParamDefaults.ts）──────────────────
//
// v1.0.25 fix-llm-chat-params: callers that bypass the llmClient (direct
// OpenAI-compatible fetch) need to declare their business intent as
// `chatParams` objects instead of inline `temperature: 0.2` literals.
//
// Why a separate section:
//   - Centralizes "what does the cron / task-decomposer want?" — easy to audit
//   - Lets future migrations to llmClient (which would honor model defaults)
//     share the same intent declaration
//   - Keeps the grep gate clean (`temperature: <digit>` only in the
//     schema / type files, never in call sites)
//
// Wire-format note: direct-fetch callers spread these into the request
// body (`{ ...CHAT_PARAM_DEFAULTS.TASK_DECOMPOSER, ... }`). The keys are
// intentionally vendor-neutral (will work for OpenAI, Anthropic, etc.).
//
// @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md §6

export const CHAT_PARAM_DEFAULTS = {
  /**
   * CEO chat memory-intent classifier. Wants deterministic JSON output
   * (e.g. `<<memory>>{...}<</memory>>`) — temperature 0. The actual
   * chat call goes through llmClient → sidecar, so this is consulted
   * as a per-call layer (overrides any model default).
   */
  MEMORY_INTENT: {
    temperature: 0,
    max_tokens: 160,
  } as ChatParamsMap,

  /**
   * Task decomposer. Wants structured JSON DAG, lightly varied.
   * Direct-fetch path (bypasses sidecar). Bumps max_tokens for
   * longer DAGs.
   */
  TASK_DECOMPOSER: {
    temperature: 0.2,
    max_tokens: 2000,
  } as ChatParamsMap,

  /**
   * v1.0.26 — Orchestration strategy planner (plan 31 §5.2). Wants
   * structured JSON strategy trees, lightly varied. Direct-fetch path
   * (same as TASK_DECOMPOSER).
   */
  STRATEGY_PLANNER: {
    temperature: 0.2,
    max_tokens: 2000,
  } as ChatParamsMap,

  /**
   * Proactive tool recommender. Wants stable, deterministic tool picks
   * so the same query yields the same recommendation.
   */
  PROACTIVE_TOOL: {
    temperature: 0.1,
    max_tokens: 500,
  } as ChatParamsMap,

  /**
   * Cron LLM trigger evaluator. Wants stable, deterministic yes/no
   * for the same input — cron jobs shouldn't drift.
   */
  CRON_TRIGGER: {
    temperature: 0.1,
    max_tokens: 300,
  } as ChatParamsMap,
} as const;

// ── vendor 400/422 错误模式库（原 chatParamErrorPatterns.ts）─────────
//
// v1.0.25 fix-llm-chat-params: 当 LLM 路径返回 4xx 错误（典型：参数被 vendor 拒绝）
// 时，匹配 body 文本中的 pattern，按 `adjust` 函数 mutate request 并自动重试。
//
// 策略（F5）：
//   - 默认 ON（user friendly）
//   - 用户在 advancedSettings.autoRetryOnParamError=false 时关掉
//
// 添加新 pattern 时务必加单元测试（__tests__/chatParams.errors.test.ts 或
// __tests__/chatParamErrorPatterns.test.ts）。
//
// @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md §5.2

export interface ChatParamErrorAction {
  /** Match against the error response body. Conservative — only match vendor 400/422 text. */
  match: RegExp;
  /** Human-readable description for logs. */
  describe: string;
  /**
   * Mutate the request to retry. Return `null` to abort retry (leave request
   * untouched). Return a new object to retry with adjusted params.
   */
  adjust: (req: Record<string, unknown>) => Record<string, unknown> | null;
}

/**
 * Ordered list of error patterns. First match wins. Patterns are intentionally
 * conservative — they only match canonical vendor error text fragments
 * (e.g. "temperature must be between 0 and 2") to avoid misfire on unrelated
 * errors.
 */
export const CHAT_PARAM_ERROR_PATTERNS: ChatParamErrorAction[] = [
  {
    // Kimi Coding k3-256k and any vendor that hard-rejects temperature ≠ 1
    match: /invalid temperature|temperature must be|unsupported temperature|temperature not in range/i,
    describe: 'vendor 拒绝当前 temperature，强制 1 重试',
    adjust: (req) => ({ ...req, temperature: 1 }),
  },
  {
    // OpenAI o-series / GPT-5 / Doubao reasoning
    match: /reasoning_effort.*not supported|reasoning\.effort.*invalid|unsupported reasoning/i,
    describe: 'reasoning.effort 被拒 —— 但改不动：/api/llm/chat 上没有这个槽位',
    // ⚠️⚠️ Δ185：原来这里是「删掉 reasoning.effort 然后重试」。
    //   而**侧车 `launcher.ts` 的 `LlmChatRequest` 压根没有这个槽位**
    //   （只声明并只解构 `temperature` / `maxTokens` 两个采样参数）⇒
    //   重试发出去的请求，**对端读到的部分逐字相同** ⇒ 必然再失败一次。
    //   实测：attempt 1/2 的**整份 body** 因 `chatParams` 变了而不同
    //   （所以没有任何东西看起来不对），但**侧车可见部分完全一致**。
    //   ⇒ 按 `ChatParamErrorAction.adjust` 契约里写好的那条路返回 `null`
    //   （"Return `null` to abort retry"）：**改不动就别重发**，
    //   让用户立刻看到真实原因，而不是白跑 2 个来回之后看到同一个错。
    //   要真正支持它，得给侧车加槽位 —— 属**已登记**的能力缺口
    //   （需 pi-ai 语义映射，产品/架构决定）。
    adjust: () => null,
  },
  {
    // DeepSeek-R1 / Claude extended thinking budget
    match: /thinking.*budget.*too (high|large)|budget_tokens.*exceed/i,
    describe: 'thinking.budget_tokens 太大 —— 但改不动：/api/llm/chat 上没有这个槽位',
    // ⚠️ Δ185：同上，减半之后重试等于原样重发。`null` = 中止重试。
    adjust: () => null,
  },
  {
    // Common across vendors
    match: /max_tokens.*too large|max_output_tokens.*exceed/i,
    describe: 'max_tokens 太大，clamp 到 4096',
    // ✅ 这一条**有效**：`max_tokens` 在侧车有槽位，clamp 真的改变了请求。
    adjust: (req) => ({ ...req, max_tokens: 4096 }),
  },
  {
    // Tool/function calling not supported
    match: /tool_calls not supported|function calling.*unavailable|tools.*not supported/i,
    describe: '厂商不支持 tool calls —— 但改不动：/api/llm/chat 上没有这个槽位',
    // ⚠️ Δ185：删掉 `tools` / `tool_choice` 同样到不了对端（侧车只解构
    //   temperature / maxTokens）⇒「移除后重试」是空转。`null` = 中止。
    //   ⚠️ 别与「工具调用整体不可用」混为一谈：员工 / CEO 的工具能力走
    //   `/api/employee/:id/prompt`（pi session），**不受这条影响**。
    adjust: () => null,
  },
  {
    // Context length / prompt too long
    match: /context length exceeded|prompt too long|maximum context length/i,
    describe: 'context 超出，max_tokens 减半重试',
    // ⚠️ Δ185 **登记（刻意不改）**：正解是**压缩输入**（历史/工具结果），
    //   而 `adjust` 的签名只拿到 params、**拿不到 messages** ⇒ 输入侧
    //   的补救在这套机制里**结构性无法表达**。于是它退而求其次压输出。
    //   ⭐ 这**不完全是错的**：输入贴近上限时（input+256 ≤ limit）确实能
    //   挤进去。代价是**答案被截短**，且输入远大于上限时必然白跑 2 个来回。
    //   要修得改 `ChatParamErrorAction` 的签名（把 messages 传进来），
    //   属结构性变更，本轮不猜着做。
    adjust: (req) => {
      const next = { ...req }
      const m = typeof next.max_tokens === 'number' ? (next.max_tokens as number) : 4096
      next.max_tokens = Math.max(256, Math.floor(m / 2))
      return next
    },
  },
]
