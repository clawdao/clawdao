/**
 * services/chat/promptBudget.ts — v1.0.34 / plan 105
 *
 * ## 为什么要有这个模块（真机 2026-11-10 10:22）
 *
 * 侧写侧写（`~/.clawdao/logs/agent-server.log`）：
 *
 * ```
 * 10:23:19.765  POST /api/employee/6f0f0b76/prompt   promptChars=788833
 * ```
 *
 * 用户那次只发了一张 **578 KB** 的图 + 两行文字 ⇒ **788,833 字符**的 prompt。
 * 差额来自 `attachmentPrompt.ts` 的兜底分支：图片**落盘失败**时把
 * `data:image/png;base64,…` **整段内联进正文** ⇒ 578KB × 4/3 ≈ 771KB。
 *
 * ⭐ 更糟的是**重复投递**：那张图**同时**又作为**原生 content block**
 * （`attachmentsToContentBlocks`）发了一遍 ⇒ 同一张图进模型两次。
 *
 * 后果链：
 * 1. sidecar 把 788KB 的用户消息写进会话 JSONL（实测 861KB 文件）
 *    ⇒ **之后每一轮**的上下文都背着这块 ⇒ 越用越慢；
 * 2. 一次重复派发 × N ⇒ 同一会话上并发 N 条 788KB 回合 ⇒ **卡死**；
 * 3. 长回合的 token / 费用按 payload 走 ⇒ 白烧。
 *
 * ## 这个模块的职责（两道闸）
 *
 * ① `stripInlineDataUrls()`：把正文里的 data URL **剥成一句指路说明**
 *    （图片本体走 content block 通道，那才是真正的送达路径）；
 * ② `enforcePromptBudget()`：超预算就**带标记截断**（不静默丢内容）。
 *
 * ## 落点
 *
 * `services/adapters/agent-server.ts` 拼 prompt body 的**那一处**
 * ⇒ CEO 路径与员工路径**一次覆盖**（两边都从这里出去）。
 */

/** 正文的字符预算（≈ 30k token 量级）。超了就是异常，别让它进 LLM。 */
export const PROMPT_BUDGET_MAX_CHARS = 120_000;

/** 剥掉内联 data URL 后留下的说明（模型能看懂「图在别处」）。 */
export const INLINE_IMAGE_STRIPPED_NOTE = '[内联图片数据已剥离：图片随本消息以图片内容块发送]';

/** 截断时留下的标记。 */
export const PROMPT_TRUNCATED_NOTE = '\n…（提示词过长，已截断）';

/**
 * `data:<mime>;base64,<payload>` —— payload 只可能是 base64 字符集。
 *
 * ⚠️ 故意**不**用一条大正则：`[A-Za-z0-9+/=]+` 是**贪婪**的 ⇒ 它的匹配会把
 * **下一个** data URL 的 `data` 四个字母一起吃掉（那四个字母也是 base64 字符）
 * ⇒ 第二个 URL 就再也匹配不到了（实测：`stripped` 从 2 变成 1）。
 * ⇒ 改成**手工扫描**：定位 `data:` → 校验头 → 扫 payload → 回退那 4 个字母。
 */
const BASE64_CHAR = /[A-Za-z0-9+/=]/y;
/** data URL 的 mime 头允许的字符。 */
const MIME_HEADER = /^[a-zA-Z0-9.+/-]*$/;

export interface StripResult {
  /** 处理后的文本。 */
  text: string;
  /** 剥掉了几个 data URL。 */
  stripped: number;
  /** 剥掉了多少字符（近似值：原文长度 − 新长度）。 */
  savedChars: number;
}

/**
 * 把正文里的内联 data URL 剥掉。
 *
 * ⚠️ 只处理 **base64** 的 data URL（图片/附件用的就是这种）；
 * 非 base64 的 `data:` URI 原样保留（那通常是纯文本，很小）。
 */
