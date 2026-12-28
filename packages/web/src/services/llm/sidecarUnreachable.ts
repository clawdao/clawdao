/**
 * `services/llm/sidecarUnreachable.ts` —— 这次失败「**到底有没有送到 sidecar**」（Δ179）。
 *
 * ## 为什么单独一个文件（v1.0.38）
 *
 * `llmSetupPrompt.ts` 是「聊天失败该显示什么 / 该不该弹引导」的真值源，加上本判据会过
 * 800 行硬门禁（CI 硬阻断）⇒ 按职责拆开：**「该不该给用户一句话」与「该不该重发」是两个
 * 互相独立的问题**（见下方原注释），本来就该分居两个模块。
 *
 * ⚠️ 依赖方向只有一条：`sidecarUnreachable → llmSetupPrompt`（复用它的
 * `extractGatewayErrorText` —— 「任意形态 → 文本」的唯一封装）。
 */

import { extractGatewayErrorText } from './llmSetupPrompt';

/**
 * 这次失败是「**请求根本没送到 sidecar**」吗？
 *
 * ── 为什么需要单独一个判据（Δ179）───────────────────────────────────────
 * 聊天失败里有两个**互相独立**的问题，此前被一个 `isGuided` 布尔值混成一件：
 *   ① 该不该给用户一句话（分类 / 文案）        → `resolveChatFailure` 回答
 *   ② 该不该**重发**这次请求（传输 / 副作用）  → 本函数回答
 * `isGuided=false` 只回答了 ①，而 `SessionPanel` 拿它当 ② 的答案 ——
 * 于是「认不出来」被读成「sidecar 不可达」，落进「退回普通流式」，
 * **把整个 prompt 重发一遍**。
 *
 * ⭐ Δ177 让这条路径的流量大涨：自有 Key 的凭证 / 额度 / 限流失败原本
 *   都是 `isGuided=true`（停在气泡，不重发），改成按归因分流后它们变成
 *   `isGuided=false` ⇒ **全部落进重发分支**。而拿到 provider 错误恰恰
 *   **证明 sidecar 是可达的** ⇒ 重发的前提不成立。
 *
 * 代价不只是多一次请求：若第一次已经**流式吐了若干 token** 才断，
 * 那一段**已经计费**，重发就是**双倍计费**（plan D5/D6「允许重发的窗口
 * ≠ 重发安全」）。工具能力也会在这一轮整个丢掉。
 *
 * ── 判据是**结构性的**，不是启发式 ──────────────────────────────────────
 * Rust 侧 `commands/gateway.rs` 的全部错误出口（已逐条查过）：
 *   · `gateway_prompt: request failed: {e}`    ← **唯一**表示没送到
 *   · `gateway_prompt: read body failed: {e}`  ⇒ 连上了、状态码都拿到了
 *   · `gateway_prompt: client build failed: {e}`
 *   · `gateway_prompt: path not allowed: {path}`（调用方 bug）
 *   · `Gateway error: {status} — {text}`           ⇒ sidecar 明确应答
 * 只认第一条：`read body failed` 看着像传输失败，其实**证明 sidecar 在线**
 * （状态码已经拿到），把它算成「不可达」就会重发。
 * 这个字面量由 `sidecarUnreachableContract.test.ts` 跨语言钉住。
 */
export function isSidecarUnreachable(input: unknown): boolean {
  return /gateway_prompt:\s*request failed:/.test(extractGatewayErrorText(input));
}
