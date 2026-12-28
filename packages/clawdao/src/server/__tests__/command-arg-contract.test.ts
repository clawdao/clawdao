/**
 * plan 076 W3 —— ⭐ **命令参数契约守卫**（全族通用）。
 *
 * ## 它守什么
 *
 * 前端 `invoke('cmd', { ... })` 传的**参数键**，必须与 sidecar 实际读取的
 * `args.<键>` **完全一致**。
 *
 * ## 为什么值得写这条守卫
 *
 * ⭐⭐ **Tauri v2 的命令参数在 JS 侧是 camelCase**（Rust 的 `scope_owner`
 *   ⇒ JS 侧传 `scopeOwner`）。而 Rust 的 **struct 字段**是否 camelCase
 *   取决于那个 struct 有没有 `#[serde(rename_all = "camelCase")]` ——
 *   **两套规则并存、互不相关**。
 *
 * ⇒ 后果是**静默**的：sidecar 读 `args.scope_owner` 而前端传 `scopeOwner`
 *   ⇒ 参数是 `undefined` ⇒ 命令「成功」但拿到空值 ⇒ 用户看到的是
 *   「数据不见了」，日志里**没有任何错误**。
 *
 * ⭐ 实测踩过：memory / db / dream / org_edge 四族共 11 处参数名读错，
 *   单测全部绿（因为单测按同一套错名字写的）⇒ 只有**对着前端源码对账**
 *   才抓得到。
 *
 * ## 判定方式
 *
 * 1. 扫 `packages/web/src` 的 `invoke('cmd', { ... })` ⇒ 抽出每个命令的
 *    **参数键集合**（跨行泛型也要抓到）。
 * 2. 扫 sidecar 的命令模块 ⇒ 抽出每个处理函数读到的 `args.<键>` 集合。
 * 3. 逐条对账：**两边必须完全相等**。
 *
 * ⭐ 只对「前端有静态调用点」的命令判定（动态 invoke / 无调用点的跳过）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, resolve } from 'path';

// `packages/clawdao/src/server/__tests__/` ⇒ 上溯 5 级到仓库根
// （__tests__ → server → src → clawdao → packages → 仓库根）。
const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..', '..', '..');
const WEB_SRC = join(REPO_ROOT, 'packages', 'web', 'src');
const CMD_DIR = join(REPO_ROOT, 'packages', 'clawdao', 'src', 'server', 'commands');

/** 递归列出目录下的 .ts / .tsx 文件。 */
function listFiles(dir: string, out: string[] = []): string[] {
  return listFilesMatching(dir, /\.tsx?$/, out);
}

/** 递归列出目录下的匹配扩展名的文件（守卫要扫 **Rust 源码** ⇒ 扩展名要能配）。 */
function listFilesMatching(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) listFilesMatching(p, ext, out);
    else if (ext.test(entry)) out.push(p);
  }
  return out;
}

/**
 * 抽出源码里所有 `invoke('cmd', { ... })` 的参数键。
 *
 * ⭐ 第二个参数可能是 `{ id }`（简写）、`{ input }`、也可能跨行 / 含嵌套
 *   ⇒ 用**花括号配对**截取对象字面量，再取顶层键。
 */
