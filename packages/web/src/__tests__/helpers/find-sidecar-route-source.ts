/**
 * 「**按契约找侧车实现**」的共享 helper —— 给**前端包里的静态守卫**用。
 *
 * ⭐⭐⭐ 为什么需要它（2026-10-22 plan 076 W1 拆 `launcher.ts` 时踩到）：
 *   仓里有一批**跨仓静态守卫**（前端测试直读 sidecar 源码、比对字段集/锚点），
 *   它们当时都**硬编码路径** `packages/clawdao/src/server/launcher.ts`。
 *   ⇒ 拆路由（把 `/api/llm/chat` 搬到 `packages/clawdao/src/server/routes/llm.ts`）
 *     之后，这些守卫**全部转红**（6 条）—— **代码没坏**，
 *     是守卫认的是「文件位置」而不是「契约」。
 *
 *   ⭐ 正确的依赖方向：守卫依赖**契约**（「哪个路由有哪条字段」），
 *     而不是**实现位置**（「这段代码在哪个文件」）。
 *   ⇒ 本 helper 按**路由表达式**去侧车源码里找实现文件 ⇒ 代码搬家时守卫不用改。
 *
 * ⭐⭐ 另注：侧车包**自己**也有一份同款 helper
 *   （`packages/clawdao/src/server/__tests__/helpers/find-route-source.ts`）——
 *   两份**不是**重复：侧车那份扫**自己包内**、这份扫**兄弟包**，
 *   且 npm 包不能依赖仓库根的脚本 ⇒ 只能各放一份。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 侧车包根（`packages/clawdao/`）。
 *
 * ⭐ 本文件在 `packages/web/src/__tests__/helpers/` ⇒ 上溯到 `packages/` 是 **4** 级
 *   （helpers → __tests__ → src → web → packages）⇒ 再进 `clawdao/`。
 * ⚠️ 用 `fileURLToPath(import.meta.url)` 而不是 `import.meta.dirname`
 *   （后者在部分 bundler/测试环境里不一定有）。
 */
const SIDECAR_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', 'clawdao',
);
const SIDECAR_SERVER_SRC = join(SIDECAR_ROOT, 'src', 'server');

/** 递归列出侧车 `src/server` 下的所有 .ts（排除测试与 helpers）。 */
function sidecarSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === '__tests__' || entry === 'helpers') continue;
      sidecarSourceFiles(p, out);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      out.push(p);
    }
  }
  return out;
}

export interface SidecarRouteSource {
  /** 相对侧车包根的文件路径（给报错信息用）。 */
  file: string;
  /** ⭐ 绝对路径（**读文件**要用它 —— 相对路径会按 CWD 解析而读不到）。 */
  abs: string;
  /** 文件全文。 */
  src: string;
}

/**
 * 找到**侧车里注册了某个路由**的源文件。
 *
 * @param routeExpr 路由注册表达式片段，例如 `app.post('/api/llm/chat'`
 * @returns 命中的文件与全文；**找不到就抛错**（不返回 null）
 *   ⇒ 「找不到」必须**响亮**地失败，否则守卫会在空串上「碰巧通过」= 假绿。
 */
export function findSidecarRouteSource(routeExpr: string): SidecarRouteSource {
  const hits: SidecarRouteSource[] = [];
  for (const file of sidecarSourceFiles(SIDECAR_SERVER_SRC)) {
    const src = readFileSync(file, 'utf-8');
    if (src.includes(routeExpr)) {
      hits.push({
        file: relative(SIDECAR_ROOT, file).split('\\').join('/'),
        abs: file,
        src,
      });
    }
  }
  if (hits.length === 0) {
    throw new Error(
      `findSidecarRouteSource：侧车里没有任何源文件注册了 ${routeExpr}\n` +
        `  ⇒ 路由被删了 / 改名了 / 搬到了不被扫描的目录\n` +
        `  ⇒ 这会让依赖它的静态守卫**假绿**（读到空串）⇒ 必须响亮地失败。`,
    );
  }
  return hits[0];
}
