/**
 * 剥掉 JS / TS / Rust 源码里的注释，**用等长空格替换** ⇒ 偏移与行号不变。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * 「读源码的守卫」必须先剥注释再计数/匹配，否则注释里提到的符号名会被
 * 当成代码读出来 ⇒ 守卫恒绿、变异直接漏过（Δ155 在 sidecar `launcher.ts`
 * 上踩过，Δ164 在 `App.tsx` 上又踩了一次，fix-39 又踩了第三次 —— 同一个坑
 * 踩三次的根因就是「每次都重新写一份」）。
 *
 * ── ⭐ 为什么必须是状态机，不能用正则 ────────────────────────────────────
 * 注释符 `//` 与 `/*` 出现在**字符串字面量**里时不是注释
 * （例：`const u = 'https://x'`、`label: '见 // 说明'`）
 * ⇒ 正则实现会在字面量中间把代码砍断 ⇒ 既造假匹配、也丢真匹配。
 *
 * ── ⭐ 为什么用「等长空格」而不是「替换成空串」 ──────────────────────────
 *   · 替换成空串 ⇒ `foo` + `bar` 中间夹一段注释 ⇒ 剥完变成 `foobar`（假匹配）
 *   · 等长空格 ⇒ **偏移与行号完全不变** ⇒ 守卫里用 `^`/`$` 锚点、
 *     用行号定位报错都不会错位。
 *
 * ── 能力边界（写清楚，免得被当成更强的工具）──
 *   · **不解析正则字面量**：形如 `/https:\/\//` 的正则里含 `//`，
 *     会被当成行注释起点。本守卫只用于不含此类正则的文件。
 *   · **不处理 Rust 生命周期标注**（`&'a str`）⇒ 朴素引号配对会失配；
 *     Rust 那条判据另有专门实现。
 *
 * @module scripts/__tests__/helpers/strip-comments
 */

/**
 * @param {string} src 源码文本
 * @returns {string} 注释被去掉、字符串内容原样保留、**长度与行号不变**的文本
 */
export function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < src.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}