function extractFrontendInvokes(): {
  byCmd: Map<string, Set<string>>;
  byCallSite: Map<string, Set<string>[]>;
  opaqueSites: Set<string>;
} {
  const byCmd = new Map<string, Set<string>>();
  // ⭐ 逐**调用点**的键集合（同一个命令可能有多处调用、形状还不一样 ⇒
  //   并集会把「某一处形状错了」掩盖掉）。
  const byCallSite = new Map<string, Set<string>[]>();
  // ⭐ 含有**展开**（`{ ...x }`）的调用点 ⇒ 键静态不可知 ⇒ 不参与严格对账。
  const opaqueSites = new Set<string>();
  for (const file of listFiles(WEB_SRC)) {
    // ⭐ 先剥注释（等长替换 ⇒ 偏移不变）⇒ 注释里的 `args.x` 不会被当成真读取
    const src = stripComments(readFileSync(file, 'utf-8'));
    // 只认**静态**命令名（跳过模板字符串的动态 invoke）。
    const re = /\binvoke(?:<[^>]*>)?\(\s*['"]([a-z0-9_]+)['"]\s*,\s*\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const cmd = m[1];
      const objStart = m.index + m[0].length - 1;
      // 花括号配对（跳过字符串里的括号）。
      let depth = 0;
      let inStr = false;
      let end = -1;
      for (let i = objStart; i < src.length; i++) {
        const ch = src[i];
        if (inStr) {
          if (ch === '\\') i++;
          else if (ch === "'" || ch === '"' || ch === '`') inStr = false;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inStr = true;
          continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end < 0) continue;
      const body = src.slice(objStart + 1, end);

      // 顶层键：跳过嵌套对象 / 数组的内容。
      const keys = new Set<string>();
      let d = 0;
      let keyStart = 0;
      const parts: string[] = [];
      let inStr2 = false;
      for (let i = 0; i <= body.length; i++) {
        const ch = body[i];
        if (inStr2) {
          if (ch === '\\') i++;
          else if (ch === "'" || ch === '"' || ch === '`') inStr2 = false;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inStr2 = true;
          continue;
        }
        if (ch === '{' || ch === '[' || ch === '(') d++;
        else if (ch === '}' || ch === ']' || ch === ')') d--;
        else if (ch === ',' && d === 0) {
          parts.push(body.slice(keyStart, i));
          keyStart = i + 1;
        }
      }
      parts.push(body.slice(keyStart));
      let hasSpread = false;
      for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        // ⭐ `{ ...params }`（**展开**）⇒ 里面的键**静态不可知**
        //   ⇒ 不能把 `params` 当成一个键（实测踩过：误报
        //   「前端传了 params，但 sidecar 没读 args.params」）⇒ 整个调用点标记为 opaque。
        if (trimmed.startsWith('...')) {
          hasSpread = true;
          continue;
        }
        // `key: value` 或简写 `{ key }`（简写里没有冒号）
        const colon = topLevelColon(trimmed);
        const key = colon >= 0 ? trimmed.slice(0, colon).trim() : trimmed;
        const clean = key.split(':')[0].trim();
        if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(clean)) keys.add(clean);
      }

      const set = byCmd.get(cmd) ?? new Set<string>();
      for (const k of keys) set.add(k);
      byCmd.set(cmd, set);
      const sites = byCallSite.get(cmd) ?? [];
      sites.push(keys);
      if (hasSpread) opaqueSites.add(cmd);
      byCallSite.set(cmd, sites);
    }
  }
  return { byCmd, byCallSite, opaqueSites };
}

/** 找到顶层（不在括号/字符串里）的第一个冒号。 */
function topLevelColon(s: string): number {
  let d = 0;
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === "'" || ch === '"' || ch === '`') inStr = false;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inStr = true;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') d++;
    else if (ch === '}' || ch === ']' || ch === ')') d--;
    else if (ch === ':' && d === 0) return i;
  }
  return -1;
}

/**
 * 从 **Rust 命令签名**里抽出每个命令的**参数**（名 + 是否可选）。
 *
 * ⭐⭐ 这是「必填 / 可选」的**权威**来源：
 *   Rust 的 `name: String` ⇒ 必填；`name: Option<String>` ⇒ 可选
 *   （前端可以不传 ⇒ sidecar 读不到它是**正常**的）。
 *
 * ⇒ 没有它，守卫会把「sidecar 读了一个可选参数」误报成 bug。
 */
function extractRustSignatures(): Map<string, Map<string, { optional: boolean }>> {
  const RUST_CMD_DIR = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'commands');
  const out = new Map<string, Map<string, { optional: boolean }>>();
  if (!existsSync(RUST_CMD_DIR)) return out;

  for (const file of listFilesMatching(RUST_CMD_DIR, /\.rs$/)) {
    // ⭐ 先剥注释（等长替换 ⇒ 偏移不变）⇒ 注释里的 `args.x` 不会被当成真读取
    const src = stripComments(readFileSync(file, 'utf-8'));
    const fnRe = /pub\s+(?:async\s+)?fn\s+([a-z0-9_]+)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = fnRe.exec(src)) !== null) {
      const cmd = m[1];
      // 参数表：从 `(` 开始，按括号配平。
      const parenStart = src.indexOf('(', m.index);
      let depth = 0;
      let parenEnd = -1;
      for (let i = parenStart; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
          depth--;
          if (depth === 0) {
            parenEnd = i;
            break;
          }
        }
      }
      if (parenEnd < 0) continue;
      const params = splitTopLevel(src.slice(parenStart + 1, parenEnd));
      const map = new Map<string, { optional: boolean }>();
      for (const p of params) {
        const pm = /^\s*([a-z_][a-z0-9_]*)\s*:\s*(.+)$/s.exec(p);
        if (!pm) continue;
        const [, name, type] = pm;
        // `state: State<'_, ...>` 是 Tauri 注入的，不是前端传的。
        if (/^State\b/.test(type.trim())) continue;
        map.set(name, { optional: /^Option</.test(type.trim()) });
      }
      if (map.size > 0) out.set(cmd, map);
    }
  }
  return out;
}

