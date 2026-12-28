#!/usr/bin/env node
/**
 * plan 076 S1.9 —— 「功能对账表」抽取器（可执行验证，不是文档装饰）
 *
 * 用法：
 *   node scripts/audit/feature-reconciliation.mjs            # 打印统计 + 写 JSON/Markdown
 *   node scripts/audit/feature-reconciliation.mjs --json     # 只吐 JSON 到 stdout
 *   node scripts/audit/feature-reconciliation.mjs --check     # 对账表有「无去向」的行 ⇒ exit 1
 *
 * 产出：
 *   docs/plans/v1/v1.0.33/076-reconciliation.json   —— 机读基线（供 --check 与 CI 使用）
 *   docs/plans/v1/v1.0.33/076-reconciliation.md      —— 人读对账表
 *
 * 对账对象（plan 076 §5.1）：
 *   1. Rust `#[command]`            —— 权威清单 = lib.rs 的 generate_handler!
 *   2. 前端唯一 invoke 命令        —— 扫 src/ 下 invoke('x')
 *   3. sidecar 路由                 —— launcher.ts 的 app.get/post/...
 *   4. toolbox 端点                —— 整体删除（S1.10），逐条登记去向
 *   5. Tauri 原生能力命令（B 类）  —— 保留 + 两种形态下的可见性
 *
 * 判定规则（plan §5.1）：任何一行「去向 = 无去向（TODO）」⇒ --check 判负。
 */

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { extractRoutes as extractRoutesShared } from '../gen-manifest-routes.mjs';
// ⭐ 「已实现 / 原生能力」两张表的**唯一**读取入口 —— 不要在本文件里另写一份
//   （`496e7168` 的教训：副本会随实现搬家而漂移 ⇒ 守卫跟着实现搬家 ⇒ 假红/假绿）。
import { readRegistryTables } from '../gen-gateway-commands.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT_DIR = join(ROOT, 'docs/plans/v1/v1.0.33');
const OUT_JSON = join(OUT_DIR, '076-reconciliation.json');
const OUT_MD = join(OUT_DIR, '076-reconciliation.md');

const args = new Set(process.argv.slice(2));
const AS_JSON = args.has('--json');
const CHECK = args.has('--check');

/* ------------------------------------------------------------------ utils */

function walk(dir, filter, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === 'target' || name === 'dist') continue;
      walk(p, filter, acc);
    } else if (filter(p)) {
      acc.push(p);
    }
  }
  return acc;
}

const rel = (p) => relative(ROOT, p).split(sep).join('/');

/* ------------------------------------------- 1. Rust #[command] 权威清单 */

/**
 * 权威清单 = `tauri::generate_handler![ ... ]` 里登记的命令。
 * ⚠️ 只抓 `#[command]` 属性会漏 —— 命令名与模块路径才是 invoke() 用的名字。
 */
function extractRustCommands() {
  const libRs = join(ROOT, 'apps/desktop/src-tauri/src/lib.rs');
  const src = readFileSync(libRs, 'utf8');
  const start = src.indexOf('tauri::generate_handler![');
  if (start < 0) return [];
  // 找到配对的 `]);`
  const end = src.indexOf(']);', start);
  const body = src.slice(start, end);

  const out = [];
  // 行形态：`    commands::db::db_save_agent,`
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('//')) continue;
    const m = t.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(?:::[a-zA-Z_][a-zA-Z0-9_]*)*(?:::)?([a-zA-Z_][a-zA-Z0-9_]*)\s*,?$/);
    if (!m) continue;
    const path = t.replace(/,$/, '');
    const name = path.split('::').pop();
    out.push({ name, path, source: 'generate_handler' });
  }
  return out;
}

