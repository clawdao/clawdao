/**
 * src/capability-warning.ts — capability-drift warning builder (plan 064).
 *
 * Extracted from pi-runtime.ts so the warning block injected into the
 * LLM prompt on pre-prompt re-pin failure is unit-testable without
 * standing up a Pi SDK session.
 *
 * ## Why this exists
 *
 * 2026-09-20 user-reported bug: uploaded an image, employee replied
 * "I can't see the image" + `read` tool returned
 * `omitted: model does not support images`. Root cause was NOT that
 * MiniMax-M3 lacks vision — it was that the session's bound model had
 * drifted (JSONL still said `deepseek/deepseek-v4-flash`) and the
 * pre-prompt re-pin failed silently, so the SDK fed image blocks into a
 * text-only model.
 *
 * `promptEmployee`'s catch handler now (a) logs the drift detail at
 * `console.error`, and (b) calls `buildCapabilityDriftWarning()` to
 * inject a `<system-warning>` block at the very top of `enhancedPrompt`.
 * That tells the LLM "your read() failures are an agent-server env
 * issue, not your capability limit — don't pretend you can't see".
 *
 * Renderer-side surfacing of this is NOT in this file — it lives in
 * plan 061 / v1.0.32 observability. This module is the minimum-viable
 * LLM-facing fix; the renderer can pick it up later by subscribing to
 * `console.error` output or by having pi-runtime push a SSE event
 * (currently out of scope).
 *
 * ## Format contract
 *
 * The block is tagged `<system-warning>` so the LLM (and any future
 * renderer-side parser) can identify it without grepping for source=
 * strings. The renderer-side SSE event types use the same
 * `source="clawdao-runtime"` tag for the same reason.
 */

import {
  formatImageHandlingPlan,
  resolveImageHandlingPlan,
  type ConfiguredVisionModel,
} from './image-fallback-plan';

/** Drift record captured by `promptEmployee` before invoking the builder. */
export interface CapabilityDrift {
  /** Renderer-pinned provider (e.g. `minimax-cn`). */
  pinProvider: string;
  /** Renderer-pinned model id (e.g. `MiniMax-M3`). */
  pinName: string;
  /** Session model's currently-bound provider, or undefined when unset. */
  currentProvider?: string;
  /** Session model's currently-bound model id, or undefined when unset. */
  currentId?: string;
  /** Session model's baseUrl, if known (helps debugging proxy drift). */
  currentBaseUrl?: string;
}

/**
 * Build the `<system-warning>` block injected into the LLM prompt when
 * the pre-prompt re-pin failed. Pure: no I/O, no Date.now, no env reads.
 *
 * Output is always prefixed with `\n\n` so callers can concat as
 * `${warning}${rest}` without worrying about the trailing newline of
 * the previous block. The block ends with `</system-warning>\n\n` so
 * the LLM clearly sees the boundary.
 *
 * The instructions inside are intentionally written in Chinese because
 * the rest of ClawDao's system prompts and employee instructions are
 * in Chinese; mixing languages in the prompt has caused confusion in
 * past regression bugs (see plan 020 §3.4).
 */
export function buildCapabilityDriftWarning(drift: CapabilityDrift): string {
  return (
    `<system-warning source="clawdao-runtime" level="error">\n` +
    `Capability drift detected this turn:\n` +
    `  - renderer pin: ${drift.pinProvider}/${drift.pinName}\n` +
    `  - session model: ${drift.currentProvider ?? '?'}/${drift.currentId ?? '?'}\n` +
    `The Pi agent-server failed to re-pin the session to the renderer's expected model ` +
    `(resolvePinnedModel threw, e.g. catalog miss + no fallback baseUrl). ` +
    `This is an agent-server ENV issue, NOT a model capability limit. ` +
    `If Pi SDK strips image blocks or read() returns "model does not support images", ` +
    `that signal is untrustworthy this turn — the LLM is still vision-capable ` +
    `in principle; the agent-server just couldn't align the session to the renderer pin.\n` +
    `Action: tell the user to check Settings → Models and the agent-server log; ` +
    `do NOT pretend you saw the image or used a tool that the SDK stripped.\n` +
    `</system-warning>\n\n`
  );
}

/**
 * 本轮用户附了图，但会话模型**声明**不接受 `image` 输入 —— 诊断信息。
 *
 * 与 `CapabilityDrift` 的区别：那个是「re-pin 失败」（ENV 异常），
 * 这个是「模型自己说话：我不吃图像」（能力事实）。两者都不能静默。
 */
