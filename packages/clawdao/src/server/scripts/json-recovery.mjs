/**
 * scripts/pi-gateway/src/scripts/json-recovery.mjs — review fix #32
 *
 * Shared helpers for "parse JSON from a possibly-noisy LLM response".
 * Used by memory-extract.mjs and daily-consolidate.mjs (and any future
 * skill that asks an LLM for structured output).
 *
 * Models occasionally wrap JSON in markdown code fences, prepend prose,
 * or close braces mid-stream. We try strict parse first, fall back to a
 * brace-balanced extractor, and finally surface the raw text so callers
 * can log it.
 */

/** Try a strict JSON.parse on `text.trim()`. Returns an object or null. */
export function safeParseJsonObject(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Walk `text` character by character and return the first balanced `{ ... }`
 * block that JSON.parses. Survives code-fence wrappers and prose preambles.
 * Returns `null` if no balanced block parses.
 */
export function extractFirstJsonObject(text) {
  if (typeof text !== 'string') return null;
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        const candidate = text.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          // keep walking; the next balanced block might parse
          start = -1;
        }
      }
    }
  }
  return null;
}

/**
 * 修复「字符串里出现未转义双引号」这一类**可救**的非法 JSON。
 *
 * ## 为什么需要它（真机取证 2026-12-06，plan 166 §6 判据 8）
 *
 * 本地/中文模型很常在 JSON 字符串值里直接写裸引号：
 *
 * ```json
 * { "reason": "内容涉及星舰推进器，仅"space"标签太宽泛" }
 * ```
 *
 * 这是**非法 JSON**，`JSON.parse` 必炸；而 `extractFirstJsonObject` 也救不回来
 * ⇒ 整轮 L4 AI 整理**零提案**，运行记录却写成 `done`（用户看到「整理完成、什么都没有」）。
 *
 * ## 判据（保守：宁可救不回来，也不改坏合法 JSON）
 *
 * 字符串里的一个 `"` 只有在**后面紧跟结构字符**（`,` `}` `]` `:` 或文本结束，
 * 允许中间有空白）时才算「收尾引号」；否则判定为**串内裸引号**并转义成 `\"`。
 *
 * ⚠️ 能力边界：串内裸引号后面恰好跟着 `,` / `}` 这类结构字符时会被误判成收尾
 * ⇒ 修完仍然 `JSON.parse` 失败 ⇒ 返回 `null`（**与修复前一样，不更糟**）。
 * 调用方必须自己处理 `null`。
 *
 * @param {string} text
 * @returns {string} 修复后的文本（没有可修的东西 ⇒ 原样返回）
 */
export function repairUnescapedQuotes(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  const CLOSERS = new Set([',', '}', ']', ':']);
  let out = '';
  let inString = false;
  let changed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inString) {
      out += c;
      if (c === '"') inString = true;
      continue;
    }
    if (c === '\\') {
      // 保留既有转义（`\"` / `\\` / `\n` …）—— 下一个字符原样带走
      out += c + (text[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      const next = j < text.length ? text[j] : null;
      if (next === null || CLOSERS.has(next)) {
        out += c; // 收尾引号
        inString = false;
      } else {
        out += '\\"'; // 串内裸引号
        changed = true;
      }
      continue;
    }
    out += c;
  }
  return changed ? out : text;
}

/**
 * 尽量从「可能很脏」的模型输出里拿到一个对象。
 *
 * 顺序：严格解析 → 花括号平衡提取 → **修复串内裸引号后**再走前两步。
 * 全都失败 ⇒ `null`（**调用方必须自己处理**，不许当成「空结果」）。
 *
 * @param {string} text
 * @returns {Record<string, unknown> | null}
 */
export function parseJsonRobust(text) {
  if (typeof text !== 'string') return null;
  const direct = safeParseJsonObject(text) ?? extractFirstJsonObject(text);
  if (direct) return direct;
  const repaired = repairUnescapedQuotes(text);
  if (repaired === text) return null;
  return safeParseJsonObject(repaired) ?? extractFirstJsonObject(repaired);
}
