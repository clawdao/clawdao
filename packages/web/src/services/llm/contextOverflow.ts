/**
 * `services/llm/contextOverflow.ts` —— **上下文溢出**的判定与人话文案。
 *
 * ## ⭐ v1.0.39 / plan 171 —— 本文件现在是 **re-export**（判定只有一份）
 *
 * 取证（plan 171 §1 E4）：判定曾有两份 ——
 *
 * - SDK `pi-ai/dist/utils/overflow.js` 的 `OVERFLOW_PATTERNS`（25 条）；
 * - 本文件原有的 `CONTEXT_OVERFLOW_PATTERNS`（8 条）。
 *
 * ⇒ 两份正则各自漂移 ⇒ 渲染层的判断与 sidecar 的处置对不上。
 *
 * ⇒ **唯一实现**落在 `@clawdao/clawdao/shared/context-overflow`
 *   （sidecar 直接 import，本文件只做转发）⇒ 不可能再出现第二份正则。
 *
 * ## 它解决什么
 *
 * 1. 它与「网关失败 / 没配模型 / 额度用尽」是**另一类**失败：与 provider 无关、
 *    改配置也修不好 ⇒ 不该混在 `llmSetupPrompt.ts` 的网关分类里；
 * 2. `llmSetupPrompt.ts` 加上这段会过 800 行硬门禁（CI 硬阻断）。
 *
 * ## 真机现场
 *
 * 空间 AI 整理（649 个候选）：任务说明 ≈ 18.3 万 token，本地 ollama（窗口 65536）报
 * `Context overflow recovery failed: ... request (183253 tokens) exceeds the available context size`
 * ⇒ 旧实现把**一整坨 JSON** 甩给用户。
 *
 * ⚠️ 本文件**只吃文本**（`isContextOverflowText`）：「任意形态 → 文本」的唯一封装是
 * `llmSetupPrompt.extractGatewayErrorText`，在这里再写一份就是第二份真相源。
 *
 * @module services/llm/contextOverflow
 */

export {
  CONTEXT_OVERFLOW_COPY,
  CONTEXT_OVERFLOW_PATTERNS,
  NON_OVERFLOW_PATTERNS,
  isContextOverflowText,
} from '@clawdao/clawdao/shared/context-overflow';
