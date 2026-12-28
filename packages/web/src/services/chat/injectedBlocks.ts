/**
 * services/chat/injectedBlocks.ts — v1.0.33 / fix-41：**用户消息里的系统注入块**（统一剥离器）
 *
 * ## 它解决什么（真机取证，2026-10-29）
 *
 * 用户截图报：重启客户端后，聊天里**多出一大坨**「本轮相关技能详解」文本。
 *
 * ⭐ 取证结论（`~/ClawDao/sessions/` 958 条 user 消息的统计）：
 *
 * | 注入块 | 出现条数 | 落盘形态 |
 * |---|---:|---|
 * | `<project cwd=…>` + `## 项目目录规则` | 941 | **头部**（sidecar 前置） |
 * | `## 本轮相关技能详解` | **47** | **尾部**（FE 追加） |
 * | `## ⏰ 定时/周期任务…` / `## 🧠 记忆任务…` | 2 | **尾部**（FE 追加） |
 * | `[本轮相关技能]`（sidecar 旧版） | 0 | **尾部**（sidecar 追加） |
 *
 * ⇒ **症状的根因不是「渲染错了」，而是「落盘的内容 ≠ 展示的内容」**：
 *
 * - 命中技能的完整说明被**拼进用户消息正文尾部**再发给 sidecar；
 * - sidecar 把**整条消息**（含注入块）原样写进 JSONL；
 * - 重启后 `hydrateFromSidecar` 走 `toRenderableMessage` ⇒ 只有
 *   `stripInjectedProjectContext` 剥**头部** ⇒ **尾部那坨原样渲染出来**。
 *
 * ⭐⭐ 同一会话里**实时路径**显示的是用户原话（FE 本地 state），**重载路径**显示的是
 *   带注入块的长文本 ⇒ 这正是 plan 077 修过的「实时 / 重载分叉」的同一种病。
 *
 * ## 为什么是「读侧剥离」而不是「写侧不注入」
 *
 * 注入块**必须**发给 LLM（它是「按需层」，靠它把命中技能的说明送进上下文）。
 * 但它**不该**出现在用户气泡里 —— 那是给 LLM 看的上下文，不是用户说的话。
 *
 * ⇒ 磁盘上的原始记录保持完整（可审计、可复现），
 *   **读侧投影时统一剥掉**（本模块）。
 *
 * ## ⭐⭐ 为什么每个标记都要配一个「结构探针」
 *
 * ⚠️ 真实的失败模式（用户**正在**讨论这个 bug ⇒ 他很可能把自己的分析粘进聊天）：
 *   正文里出现「## 本轮相关技能详解」这几个字 ⇒ 朴素的「按标记截断」
 *   会把用户**自己的话**也截掉（气泡里凭空少一截 ⇒ 用户更困惑）。
 *
 * ⇒ 每个标记配一个**结构探针**：标记之后**必须紧跟**注入块特有的结构，
 *   才认定「这确实是注入块，不是用户正文」。
 *
 *   例：`## 本轮相关技能详解` 之后必须紧跟 `\n\n### `（真块是
 *   「标题 / 空行 / `### <id>` / 描述」四行结构）⇒ 用户随手写个标题不会命中。
 *
 * ⭐ 探针是**契约**：改了块的格式就必须同步改探针，
 *   否则**剥离会静默失效**（bug 原样复现）⇒ 守卫 `injectedBlocks.test.ts`
 *   会拿「生产端真实产出」逐字比对，把漂移变成**红**。
 *
 * @module services/chat/injectedBlocks
 */
import {
  SKILL_DETAIL_BLOCK_TITLE,
  SELECTED_SKILLS_BLOCK_TITLE,
} from '@clawdao/clawdao/shared/skill-detail-block';
import { INSTRUCTION_BLOCK_TITLES } from './onDemandInstructions';

/**
 * ⭐ 尾部注入块的标记 + 结构探针。
 *
 * ⚠️ 每一条都必须与「生产它的那一处」逐字一致 —— 改一边不改另一边 ⇒
 *   块会漏进气泡（或用户正文被误切）。守卫会同时钉住两端。
 */
export interface TailInjectedMarker {
  /** 哨兵文本。 */
  marker: string;
  /**
   * ⭐ 结构探针：**必须紧跟在 marker 之后**的那段文本。
   *
   * 空串 = 不做探针校验（仅在确定无歧义时用；当前没有这种条目）。
   */
  probe: string;
  /** 这个标记是谁产的（维护线索）。 */
  source: string;
}

/**
 * ⭐ sidecar 旧版按需层的标记（**历史数据专用**）。
 *
 * ⚠️ fix-41 之后 sidecar 改用共享的 `SKILL_DETAIL_BLOCK_TITLE` ⇒
 *   这个标记**只**用于剥 2026-10-29 之前落盘的旧数据。
 *   ⇒ 守卫会断言「sidecar 不再产出 `[本轮相关技能]`」。
 */
