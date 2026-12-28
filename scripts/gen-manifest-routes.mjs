#!/usr/bin/env node
/**
 * 重新生成 `packages/clawdao/manifest.json` 里的 **routes 清单** —— plan 076 W3。
 *
 * ## 为什么要有它
 *
 * `manifest.json` 是**发布出去**的服务描述文件（npm 包 + Tauri 资源包都带它）
 * ⇒ 里面的 `routes` 数组是**对外公开的 API 目录**。
 *
 * ⭐ 但它是**手工维护**的 ⇒ sidecar 加路由时没人同步 ⇒ 实测**只列了 20 条，
 *   而 sidecar 实际注册了 ~78 条** ⇒ 读这份清单的人（人 / 工具）会以为
 *   只有 1/4 的 API。
 *
 * ## 做法
 *
 * - 从 sidecar 源码**抽取**实际注册的路由（与 `feature-reconciliation.mjs`
 *   用同一套正则 ⇒ 两边口径一致）。
 * - **保留**已有的 `purpose` 文案（按 `METHOD path` 匹配）⇒ 人工写的说明不丢。
 * - 新出现的路由 ⇒ `purpose` 写「（待补）」⇒ ⭐ **不假装写过**。
 * - `--check` 模式：与当前文件不一致就**报错** ⇒ 漂移在 CI 上可见。
 *
 * 用法：
 *   node scripts/gen-manifest-routes.mjs          # 重新生成
 *   node scripts/gen-manifest-routes.mjs --check  # 只比对（CI 用）
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = join(ROOT, 'packages', 'clawdao', 'src', 'server');
const MANIFEST = join(ROOT, 'packages', 'clawdao', 'manifest.json');

/**
 * ⭐ **剥掉注释**再扫路由。
 *
 * 原因：源码里到处是「注释里提到的路由」，例如
 *   `//   and \`app.get('/api/runtimes', ...)\` (a few lines below) calls`
 * ⇒ 不剥注释就会把**注释**当成注册 ⇒ 鉴权推导读不到 `authMiddleware`
 * ⇒ 推出错误的 `auth: false`。
 */
export function stripComments(src) {
  let out = '';
  let i = 0;
  let inStr = null; // ' | " | `
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (inStr) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === inStr) inStr = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inStr = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 递归列出 .ts 文件。
 *
 * ⚠️ **排除 `__tests__`**：测试里会用 `indexOf("app.post('/api/llm/chat'")`
 *   这种**字符串锚点**去找注册点 ⇒ 不排除就会被当成「注册」
 *   ⇒ 推导出错误的鉴权值（实测踩过）。
 */
function listTs(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) listTs(p, out);
    else if (entry.endsWith('.ts')) out.push(p);
  }
  return out;
}

/**
 * 从源码抽取实际注册的路由。
 *
 * ⚠️ 只认 `METHOD '/path'` 的字面量形式（与对账脚本同口径）⇒
 *   动态拼接的路径抽不到（那种极少，且对账脚本同样抽不到 ⇒ 口径一致）。
 */
/**
 * ⭐ **鉴权不是靠中间件参数**的路由（显式登记，附理由）。
 *
 * `GET /api/sse/:topic` 在 handler **内联**做 token 校验
 * （launcher.ts:1539 的注释写着「Token check (mirrors authMiddleware)」）
 * ⇒ 静态扫「参数里有没有 authMiddleware」看不到它。
 */
const AUTH_IMPLIED_OVERRIDES = new Set([
  'GET /api/sse/:topic', // 内联 token 校验（mirrors authMiddleware）
]);

