/**
 * src/assistant-failure.ts — v1.0.33：一次 assistant 回合的失败分类。
 *
 * ## 为什么单独一个模块
 *
 * `pi-runtime.ts` 会拉进 `db.ts → node:sqlite`，Bun 的隔离单测解析不了
 * （`token-count.ts` 的注释里记着同一个坑）。所以这段**纯逻辑**单独成
 * 模块，才能被 `__tests__/assistant-failure.test.ts` 直接覆盖。
 *
 * ## 要解决的问题（2026-10-20 用户实测）
 *
 * 用户反馈「运行一段时间后莫名停止……还要输出继续才能往下执行」。取证
 * CEO 会话 JSONL（39.8 MB / 709 行）：
 *
 *   - 683 条 assistant 消息的 `stopReason` 分布：
 *     `toolUse 310 / length 11 / stop 6 / aborted 1`。
 *   - 11 条 `length` 里 9 条的 `content` 是**空数组**、`usage.output` 只有
 *     **1** token —— provider 上下文贴到窗口上限时没有剩余空间生成，
 *     于是回了一个空 body。
 *
 * 关键点：provider 对这种情况**不报 error**，只回 `finish_reason=length`。
 * 老代码只认 `stopReason === 'error'` ⇒ 侧写回 `{success:true, reply:''}`
 * ⇒ 前端渲染「（CEO 没有返回内容）」⇒ 用户完全看不到原因，只能自己再打
 * 一句「继续」。
 *
 * 下面两种成因要给不同文案：
 *   - `'context'` —— 上下文写满窗口，没有生成空间；
 *   - `'output'`  —— 单轮输出预算烧完（长 thinking 块吃光了 max_tokens，
 *     实测有一条 `output=16238 / reasoning=16203`）。
 */

export type AssistantFailureKind = 'error' | 'truncated';
export type AssistantTruncationCause = 'context' | 'output';
/**
 * 可归因的失败原因码（v1.0.34）。
 *
 * `model_not_chat_capable` —— pinned 模型不支持对话（图像生成 / 嵌入模型被当成
 * 聊天模型）。这是**用户改一个绑定就能修好**的配置问题，路由按 422 而不是 500
 * 送出（见 `routes/employee.ts`）。
 */
export type AssistantFailureCode = 'model_not_chat_capable';

export interface AssistantFailure {
  kind: AssistantFailureKind;
  message: string;
  /** 仅 `kind === 'truncated'` 时有值。 */
  cause?: AssistantTruncationCause;
  /** 可归因的原因码；目前只有「模型不支持对话」。 */
  code?: AssistantFailureCode;
  /** provider 报告的上下文占用（tokens），仅截断时有值。 */
  contextTokens?: number;
  /** 模型上下文窗口，仅截断且已知时有值。 */
  contextWindow?: number;
}

/** 判定「上下文占比是否已经贴近窗口」。 */
export const CONTEXT_PRESSURE_RATIO = 0.9;

/**
 * ⭐ v1.0.34 —— 「模型不支持对话」类错误的识别与可行动文案。
 *
 * ## 现场问题（2026-11 用户实测）
 *
 * 用户把 CEO 的模型选成本地 Ollama 的 `x/flux2-klein:latest`（图像生成模型，
 * `/api/show` ⇒ `capabilities:["image"]`），发消息收到：
 *
 * ```
 * Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败:
 *   ollama API error (400): {\"message\":\"\\\"x/flux2-klein:latest\\\"
 *   does not support chat\"...}"}
 * ```
 *
 * 这是一条**完全可行动**的错误：换一个支持对话的模型就好了。但裸 400 只把
 * provider 原文糊到用户脸上（「does not support chat」甚至没有中文），用户
 * 无从知道「怎么办」。渲染层已在探测 / 过滤，但**老进程 / CLI / 员工已绑定**
 * 的路径仍会把请求发出去 —— 这里是最后一道可行动提示。
 *
 * ## 为什么只认这几个模式
 *
 * 这些是 Ollama / OpenAI 兼容服务在「模型能力与端点不匹配」时的稳定措辞；
 * 认不出就**原样透传**原文（绝不吞掉 provider 的细节）。
 */

/** provider 说「这个模型不能聊天」的措辞集合（大小写不敏感）。 */
const NON_CHAT_MODEL_ERROR_PATTERN =
  /does\s+not\s+support\s+chat|doesn'?t\s+support\s+chat|is\s+not\s+a\s+chat\s+model|not\s+a\s+chat\s+model|不支持(?:对话|聊天)/i;