/** 按顶层逗号切分（泛型里的逗号不算）。 */
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= s.length; i++) {
    const ch = s[i];
    if (ch === '<' || ch === '(' || ch === '[') depth++;
    else if (ch === '>' || ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** snake_case ⇒ camelCase（Tauri v2 的参数名规则）。 */
function camel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

/**
 * 解析 Rust 的 `pub struct <Name> { ... }` ⇒ 字段名 + 有没有 `rename_all = "camelCase"`。
 */
function extractRustStructs(): Map<string, { fields: string[]; camel: boolean }> {
  const RUST_SRC = join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src');
  const out = new Map<string, { fields: string[]; camel: boolean }>();
  for (const file of listFilesMatching(RUST_SRC, /\.rs$/)) {
    // ⭐ 先剥注释（等长替换 ⇒ 偏移不变）⇒ 注释里的 `args.x` 不会被当成真读取
    const src = stripComments(readFileSync(file, 'utf-8'));
    const re = /pub\s+struct\s+([A-Z][A-Za-z0-9_]*)\s*\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const name = m[1];
      const body = m[2];
      // 上一行附近的 `#[serde(rename_all = "camelCase")]`？
      const head = src.slice(Math.max(0, m.index - 260), m.index);
      const camel = /rename_all\s*=\s*"camelCase"/.test(head);
      const fields: string[] = [];
      // ⭐⭐ 逐字段的 `#[serde(rename = "...")]` **优先于** rename_all
      //   （实测 `DaoEvent`：`#[serde(rename = "type")] pub event_type: String`
      //   ⇒ JSON 名是 `type`，不是 `eventType` ⇒ 不认它就会**误报**）。
      const lines = body.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const fm = /^\s*pub\s+([a-z_][a-z0-9_]*)\s*:/.exec(lines[i]);
        if (!fm) continue;
        // 往上找紧邻的 `#[serde(rename = "...")]`（只在这一行之前、连续的属性行里）
        let renamed: string | null = null;
        for (let j = i - 1; j >= 0; j--) {
          const line = lines[j];
          if (/^\s*#\[serde\(rename\s*=\s*"([^"]+)"\)\]\s*$/.test(line)) {
            renamed = /rename\s*=\s*"([^"]+)"/.exec(line)?.[1] ?? null;
            break;
          }
          if (!/^\s*#\[/.test(line)) break; // 属性块结束
        }
        fields.push(renamed ?? fm[1]);
      }
      if (fields.length > 0) out.set(name, { fields, camel });
    }
  }
  return out;
}

/** 解析 sidecar 的 `export interface <Name> { ... }` ⇒ 字段名。 */
function extractTsInterfaces(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of listFiles(CMD_DIR)) {
    // ⭐ 先剥注释（等长替换 ⇒ 偏移不变）⇒ 注释里的 `args.x` 不会被当成真读取
    const src = stripComments(readFileSync(file, 'utf-8'));
    const re = /export\s+interface\s+([A-Z][A-Za-z0-9_]*)\s*\{([^}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const fields: string[] = [];
      for (const line of m[2].split('\n')) {
        // ⭐⭐⭐ 字段名必须**同时接受 camelCase 与 snake_case**：
        //   旧正则 `[a-z_][a-z0-9_]*` 只认**全小写** ⇒ **camelCase 的 TS 字段
        //   被静默丢弃** ⇒ ⇒ 这条守卫对它唯一该抓的 bug 类型
        //   （Rust snake_case vs TS camelCase）**结构性失明**
        //   ⇒ 实测：把 `exported_at` 改名成 `exportedAt` ⇒ 字段直接从表里消失
        //   ⇒ `extra` 恒空 ⇒ 断言恒绿 ⇒ **守卫没有牙齿**。
        const fm = /^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:/.exec(line);
        if (fm) fields.push(fm[1]);
      }
      if (fields.length > 0) out.set(m[1], fields);
    }
  }
  return out;
}

/** 从注册表源码里抽出 `cmd: module.fn` 映射。 */
function extractRegistry(): Map<string, string> {
  const src = readFileSync(join(CMD_DIR, 'registry.ts'), 'utf-8');
  const map = new Map<string, string>();
  const re = /^\s*([a-z0-9_]+)\s*:\s*([a-zA-Z]+Commands)\.([a-zA-Z0-9_]+)\s*,/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) map.set(m[1], `${m[2]}.${m[3]}`);
  return map;
}

/**
 * 找函数体的 `{`（跳过返回类型标注那种「无换行无分号」的 brace 组）。
 */