export function extractRoutes() {
  const seen = new Map();
  for (const file of listTs(SERVER_DIR)) {
    // ⭐ **必须剥注释** —— 否则注释里提到的 `app.get('/api/runtimes', ...)`
    //   会**抢先**成为首个命中 ⇒ 鉴权推导读到注释（没有 authMiddleware）⇒ auth=false。
    const src = stripComments(readFileSync(file, 'utf-8'));
    const re = /\b(?:app|router|api|lib)\.\s*(get|post|put|delete|patch|all|on)\(\s*['"`]([^'"`]+)['"`]/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const method = m[1].toUpperCase();
      const path = m[2];
      if (!path.startsWith('/api')) continue; // 只关心对外 API
      const key = `${method} ${path}`;
      if (seen.has(key)) continue;
      // ⭐ **鉴权要求从源码推导**（不猜）：注册时是否带了鉴权中间件。
      //   `app.post('/x', authMiddleware, handler)` / `app.post('/x', auth, handler)` ⇒ 受保护
      //   `app.get('/x', handler)` ⇒ 公开
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 200);
      // ⭐ `writeGuard` 内部**包着** `authMiddleware`（auth.ts:207-213）⇒ 它也蕴含鉴权。
      const auth =
        /\b(authMiddleware|auth|writeGuard)\b\s*[,)]/.test(after) ||
        AUTH_IMPLIED_OVERRIDES.has(`${method} ${path}`);
      seen.set(key, { method, path, auth, file: relative(ROOT, file) });
    }
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** 生成 manifest 里的 routes 数组（保留已有 purpose）。 */
export function buildRoutes(existing) {
  const byKey = new Map();
  for (const r of existing ?? []) byKey.set(`${r.method} ${r.path}`, r);
  const out = [];
  for (const r of extractRoutes()) {
    const prev = byKey.get(`${r.method} ${r.path}`);
    out.push({
      method: r.method,
      path: r.path,
      // ⭐ auth **从源码推导**（不猜）；已有条目优先用人工写的（若与推导不一致 ⇒ 报告）。
      auth: prev?.auth ?? r.auth,
      purpose: prev?.purpose ?? '（待补：该路由尚无 purpose 说明）',
    });
  }
  return out;
}

/**
 * ⭐ **交叉校验**：manifest 里**已有**的人工 `auth` 值，与源码推导值是否一致。
 *
 * 不一致 ⇒ 两种可能：① 人工值过期；② 我的推导规则不对。
 * ⇒ 报告出来（让人来判断），不静默。
 */
export function auditAuthDrift(existing) {
  const derived = new Map(
    extractRoutes().map((r) => [`${r.method} ${r.path}`, r.auth]),
  );
  const drift = [];
  for (const r of existing ?? []) {
    const key = `${r.method} ${r.path}`;
    if (!derived.has(key)) {
      drift.push(`${key}：清单里有，但源码里**找不到**（僵尸条目）`);
      continue;
    }
    if (derived.get(key) !== r.auth) {
      drift.push(
        `${key}：清单写 auth=${r.auth}，源码推导是 auth=${derived.get(key)}`,
      );
    }
  }
  return drift;
}

function main() {
  if (!existsSync(MANIFEST)) {
    console.error(`❌ 找不到 manifest：${MANIFEST}`);
    process.exit(1);
  }
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf-8'));
  const drift = auditAuthDrift(manifest.routes);
  if (drift.length) {
    console.warn('⚠️  清单里已有条目的鉴权标注与源码推导不一致（请人工确认）：');
    for (const d of drift) console.warn(`   - ${d}`);
  }
  const routes = buildRoutes(manifest.routes);
  const next = { ...manifest, routes };

  if (process.argv.includes('--check')) {
    const a = JSON.stringify(manifest.routes ?? [], null, 2);
    const b = JSON.stringify(routes, null, 2);
    if (a !== b) {
      const inCode = routes.length;
      const inManifest = (manifest.routes ?? []).length;
      console.error(
        `❌ manifest.json 的 routes 清单与实际注册的路由不一致` +
          `（清单 ${inManifest} 条 / 实际 ${inCode} 条）\n` +
          `   ⇒ 跑 \`node scripts/gen-manifest-routes.mjs\` 重新生成。`,
      );
      process.exit(1);
    }
    console.log(`✅ manifest.json 的 routes 清单与实际一致（${routes.length} 条）`);
    return;
  }

  writeFileSync(MANIFEST, `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
  console.log(`✅ 已更新 manifest.json 的 routes（${routes.length} 条）`);
}

if (process.argv[1] && process.argv[1].endsWith('gen-manifest-routes.mjs')) {
  main();
}