export interface ImageInputMismatch {
  /** 会话模型 provider（如 `deepseek`）。 */
  provider?: string;
  /** 会话模型 id（如 `deepseek-flash`）。 */
  modelId?: string;
  /** 本轮被丢掉的图片张数。 */
  imageCount: number;
  /** 模型声明的输入模态（如 `['text']`）；`undefined` = 未知。 */
  inputModalities?: readonly string[];
  /**
   * 本机**已配置密钥**且声明能读图的模型（`configured-vision-models` 读取）。
   * 用于把「直调视觉模型」这一步写得**可直接执行**（给出具体模型），
   * 而不是让模型自己去翻设置页。
   */
  visionModels?: readonly ConfiguredVisionModel[];
}

/**
 * 模型声明的输入模态里**是否包含** `image`（能读图）。
 *
 * 单一判据：`isImageInputDropped`、提示词注入的取舍（`skills/fallback-only`）、
 * 会话重钉（`pi-runtime.needsCapabilityRepin`）都读它 ⇒ 不存在「一处说能读、
 * 另一处说不能读」的镜像实现（coding-standards §10）。
 *
 * `undefined`（模型对象缺字段）= **未知** ⇒ 返回 `false`（按「不能读」处理，
 * 但它不会触发 warning，见 `isImageInputDropped`）。
 */
export function modelReadsImages(inputModalities: readonly string[] | undefined): boolean {
  return Array.isArray(inputModalities) && inputModalities.includes('image');
}

/**
 * 本轮图片进不了模型时注入的 `<system-warning>` 块（与 drift 块同一个格式契约）。
 *
 * ## 为什么必须存在（真机 2026-12，批注 #3 / #4）
 *
 * 用户上传图 → 会话落在**纯文本**模型上 → SDK 把 image blocks **静默**换成
 * `(image omitted: model does not support images)` → `read` 工具返回
 * `[Current model does not support images…]` → 模型**自己去猜下一步**：
 *
 * ```
 * read 读图（失败）→ 试 image-understanding 技能（pip 装脚本）→
 * 没有 Python（环境图）→ 才想到用密钥调外部视觉模型
 * ```
 *
 * 这条顺序是**反的**，而且用户完全看不到“为什么我看不到图”。
 *
 * ⇒ 现在：（1）sidecar 日志 + 这个块把事实**说出来**（不再静默）；
 *      （2）顺序**只由 `image-fallback-plan` 决定**（用户批注 #4 定稿）：
 *       ① 用**已配置密钥**的视觉模型直调（兜底第一名，一步到位）；
 *       ② 换一个声明能读图的模型；
 *       ③ 最后才装本地脚本（且先说要装什么）。
 *
 * ⚠️ 这里**不写任何技能 id / 模型名**（global-dev-rules §1）：
 *   技能由技能目录描述；视觉模型由**本机真实配置**（`visionModels`）传入。
 */
export function buildImageInputMismatchWarning(detail: ImageInputMismatch): string {
  const model = `${detail.provider ?? '?'}/${detail.modelId ?? '?'}`;
  const declared = detail.inputModalities?.length
    ? `[${detail.inputModalities.join(', ')}]`
    : '?（未知）';
  const plan = resolveImageHandlingPlan({
    modelReadsImages: modelReadsImages(detail.inputModalities),
    visionModels: detail.visionModels,
  });
  return (
    `<system-warning source="clawdao-runtime" level="warn">\n` +
    `图片**没有**进入你的上下文：本轮用户附了 ${detail.imageCount} 张图，` +
    `但当前生效的模型 ${model} 声明的输入模态是 ${declared}（不包含 image）` +
    `⇒ 平台把图片换成了占位文字。这是**模型能力事实**，不是环境故障。\n` +
    `⚠️ 不要假装看到了图，也不要说“图片太小/模糊”之类猜测。\n` +
    `⚠️ 提示：技能清单里名字听起来像「看图能力」的条目，本质是**模型能力标签**（表示某个模型能读图），` +
    `不是“必须先跑一遍的技能”；能直调视觉模型时**直接调**，不要先装环境。\n` +
    `正确的兜底顺序（不要跳步）：\n` +
    formatImageHandlingPlan(plan) +
    `</system-warning>\n\n`
  );
}

/**
 * 本轮图片是否会被 SDK 丢掉？
 *
 * 纯函数，与 SDK 的 `downgradeUnsupportedImages`（`model.input.includes('image')`）
 * **同一判据** —— 只是我们提前把它**说出来**而不是静默替换成占位符。
 *
 * `input` 为 `undefined`（模型对象缺字段）⇒ 按“未知”处理，**不报警**：
 * 那种情况下 SDK 自己会 fallback，报错只会变成噪音。
 */
export function isImageInputDropped(
  inputModalities: readonly string[] | undefined,
  imageCount: number,
): boolean {
  if (imageCount <= 0) return false;
  if (!Array.isArray(inputModalities)) return false;
  return !modelReadsImages(inputModalities);
}