/** 命令定义所在的 .rs 文件（用于归类 + 找实现位置） */
function extractRustCommandDefs() {
  const dir = join(ROOT, 'apps/desktop/src-tauri/src');
  const files = walk(dir, (p) => p.endsWith('.rs'));
  const defs = new Map();
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!/^\s*(#\[tauri::command\]|#\[command\])\s*$/.test(line)) continue;
      // 下一段里找 `pub async fn NAME` / `pub fn NAME`
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        const m = lines[j].match(/(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
        if (m) {
          defs.set(m[1], { file: rel(f), line: j + 1 });
          break;
        }
        if (/^\s*(#\[|pub\s+fn|pub\s+async\s+fn)/.test(lines[j]) && !m) continue;
        break;
      }
    }
  }
  return defs;
}

/* ---------------------------------------------- 2. 前端唯一 invoke 命令 */

/**
 * ⭐ 把源码里的**注释**替换成**等长空格**（保留换行与字符偏移）⇒
 *   「只扫代码、不扫注释」这条规则才**真的**成立。
 *
 * ## 为什么要单独写一个状态机
 *
 * 之前的实现是「按行跳过以 `//` / `*` 开头的行」，但**正则扫的是整份源码**
 * ⇒ 一条只出现在注释里的 `invoke('x')` 照样被抽出来。
 * ⭐ 实测反例：`install_agent_runtime` **只**存在于一段被注释掉的 TODO 里
 *   （`services/adapters/adapter-template.ts:83`），却被算成了
 *   「前端在用的命令」⇒ 对账表多出一条**根本不存在的功能面**。
 *
 * ## 为什么不能简单地按行扫
 *
 * 因为存在**跨行泛型**调用：`invoke<{\n  id: string\n}>('x')`
 * ⇒ 正则必须跨行匹配 ⇒ 只能先「抹掉注释」再扫全文。
 *
 * ## 为什么抹注释要用状态机
 *
 * 朴素的「删掉 `//` 到行尾」会把**字符串里**的 `//` 也当注释
 * （例如 `'https://example.com'`）⇒ 用状态机跟踪
 * 单引号 / 双引号 / 模板字符串，才能只抹**真正的注释**。
 *
 * ⭐ 抹掉的内容用**空格**填充 ⇒ **长度与偏移完全不变** ⇒
 *   匹配到的位置仍能换算成**原始文件**的行号。
 */
function stripComments(src) {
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
    // 字符串态：只有闭合引号能结束它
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

/**
 * 前端调用面。扫 `invoke('x'` / `invoke("x"` / `invoke<T>('x'`。
 * 只扫源码，不扫测试（测试里的 invoke 是 mock，不是功能面）。
 */
function extractFrontendCommands() {
  const roots = [
    join(ROOT, 'apps/desktop/src'),
    join(ROOT, 'packages/web/src'),
  ];
  const files = roots.filter(existsSync).flatMap((r) =>
    walk(r, (p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.(ts|tsx)$/.test(p)),
  );
  // ⭐ 注意：plan 076 §1.3 写「291 个唯一命令」是**行级 grep** 的结果，
  // 它漏掉了 6 条**跨行泛型**的 invoke（形如 `invoke<{\n  id: string\n}>('x')`），
  // 因为 grep 不跨行。本脚本按整文件扫描 ⇒ **真实基线是 297**。
  // 以代码事实为准（plan 076 执行提示词 §「遇到卡点怎么办」）。
  const map = new Map();
  // ⭐⭐⭐ **必须同时抓 `tauriInvoke(`**（2026-10-22 实测踩到）：
  //   前端有一部分调用点**直连** `@tauri-apps/api/core` 的 `tauriInvoke`，
  //   **绕过** `services/tauri.ts` 的路由表 ⇒ **浏览器形态下必然失败**
  //   （`window.__TAURI_INTERNALS__` 根本不存在）。
  //   ⭐ 旧正则只匹配小写 `invoke(` ⇒ `tauriInvoke(` **整批漏掉**
  //   ⇒ 这批命令压根没进对账表 ⇒ **A2 的分母不完整 ⇒ 100% 是虚的**。
  //   （实测漏掉 22 条：`goal_*` 12 + `orchestration_*` 10。）
  const re = /(tauriInvoke|invoke)(?:<[^>]*>)?\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    // ⭐ 抹掉注释后再扫（等长替换 ⇒ 偏移不变 ⇒ 行号仍然准）。
    const code = stripComments(src);
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(code)) !== null) {
      const lineNo = code.slice(0, m.index).split('\n').length;
      const cmd = m[2];
      const direct = m[1] === 'tauriInvoke';
      if (!map.has(cmd)) map.set(cmd, { name: cmd, sites: [], directOnly: true });
      const rec = map.get(cmd);
      if (!direct) rec.directOnly = false;
      if (rec.sites.length < 8) {
        rec.sites.push({ file: rel(f), line: lineNo });
      }
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** 绕过集中 IPC 抽象的文件（直接 import @tauri-apps/api/core） */
function extractBypassFiles() {
  const roots = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages/web/src')];
  const out = [];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const f of walk(r, (p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.(ts|tsx)$/.test(p))) {
      const src = readFileSync(f, 'utf8');
      // ⭐⭐⭐ 判据要覆盖**两种**绕过形态（实测旧判据只抓到一种）：
      //   ① 直接 `from '@tauri-apps/api/core'`（真·直连）；
      //   ② **从集中抽象模块 import 它的 `tauriInvoke`** 再调用
      //      （`import { tauriInvoke } from '../tauri'`）
      //      ⇒ 旧判据只认 ① ⇒ `GoalService.ts` / `orchestrationService.ts`
      //      这类「从本地模块拿裸 invoke」的**完全漏掉**。
      const isAbstraction = /services[\\/]tauri\.ts$/.test(f) || /packages[\\/]web[\\/]src[\\/]services[\\/]tauri\.ts$/.test(f);
      if (isAbstraction) continue; // ⭐ 集中抽象**自身**不算绕过
      const usesRawInvoke =
        /from\s+['"]@tauri-apps\/api\/core['"]/.test(src) ||
        /\btauriInvoke\s*[(<]/.test(src);
      if (usesRawInvoke) out.push(rel(f));
    }
  }
  return out.sort();
}

/**
 * ⭐⭐⭐ 抽出「**绕过集中 IPC 抽象**的文件里直调了哪些命令」。
 *
 * 与 `extractBypassFiles()` 同源（直连 `@tauri-apps/api/core` 的文件），
 * 但这里取的是**命令名** ⇒ 用来和命令级统计**交叉校验**。
 */
function extractBypassFileCommands() {
  const roots = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages/web/src')];
  const out = [];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const f of walk(r, (p) => /\.(ts|tsx)$/.test(p) && !/\.(test|spec)\.(ts|tsx)$/.test(p))) {
      if (/services[\\/]tauri\.ts$/.test(f)) continue; // ⭐ 集中抽象自身
      const src = stripComments(readFileSync(f, 'utf8'));
      const re = /\btauriInvoke(?:<[^>]*>)?\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;
      let m;
      while ((m = re.exec(src)) !== null) out.push({ cmd: m[1], file: rel(f) });
    }
  }
  return out;
}

/* ------------------------------------------------------ 3. sidecar 路由 */

function extractSidecarRoutes() {
  const roots = [
    join(ROOT, 'apps/desktop/src-tauri/resources/embedded/agent-server/src'),
    join(ROOT, 'packages/clawdao/src'),
  ];
  // ⭐⭐ 与 `scripts/gen-manifest-routes.mjs` **共用同一套抽取** ⇒ 两边口径一致。
  //   （原来的本地实现会扫到**注释**与**测试文件**里的字符串锚点
  //     ⇒ 实测混进 3 条垃圾路由（`GET , start);...`）⇒ 路由数虚高。）
  void roots;
  return extractRoutesShared().map((r) => ({ method: r.method, path: r.path, file: r.file }));
}

/* ------------------------------------------------------ 4. toolbox 端点 */

function extractToolboxEndpoints() {
  const p = join(ROOT, 'apps/desktop/scripts/toolbox/src/toolbox.ts');
  if (!existsSync(p)) return [];
  const src = readFileSync(p, 'utf8');
  const out = [];
  const seen = new Set();
  // ⭐ toolbox **不是 Hono**，是裸 `http.createServer` + 手工路由
  //（`url.startsWith('/api/toolbox/...')`）⇒ 必须单独抓这一种写法。
  const re = /url\.startsWith\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const path = m[1];
    if (seen.has(path)) continue;
    seen.add(path);
    // 方法：紧接着的 `&& req.method === 'POST'` 反查最近的
    const after = src.slice(m.index, m.index + 200);
    const mm = after.match(/req\.method\s*===\s*'([A-Z]+)'/);
    out.push({ method: mm ? mm[1] : 'ANY', path });
  }
  return out;
}

/* ------------------------------------------- 5. B 类原生能力命令分类 */

/**
 * 「原生能力」= 只在 Tauri 形态下才有意义、且**不能也不该**有 HTTP 等价物：
 * 托盘 / 浮窗 / 快捷键 / Updater / 深链 / 系统级安装。
 * 这类命令在浏览器形态下 ⇒ UI 条件隐藏（不是「功能丢失」）。
 */
function isNativeCommand(path) {
  return inNativeModule(path);
}

/* ------------------------------------------ 5.5 sidecar 命令注册表现状 */

/**
 * 读 sidecar 的命令注册表，得出「已实现 / 原生能力」两类命令名。
 *
 * ⭐⭐⭐ **必须用共享读取器 `readRegistryTables()`，不要在这里自己抠**（2026-10-23）：
 *   「原生能力清单」曾住在 `registry.ts` 里，2026-10-23 因撞 800 行硬阻断被拆到
 *   独立的 `native-only.ts` ⇒ **本函数原本的正则（只读 `registry.ts`）从此匹配 0 条**
 *   ⇒ `nativeOnly` 集合恒空 ⇒ 29 条**登记为原生能力**的命令被误判成
 *   「⏳ 迁到 sidecar」⇒ **A2 分母被灌水 29 条** ⇒ 覆盖率从真实的 100%（280/280）
 *   虚报成 90.6%（280/309）⇒ 门槛 ≥95% 被「假红」。
 *
 *   ⭐ 这正是 commit `496e7168`（「读两张表的知识只有一处」）要根治的病：
 *   **共享读取器已经存在（`scripts/gen-gateway-commands.mjs` 导出）**，
 *   本脚本却留了一份**会漂移的副本** ⇒ 两个闸门（`check:reconciliation`
 *   与 `check:web-commands`）对同一件事给出相反结论。
 *
 *   ⭐ 为什么共享读取器能从 .mjs 里 import TypeScript 的数据：
 *   它是**从源码文本里抠**的（不 import TS）⇒ 任何环境都能跑
 *   （CI / 本地 / 消费者机器）—— 这正是 A2「唯一事实来源」的要求。
 */
function extractRegistry() {
  const { implemented, nativeOnly } = readRegistryTables();
  return { implemented, nativeOnly };
}

/**
 * ⭐⭐⭐ 补上「**动态调用点**」的命令（映射表 / 常量表里的命令名）。
 *
 * ## 为什么必须补
 *
 * `extractFrontendCommands()` 只认 `invoke('x')` / `tauriInvoke('x')` 的
 * **字面量调用点**。但前端还有一类调用：命令名放在**映射表**里、运行时才拼
 * （实测 `packages/web/src/services/skills/userSkillService.ts`：
 *   `read: 'read_user_skill'` / `install: 'install_user_skill'` / …）。
 * ⇒ 这类命令**整批不在对账表里** ⇒ **A2 的分母又残缺** ⇒ 「100%」又是虚的
 *   （这已是**第三次**同款漏项：25 条误标 / 22 条漏统计 / 12 条动态调用点）。
 *
 * ⇒ 判据：**Rust 命令名在前端源码里以字符串出现** ⇒ 就算一个调用点。
 */
function extractDynamicFrontendCommands(rustNames) {
  // rustNames 是个 Set（Rust 命令 ∪ sidecar 已实现命令）
  const roots = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages/web/src')];
  const out = new Map();
  // ⭐⭐⭐ **必须排除「自动生成的文件」**：
  //   `packages/web/src/services/gatewayCommands.ts` 是**路由表生成物**
  //   （里面**逐条列着**全部 sidecar 命令名）⇒ 若把它算进「前端提到过」，
  //   分母就变成「全部 sidecar 命令」⇒ 覆盖率**恒 100%** ⇒ 毫无意义。
  const GENERATED = [/services[\\/]gatewayCommands\.ts$/];
  for (const r of roots) {
    if (!existsSync(r)) continue;
    for (const f of walk(r, (p) => /\.(ts|tsx)$/.test(p))) {
      if (GENERATED.some((re) => re.test(f))) continue;
      const src = stripComments(readFileSync(f, 'utf8'));
      for (const name of rustNames) {
        const re = new RegExp(`['"\`](${name})['"\`]`);
        if (!re.test(src)) continue;
        if (!out.has(name)) out.set(name, { name, sites: [] });
        const rec = out.get(name);
        if (rec.sites.length < 8) {
          rec.sites.push({ file: rel(f), line: 1 });
        }
      }
    }
  }
  return out;
}

/* ------------------------------------------------------- 分类与去向 */

/**
 * ⭐ **原生能力模块**（plan 076 W6 的保留清单）。
 *
 * 这些是「Tauri 形态的可选增强」，浏览器形态下**设计上**不可用
 * ⇒ 留在 Rust，不搬去 sidecar（搬过去也没有 HTTP 等价物）。
 */
// ⭐ 分隔符是 `::`（Rust 的模块路径形态）—— 用 `/` 写会**匹配不上**，
//   实测把 `commands::updater::*`（5 条原生能力）误判成「要迁到 sidecar」。
const NATIVE_MODULES = [
  'tray',
  'windows',
  'shortcut',
  'lifecycle',
  'commands::updater',
  'core::paths',
  'commands::system',
];

/** 去向登记表（集中维护，便于机械校验「无去向」）。 */
const DESTINATIONS = {
  '保留在 Rust（原生能力）': 'Rust 保留，web 形态条件隐藏',
  '迁到 sidecar（HTTP 等价物）': 'sidecar 实现（浏览器形态可用）',
  '废弃（已由其它机制替代）': '有替代者，见备注',
};

/**
 * ⭐⭐⭐ `commands::system` 是**混合模块**：11 条真原生能力 + 9 条**业务能力**。
 *
 * ⭐ 而原生判定原本是**模块级**的（`NATIVE_MODULES` 含 `commands::system`）
 * ⇒ ⇒ 那 9 条业务命令被**一并**判成「原生能力」
 * ⇒ ⇒ 前端侧对应的行也就被标成「🔒 浏览器形态条件隐藏」
 * ⇒ ⇒ **被排除在 A2 分母之外** ⇒ ⇒ **A2 的 100% 又是虚的**。
 *
 * ⇒ 原生判定必须**到命令级** ⇒ 这 9 条**不是**原生能力（它们该迁到 sidecar）。
 *
 * ⭐ 这已是**同款漏项的第四次**：
 * ① 25 条被误标成「前端独有能力」/ ② 22 条 `tauriInvoke` 漏统计
 * / ③ 12 条动态调用点漏统计 / ④ ④ 模块级原生粒度把 9 条业务命令误判成原生。
 */
const SYSTEM_BUSINESS_COMMANDS = new Set([
  // 遥测（业务数据：浏览器形态也该记）
  'record_telemetry',
  'get_telemetry',
  'get_telemetry_stats',
  // 数据导出 / 导入（业务数据）
  'export_data',
  'import_data',
  // 文件系统能力（sidecar 侧有 `fs` 族 + scope 规则可对齐）
  'ensure_directory',
  'path_exists',
  'write_binary_file',
  'remove_directory',
]);

function classifyRust(cmd) {
  const name = String(cmd.path || '').split('::').pop();
  // ⭐ 混合模块的命令级例外（`commands::system` 里的业务能力）
  if (SYSTEM_BUSINESS_COMMANDS.has(name)) {
    return '迁到 sidecar（HTTP 等价物）';
  }
  if (isNativeCommand(cmd.path)) return '保留在 Rust（原生能力）';
  return '迁到 sidecar（HTTP 等价物）';
}

/**
 * 命令路径是否落在「原生能力模块」里。
 *
 * ⭐ 判据是**模块**（角色），不是命令名 —— 命令名会变，角色不会。
 */
function inNativeModule(path) {
  return NATIVE_MODULES.some((m) => path.startsWith(m + '::') || path === m);
}

/* ------------------------------------------------------------ 组装 */

function build() {
  const rustCmds = extractRustCommands();
  const rustDefs = extractRustCommandDefs();
  const feCmds = extractFrontendCommands();
  // ⭐⭐⭐ 补上**动态调用点**的命令名（映射表 / 常量表）
  // ⭐⭐⭐⭐ 键集必须是 **Rust 命令 ∪ sidecar 已实现命令** ——
  //   只用 Rust 命令名做键 ⇒ Rust 一退役（命令搬去 sidecar 了），
  //   那条命令就**从分母里消失** ⇒ 覆盖率又「假性 100%」⇒ **同一个坑第三次**。
  const rustNamesAll = extractRustCommands().map((c) => c.name);
  const sidecarNamesAll = extractRegistry().implemented;
  const dynamic = extractDynamicFrontendCommands(
    new Set([...rustNamesAll, ...sidecarNamesAll]),
  );
  for (const [name, rec] of dynamic) {
    if (!feCmds.find((c) => c.name === name)) feCmds.push(rec);
  }
  const bypass = extractBypassFiles();
  const routes = extractSidecarRoutes();
  const toolbox = extractToolboxEndpoints();
  const registry = extractRegistry();

  const rust = rustCmds.map((c) => ({
    kind: 'rust-command',
    name: c.name,
    path: c.path,
    def: rustDefs.get(c.name) || null,
    destination: classifyRust(c),
    note: '',
  }));

  // ⭐ A21：前端命令按**同名 Rust 命令**关联 ⇒ 前端每一行都能追到「它去哪了」。
  // ⭐ 这里必须用**已分类**的 `rust`（带 destination），不能用原始的 `rustCmds` ——
  //   否则 `counterpart.destination` 是 undefined ⇒ 原生能力命令会被误判成
  //   「要迁到 sidecar」（实测 11 条）。
  const rustByName = new Map(rust.map((c) => [c.name, c]));
  const fe = feCmds.map((c) => {
    // A2（web 模式命令覆盖率）的逐条归属：
    //   - sidecar 已实现 ⇒ 浏览器形态**现在**就能用
    //   - Tauri 原生能力 ⇒ 浏览器形态**设计上**不可用（前端条件隐藏）
    //   - 其余 ⇒ 关联到同名 Rust 命令的去向（迁到 sidecar / 保留在 Rust）
    const implemented = registry.implemented.includes(c.name);
    const nativeOnly = registry.nativeOnly.includes(c.name);
    const counterpart = rustByName.get(c.name);
    let destination = '';
    let note = '';
    // ⭐⭐⭐ **直调原生 IPC**（`tauriInvoke(...)`）⇒ **绕过 gateway 路由**
    //   ⇒ 即使 sidecar 实现了它，浏览器形态也**调不到** ⇒ 不能算 ✅。
    //   ⭐ 也不能算 🔒（原生能力）—— 那是「浏览器里本来就不该有」，
    //   而这批是**用户可见功能**（目标 / 编排）⇒ 浏览器形态**本该可用**
    //   ⇒ 计入 A2 分母 ⇒ 让覆盖率**如实下降**。
    if (c.directOnly) {
      destination =
        '⏳ 直调原生 IPC（绕过 gateway 路由 ⇒ 浏览器形态不可用；需迁到 sidecar 并改走 invoke()）';
      note = `调用点全是 tauriInvoke(...)；同名 Rust 命令：${counterpart ? counterpart.path : '无'}`;
    } else if (implemented) {
      destination = '✅ sidecar 已实现（浏览器形态可用）';
    } else if (nativeOnly) {
      destination = '🔒 Tauri 原生能力（浏览器形态条件隐藏）';
    } else if (counterpart) {
      destination =
        counterpart.destination === '保留在 Rust（原生能力）'
          ? '🔒 保留在 Rust（原生能力，浏览器形态条件隐藏）'
          : '⏳ 迁到 sidecar（随 Rust 业务命令一起搬，W3/W4）';
      note = `同名 Rust 命令：${counterpart.path}`;
    } else {
      // ⭐⭐ 修正（2026-10-22）：**所有前端命令都是从 `invoke()` 调用点抽出来的**
      //   ⇒ 「没有 Rust 同名命令」**不代表**它走 HTTP、不依赖 Rust。
      //   ⭐ 实测反例 25 条（`template_list` / `team_list` / `web_search_execute` …）：
      //   真机打 gateway 返回 **501 not implemented in the gateway yet**
      //   ⇒ 它们在浏览器形态下**同样是坏的**，只是被错标成了「前端独有能力」。
      //   ⇒ 正确去向是「⏳ 需要在 sidecar 实现」。
      destination = '⏳ 需在 sidecar 实现（前端独有，无 Rust 同名实现）';
      note = '仍走 invoke() ⇒ 浏览器形态由 sidecar 托管';
    }
    return { kind: 'frontend-command', name: c.name, sites: c.sites, destination, note };
  });

  return {
    generatedAt: new Date().toISOString(),
    counts: {
      rustCommands: rust.length,
      frontendCommands: fe.length,
      sidecarRoutes: routes.length,
      toolboxEndpoints: toolbox.length,
      bypassFiles: bypass.length,
      registryImplemented: registry.implemented.length,
      registryNativeOnly: registry.nativeOnly.length,
      // ⭐ A2：web 形态下**前端真的能调通**的命令占比。
      //   分母排除「Tauri 原生能力」（浏览器里本来就不该有）。
      webCoverage: (() => {
        const denom = fe.filter((f) => !f.destination.startsWith('🔒')).length;
        const numer = fe.filter((f) => f.destination.startsWith('✅')).length;
        return {
          numerator: numer,
          denominator: denom,
          percent: denom ? +((numer / denom) * 100).toFixed(1) : 0,
        };
      })(),
    },
    rust,
    frontend: fe,
    routes,
    toolbox,
    bypassFiles: bypass,
  };
}

/* ------------------------------------------------------------ 渲染 */

function renderMarkdown(data) {
  const L = [];
  L.push('# plan 076 —— 功能对账表（迁移前基线 + 迁移后去向）');
  L.push('');
  L.push('> ⭐ **机器生成**：由 `node scripts/audit/feature-reconciliation.mjs` 产出。');
  L.push('> ⭐ **不要手改本文件** —— 改代码后重跑脚本，让差异说话。');
  L.push('> 判定规则（plan 076 §5.1）：**任何一行「无去向」⇒ 判负**。');
  L.push('');
  L.push(`> 基线生成时间：\`${data.generatedAt}\``);
  L.push('');
  L.push('## 0. 统计');
  L.push('');
  L.push('| 对账对象 | 数量 |');
  L.push('|---|---|');
  L.push(`| Rust \`#[command]\`（generate_handler! 权威清单） | ${data.counts.rustCommands} |`);
  L.push(`| 前端唯一 invoke 命令 | ${data.counts.frontendCommands} |`);
  L.push(`| sidecar 路由 | ${data.counts.sidecarRoutes} |`);
  L.push(`| toolbox 端点 | ${data.counts.toolboxEndpoints} |`);
  L.push(`| 绕过集中 IPC 抽象的文件 | ${data.counts.bypassFiles} |`);
  L.push(`| sidecar 已实现的命令 | ${data.counts.registryImplemented} |`);
  L.push(`| Tauri 原生能力命令 | ${data.counts.registryNativeOnly} |`);
  L.push('');
  L.push('### ⭐ A2：web 模式命令覆盖率');
  L.push('');
  L.push(
    `**${data.counts.webCoverage.percent}%** ` +
      `（${data.counts.webCoverage.numerator} / ${data.counts.webCoverage.denominator}）`,
  );
  L.push('');
  L.push(
    '分母 = 前端唯一命令 **减去** Tauri 原生能力命令（浏览器里本来就不该有）；' +
      '分子 = sidecar 已经实现、浏览器形态真能调通的命令。' +
      '验收门槛 A2 要求 ≥ 95%。',
  );
  L.push('');

  const native = data.rust.filter((r) => r.destination === '保留在 Rust（原生能力）');
  L.push(`## 1. Rust command（${data.rust.length} 条）`);
  L.push('');
  L.push(`其中 **原生能力 ${native.length} 条**（保留在 Rust，web 形态条件隐藏），其余需迁到 sidecar 或废弃。`);
  L.push('');
  L.push('| 命令 | 模块路径 | 实现位置 | 去向 | 备注 |');
  L.push('|---|---|---|---|---|');
  for (const r of data.rust) {
    L.push(`| \`${r.name}\` | \`${r.path}\` | ${r.def ? `${r.def.file}:${r.def.line}` : '—'} | ${r.destination} | ${r.note || ''} |`);
  }
  L.push('');

  L.push(`## 2. 前端唯一命令（${data.frontend.length} 条）`);
  L.push('');
  L.push('| 命令 | 调用点（最多 8 处） | 去向 |');
  L.push('|---|---|---|');
  for (const f of data.frontend) {
    const sites = f.sites.map((s) => `\`${s.file}:${s.line}\``).join('<br>');
    L.push(`| \`${f.name}\` | ${sites} | ${f.destination || '⚠️ 无去向'} |`);
  }
  L.push('');

  L.push(`## 3. sidecar 路由（${data.routes.length} 条）`);
  L.push('');
  L.push('| 方法 | 路径 | 文件 |');
  L.push('|---|---|---|');
  for (const r of data.routes) L.push(`| ${r.method} | \`${r.path}\` | \`${r.file}\` |`);
  L.push('');

  L.push(`## 4. toolbox 端点（${data.toolbox.length} 条 —— 整体删除，端点并入 sidecar）`);
  L.push('');
  L.push('| 方法 | 路径 | 去向 |');
  L.push('|---|---|---|');
  for (const t of data.toolbox) L.push(`| ${t.method} | \`${t.path}\` | ${t.destination || '⚠️ 无去向'} |`);
  L.push('');

  L.push(`## 5. 绕过集中 IPC 抽象的文件（${data.bypassFiles.length} 个）`);
  L.push('');
  for (const f of data.bypassFiles) L.push(`- \`${f}\``);
  L.push('');
  return L.join('\n');
}

/* ------------------------------------------------------------ 主流程 */

const data = build();

if (AS_JSON) {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
} else {
  writeFileSync(OUT_JSON, JSON.stringify(data, null, 2) + '\n');
  writeFileSync(OUT_MD, renderMarkdown(data));
  console.log('✅ 功能对账表已生成：');
  console.log(`   ${rel(OUT_JSON)}`);
  console.log(`   ${rel(OUT_MD)}`);
  console.log('');
  console.log('   Rust command      :', data.counts.rustCommands);
  console.log('   前端唯一命令      :', data.counts.frontendCommands);
  console.log('   sidecar 路由      :', data.counts.sidecarRoutes);
  console.log('   toolbox 端点      :', data.counts.toolboxEndpoints);
  console.log('   绕过抽象的文件    :', data.counts.bypassFiles);
}

if (CHECK) {
  // ⭐ A21 的判定：每一行都必须有**明确**的去向。
  //   「⚠️ 尚未搬过来」也算**没有**去向 —— 那正是我们要消灭的状态。
  const missing = [
    ...data.frontend
      .filter((f) => !f.destination || f.destination.startsWith('⚠️'))
      .map((f) => `frontend:${f.name}`),
    ...data.toolbox.filter((t) => !t.destination).map((t) => `toolbox:${t.method} ${t.path}`),
  ];
  if (missing.length) {
    console.error(`\n❌ 对账表有 ${missing.length} 行「无去向」⇒ 判负：`);
    for (const m of missing.slice(0, 40)) console.error(`   - ${m}`);
    if (missing.length > 40) console.error(`   ... 其余 ${missing.length - 40} 行见 JSON`);
    process.exit(1);
  }

  // ⭐⭐ 不变量（2026-10-22 加）：**不该存在「🌐 前端独有能力」这一行**。
  //   原因：`extractFrontendCommands()` **只**从 `invoke('x')` 调用点抽命令
  //   ⇒ 全部 297 条都走 gateway 的命令注册表
  //   ⇒ 「没有 Rust 同名实现」**不等于**「不依赖 Rust」。
  //   ⭐ 历史教训：这条不变式破了 25 条命令（`template_list` 等）——
  //   它们被标成「本来就走 HTTP，不依赖 Rust」⇒ 对账表长期显示"没问题"，
  //   实测真机返回 **501** ⇒ 浏览器形态下**功能是坏的**，却没人看见。
  const wronglyFrontendOnly = data.frontend
    .filter((f) => f.destination.startsWith('🌐'))
    .map((f) => f.name);
  if (wronglyFrontendOnly.length) {
    console.error(
      `\n❌ 有 ${wronglyFrontendOnly.length} 条命令被标成「🌐 前端独有能力」⇒ 判负：` +
        '\n   （全部前端命令都来自 invoke() ⇒ 它们都走 sidecar 注册表，' +
        '没有 Rust 同名实现**不代表**不需要 Rust）',
    );
    for (const n of wronglyFrontendOnly.slice(0, 40)) console.error(`   - ${n}`);
    process.exit(1);
  }

  // ⭐⭐⭐ 不变量（2026-10-22 晚）：**bypass 文件里直调的命令，必须都在表里**。
  //   背景：上一条不变式只查「标签对不对」，
  //   而**漏统计**（整批命令压根没进表）它抓不到 ——
  //   实测 `tauriInvoke(` 的 22 条（`goal_*` 12 + `orchestration_*` 10）
  //   被抽取正则漏掉 ⇒ A2 分母少了 22 ⇒ 「100%」是虚的。
  //   ⭐ 这条不变式把两个数**交叉校验**：
  //   「哪些文件绕过了集中 IPC 抽象」（bypassFiles）
  //   ×「那些文件里直调了哪些命令」（必须逐条在表里，且判 ⏳）。
  const bypassCmdNames = extractBypassFileCommands();
  const feByName = new Map(data.frontend.map((f) => [f.name, f]));
  const lost = [];
  for (const { cmd, file } of bypassCmdNames) {
    const row = feByName.get(cmd);
    if (!row) {
      lost.push(`${cmd}（${file}）—— **压根没进对账表**`);
      continue;
    }
    if (!row.destination.startsWith('⏳')) {
      lost.push(`${cmd}（${file}）—— 直调原生 IPC，却判成「${row.destination}」`);
    }
  }
  if (lost.length) {
    console.error(
      `\n❌ 有 ${lost.length} 条「绕过集中 IPC 抽象」的命令在表里对不上 ⇒ 判负：` +
        '\n   （bypass 文件里直调的命令必须逐条在表里，且判 ⏳ 直调原生 IPC）',
    );
    for (const n of lost.slice(0, 40)) console.error(`   - ${n}`);
    process.exit(1);
  }

  console.log(
    `\n✅ 对账表无「无去向」行，无「前端独有能力」误标行，` +
      `且 ${bypassCmdNames.length} 条「绕过集中 IPC 抽象」的命令全部在表内且判 ⏳`,
  );
}
