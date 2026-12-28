/**
 * 去掉源码里的注释，**保留字符串字面量内容**（含模板串与转义）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * 「读源码的守卫」必须先剥注释再计数/匹配，否则注释里提到的符号名会被
 * 当成代码读出来 ⇒ 守卫恒绿、变异直接漏过（Δ155 在 sidecar `launcher.ts`
 * 上踩过，Δ164 在 `App.tsx` 上又踩了一次 —— 同一个坑踩两次）。
 *
 * ── ⭐⭐ 为什么必须是状态机，不能用正则 ────────────────────────────────────
 * 本仓**曾经有三份各自实现的 `stripComments`**，而它们并不等价：
 *   · `sidecarEventContract.test.ts` —— 状态机，跟踪引号与转义（唯一正确的）
 *   · `accountLogoutClearsGateway.test.ts` —— 正则 + `[^:]` 启发式
 *   · `gatewayBubbleCopyCoverage.test.ts` —— 正则，且块注释替换成 `''`
 * 后两份在**字符串字面量里的 `//`** 处会误截断：
 *   `const u = 'https://x'` 靠 `[^:]` 侥幸活下来，但
 *   `const p = 'a // b'`、`label: '见 // 说明'` 会被从中间砍掉；
 *   块注释替换成空串还会把注释两侧的 token **粘在一起**
 *   （`foo` 与 `bar` 中间夹一段注释 ⇒ 剥完变成 `foobar`）
 *   ⇒ 既可能造出假匹配，也可能凭空造出本不该有的行结构。
 * 「三份实现、两种语义」就是漂移本身，所以收敛到这一份。
 *
 * ⭐ 顺带记一个写这个文件时自己踩的坑：**块注释里不能出现注释终止序列**
 *   （`slash-star` 后紧跟 `star-slash`）。文件头里为了举例写了
 *   「斜杠星号…星号斜杠」这种字面量，结果它把自己的文档注释**提前闭合**了，
 *   后面半句变成了真代码 ⇒ esbuild 报 `Expected ";" but found "foobar"`。
 *   ⇒ 凡是注释里要举「注释」的例子，只能拆开写，不能直接照抄。
 *
 * 能力边界（写清楚，免得被当成更强的工具）：**不解析正则字面量**。
 * 形如 `/https:\/\//` 的正则里含 `//`，会被当成行注释起点。
 * 至今没有守卫扫到这类文件；若将来有，先在这里加状态而不是各写一份。
 *
 * ⭐ 块注释被替换成**它自己内部那些换行**（而不是空串、也不是固定一个换行）——
 *   这是第三种做法，也是唯一把两件事都做对的：
 *     · 替换成空串 ⇒ `foo` + `bar` 被粘成 `foobar`（假匹配）
 *     · 替换成固定一个换行 ⇒ 夹在行内的块注释会**凭空多出一行**
 *       （`const a = 1; /* x *\/ const b = 2;` 变成两行 ⇒ 行数对不上）
 *     · 替换成内部换行数 ⇒ **行数恒等**，且整段 JSDoc 不会把后面的代码
 *       拽到同一行上（后者会让 `^`/`$` 锚点的正则失配）。
 *   ⚠️ 上一版的 `out += '\n'` 正是「固定一个换行」那一档：它在我自己新写的
 *   守卫首跑时被抓出来（3 行样本被剥成 4 行）。
 *
 * @module test-utils/stripSourceComments
 */

/**
 * @param src 源码文本
 * @returns 注释被去掉、字符串内容原样保留、**行数不变**的文本
 */
export function stripSourceComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (quote) {
      out += src[i];
      if (src[i] === '\\') {
        out += src[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (src[i] === quote) quote = null;
      i += 1;
      continue;
    }
    if (src[i] === "'" || src[i] === '"' || src[i] === '`') {
      quote = src[i];
      out += src[i];
      i += 1;
      continue;
    }
    if (two === '//') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (two === '/*') {
      const end = src.indexOf('*/', i + 2);
      const body = src.slice(i + 2, end === -1 ? src.length : end);
      // ⭐ 用注释**内部**的换行数占位，而不是固定补一个。
      const newlines = body.match(/\n/g);
      out += newlines ? newlines.join('') : ' ';
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}