export function stripInlineDataUrls(text: string): StripResult {
  const src = text ?? '';
  if (!src.includes('data:')) {
    return { text: src, stripped: 0, savedChars: 0 };
  }
  let out = '';
  let cursor = 0;
  let stripped = 0;

  while (cursor < src.length) {
    const start = src.indexOf('data:', cursor);
    if (start === -1) {
      out += src.slice(cursor);
      break;
    }
    const headerEnd = src.indexOf(';base64,', start);
    // 不是 base64 data URL ⇒ 原样保留（可能只是普通文本里出现了 "data:"）。
    if (headerEnd === -1) {
      out += src.slice(cursor, start + 5);
      cursor = start + 5;
      continue;
    }
    const header = src.slice(start + 5, headerEnd);
    if (!MIME_HEADER.test(header)) {
      out += src.slice(cursor, start + 5);
      cursor = start + 5;
      continue;
    }
    // 扫 payload（只吃 base64 字符）。
    let p = headerEnd + ';base64,'.length;
    BASE64_CHAR.lastIndex = p;
    while (p < src.length && BASE64_CHAR.test(src)) p++;
    if (p === headerEnd + ';base64,'.length) {
      // 没有 payload ⇒ 不是 data URL，原样保留。
      out += src.slice(cursor, start + 5);
      cursor = start + 5;
      continue;
    }
    // ⭐ 回退：payload 的贪婪扫描会把**下一个** URL 的 "data" 四个字母吃掉
    // （它们也是 base64 字符）⇒ 这里还回去。
    if (src[p] === ':' && src.slice(p - 4, p) === 'data') {
      p -= 4;
    }
    out += src.slice(cursor, start);
    out += INLINE_IMAGE_STRIPPED_NOTE;
    stripped += 1;
    cursor = p;
  }

  return { text: out, stripped, savedChars: src.length - out.length };
}

export interface BudgetResult {
  /** 处理后的文本（超预算时带截断标记）。 */
  text: string;
  /** 是否被截断。 */
  truncated: boolean;
  /** 原长度。 */
  originalChars: number;
}

/**
 * 给正文套一个字符预算。
 *
 * ⚠️ 截断是**带标记**的（不静默）：被截掉的内容在标记处一目了然。
 */
export function enforcePromptBudget(
  text: string,
  maxChars: number = PROMPT_BUDGET_MAX_CHARS,
): BudgetResult {
  const original = text ?? '';
  if (original.length <= maxChars) {
    return { text: original, truncated: false, originalChars: original.length };
  }
  const keep = Math.max(0, maxChars - PROMPT_TRUNCATED_NOTE.length);
  return {
    text: original.slice(0, keep) + PROMPT_TRUNCATED_NOTE,
    truncated: true,
    originalChars: original.length,
  };
}

export interface AppliedBudget {
  /** 处理后的正文（可直接放进 prompt body）。 */
  text: string;
  /** 剥掉了几个内联 data URL。 */
  stripped: number;
  /** 是否触发了截断。 */
  truncated: boolean;
  /** 原长度。 */
  originalChars: number;
}

/**
 * ⭐ **FE → sidecar 的唯一出口**上的那道闸（CEO 路径与员工路径共用）。
 *
 * ① 剥掉正文里的内联 data URL（图片本体走 content block 通道，不需要重复）；
 * ② 套字符预算（超了带标记截断）。
 *
 * ⚠️ 命中时**打一条 warn**：这类载荷异常必须**看得见**
 *    （真机那次 `promptChars=788833` 如果当时就有这条日志，能省一轮排查）。
 */
export function applyPromptBudget(
  text: string,
  maxChars: number = PROMPT_BUDGET_MAX_CHARS,
): AppliedBudget {
  const stripped = stripInlineDataUrls(text ?? '');
  const budgeted = enforcePromptBudget(stripped.text, maxChars);
  if (stripped.stripped > 0 || budgeted.truncated) {
    console.warn('[promptBudget] prompt budget applied', {
      strippedDataUrls: stripped.stripped,
      savedChars: stripped.savedChars,
      truncated: budgeted.truncated,
      originalChars: budgeted.originalChars,
      finalChars: budgeted.text.length,
    });
  }
  return {
    text: budgeted.text,
    stripped: stripped.stripped,
    truncated: budgeted.truncated,
    originalChars: budgeted.originalChars,
  };
}
