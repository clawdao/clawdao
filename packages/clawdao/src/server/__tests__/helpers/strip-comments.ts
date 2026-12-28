/**
 * src/server/__tests__/helpers/strip-comments.ts
 *
 * ⭐ **静态扫描守卫的必备前置**（抽成共享工具，避免每个守卫文件各抄一份）。
 *
 * ## 为什么必须有
 *
 * 2026-10-24 实测踩到两次：
 *
 * 1. **fix-26 G7 假红**：守卫用 `indexOf('session.dispose()')` 找回收点
 *    ⇒ **命中了注释里的字面量**（我在注释里写了「⇒ `session.dispose()`」来解释根因）
 *    ⇒ 守卫判定「dispose 在活跃判定之前」⇒ **假红**。
 * 2. **fix-27 G16 / plan 070 G-S5**：守卫数「`clawdao:ceo` 的拼接点」⇒ 若不剥注释，
 *    连「注释里解释为什么要消除拼接」的那几行都会被算进去
 *    ⇒ 前端实测 `grep` 105 处 vs 剥注释后 **10 处** ⇒ 计数失真。
 *
 * ⇒ 纪律：**静态扫描前必须先剥注释**；且**跨行**也要处理
 * （fix-26 的错法是 `c.json().catch` 换行写成两行 ⇒ grep 抓不到）。
 *
 * ## 行为
 *
 * - 去掉 `//` 行注释、`/* *\/` 块注释；
 * - **保留**字符串字面量与模板串（里面的 `//` 不是注释）；
 * - 保留换行（行号语义尽量保持）。
 */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        i += 2;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        i += 2;
        continue;
      }
      if (c === "'") {
        state = 'sq';
        out += c;
        i += 1;
        continue;
      }
      if (c === '"') {
        state = 'dq';
        out += c;
        i += 1;
        continue;
      }
      if (c === '`') {
        state = 'tpl';
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        state = 'code';
        i += 2;
        continue;
      }
      if (c === '\n') out += c;
      i += 1;
      continue;
    }
    // 字符串 / 模板：原样保留（模板里的 ${} 不深究，够用）
    out += c;
    if (state === 'sq' && c === "'") state = 'code';
    else if (state === 'dq' && c === '"') state = 'code';
    else if (state === 'tpl' && c === '`') state = 'code';
    i += 1;
  }
  return out;
}
