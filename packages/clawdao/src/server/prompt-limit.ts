/**
 * src/server/prompt-limit.ts —— v1.0.34 / plan 105 W5
 *
 * ## 为什么 sidecar 也要有一道闸（FE 那道不够）
 *
 * plan 105 已经在 **FE 出口**（`packages/web/src/services/chat/promptBudget.ts`）
 * 加了「剥内联 data URL + 字符预算」两道闸。但那道闸**只保护走这个 FE 的客户端**：
 *
 *   - `POST /api/employee/:id/prompt` 是**公开的 HTTP 端点**（只需 token）⇒
 *     任何别的客户端（CLI / 脚本 / 第三方工具 / 另一个版本的 FE）都能
 *     **绕过 FE 直接 POST** 一个 788KB 的 prompt 进来；
 *   - `gateway_prompt`（Rust IPC 代理）也**不经过 FE 的出口** ⇒ 它同样能绕过。
 *
 * ⭐ 真机 2026-11-10 10:22 的事故就证明了这个洞的存在：
 *   一张 578KB 的图 ⇒ `promptChars=788833` ⇒ 7 条并发回合把 sidecar 压死。
 *   当时 FE 侧已经**有**降级逻辑（`attachmentPrompt.ts` 不内联大图），
 *   但那条路径依赖「图片落盘成功」⇒ 落盘一旦失败就退回内联 ⇒ 载荷爆炸。
 *
 * ## 这一层的职责（与 FE 那道**互补**，不是重复）
 *
 * ① **剥内联 data URL** —— sidecar 是**最后一站**，这里剥掉最彻底：
 *    图片本体已经走 `images[]`（原生 content block）通道 ⇒ 正文里那份
 *    是**纯重复投递**，剥掉不损失任何信息。
 * ② **字符硬上限** —— 超了就**截断并带标记**（不静默丢）。
 *
 * ⚠️ 为什么 sidecar 这道是**截断**而不是**拒绝（413）**：
 *   - 拒绝会让「客户端版本旧 ⇒ 整个功能不可用」；
 *   - 截断**保底可用**：最坏情况是模型少看一段尾巴，而不是整轮失败。
 *   ⇒ **上限的作用是「不让载荷失控」，不是「惩罚客户端」**。
 *
 * ## 与 FE 那道的**口径差异**（刻意的）
 *
 * | | FE（promptBudget.ts） | sidecar（本模块） |
 * |---|---|---|
 * | 上限 | 120,000 字符 | 200,000 字符 |
 * | 剥 data URL | ✅ | ✅ |
 * | 位置 | FE 出口（唯一出口） | HTTP 路由入口（**所有**客户端的最后一道） |
 *
 * ⚠️ sidecar 的上限**比 FE 宽松**是刻意的：FE 已经先收窄过一次，
 *   sidecar 这道是**兜底**（防绕过），不该比 FE 更严 ⇒ 否则正常的
 *   「FE 未升级 / 旧客户端」场景会被 sidecar 砍掉。
 *
 * ## 上限怎么定的（真机数据）
 *
 * - 正常员工回合：`promptChars` ≈ **3,000**（10:25:43 那条实测）；
 * - 上下文较满的回合：≈ **13,000**；
 * - 事故那次：**788,833**（内联图片 base64）。
 * ⇒ 200,000 是一个「比正常大 15 倍、但比事故小 4 倍」的位置：
 *   正常业务永远碰不到，异常载荷一定被挡住。
 *
 * @module server/prompt-limit
 */

/** 正文字符上限（sidecar 兜底闸）。 */
export const PROMPT_HARD_LIMIT_MAX_CHARS = 200_000;

/** 剥掉内联 data URL 后留下的说明（模型能看懂「图在别处」）。 */
export const INLINE_IMAGE_STRIPPED_NOTE = '[内联图片数据已剥离：图片随本消息以图片内容块发送]';

/** 截断时留下的标记。 */
export const PROMPT_TRUNCATED_NOTE = '\n…（提示词过长，已截断）';

/**
 * base64 字符集（**粘性**正则 ⇒ 只在指定位置匹配）。
 *
 * ⚠️ 故意**不**用一条贪婪的大正则：`[A-Za-z0-9+/=]+` 会把**下一个** data URL 的
 *   `data` 四个字母一起吃掉（那四个字母也是 base64 字符）⇒ 第二个 URL 就匹配不到
 *   （FE 那份 `promptBudget.ts` 踩过这个坑，见它的注释）。
 * ⇒ 这里同样用**手工扫描**。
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
 * 把正文里的内联 base64 data URL 剥成一句指路说明。
 *
 * ⚠️ 只处理 **base64** 的 data URL（图片/附件用的就是这种）；
 *   非 base64 的 `data:` URI 原样保留（那通常是纯文本，很小）。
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

export interface LimitResult {
  /** 处理后的正文（可直接交给 SDK）。 */
  text: string;
  /** 剥掉了几个内联 data URL。 */
  stripped: number;
  /** 是否被截断。 */
  truncated: boolean;
  /** 原长度。 */
  originalChars: number;
  /** 处理后的长度。 */
  finalChars: number;
}

/**
 * ⭐ **sidecar 侧的最后一道闸**（所有 HTTP 客户端共用）。
 *
 * ① 剥掉正文里的内联 data URL（图片本体走 `images[]` 通道，正文里那份是重复投递）；
 * ② 套字符硬上限（超了带标记截断）。
 *
 * ⚠️ **不改语义**：正常载荷**逐字不变**（`stripped=0 && truncated=false`
 *   ⇒ `text === input`）⇒ 守卫可以精确断言「正常路径零影响」。
 */
export function applyPromptHardLimit(
  text: string,
  maxChars: number = PROMPT_HARD_LIMIT_MAX_CHARS,
): LimitResult {
  const original = text ?? '';
  const stripped = stripInlineDataUrls(original);
  let finalText = stripped.text;
  let truncated = false;

  if (finalText.length > maxChars) {
    const keep = Math.max(0, maxChars - PROMPT_TRUNCATED_NOTE.length);
    finalText = finalText.slice(0, keep) + PROMPT_TRUNCATED_NOTE;
    truncated = true;
  }

  return {
    text: finalText,
    stripped: stripped.stripped,
    truncated,
    originalChars: original.length,
    finalChars: finalText.length,
  };
}
