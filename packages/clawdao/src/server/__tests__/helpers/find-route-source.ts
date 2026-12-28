/**
 * 「**按契约找实现**」的共享 helper —— 给**静态守卫**用。
 *
 * ⭐⭐⭐ 为什么需要它（2026-10-22 plan 076 W1 拆 `launcher.ts` 时踩到）：
 *   仓里有一批**静态守卫**（读源码文本、比对字段集/锚点），
 *   它们当时都**硬编码路径** `src/server/launcher.ts`。
 *   ⇒ 拆路由（把 `/api/llm/chat` 搬到 `routes/llm.ts`）之后，
 *   这些守卫**全部转红**（32 条）—— **代码没坏，是守卫认的是「文件位置」而不是「契约」**。
 *
 *   ⭐ 正确的依赖方向：守卫依赖**契约**（「哪个路由有哪条字段」），
 *     而不是**实现位置**（「这段代码在哪个文件」）。
 *   ⇒ 本 helper 按**路由表达式**去找实现文件 ⇒ 代码搬家时守卫不用改。
 *
 * ⭐⭐ 同时它还消掉了另一类假绿风险：
 *   「读到的文件为空 / 锚点找不到」时**显式报错**，
 *   而不是让断言在空串上「碰巧通过」。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// ⭐ 本文件在 `src/server/__tests__/helpers/` ⇒ 到 `src/server` 要 **2** 级
//   （helpers → __tests__ → server）
const SERVER_ROOT = join(import.meta.dir, '..', '..');

/** 递归列出 `src/server` 下的所有 .ts（排除测试文件与本目录）。 */
function serverSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === '__tests__' || entry === 'helpers') continue;
      serverSourceFiles(p, out);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      out.push(p);
    }
  }
  return out;
}

export interface RouteSource {
  /** 相对 `src/server` 的文件路径（给报错信息用）。 */
  file: string;
  /** ⭐ 绝对路径（**读文件**要用它 —— 相对路径会按 CWD 解析而读不到）。 */
  abs: string;
  /** 文件全文。 */
  src: string;
}

/**
 * 找到**注册了某个路由**的源文件。
 *
 * @param routeExpr 路由注册表达式片段，例如 `app.post('/api/llm/chat'`
 * @returns 命中的文件与全文；**找不到就抛错**（不返回 null）
 *   ⇒ 「找不到」必须**响亮**地失败，否则守卫会在空串上假绿。
 */
export function findRouteSource(routeExpr: string): RouteSource {
  const hits: RouteSource[] = [];
  for (const file of serverSourceFiles(SERVER_ROOT)) {
    const src = readFileSync(file, 'utf-8');
    if (src.includes(routeExpr)) {
      hits.push({
        file: relative(SERVER_ROOT, file).split('\\').join('/'),
        abs: file,
        src,
      });
    }
  }
  if (hits.length === 0) {
    throw new Error(
      `findRouteSource：没有任何源文件注册了 ${routeExpr}\n` +
        `  ⇒ 路由被删了 / 改名了 / 搬到了不被扫描的目录\n` +
        `  ⇒ 这会让依赖它的静态守卫**假绿**（读到空串）⇒ 必须响亮地失败。`,
    );
  }
  return hits[0];
}

/** 多个路由表达式一起找（返回每个的命中文件）。 */
export function findRouteSources(routeExprs: string[]): Map<string, RouteSource> {
  const out = new Map<string, RouteSource>();
  for (const expr of routeExprs) out.set(expr, findRouteSource(expr));
  return out;
}