export const LEGACY_SIDEcar_ON_DEMAND_TITLE = '[本轮相关技能]';

/** ⭐ 全部尾部注入块标记（唯一清单）。 */
export const TAIL_INJECTED_MARKERS: readonly TailInjectedMarker[] = [
  {
    // ── 按需层技能说明（**唯一活跃生产方 = sidecar**）─────────────────
    marker: SKILL_DETAIL_BLOCK_TITLE,
    probe: '\n\n### ',
    source: 'shared/skill-detail-block（sidecar 注入）',
  },
  // ── FE 侧按需指令（plan 075 W1：定时 / 记忆）──────────────────────
  {
    marker: INSTRUCTION_BLOCK_TITLES.scheduled,
    probe: ' — 强制使用 ',
    source: 'services/chat/onDemandInstructions（FE 注入）',
  },
  {
    marker: INSTRUCTION_BLOCK_TITLES.memory,
    probe: ' — 强制使用 ',
    source: 'services/chat/onDemandInstructions（FE 注入）',
  },
  // ── sidecar 侧「用户显式指定的能力」──────────────────────────────
  {
    marker: SELECTED_SKILLS_BLOCK_TITLE,
    probe: '\n用户为本轮消息显式选择了以下能力',
    source: 'server/pi-runtime.ts（sidecar 注入）',
  },
  // ── 历史数据：sidecar 旧版按需层 ──────────────────────────────────
  {
    marker: LEGACY_SIDEcar_ON_DEMAND_TITLE,
    probe: '\n以下技能与本轮任务可能相关',
    source: '（历史数据专用，sidecar 已不再产出）',
  },
];

/**
 * ⭐ 在文本里找**第一个**「标记 + 探针」都成立的注入块起点。
 *
 * ⚠️ 必须扫描**所有**出现位置：用户正文里可能先出现一个「假标记」
 *   （探针不成立），而**后面**才是真注入块 ⇒ 只看第一次出现会漏掉真块。
 *
 * @returns 注入块的起始下标；没有则 -1
 */
function findInjectionStart(text: string, m: TailInjectedMarker): number {
  let from = 0;
  for (;;) {
    const idx = text.indexOf(m.marker, from);
    if (idx < 0) return -1;
    if (!m.probe || text.startsWith(m.probe, idx + m.marker.length)) return idx;
    // ⭐ 这个出现位置不是注入块 ⇒ 继续往后找。
    from = idx + m.marker.length;
  }
}

/**
 * ⭐ 剥离**尾部**的系统注入块。
 *
 * @param text 落盘的 user 消息正文
 * @returns 剥掉尾部注入块后的用户原话
 */
export function stripTailInjectedBlocks(text: string): string {
  if (!text) return text;

  // ⭐ 找**最早**成立的注入块起点（多个块时取最靠前的那个 ⇒ 一次截断全剥掉）。
  let cutAt = -1;
  for (const m of TAIL_INJECTED_MARKERS) {
    const idx = findInjectionStart(text, m);
    if (idx >= 0 && (cutAt < 0 || idx < cutAt)) cutAt = idx;
  }
  if (cutAt < 0) return text;

  // ⚠️ 标记之前必须还有内容 —— 否则整条消息就是一个注入块
  //   （纯 system 轮次：只有注入、没有真实输入）⇒ 那时应该整条丢掉，
  //   但「丢掉整条」是**投影层**的决策（`toRenderableMessage`），
  //   这里只负责剥 ⇒ 返回空串，由调用方决定丢弃。
  //
  // ⭐⭐ 只去掉**末尾的换行**（注入块与正文之间的分隔符），
  //   **不碰用户自己的行尾空格** ⇒ 剥离结果与用户原话**逐字相等**。
  //   （曾经用 `trimEnd()` ⇒ 把用户原话末尾的空格也吃了 ⇒ 气泡里的字
  //     与用户敲的不一致 —— 「逐字相等」这条守卫生生过它。）
  return text.slice(0, cutAt).replace(/(\r?\n)+$/, '');
}

/**
 * ⭐ 剥掉**头部**注入块（sidecar 前置的 project context）。
 *
 * ⚠️ 这一段历史上是 `stripInjectedProjectContext`（`services/chat/types.ts`）。
 * 本模块只管尾部 ⇒ 头部逻辑**留在原处**（避免动一个被 4 处引用的公共函数），
 * 但**两者必须成对调用** —— 见 `stripAllInjectedBlocks`。
 */