function findBodyStart(src: string, from: number): number {
  let i = from;
  while (i < src.length) {
    const b = src.indexOf('{', i);
    if (b < 0) return -1;
    // 配平这个 brace 组。
    let depth = 0;
    let e = -1;
    for (let k = b; k < src.length; k++) {
      if (src[k] === '{') depth++;
      else if (src[k] === '}') {
        depth--;
        if (depth === 0) {
          e = k;
          break;
        }
      }
    }
    if (e < 0) return -1;
    const inner = src.slice(b + 1, e);
    // ⭐ 判据不能是「有没有分号」—— 返回类型标注 `{ a: string; b: string }`
    //   **含分号**（实测踩过 ⇒ 类型标注被当成函数体 ⇒ helper 的参数读不到）。
    // ⇒ 改用：**闭合括号后紧跟换行**（函数体大括号在签名行末尾，类型标注后面
    //   还会跟着函数体的 `{`）。
    const after = src[e + 1];
    if (after !== '\n' && !inner.includes('\n')) {
      i = e + 1; // 类型标注 ⇒ 跳过，继续找
      continue;
    }
    return b;
  }
  return -1;
}

/** 一个模块里所有「吃 args 的函数」：函数名 → 函数体。 */

/**
 * ⭐ 把源码里的**注释**替换成**等长空格**（保留换行与字符偏移）⇒
 *   「只扫代码不扫注释」这条规则才**真的**成立。
 *
 * ## 为什么需要它
 *
 * 这条守卫用正则 `\bargs\.([a-zA-Z0-9_]+)` 抽「sidecar 读了哪些键」——
 * ⭐ 而**注释里**写的 `args.url` 也会被匹配上 ⇒ 误判成「sidecar 读了 url」。
 * （实测踩过：实现里为了说明历史，在注释里写了 `args.url` ⇒ 守卫报红，
 *   而代码里其实读的是 `args.args.url`。）
 *
 * ⭐ 与 `scripts/audit/feature-reconciliation.mjs` 里的同名工具**同源**。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  // state: code | line | block | sq | dq | tpl
  let state = 'code';
  while (i < n) {
    const c = src[i];
    const c2 = src.slice(i, i + 2);
    if (state === 'code') {
      if (c2 === '//') {
        out += '  ';
        i += 2;
        state = 'line';
        continue;
      }
      if (c2 === '/*') {
        out += '  ';
        i += 2;
        state = 'block';
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        out += c;
        i += 1;
        state = c === "'" ? 'sq' : c === '"' ? 'dq' : 'tpl';
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        out += c;
        i += 1;
        state = 'code';
        continue;
      }
      out += ' ';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c2 === '*/') {
        out += '  ';
        i += 2;
        state = 'code';
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    if (c === '\\') {
      out += '  ';
      i += 2;
      continue;
    }
    if (
      (state === 'sq' && c === "'") ||
      (state === 'dq' && c === '"') ||
      (state === 'tpl' && c === '`')
    ) {
      out += c;
      i += 1;
      state = 'code';
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function extractModuleFunctions(): Map<string, Map<string, string>> {
  const modules = new Map<string, Map<string, string>>();
  for (const file of listFiles(CMD_DIR)) {
    if (file.endsWith('registry.ts') || file.endsWith('fs-path.ts')) continue;
    // ⭐ 先剥注释（等长替换 ⇒ 偏移不变）⇒ 注释里的 `args.x` 不会被当成真读取
    const src = stripComments(readFileSync(file, 'utf-8'));
    const fns = new Map<string, string>();
    // ⭐ **只认 `args: Record<string, unknown>` 的函数** ——
    //   否则会把「局部也叫 args 的数组参数」（如 `args: string[]`）里的
    //   `args.findIndex` 当成「读命令参数」⇒ 误报（实测踩过）。
    const fnRe =
      /(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+)\s*\(\s*args\s*:\s*Record<string,\s*unknown>/g;
    let m: RegExpExecArray | null;
    while ((m = fnRe.exec(src)) !== null) {
      // ⭐ 函数体的 `{` **不能**用「签名后第一个 `{`」找 ——
      //   参数类型 `Record<string, unknown>` 里就有 `{`（实测踩过 ⇒ 提取到垃圾）。
      // ⇒ 先配平参数表的 `)`，再找它后面的 `{`。
      const parenStart = src.indexOf('(', m.index);
      let pDepth = 0;
      let parenEnd = -1;
      for (let i = parenStart; i < src.length; i++) {
        if (src[i] === '(') pDepth++;
        else if (src[i] === ')') {
          pDepth--;
          if (pDepth === 0) {
            parenEnd = i;
            break;
          }
        }
      }
      if (parenEnd < 0) continue;
      // ⭐ 返回**类型标注**也是 `{ ... }`（如 `: { root?: string; path: string }`）
      //   ⇒ 不能拿「参数表后的第一个 `{`」当函数体。
      //   ⇒ 判据：括号组里**既无换行也无分号** ⇒ 是类型标注 ⇒ 跳过。
      const bodyStart = findBodyStart(src, parenEnd);
      if (bodyStart < 0) continue;
      let depth = 0;
      let bodyEnd = -1;
      for (let i = bodyStart; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
          depth--;
          if (depth === 0) {
            bodyEnd = i;
            break;
          }
        }
      }
      fns.set(m[1], src.slice(bodyStart, bodyEnd < 0 ? src.length : bodyEnd));
    }
    modules.set(file, fns);
  }
  return modules;
}

/**
 * 每个模块从**兄弟命令模块**里 import 了哪些名字（`import { a, b as c } from './x'`）。
 *
 * ⭐⭐ v1.0.38 / plan 166 W1-1 补：**跨模块 helper 也必须跟进**。
 *   此前只跟进**同模块**内的 helper ⇒ `search_content` 从 `fs.ts` 拆到
 *   `fs-content-search.ts` 之后，它调的 `rootOnly(args)` 变成跨模块调用
 *   ⇒ 守卫看不见 `args.root` ⇒ 误报「前端传了 root，但 sidecar 没读 args.root」。
 *   ⚠️ 这类误报是**危险的**：它会诱导人把真读的键删掉，或者给守卫加豁免。
 *   ⇒ 按 import 关系把兄弟模块的函数体也纳入 2 层展开（**只放宽识别范围，不放宽判据**）。
 */
function extractSiblingImports(): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const file of listFiles(CMD_DIR)) {
    if (file.endsWith('registry.ts') || file.endsWith('fs-path.ts')) continue;
    const src = stripComments(readFileSync(file, 'utf-8'));
    const map = new Map<string, string>();
    const re = /import\s*\{([^}]*)\}\s*from\s*['"]\.\/([A-Za-z0-9_-]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const fromFile = join(CMD_DIR, `${m[2]}.ts`);
      for (const raw of m[1]!.split(',')) {
        const part = raw.trim();
        if (!part || part.startsWith('type ')) continue;
        const asMatch = /^([A-Za-z0-9_]+)\s+as\s+([A-Za-z0-9_]+)$/.exec(part);
        map.set(asMatch ? asMatch[2]! : part, fromFile);
      }
    }
    out.set(file, map);
  }
  return out;
}

