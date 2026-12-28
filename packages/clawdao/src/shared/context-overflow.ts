/**
 * `shared/context-overflow.ts` —— **上下文溢出**（内容太多，模型一次读不完）
 * 的**唯一判定实现**（sidecar ↔ 渲染层同源）。
 *
 * ## 为什么提到 shared（v1.0.39 / plan 171）
 *
 * 取证（plan 171 §1 E4）：**同一个语义，本仓有两份判定** ——
 *
 * | 位置 | 形态 | 条数 |
 * |---|---|---|
 * | SDK `pi-ai/dist/utils/overflow.js` | `OVERFLOW_PATTERNS` | 25 |
 * | 渲染层 `packages/web/src/services/llm/contextOverflow.ts` | `CONTEXT_OVERFLOW_PATTERNS` | 8 |
 *
 * ⇒ 两份正则会**各自漂移** ⇒ 渲染层说「是溢出」而 sidecar 说「不是」
 * ⇒ 用户看到的技术细节与系统实际处置**对不上**。
 *
 * ⇒ 收敛到本模块：sidecar 直接 import，渲染层
 *   `services/llm/contextOverflow.ts` 改为 **re-export** ⇒ 不可能再有两份。
 *
 * ## 本模块的判据来源
 *
 * - SDK 的 25 条（`pi-ai/dist/utils/overflow.js` 的 `OVERFLOW_PATTERNS`）——
 *   覆盖 Anthropic / OpenAI / Google / Groq / llama.cpp / Ollama / MiniMax …
 * - 渲染层原有的 8 条 —— 补上 SDK **没有**的中文措辞与几个宽口径措辞
 *   （`上下文超限` / `context overflow` / `context window is full` …）。
 *
 * ⚠️ **只认明确的措辞**：宁可漏判（退回原文）也不误判（把别的失败改写成人话
 * = 谎报；更糟的是 plan 171 D3 会因此去**重试**一个不是超窗的错误）。
 *
 * ## ⭐ 为什么要带「非超窗排除」
 *
 * SDK 的 `NON_OVERFLOW_PATTERNS` 排除了一类**假阳性**：限流 / 服务不可用
 * （例：`ThrottlingException: Too many tokens, please wait before trying again.`
 * —— 它同时命中 `too many tokens` 这条超窗正则）。
 *
 * ⇒ plan 171 D3 的兜底会对「已确认超窗」重试一次 ⇒ **误判 = 白白多打一次
 * 400 / 多烧一次 token** ⇒ 排除规则必须跟判定同源（§10 单一机制）⇒ 一起放这里。
 *
 * @module shared/context-overflow
 */

/**
 * 各家（本地 ollama / OpenAI / Anthropic / Google / llama.cpp / MiniMax …）
 * 对「上下文装不下」的措辞。
 *
 * ⚠️ 只认**明确**的措辞：宁可漏判（退回原文）也不误判。
 */
export const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  // ── SDK（`pi-ai/dist/utils/overflow.js` 的 `OVERFLOW_PATTERNS`，25 条）──
  /prompt (?:is )?too long/i, // Anthropic / z.ai
  /prompt exceeds max length/i, // z.ai CN 端点
  /request_too_large/i, // Anthropic 字节超限（HTTP 413）
  /input is too long for requested model/i, // Amazon Bedrock
  /exceeds the context window/i, // OpenAI（Completions & Responses）
  /exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i, // OpenAI 兼容代理
  /input token count.*exceeds the maximum/i, // Google Gemini
  /maximum prompt length is \d+/i, // xAI
  /reduce the length of the messages/i, // Groq
  /maximum context length is \d+ tokens/i, // OpenRouter
  /exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i, // OpenRouter / Poolside
  /input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i, // Together AI
  /exceeds the limit of \d+/i, // GitHub Copilot
  /exceeds the available context size/i, // llama.cpp / ollama（170 真机命中这条）
  /greater than the context length/i, // LM Studio
  /context window exceeds limit/i, // MiniMax
  /exceeded model token limit/i, // Kimi For Coding
  /too large for model with \d+ maximum context length/i, // Mistral
  /prompt has [\d,]+ tokens?, but the configured context size is \d+ tokens?/i, // DS4
  /model_context_window_exceeded/i, // z.ai 非标准 finish_reason
  /prompt too long; exceeded (?:max )?context length/i, // Ollama 显式超窗
  /range of input length should be/i, // DashScope / Qwen
  /context[_ ]length[_ ]exceeded/i, // 通用兜底
  /too many tokens/i, // 通用兜底
  /token limit exceeded/i, // 通用兜底

  // ── 渲染层原有（`services/llm/contextOverflow.ts`，8 条）——
  //    补 SDK **没有**的中文措辞 + 几个宽口径措辞 ─────────────────────
  /maximum context length/i, // 宽口径（不带 token 数）
  /context[_\s-]?length[_\s-]?exceeded/i, // 宽口径（含 `context length exceeded`）
  /context overflow/i, // 中转商 / SDK 自己的措辞
  /context window (?:is )?(?:full|exceeded|overflow)/i, // 「context window is full」
  /上下文(?:恢复|长度|窗口)?(?:失败|超限|溢出|不足)/, // 中文（渲染层真机命中）
];

/**
 * **假阳性排除**：命中超窗措辞、但其实是「限流 / 服务不可用」的错误。
 *
 * ⚠️ 不排除的后果不是「文案难看」，而是 plan 171 D3 会**去重试一次**一个
 * 跟上下文毫无关系的错误（多烧一次 token、可能再吃一次 429）。
 */
export const NON_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /^(Throttling error|Service unavailable):/i, // AWS Bedrock 的人类可读前缀
  /rate limit/i, // 通用限流
  /too many requests/i, // 通用 HTTP 429
];

/** 这段文本是不是「内容太多，模型一次读不完」。 */
export function isContextOverflowText(text: string): boolean {
  if (!text) return false;
  if (NON_OVERFLOW_PATTERNS.some((re) => re.test(text))) return false;
  return CONTEXT_OVERFLOW_PATTERNS.some((re) => re.test(text));
}

/**
 * 给用户看的人话（**含三条可执行动作**；不点名任何 provider、不带 token 数字）。
 *
 * ⚠️ 不要往里塞技术细节：`invalid_request_error` / `183253 tokens` 这类东西
 * 正是真机上用户抱怨「直接输出 JSON」的原因。
 */
export const CONTEXT_OVERFLOW_COPY =
  '这次要处理的内容太多了，模型一次读不完（超过了它的「上下文」上限），所以没能跑起来。\n\n' +
  '可以这样处理：\n' +
  '1. 回到「空间 › 整理」，先手动清掉一批临时目录里的文件，再点一次整理；\n' +
  '2. 在整理面板的「模型」下拉里换一个上下文更大的模型；\n' +
  '3. 把输入框里的任务说明删掉一部分文件清单再发送。';