/**
 * 从错误原文里尽力取出模型 id。
 *
 * provider 的引号经常被 JSON 转义成 `\"`（实测 Ollama 的 400 body 就是
 * `{"message":"\"x/flux2-klein:latest\" does not support chat"}`），所以引号
 * 两侧都带一个可选的转义反斜杠。取不到就返回 `null`（文案退化成「所选模型」，
 * 不编造模型名）。
 */
export function extractNonChatModelId(errorText: string): string | null {
  if (!errorText) return null;
  const quoted =
    /\\?["'`]([^"'`\\\s]{2,}?)\\?["'`]\s*(?:does\s+not\s+support\s+chat|doesn'?t\s+support\s+chat|is\s+not\s+a\s+chat\s+model|not\s+a\s+chat\s+model)/i.exec(
      errorText,
    );
  if (quoted?.[1]) return quoted[1];

  const bare =
    /([A-Za-z0-9][A-Za-z0-9._:/@+-]*[A-Za-z0-9])\s+(?:does\s+not\s+support\s+chat|doesn'?t\s+support\s+chat|is\s+not\s+a\s+chat\s+model|not\s+a\s+chat\s+model)/i.exec(
      errorText,
    );
  return bare?.[1] ?? null;
}

/** provider 原文是否是「模型不支持对话」类错误。 */
export function isNonChatModelError(errorText: string | undefined | null): boolean {
  return typeof errorText === 'string' && NON_CHAT_MODEL_ERROR_PATTERN.test(errorText);
}

/**
 * 把「模型不支持对话」的 provider 原文换成**可行动**的中文说明；
 * 不是这类错误 ⇒ 返回 `null`（调用方保持原样透传）。
 *
 * 文案要求（守卫钉住）：含模型名（能取到时）+「不支持对话」+ 指引
 * （设置 → 模型改选）+ 原始错误详情（不丢证据）。
 *
 * ⚠️ 文案里**不写死只有桌面端才有的路径**：CLI 也走这条错误通道，所以用
 *   「设置 → 模型」（桌面端的入口名）作为**建议**，而不是命令。
 */
export function buildNonChatModelErrorMessage(errorText: string): string | null {
  if (!isNonChatModelError(errorText)) return null;
  const modelId = extractNonChatModelId(errorText);
  const subject = modelId ? `模型「${modelId}」` : '所选模型';
  return (
    `${subject}不支持对话（图像生成 / 嵌入类模型不能用于聊天）。` +
    `请在 设置 → 模型 中改选一个支持对话的模型（Ollama 里 capability 含 completion / tools 的模型）后重试。` +
    `原始错误：${errorText}`
  );
}

/**
 * ⭐ v1.0.39 / plan 181 —— 「模型 / 端点不存在」（上游 404）的识别与可行动文案。
 *
 * ## 现场问题（2026-12-11 用户实测，任务中心 → 托管任务）
 *
 * ```
 * LLM 请求失败: 404: {"message":"Not Found (request_id: be0a1b63-…)",
 *                    "type":"not_found_error","param":null,"code":"not_found_error"}
 * ```
 *
 * 这是**完全可行动**的一类错误（根因见
 * `docs/plans/v1/v1.0.39/181-hosted-task-llm-404-model-pin.md`）：
 * 请求打到了服务商，但**那个地址上没有这个资源** —— 要么模型 id 不存在，
 * 要么**协议族与端点不匹配**（anthropic wire 打到 `/chat/completions`）。
 *
 * ## 为什么单独识别
 *
 * 裸 404 只把 provider 原文糊到用户脸上（还常常是一坨 JSON）⇒ 用户既不知道
 * 「哪儿错了」，也不知道「该改哪儿」。这里把它换成**一句人话 + 一个出口**。
 *
 * ⚠️ **不把原始 JSON 拼进文案**（G16：不把原始异常 / 端点 / JSON 丢给前端）。
 *   需要原文的调用方**自己记日志**（sidecar 的结构化日志有）。
 *   唯一例外：`request_id` —— 一个可复制的短 token，对上游排查极有价值，
 *   且不是「内部结构」。
 */
export function isModelUnavailableError(errorText: string | undefined | null): boolean {
  if (typeof errorText !== 'string' || !errorText) return false;
  // ① provider 明说「这个模型不存在」（不一定带 404）。
  if (/model_not_found|model_not_exist/i.test(errorText)) return true;
  // ② HTTP 404 + 「找不到」标记 ⇒ 才算「模型/端点不存在」。
  //    ⚠️ 必须两个条件同时成立：路由层的 404（`Cannot POST /api/…`）
  //    与「模型不存在」长得不一样，不能混为一谈。
  if (!/\b404\b/.test(errorText)) return false;
  return /not_found_error|page not found|not found|does not exist|找不到/i.test(errorText);
}

/**
 * 把「模型 / 端点不存在」的 provider 原文换成**可行动**的中文说明；
 * 不是这类错误 ⇒ 返回 `null`（调用方保持原样）。
 *
 * @param errorText provider 原文（例如 `LLM 请求失败: 404: {"type":"not_found_error",…}`）。
 * @returns 可行动文案；不匹配时 `null`。
 */
export function buildModelUnavailableErrorMessage(errorText: string): string | null {
  if (!isModelUnavailableError(errorText)) return null;
  const requestId = /request_id:\s*([0-9a-z-]{8,})/i.exec(errorText)?.[1];
  return (
    '模型或端点不存在（上游返回 404）：这次请求用的模型在服务商那边找不到，' +
    '或该地址的协议与模型不匹配。' +
    '请在 设置 → 模型 中确认当前绑定（或本机执行员工）用的模型仍然可用后重试。' +
    (requestId ? `上游 request_id：${requestId}` : '')
  );
}

/** 路由层失败码（wire 契约，客户端据此识别「换模型就好」）。 */
export const MODEL_NOT_CHAT_CAPABLE_CODE = 'model_not_chat_capable' as const;

export interface FailureHttpResponse {
  status: 422 | 500;
  body: { error: string; code?: AssistantFailureCode };
}

/**
 * ⭐ v1.0.34 —— 把一次 prompt 失败换算成 **HTTP 状态 + body**（唯一实现）。
 *
 * 现场：`GET/POST /api/employee/:id/prompt` 对任何 `success:false` 一律回
 * **500**。于是「模型不支持对话」这种**用户改一个绑定就能修好**的配置问题，
 * 在界面上表现为 `Gateway error: 500 Internal Server Error` —— 用户会以为
 * 平台炸了，而不是「自己选错了模型」。
 *
 * ⇒ 已知可归因（`failureCode`）时用 **422 + code**；其它失败保持 500 不变。
 *   路由只调用本函数，不在路由里再写一遍映射（避免两处漂移）。
 */
export function failureHttpResponse(result: {
  error?: string;
  failureCode?: AssistantFailureCode;
}): FailureHttpResponse {
  const error = result.error || 'Employee prompt failed';
  if (result.failureCode === MODEL_NOT_CHAT_CAPABLE_CODE) {
    return { status: 422, body: { error, code: MODEL_NOT_CHAT_CAPABLE_CODE } };
  }
  return { status: 500, body: { error } };
}

/**
 * 输出量低于这个值 ⇒ provider **一个 token 都没吐出来** ⇒ 是「没有生成
 * 空间」而不是「生成到一半被切断」。
 *
 * 实测：9 条空回复的 `usage.output` 全是 **1** token；而被切断在思考
 * 里的那条 `output=16238 / reasoning=16203`。
 */
export const EMPTY_OUTPUT_TOKENS = 32;

/**
 * ⭐ v1.0.33 / fix-25 —— **从回合内事件流**判定失败。
 *
 * ## 为什么不能只看 `session.messages`
 *
 * 2026-10-24 用户实测（桌面端 CEO，3h35m / 356 次调用 / 累计 32,557,612
 * tokens）：最后 3 次「继续」全部空转 —— `output=16 / reasoning=16 /
 * stopReason=length`，思考被拦腰截断。
 *
 * 取证发现 **SDK 的自愈把证据抹掉了**：
 *
 * ```
 * 21:09:13 assistant  stop=length out=16
 * 21:09:13 context_edit  targetId=75918294 replacement=null   ← 证据没了
 * ```
 *
 * `pi-coding-agent/dist/core/session-manager.js` 的 `projectContextEntry`：
 *
 * ```js
 * const replacement = edit.replacement;
 * if (replacement === null) return [];      // ← 截断的 assistant 被整个移出 messages
 * ```
 *
 * ⇒ `extractAssistantFailure(session.messages)` 往前找到的是**上一条健康
 * assistant** ⇒ 返回 `null` ⇒ 侧写回 `{success:true, reply:''}`
 * ⇒ 前端渲染「（CEO 没有返回内容）」⇒ **用户只能自己打「继续」**
 * ⇒ 而每一次「继续」都是一次全价、无缓存的 ~110k prompt 输入
 *   （实测 3 次 = 338,380 tokens，占全程全价 input 的 21.9%，产出 0）。
 *
 * ## 事件流里证据还在
 *
 * `message_end` 事件带的是**原始 assistant 消息**（`stopReason` / `usage`
 * 齐全），在 `context_edit` 生效之前就发出来了 ⇒ 判定必须读事件流。
 *
 * 另有一路更精确的信号：SDK 的 overflow 恢复失败时会发
 * `compaction_end {errorMessage: 'Truncated response recovery failed after
 * one compact-and-retry attempt.'}` ⇒ 直接就是死因。
 */
export interface AssistantFailureEventLike {
  type?: string;
  message?: {
    role?: string;
    stopReason?: string;
    errorMessage?: string;
    usage?: {
      totalTokens?: number;
      output?: number;
      reasoning?: number;
    };
  };
  errorMessage?: string;
  reason?: string;
  /**
   * ⭐⭐⭐ v1.0.34 / plan 112 —— **映射后**的事件载荷。
   *
   * `pi-runtime.mapEvent()` 把 SDK 的原始事件统一映射成
   * `{ type, timestamp, payload }` ⇒ 订阅者拿到的是**映射后**的形状，
   * 原始事件被原样塞在 `payload.event` 里（见 `mapEvent` 的兜底分支
   * `{ type:'unknown', timestamp, payload:{ event: e } }`）。
   *
   * ⛔ **不认这一层 ⇒ 判据永远匹配不上**（详见 {@link unwrapRawEvent}）。
   */
  /**
   * ⭐ v1.0.35 —— 放宽成 `unknown`。
   *
   * ## 为什么
   *
   * 生产喂进来的是 `pi-runtime` 的 `AgentEvent`（`payload: unknown`）⇒
   * 形参若声明成 `{ event?: unknown; [k: string]: unknown }`，
   * `AgentEvent[]` 就**不可赋值**给它 ⇒ 调用方只能 `as never` 糊过去
   * （原来 `pi-runtime.ts:3713` 就是这么写的）。
   *
   * ⇒ 这里改成**最宽的入参**（`unknown`），由 {@link unwrapRawEvent}
   * 在**内部**安全窄化（不猜、不越界）。
   */
  payload?: unknown;
}

/**
 * ⭐ 从 `payload` 里取「原始事件」并**安全窄化**（不做任何猜测）。
 *
 * ⚠️ `payload` 是 `unknown` ⇒ 必须逐层确认形状：
 * `payload` 是对象 ⇒ `payload.event` 是对象 ⇒ 才认。
 */
function readPayloadEvent(payload: unknown): Record<string, unknown> | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const inner = (payload as { event?: unknown }).event;
  if (!inner || typeof inner !== 'object') return undefined;
  return inner as Record<string, unknown>;
}

/**
 * ⭐⭐⭐ v1.0.34 / plan 112 —— **把「映射后」的事件还原成「原始」事件**。
 *
 * ## 现场（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill…」的两次派工都「执行了很长时间也没有结果」。
 * 取证 `~/ClawDao/sessions/employee:fae65bed-….jsonl`：
 *
 * ```
 * 2026-11-12T09:20:48.116Z assistant  stopReason='length'  content=[]  usage.output=1
 * 2026-11-12T09:20:48.117Z context_edit  replacement=null
 * ```
 *
 * 而侧写日志同一时刻是 **`success:true`**（`[gateway] promptEmployee returned`）
 * ⇒ 前端渲染成「（CEO 没有返回内容）」⇒ **用户什么都看不到**，
 * 只能自己打「继续」⇒ 而每一次「继续」都是一次 ~126k input、产出 0 的全价请求。
 *
 * ## 根因：**判据吃的形状 ≠ 生产喂进来的形状**
 *
 * `extractAssistantFailureFromEvents()` 的判据按 **原始** 形状写
 * （`e.type === 'message_end'` / `e.message.role === 'assistant'`），
 * 但生产喂进来的是 **映射后** 的事件：
 *
 * - assistant 的 `message_end` ⇒ `mapEvent` 走 plan 039 的静默丢弃分支
 *   ⇒ `{ type:'unknown', payload:{ event:<原始>, __plan039_silent_drop:true } }`
 * - `compaction_end` ⇒ 走兜底分支 ⇒ `{ type:'unknown', payload:{ event:<原始> } }`
 *
 * ⇒ `e.type === 'message_end'` **永远不成立** ⇒ 函数**恒返回 null**
 * ⇒ 落回 `extractAssistantFailure(session.messages)`，
 * 而 fix-25 自己的注释就写着这条路**会漏判**
 * （SDK 的 `context_edit {replacement:null}` 把被截断的 assistant 整个移出 messages）
 * ⇒ 终局：`{success:true, reply:''}` —— **静默失败**。
 *
 * ⚠️ **同一个函数里已经有前车之鉴**：`pi-runtime.ts` 的 `session.token_usage`
 * 发布路径在 2026-10-22 修过一模一样的病（`finalEvent.message?.usage` 恒为
 * undefined ⇒ token_usage 从没 publish 过）—— **同一个坑，同一个函数，第二次踩**。
 *
 * ⚠️ **量具与被测对象不同形**：`fix-25-long-turn-token-burn.test.ts` 喂的是
 * **原始形状** ⇒ 单测永远绿 ⇒ 生产永远抓不到。
 * ⇒ 本函数现在**两种形状都吃**，且守卫改喂**生产真实形状**。
 *
 * @param e 事件（原始 / 映射后 都接受）。
 * @returns 原始形状的事件（映射后的事件解包 `payload.event`；原始事件原样返回）。
 */
export function unwrapRawEvent(
  e: AssistantFailureEventLike | undefined,
): AssistantFailureEventLike | undefined {
  if (!e) return undefined;
  const rawObj = readPayloadEvent(e.payload);
  if (!rawObj) return e;
  // ⛔ 只有「像原始事件」才解包（`type` 是字符串）——
  //    否则会把任意 payload 误当成事件。
  if (typeof rawObj.type !== 'string') return e;
  // 原始事件的字段**优先**（`type` / `message` / `errorMessage` 都在原始那边）。
  return { ...(e as Record<string, unknown>), ...rawObj } as AssistantFailureEventLike;
}

/**
 * 从回合内收集到的事件里判定「这一轮是不是死局」。
 *
 * 判定顺序（**从后往前**，只看最后一轮）：
 * 1. `compaction_end` 带 `errorMessage` ⇒ SDK 自己的恢复也失败了 ⇒ 直接报错；
 * 2. `message_end` 的 assistant 消息 ⇒ 交给 {@link extractAssistantFailure} 分类。
 *
 * @param events 回合内收集到的事件（`AgentEvent[]`）。
 * @param contextWindow 模型上下文窗口；已知时才能区分「上下文写满」与「输出预算烧完」。
 */
export function extractAssistantFailureFromEvents(
  events: ReadonlyArray<AssistantFailureEventLike> | undefined,
  contextWindow?: number,
): AssistantFailure | null {
  if (!events || events.length === 0) return null;

  // ⭐⭐⭐ v1.0.34 / plan 112 —— **先把「映射后」的事件还原成「原始」事件**。
  //
  // ⚠️ 为什么必须做：生产喂进来的是 `mapEvent()` 映射过的事件
  // （`{type:'unknown', payload:{event:<原始>}}`）⇒ 下面的判据按**原始**
  // 形状写 ⇒ 不解包就**永远匹配不上** ⇒ 函数恒返回 null
  // ⇒ 截断/失败被当成「成功但没话说」⇒ 用户界面上什么都没有。
  // 详见 {@link unwrapRawEvent} 的现场取证。
  const rawEvents = events.map((e) => unwrapRawEvent(e) ?? e);

  // ① SDK 自己的恢复失败（最精确的死因）。
  for (let i = rawEvents.length - 1; i >= 0; i--) {
    const e = rawEvents[i];
    if (e?.type !== 'compaction_end') continue;
    const err = typeof e.errorMessage === 'string' ? e.errorMessage.trim() : '';
    if (!err) continue;
    return {
      kind: 'error',
      message: `上下文恢复失败：${err}`,
    };
  }

  // ② 最后一轮 assistant 消息的截断分类。
  for (let i = rawEvents.length - 1; i >= 0; i--) {
    const e = rawEvents[i];
    if (e?.type !== 'message_end') continue;
    const msg = e.message;
    if (!msg || msg.role !== 'assistant') continue;
    return extractAssistantFailure([msg], contextWindow);
  }

  return null;
}

/**
 * 判定最后一条 assistant 消息是否是失败回合，并给出可读原因。
 *
 * ⚠️ v1.0.33 / fix-25：**这个函数读 `session.messages` 会漏判** ——
 * SDK 的 `context_edit {replacement:null}` 会把被截断的 assistant 整个移出
 * 消息列表 ⇒ 判据要改读**回合内事件流** ⇒ 用
 * {@link extractAssistantFailureFromEvents}。
 *
 * @param messages      会话消息列表（SDK 的 `session.messages`）。
 * @param contextWindow 模型上下文窗口；已知时才能区分「上下文写满」与
 *                      「输出预算烧完」。
 * @returns 失败信息；最后一轮健康时返回 `null`。
 */
export function extractAssistantFailure(
  messages: ReadonlyArray<unknown> | undefined,
  contextWindow?: number,
): AssistantFailure | null {
  if (!messages || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Record<string, unknown> | undefined;
    if (m?.role !== 'assistant') continue;

    if (m.stopReason === 'error') {
      const raw = m.errorMessage;
      const text = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
      if (!text) {
        return {
          kind: 'error',
          message: 'LLM 请求失败（provider 未返回错误详情）',
        };
      }
      // ⭐ v1.0.34 —— 「模型不支持对话」是可行动错误：换成中文说明 + 指引，
      // 但**保留 provider 原文**（不丢证据）。其它错误原样透传。
      const actionable = buildNonChatModelErrorMessage(text);
      return {
        kind: 'error',
        message: actionable ?? `LLM 请求失败: ${text}`,
        ...(actionable ? { code: 'model_not_chat_capable' as const } : {}),
      };
    }

    if (m.stopReason === 'length') {
      const usage = (m.usage ?? {}) as {
        totalTokens?: number;
        output?: number;
        reasoning?: number;
      };
      const contextTokens =
        typeof usage.totalTokens === 'number' && usage.totalTokens > 0
          ? usage.totalTokens
          : undefined;
      const outputTokens = typeof usage.output === 'number' ? usage.output : 0;
      // 归因：**「没有生成空间」是主信号**，上下文占比只用来选措辞。
      //
      // ⭐ v1.0.33 / fix-25 修正：之前要「上下文 ≥ 90%」**且**「output ≈ 0」
      // 才判 'context'。但 fix-25 的真实死局是
      // **上下文 86%（112,994 / 128,000）也照样空转** ——
      // 因为 SDK 钳 `max_output_tokens` 的基线是**上一轮**的权威用量
      // （陈旧），available 已经是负的 ⇒ `max_output_tokens` 塌到 16
      // ⇒ 模型只生成了 16 个 token 就被砍。
      //
      // ⇒ 老规则会把这种死局判成 'output' ⇒ 文案是「可以发送「继续」让任务
      //   接着往下做」⇒ **正是用户实测里无效的那句建议**（连打 6 次「继续」
      //   每次都空手）。
      //
      // ⇒ 现在：**output ≤ 32 ⇒ 没有生成空间 ⇒ 'context'**（两种子情形给
      //   不同措辞，但建议一致：压缩会话 / 新建会话）。
      //   output > 32 ⇒ 烧在 thinking 里 ⇒ 'output'（此时上下文贴不贴顶都
      //   是 thinking 的锅，见实测 `output=16238 / reasoning=16203`）。
      const noRoomToGenerate = outputTokens <= EMPTY_OUTPUT_TOKENS;
      const contextPressed =
            contextWindow !== undefined &&
            contextTokens !== undefined &&
            contextTokens >= contextWindow * CONTEXT_PRESSURE_RATIO;
      const cause: AssistantTruncationCause =
        noRoomToGenerate ? 'context' : 'output';
      const pct =
        contextWindow && contextTokens
          ? `（上下文 ${contextTokens.toLocaleString()} / ${contextWindow.toLocaleString()} tokens）`
          : contextTokens !== undefined
            ? `（上下文 ${contextTokens.toLocaleString()} tokens）`
            : '';
      const message =
        cause === 'context'
          ? (contextPressed
              ? `上下文已达模型上限，模型没有剩余空间输出，本轮被截断${pct}。`
              : `可用输出预算已被压到极限，模型只生成了 ${outputTokens} 个 token 就被截断${pct}。`) +
            `建议压缩会话（点击 token 药丸）或新建会话后继续。`
          : `本轮输出达到单次上限被截断${pct}。` +
            `可以发送「继续」让任务接着往下做。`;
      return { kind: 'truncated', message, cause, contextTokens, contextWindow };
    }

    return null; // 健康的 assistant 回合
  }
  return null;
}