/**
 * 从命令模块源码里抽出每个函数**实际读到**的 `args.<键>`。
 *
 * ⭐⭐ **必须跟进 helper**：有些族用 `rootAndPath(args)` / `unwrap(args)`
 *   这样的 helper 取参 ⇒ 只看函数体会**误判成「没读」**（实测踩过）。
 *   ⇒ 这里做 2 层调用图展开（**同模块 + 按 import 关系引入的兄弟模块**）。
 */
function extractModuleArgReads(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const modules = extractModuleFunctions();
  const imports = extractSiblingImports();

  for (const [file, fns] of modules) {
    // 本模块可见的函数体：自己的 + 从兄弟模块 import 进来的（按本地名）
    const visible = new Map<string, string>(fns);
    for (const [localName, fromFile] of imports.get(file) ?? []) {
      const body = modules.get(fromFile)?.get(localName);
      if (body && !visible.has(localName)) visible.set(localName, body);
    }

    for (const [fnName, body] of fns) {
      const keys = new Set<string>();
      const argRe = /\bargs\.([a-zA-Z0-9_]+)/g;
      let a: RegExpExecArray | null;
      while ((a = argRe.exec(body)) !== null) keys.add(a[1]);
      // 跟进被调用的 helper（2 层）。
      for (let depth = 0; depth < 2; depth++) {
        for (const [otherName, otherBody] of visible) {
          if (otherName === fnName) continue;
          const isImported = !fns.has(otherName);
          // ⭐⭐ 跨模块 helper **只认 `helper(args)` 形态**（2026-12-05 实测）：
          //   `telemetry-data.ts#importData` 调的是 `dbSaveAgent({ agent })` ——
          //   那个 helper 的 `args` 参数是**另一个对象**，把它读到的 `args.agent`
          //   算到 `import_data` 头上就是**假阳性**（会诱导人删真读的键 / 加豁免）。
          //   ⇒ 跨模块只在「原样传 args」时跟进；同模块保持原有的宽松判据（零回归）。
          const callRe = isImported
            ? new RegExp(`\\b${otherName}\\s*\\(\\s*args\\s*[,)]`)
            : new RegExp(`\\b${otherName}\\s*\\(`);
          if (!callRe.test(body)) continue;
          const r = /\bargs\.([a-zA-Z0-9_]+)/g;
          let x: RegExpExecArray | null;
          while ((x = r.exec(otherBody)) !== null) keys.add(x[1]);
        }
      }
      out.set(fnName, keys);
    }
  }
  return out;
}

