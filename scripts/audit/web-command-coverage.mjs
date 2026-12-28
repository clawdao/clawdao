#!/usr/bin/env node
/**
 * scripts/audit/web-command-coverage.mjs —— **web 形态命令覆盖**闸门。
 *
 * ## 它防的是什么
 *
 * 2026-10-23 用户实测（浏览器形态）：进「空间」页直接白屏，
 * 报 **React error #31（Objects are not valid as a React child）**。
 *
 * 根因链（**四层**，缺一层都不会炸成那样）：
 *
 * 1. sidecar **没实现** `get_clawdao_home` ⇒ 浏览器形态 gateway 回 **501**；
 * 2. 前端 `services/tauri.ts` 的 `webInvoke()` 把 501/404 的
 *    **内部控制流哨兵** `{__fallbackToNative, status, detail}` 当**返回值**吐出去
 *    （那个哨兵是**桌面形态专用**的「回退原生 IPC」信号，**浏览器形态没有原生 IPC**
 *    ⇒ 根本没人消费它 ⇒ 它混进了业务数据）；
 * 3. `getWorkspacePath()` **不校验返回类型** ⇒ 对象被当成「工作区根目录」
 *    写进 redux 的 `rootPath`；
 * 4. `RootFolderSelector` 直接渲染 `{rootPath}` ⇒ React #31 ⇒ 整页崩。
 *
 * ⭐ 本闸门守住的是**第 1 层**：前端会调用的命令，必须
 *   **要么** sidecar 已实现（web 形态可用），
 *   **要么** 明确登记在「Tauri 原生能力」表里（前端据此条件隐藏）。
 *
 * 两头都不在 ⇒ 这条命令在浏览器形态**必然坏**，而且坏法很隐蔽：
 *   gateway 回 501 ⇒ 前端拿到一个**对象**而不是错误 ⇒
 *   谁把它当数据用谁炸（本次是 React #31 白屏）。
 *
 * 换句话说：**这张表就是「web 形态残废命令清单」**，
 * 而它必须是**空的**（或只剩明确登记为原生能力的）。
 *
 * 用法：
 *   node scripts/audit/web-command-coverage.mjs          # 打印清单
 *   node scripts/audit/web-command-coverage.mjs --check  # 有缺口 ⇒ 退出码 1
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';

// ⭐ 复用生成器的解析函数 —— **同一套正则、同一份事实来源**
//   （coding-standards §10：单一机制，别把解析逻辑抄第二遍）。
import { parseImplementedCommands, readRegistryTables } from '../gen-gateway-commands.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REGISTRY = join(ROOT, 'packages/clawdao/src/server/commands/registry.ts');

/** 前端源码根（两个都要扫 —— 老仓 `apps/desktop/src` 也留着 invoke）。 */
const FRONTEND_ROOTS = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages/web/src')];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/**
 * 抹掉注释（**等长替换** ⇒ 偏移/行号不变）。
 * ⚠️ 注释里的命令名不算调用 —— 否则「注释里提一句」就会把闸门弄红。
 */
function stripComments(src) {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  out = out.replace(/^\s*\/\/.*$/gm, (m) => ' '.repeat(m.length));
  return out;
}

/** 读出两张表（**复用生成器的入口** ⇒ 永不漂移）。 */
function parseRegistry() {
  const { nativeOnly } = readRegistryTables();
  // ⭐⭐ v1.0.34 / plan 082 —— 「sidecar 已实现」问的是**注册表里有没有**，
  //   而**不是**「前端路由表里有没有」。
  //   ⇒ 这里用**未经 denylist 过滤**的注册表全集：
  //     `gateway_post` / `gateway_prompt` 被 denylist 排除出路由表
  //     （它们要走原生 IPC），但 sidecar **确实实现了**它们
  //     ⇒ 在 web 形态下它们照常可用（web 形态不走路由表）。
  const rawImplemented = parseImplementedCommands(readFileSync(REGISTRY, 'utf-8'));
  return { implemented: new Set(rawImplemented), nativeOnly: new Set(nativeOnly) };
}

/** 前端唯一命令（扫 `invoke('x')` / `invoke<T>('x')` / `tauriInvoke('x')`）。 */
function extractFrontendCommands() {
  const files = FRONTEND_ROOTS.filter(existsSync).flatMap((r) =>
    walk(r).filter((p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.(ts|tsx)$/.test(p)),
  );
  const map = new Map();
  const re = /(tauriInvoke|invoke)(?:<[^>]*>)?\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;
  for (const f of files) {
    const code = stripComments(readFileSync(f, 'utf-8'));
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(code)) !== null) {
      const cmd = m[2];
      const lineNo = code.slice(0, m.index).split('\n').length;
      if (!map.has(cmd)) map.set(cmd, []);
      if (map.get(cmd).length < 4) map.get(cmd).push(`${relative(ROOT, f)}:${lineNo}`);
    }
  }
  return map;
}

function main() {
  if (!existsSync(REGISTRY)) {
    console.error(`❌ 找不到注册表：${REGISTRY}`);
    process.exit(1);
  }
  const { implemented, nativeOnly } = parseRegistry();
  const frontend = extractFrontendCommands();

  const gaps = [];
  for (const [cmd, sites] of frontend) {
    if (implemented.has(cmd) || nativeOnly.has(cmd)) continue;
    gaps.push({ cmd, sites });
  }

  console.log(`前端唯一命令        : ${frontend.size}`);
  console.log(`sidecar 已实现      : ${implemented.size}`);
  console.log(`Tauri 原生能力      : ${nativeOnly.size}`);
  console.log(`web 形态残废命令    : ${gaps.length}`);

  if (gaps.length > 0) {
    console.error('\n❗ 以下命令前端在用，但 sidecar 既没实现、也没登记为原生能力');
    console.error('   ⇒ 浏览器形态下它们必然拿到 gateway 的 501 ⇒ 前端拿到的是');
    console.error('   一个**对象**而不是错误 ⇒ 谁把它当数据用谁炸（实测 React #31 白屏）。');
    console.error('   修法二选一：在 sidecar 实现，或登记进 NATIVE_ONLY_COMMANDS。\n');
    for (const g of gaps) {
      console.error(`   - ${g.cmd}   [${g.sites.join(', ')}]`);
    }
    if (process.argv.includes('--check')) process.exit(1);
    return;
  }

  console.log('\n✅ 每条前端命令都有明确归属（已实现 or 原生能力）⇒ web 形态没有「残废命令」。');
}

main();