export function stripHeadInjectedBlocks(text: string): string {
  if (!text) return text;
  let out = text;
  if (out.startsWith('<project cwd=')) {
    const close = out.indexOf('</project>');
    if (close >= 0) out = out.slice(close + '</project>'.length);
  }
  out = out.trimStart();
  if (out.startsWith('## 项目目录规则')) {
    // 注入的 bullet 列表内部没有空行 ⇒ 第一个 `\n\n` 就是与真实输入的分界。
    const gap = out.indexOf('\n\n');
    if (gap >= 0) out = out.slice(gap + 2);
  }
  return out.trimStart();
}

/**
 * ⭐ UI 改版反馈③ —— 剥掉**附件 prompt 文本**。
 *
 * 同计划里的另一类「落盘的内容 ≠ 展示的内容」：`attachmentPrompt.ts` 的
 * `buildAttachmentPromptSuffix()` 为了让 LLM 读到上传文件，把
 *   `[图片附件: name，已保存到: path，请用 read 工具查看]` / `[文件: …]` /
 *   `[附件: … (mime)]` 等**文本替身**拼进 user 正文尾部再发 sidecar ⇒
 * sidecar 把整条原样写进 JSONL。重启后读侧只剥了「系统注入块」，
 * 这些附件替身就漏进用户气泡 ⇒ 用户看到「历史消息变成一坨文本」。
 *
 * ⭐ 为什么用「逐行白名单」而不是「见 `[` 就截」：
 *   用户很可能**正在讨论这个 bug**，把 `[图片附件: …]` 原样粘进聊天。
 *   ⇒ 只剥**每一行都精确命中已知产物格式**的尾部区段，正文里手写的
 *   近似字样（哪怕很像）一律保留。这与 `stripTailInjectedBlocks` 的
 *   「标记 + 结构探针」是同一条纪律。
 */
const ATTACHMENT_PROMPT_LINE: readonly RegExp[] = [
  // buildAttachmentPromptSuffix：图片落盘成功
  // （v1.0.39 / plan 189 之前是「请用 read 工具查看」—— 历史消息里仍有旧写法，两种都要剥）
  /^\[图片附件: [^\]\n]+，已保存到: [^\]\n]+，(?:请用 read 工具查看|图片已随本消息发送，直接查看即可，无需用 read 工具读取)\]$/,
  // buildAttachmentPromptSuffix：图片无落盘（未内联）
  /^\[图片附件: [^\]\n]+（未内联；如需分析可用 Pi 原生工具读图）\]$/,
  // ATTACHMENT_IMAGE_NOT_INLINED_NOTE（全角冒号 + 落盘路径说明）
  /^\[图片附件：[^\]\n]+（正文未内联图片数据[^\]\n]*）\]$/,
  // 文本文件（snippet 可能多行 —— 匹配开头行，正文不在此列）
  /^\[文件: [^\]\n]+\]$/,
  // 其它附件 metadata
  /^\[附件: [^\]\n]+ \([^\]\n]+\)\]$/,
];

function isAttachmentPromptLine(line: string): boolean {
  return ATTACHMENT_PROMPT_LINE.some((re) => re.test(line));
}

export function stripAttachmentPromptSuffix(text: string): string {
  if (!text) return text;
  const lines = text.split('\n');
  // 从尾往前剥：连续的附件替身行（前面需有空行分隔 ⇒ 是生产端拼上去的 suffix，
  // 不是用户正文里紧挨着写的一段）。剥到第一个非附件行即停。
  let cut = lines.length;
  while (cut > 0) {
    const line = lines[cut - 1];
    if (!line || !isAttachmentPromptLine(line)) break;
    cut--;
    // 附件替身之间用空行分隔；suffix 与前一条正文之间也有空行。
    if (cut > 0 && lines[cut - 1] === '') cut--;
  }
  if (cut === lines.length) return text;
  return lines.slice(0, cut).join('\n').replace(/(\r?\n)+$/, '');
}

/**
 * ⭐⭐ 剥离**全部**注入块（头部 + 尾部 + 附件替身）。
 *
 * ⚠️ 顺序要紧：**先剥尾部、再剥头部**。
 *
 * 理由：头部块（`<project cwd=…>` / `## 项目目录规则`）在**前面**，
 * 尾部块在**后面**。若先剥头部，用户正文里若含「## 项目目录规则」字样
 * （极少见）就可能把后面的真内容一起误切；先剥尾部则尾标记的判定
 * 不受头部剥离影响（头部剥离不会产生/吞掉尾标记）。
 *
 * @param text 落盘的 user 消息正文
 * @returns 用户的真实输入（可能为空串 —— 纯注入轮次）
 */
export function stripAllInjectedBlocks(text: string): string {
  return stripHeadInjectedBlocks(stripAttachmentPromptSuffix(stripTailInjectedBlocks(text)));
}