/**
 * ⭐⭐ 抽出 **sidecar 侧输入类型里的可选键**（`foo?:`）。
 *
 * ## 为什么需要它（plan 076 W6）
 *
 * 「sidecar 读了 args.X，但前端没传」**只有在 X 是必填时**才是 bug。
 * 过去这条守卫靠 **Rust 签名的 `Option<T>`** 判定「可选」——
 * 而 plan 076 W6 把整族 Rust 命令**退役**了 ⇒ 那张表对已退役命令**直接变空**
 * ⇒ 「sidecar 读 args.name，但前端没传」之类的**误报**批量出现
 * （实测 `kb_update_status` / `agent_preset_list` 中招）。
 *
 * ⇒ **权威来源换成 sidecar 自己的 TS 输入类型**
 * （它们本来就是从 Rust struct 搬过来的，可选性一一对应）。
 *
 * ⭐ 粒度：按**模块文件**（函数所在文件里所有 interface 的可选字段的并集）——
 *   静态层面无法把某个 handler 精确映射到某个 interface
 *   ⇒ 用并集换取「不误报」，代价是**放宽**而非**收紧**。
 */
function extractSidecarOptionalKeys(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const file of listFiles(CMD_DIR)) {
    const src = readFileSync(file, 'utf-8');
    // ① 先把每个 interface 的字段分成「必填 / 可选」
    interface Iface {
      required: Set<string>;
      optional: Set<string>;
    }
    const ifaces = new Map<string, Iface>();
    const ifaceRe =
      /export interface ([A-Za-z0-9_]+)(?:\s+extends\s+Partial<([A-Za-z0-9_]+)>)?\s*\{([\s\S]*?)\n\}/g;
    let m: RegExpExecArray | null;
    while ((m = ifaceRe.exec(src)) !== null) {
      const [, name, base, body] = m;
      const rec: Iface = { required: new Set(), optional: new Set() };
      const fieldRe = /^\s{2}([a-zA-Z0-9_]+)(\?)?:/gm;
      let f: RegExpExecArray | null;
      while ((f = fieldRe.exec(body)) !== null) {
        if (f[2]) rec.optional.add(f[1]);
        else rec.required.add(f[1]);
      }
      ifaces.set(name, rec);
    }
    // ② `extends Partial<Base>` ⇒ Base 的**全部**字段（含必填）都变可选
    const ifaceRe2 =
      /export interface ([A-Za-z0-9_]+)\s+extends\s+Partial<([A-Za-z0-9_]+)>/g;
    while ((m = ifaceRe2.exec(src)) !== null) {
      const rec = ifaces.get(m[1]);
      const base = ifaces.get(m[2]);
      if (!rec || !base) continue;
      for (const k of base.required) rec.optional.add(k);
      for (const k of base.optional) rec.optional.add(k);
    }
    // ③ 汇总成「这个文件里所有可选字段」的并集
    const optional = new Set<string>();
    for (const rec of ifaces.values()) for (const k of rec.optional) optional.add(k);
    // ③-bis ⭐⭐ **内联可选**：`args.X !== undefined` 守卫 ⇒ X 就是可选的。
    //   有些命令的入参就是 `Record<string, unknown>`（没有 typed interface），
    //   可选性只体现在「用之前先判 undefined」上（如 `kbUpdateStatus`）。
    const undefRe = /args\.([a-zA-Z0-9_]+)\s*!==\s*undefined/g;
    let u: RegExpExecArray | null;
    while ((u = undefRe.exec(src)) !== null) optional.add(u[1]);
    if (optional.size === 0) continue;
    // 该文件里导出的函数 ⇒ 都继承这份「可选键」白名单
    const fnRe = /export function ([a-zA-Z0-9_]+)\s*\(/g;
    while ((m = fnRe.exec(src)) !== null) out.set(m[1], optional);
  }
  return out;
}

describe('⭐ 命令参数契约 —— 前端传的键 == sidecar 读的键', () => {
  const { byCmd: frontend, byCallSite: callSites, opaqueSites } = extractFrontendInvokes();
  const registry = extractRegistry();
  const moduleReads = extractModuleArgReads();
  const rustSigs = extractRustSignatures();
  const sidecarOptional = extractSidecarOptionalKeys();

  /**
   * ⭐ **静态对账不了**的命令（显式登记，不静默跳过）。
   *
   * 代理族的参数被**整体解包**（`unwrap(args)` ⇒ 真正的键在包装对象里）
   * ⇒ 「sidecar 读了哪些 args 键」在静态层面**不可知** ⇒ 不参与对账。
   */
  const OPAQUE_COMMANDS = new Set(['proxy_http_request', 'proxy_http_request_binary']);

  /**
   * ⭐⭐ **已知的前端缺陷**（不是 sidecar 的问题）。
   *
   * `scheduled_task_create` 在 `store/slices/taskQueue.slice.ts` 有一处调用
   * 传的是 `{ task: {...} }` —— 而 Rust 命令要的是 `input: CreateScheduledTaskInput`
   * ⇒ **serde 报 "missing field input"** ⇒ 该调用**在桌面端也是坏的**
   * （错误被 `try/catch` 吞成 `rejectWithValue` ⇒ 任务没进 DB）。
   *
   * ⭐ 修它需要**产品决策**（队列任务属于哪个 org？`recurrence` 怎么映射到
   *   `triggerType`/`triggerConfig`？）⇒ 不在本轮擅自动 ⇒ 登记在此。
   *
   * ⭐⭐ 「**不许养僵尸**」：下面断言这个缺陷**仍然存在** ⇒
   *   哪天前端修好了，这条断言会红 ⇒ 提醒把登记删掉
   *   （与仓里 `.doc-links-exempt` 同一套纪律）。
   */
  const KNOWN_FRONTEND_DEFECTS: Record<string, string> = {
    scheduled_task_create:
      'store/slices/taskQueue.slice.ts 传 { task } 而非 { input }（Rust 侧 serde 报 missing field input ⇒ 桌面端同样失败）；' +
      '修它需要产品决策（org 归属 + recurrence→triggerType 映射）⇒ 见 plan 076 §3.6.13',
    agent_preset_update:
      'store/slices/agentPreset.slice.ts 传 { id, updates } 而非 { input }（Rust 侧 serde 报 missing field input）；' +
      '⭐ 前端 catch 后**只写本地存储**（writePersistedPresets）⇒ DB 里的模板**从不更新**，失败被本地兜底掩盖；' +
      '修它要决定「updates ⇒ UpdateAgentPresetInput」的字段映射 ⇒ 见 plan 076 §3.6.13',
  };

  /** 「camelCase 为主 + snake_case 兜底」的双读 ⇒ 只算 camelCase 那个。 */
  function normalizeReads(keys: Set<string>): Set<string> {
    const out = new Set<string>();
    for (const k of keys) {
      if (!k.includes('_')) {
        out.add(k);
        continue;
      }
      const camel = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
      // 有 camelCase 版本 ⇒ 这个是兜底别名，不算「读了前端没传的键」。
      if (keys.has(camel)) continue;
      out.add(k);
    }
    return out;
  }

  // 只对「sidecar 已实现」且「前端有静态调用点」的命令判定。
  const checked: Array<{ cmd: string; fe: Set<string>; side: Set<string>; fn: string }> = [];
  const skipped: string[] = [];
  for (const [cmd, feKeys] of frontend) {
    if (OPAQUE_COMMANDS.has(cmd)) {
      skipped.push(cmd);
      continue;
    }
    // ⭐ 含展开的调用点（`{ ...params }`）⇒ 键静态不可知 ⇒ 不做严格对账。
    if (opaqueSites.has(cmd)) {
      skipped.push(cmd);
      continue;
    }
    const handler = registry.get(cmd);
    if (!handler) {
      skipped.push(cmd);
      continue;
    }
    const fnName = handler.split('.')[1];
    const sideKeys = moduleReads.get(fnName);
    if (!sideKeys) {
      skipped.push(cmd);
      continue;
    }
    checked.push({ cmd, fe: feKeys, side: normalizeReads(sideKeys), fn: fnName });
  }

  test('⭐ 前端有静态调用点、且 sidecar 已实现的命令都进入了对账', () => {
    expect(checked.length).toBeGreaterThan(30);
  });

  test('⭐ 逐条对账：参数键必须完全一致', () => {
    const problems: string[] = [];
    for (const { cmd, fe, side, fn } of checked) {
      // ⭐ 「可选键」有两个来源（缺一不可）：
      // ① Rust 签名的 `Option<T>`（**未退役**的命令还有）；
      // ② sidecar 自己的 TS 输入类型里的 `foo?:`（Rust 已退役后的**权威来源**）。
      //    ⇒ 前端不传是正常的 ⇒ sidecar 读它不算问题。
      const optional = new Set<string>();
      for (const [name, info] of rustSigs.get(cmd) ?? []) {
        if (info.optional) optional.add(camel(name));
      }
      for (const k of sidecarOptional.get(fn) ?? []) optional.add(k);
      // ⭐ 已登记的前端缺陷 ⇒ 不算 sidecar 的问题（另有一条断言盯着它是否还在）。
      if (KNOWN_FRONTEND_DEFECTS[cmd]) continue;
      // sidecar 读但前端没传的 ⇒ 参数永远是 undefined（静默空值）
      for (const k of side) {
        if (fe.has(k)) continue;
        if (optional.has(k)) continue;
        problems.push(`${cmd}：sidecar 读 args.${k}，但前端没传这个键`);
      }
      // 前端传了但 sidecar 没读的 ⇒ 传了等于没传（静默丢弃）
      for (const k of fe) {
        if (!side.has(k)) problems.push(`${cmd}：前端传了 ${k}，但 sidecar 没读 args.${k}`);
      }
    }
    expect(problems.join('\n')).toBe('');
  });

  test('⭐ 参数键一律是 camelCase（Tauri v2 的规则）', () => {
    const snake: string[] = [];
    for (const { cmd, side } of checked) {
      for (const k of side) {
        if (!k.includes('_')) continue;
        // ⭐ 允许「camelCase 为主、snake_case 兜底」的兼容写法
        //   （fs 族为了兼容旧形状会读 `args.oldPath ?? args.old_path`）。
        const camel = k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
        if (side.has(camel)) continue;
        snake.push(`${cmd} → args.${k}`);
      }
    }
    expect(snake.join('\n')).toBe('');
  });

  test('⭐⭐ 响应形状：TS interface 的字段名 == Rust struct 的 JSON 名', () => {
    // ⭐ 这是**另一类** bug（参数契约守卫管不到）：
    //   Rust 的 struct 有没有 `rename_all` 决定了它的 JSON 字段名；
    //   TS 侧若写成另一种风格 ⇒ 前端读不到字段 ⇒ **静默**空值。
    //   ⇒ 拿**同名的 struct** 对账（Rust 的 `EmployeeResponse` ↔ TS 的 `EmployeeResponse`）。
    const rustStructs = extractRustStructs();
    const tsInterfaces = extractTsInterfaces();

    const problems: string[] = [];
    let compared = 0;
    for (const [name, fields] of tsInterfaces) {
      const rust = rustStructs.get(name);
      if (!rust) continue; // TS 侧自定义的（非 Rust record）⇒ 不比对
      compared++;
      // ⭐⭐⭐ **判据必须拿 Rust 的字段来比**（这是本条曾空转的根因）：
      //   旧实现从 **TS 自己的字段**算 `expected`（`rust.camel ? fields.map(camel) : fields`）
      //   ⇒ 拿 TS 跟自己比 ⇒ **恒等** ⇒ 断言从不触发。
      //   ⭐ 实测：把 `ClawDaoDataExport.exported_at` 改名成 `exportedAt` **照样全绿**。
      //
      // ⭐ 规则：**TS 的每个字段都必须存在于 Rust 的 JSON 名集合里**。
      //   - Rust 侧 `rename_all = "camelCase"` ⇒ JSON 名 = Rust 字段名的 camelCase；
      //   - 否则 ⇒ JSON 名 = Rust 字段名（snake_case）。
      // ⭐ **允许 TS 是 Rust 的子集**（实测有 10 个族如此：`BusState` / `BusHealth` /
      //   `ModuleInfo` / `DaoEvent` / `ServiceInfo` / `VoiceEntryRecord` /
      //   `TtsHistoryRecord` / `VoiceCloneRecord` / `AgentInstance` /
      //   `LocalServiceInstance`）⇒ 所以判据是「TS 字段 ⊆ Rust JSON 名」，
      //   **不是**集合相等。
      const rustJsonNames = new Set(
        rust.camel ? rust.fields.map((f) => camel(f)) : rust.fields.slice(),
      );
      const extra = fields.filter((f) => !rustJsonNames.has(f));
      if (extra.length > 0) {
        problems.push(
          `${name}：TS 字段在 Rust 侧${rust.camel ? '（带 rename_all=camelCase）' : '（无 rename_all ⇒ snake_case）'}不存在` +
            `\n    Rust JSON 名：${[...rustJsonNames].sort().join(', ')}\n    TS 多出来的字段：${extra.join(', ')}`,
        );
      }
    }
    expect(compared).toBeGreaterThan(5);
    expect(problems.join('\n')).toBe('');
  });

  test('⭐ 已登记的前端缺陷**仍然存在**（不许养僵尸：修好了就要删登记）', () => {
    for (const [cmd, reason] of Object.entries(KNOWN_FRONTEND_DEFECTS)) {
      const fe = frontend.get(cmd);
      expect(fe, `命令 ${cmd} 的前端调用点找不到了`).toBeDefined();
      // 缺陷的形态：**某一处**调用点传的键里，没有 Rust 签名要求的任何一个。
      const rustArgs = new Set([...(rustSigs.get(cmd)?.keys() ?? [])].map((n) => camel(n)));
      const sites = callSites.get(cmd) ?? [];
      const brokenSites = sites.filter(
        (keys) => ![...keys].some((k) => rustArgs.has(k)),
      );
      expect(
        brokenSites.length,
        `⭐ 命令 ${cmd} 的所有前端调用点形状都对了 ⇒ 这个缺陷已修复 ` +
          `⇒ 请把 KNOWN_FRONTEND_DEFECTS 里的登记删掉。\n   原登记理由：${reason}`,
      ).toBeGreaterThan(0);
    }
  });

  test('（信息）未纳入对账的命令（未实现 / 动态 invoke）', () => {
    // 这条只是把范围显式化，避免「忘了对账」被误读成「对过了」。
    expect(skipped.length).toBeGreaterThanOrEqual(0);
  });
});
