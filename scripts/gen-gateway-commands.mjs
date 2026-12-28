/**
 * 从 sidecar 的**命令注册表**生成前端的路由表 —— plan 076 W3/W4。
 *
 * ## 为什么是「构建期生成」而不是「运行时拉一次」
 *
 * 第一版让前端在首次 `invoke()` 时 `fetch('/api/tauri/commands')`。
 * 实测踩到两个问题：
 *   1. ⭐ **多一次网络往返** —— 而 `postSidecarJson` 那条 IPC 通道存在的**全部理由**
 *      就是「**不要走 fetch**」（WKWebView 每主机连接池只有 6 条，SSE 占满后
 *      fetch 会排队等一个永远不来的 socket）。
 *   2. 它**打碎了既有测试的不变量**（`expect(fetchMock).not.toHaveBeenCalled()`）。
 *
 * ⇒ 改成**构建期生成**：前端拿到一个**静态常量**，零往返。
 *   单一事实来源仍然成立 —— 常量是**从注册表生成**的，
 *   并且有一条守卫保证它**没有漂移**（见 `gatewayCommands.test.ts`）。
 *
 * 用法：node scripts/gen-gateway-commands.mjs [--check]
 *   （--check 只比对不写，用于 CI）
 *
 * ⚠️ v1.0.39 / plan 186 —— **本文件不许带 shebang**（`#!/usr/bin/env node`）。
 *
 *   它会被 `packages/web/src/services/__tests__/gatewayCommands.test.ts`
 *   **import 进 vitest 的模块图** ⇒ vite/rolldown 用 CJS 互操作包装它时，
 *   shebang 会被拼到 `import` 语句**后面** ⇒ 解析失败
 *   （`Parse failed: Invalid Character '!'`）⇒ **那条「路由表不许漂移」守卫
 *   整个文件加载失败 ⇒ 守卫一直是红的、从来没真正跑过**。
 *
 *   ⇒ 脚本**一律**用 `node scripts/gen-gateway-commands.mjs` 调用
 *   （`package.json` 的 `gen:gateway-commands` / `check:gateway-commands` /
 *   `packages/web/package.json` 的 `prebuild` 都是这么写的）⇒ shebang 没用 ⇒ 删掉。
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = join(ROOT, 'packages', 'clawdao', 'src', 'server', 'commands', 'registry.ts');
// 「原生能力」清单已拆到独立文件（2026-10-23：registry.ts 曾 839 行 ⇒ 撞 800 硬阻断）
//   ⇒ 两个数据源**分别**读、**分别**喂给对应的 parse 函数
//     （两个 parse 函数本来就是按 source 文本参数化的 ⇒ 不用改它们）。
const NATIVE_ONLY_SRC = join(
  ROOT, 'packages', 'clawdao', 'src', 'server', 'commands', 'native-only.ts',
);
const OUT = join(ROOT, 'packages', 'web', 'src', 'services', 'gatewayCommands.ts');

/**
 * ⭐⭐⭐ v1.0.34 / plan 082 —— **永不进「gateway 托管」路由表**的命令。
 *
 * ## 为什么需要 denylist
 *
 * `GATEWAY_HOSTED_COMMANDS` 的语义是「这条命令问 gateway（HTTP）」。
 * 而 `gateway_post` / `gateway_prompt` 的语义**正好相反** ——
 * 它们存在的**全部理由**就是「**不要走渲染进程的 fetch**」：
 *
 *   渲染进程的 `fetch` 与 SSE 长连接**共用 WKWebView 的每主机连接池**
 *   （6 条上限）⇒ 6 个 session topic 的 SSE 就把池占满 ⇒ 之后的 `fetch`
 *   **不报错、不超时、Promise 永不 settle** ⇒ 受害的恰好是 sidecar
 *   **正在阻塞等待**的审批决定 / 用户答案 / 用户的「停止」。
 *
 *   ⇒ 这两条命令**必须**落回**原生 IPC**（Rust 侧有自己独立的连接池）。
 *
 * ## 为什么这是个「静默退化」
 *
 * plan 076 W3/W4 把业务命令搬进 sidecar 注册表 ⇒ 生成器把它们**全量**收进
 * 路由表 ⇒ `gateway_post` 也在里面 ⇒ `invoke('gateway_post')` 落进
 * `webInvoke` 的**浏览器 fetch** ⇒ **第一段没有绕开**（只多绕一跳）。
 * ⚠️ 而且**没有任何报错** ⇒ 既有守卫在测试环境里量的是**替身**
 * （`services/tauri.ts` 在 `MODE==='test'` 时跳过路由表）⇒ 恒绿。
 *
 * ⇒ 修法 = 生成器加 denylist（**根**）+ 前端显式走 `invokeNative`（**叶**）。
 *
 * ⚠️ denylist 的条目**必须**在 Rust 侧有同名命令存在，否则前端会调到
 *   一个不存在的命令 ⇒ 回退逻辑会兜住，但会多一次失败往返。
 *
 * ## ⭐⭐⭐ v1.0.34 / plan 119 —— `gateway_start` 也在 denylist 里
 *
 *   sidecar 注册表里有 `gateway_start`（**浏览器形态**用：那边 sidecar
 *   **就是** gateway ⇒ 「启动」等于「已在运行」）⇒ 生成器会把它收进路由表
 *   ⇒ 桌面端 `invoke('gateway_start')` 落进 `webInvoke` 的 HTTP
 *   ⇒ **sidecar 还没起来的时候，这条命令恰恰送不到**
 *   （`net::ERR_CONNECTION_REFUSED`，2026-11-13 用户实测）
 *   ⇒ 而「sidecar 没起来」正是**唯一**需要它的时刻
 *   ⇒ 状态芯片上的「离线 · 重试」按钮**永远点不动**。
 *
 *   ⇒ 生命周期归 Rust ⇒ Rust 侧已补同名命令
 *   （`commands/gateway.rs` 的 `gateway_start`，幂等：已在跑就复用）
 *   ⇒ 桌面形态走**原生 IPC**；浏览器形态走 `webInvoke`（路由表在 web 形态
 *   不参与判断）⇒ 两种形态都通。
 */
export const GATEWAY_ROUTING_DENYLIST = ['gateway_post', 'gateway_prompt', 'gateway_start'];

/** 去掉 denylist 里的命令（⇒ 它们走原生 IPC）。 */
export function applyRoutingDenylist(commands) {
  const denied = new Set(GATEWAY_ROUTING_DENYLIST);
  return commands.filter((c) => !denied.has(c));
}

/**
 * ⭐⭐⭐ v1.0.36 / plan 135 —— 「**原生旁路**」命令族的**派生规则**。
 *
 * ## 这张表是什么
 *
 * 桌面形态（Tauri）下，**这些命令不许走渲染进程的 `fetch`** ——
 * 它们必须走 **Rust 原生 IPC**（`gateway_cmd`）⇒ Rust 用**自己独立的连接池**
 * ⇒ 渲染进程的 WKWebView 每主机 6 条连接池被 SSE 占满时，它们照样通。
 *
 * ## 为什么是「**派生**」而不是手抄一份清单
 *
 * 手抄的清单**必然漂移**：sidecar 加了一条新 fs 命令 ⇒ 前端忘了把它加进旁路表
 * ⇒ 那条命令又落回渲染进程的 `fetch` ⇒ **同一个 bug 静默复发**
 * （这正是 plan 082 踩过的坑：路由表把 `gateway_post` 收进去 ⇒ 通道名存实亡）。
 *
 * ⇒ 旁路集 = 「注册表里 handler 来自 `fsCommands.*` / `hostInfoCommands.*` 的命令」
 * —— **注册表本身**就是真值 ⇒ 新命令**自动入表**，零漂移。
 *
 * ## 为什么 `hostInfoCommands.*` 也要进旁路集
 *
 *   `get_clawdao_home` 是目录树拿到 `rootPath` 的**前提** ⇒ 它排在池外，
 *   目录树就永远起不来（只有根节点、没有子项）—— 与 `list_directory` 同命。
 *
 * ## 为什么 `spaceCommands.*` 也要进旁路集（v1.0.38 / plan 166 W0-8）
 *
 *   空间根的真值下沉 sidecar 之后，`space_get_root` 成了「空间」页拿到 `rootPath`
 *   的**唯一前提**（`restoreWorkspace` 先问它）⇒ 与 `get_clawdao_home` **同命**：
 *   它一旦排在池外（WKWebView 每主机 6 条连接被 SSE 占满 ⇒ fetch 排队等一个永远
 *   不来的 socket），空间页就起不来。`space_set_root` 同理（用户改根不能卡死）。
 *
 * ## 为什么 `trashCommands.*` 也要进旁路集（v1.0.38 / plan 166 W0-4）
 *
 *   垃圾箱是**删除动作的后半段**：`delete_entry` 已经在旁路集里（否则删除会卡死），
 *   而「还原 / 彻底删除 / 一键清空」与它同命 —— 用户刚删完东西就点「还原」，
 *   排在池外等于**点不动**（且零报错）。⇒ 整族进旁路集。
 *
 * ## 为什么 `contentSearchCommands.*` 也要进旁路集（v1.0.38 / plan 166 W1-1）
 *
 *   `search_content` 原本是 `fsCommands.*` 的成员（因此早就在旁路集里）。
 *   W1-1 为了不撞 `fs.ts` 的 800 行硬门禁，把**整块内容检索**拆到
 *   `commands/fs-content-search.ts` ⇒ 它的 handler 换成了 `contentSearchCommands.*`。
 *   ⚠️ 旁路集是**按来源模块派生**的：不把它加进来，这条命令会**静默掉出旁路集**
 *   ⇒ 渲染进程的 `fetch` 池被 SSE 占满时内容检索就排队等一个永远不来的 socket
 *   （与 `list_directory` / `space_get_root` 同命）。**拆分不改行为**。
 *
 * ## 为什么 `employeeCommands.*` 也要进旁路集（v1.0.39 / plan 186 W1）
 *
 *   ⭐ **真机事故（2026-12-11 21:2x，用户截图）**：
 *   「给数字员工更换模型 ⇒ 点保存 ⇒ 报
 *   `[tauri/web] Command "employee_update" timed out after 20000ms
 *   (sidecar 无响应或连接池被占满)`」——
 *   而**同一时刻 sidecar 自己只用了 15ms 就把这条命令执行完了**（curl 实测），
 *   **写也确实落库了**（`employees.updated_at` 有对应时间戳）⇒
 *   **请求到了、sidecar 也干了，只有渲染进程没收到响应** ⇒
 *   请求卡在**渲染进程的每主机 6 条连接池**里排队（与 plan 135 取证同款）。
 *
 *   ⇒ 员工设置的**保存 / 新建 / 删除**是「用户点一个按钮、等一个确定结果」的动作，
 *     **绝不能**排在 SSE 常驻流与长回合后面 ⇒ 整族进旁路集。
 */
export const NATIVE_BYPASS_SOURCE_MODULES = [
  'fsCommands',
  'hostInfoCommands',
  'spaceCommands',
  'trashCommands',
  'contentSearchCommands',
  // ⭐ v1.0.39 / plan 186 W1 —— 数字员工族（保存 / 新建 / 删除 / 读花名册）。
  //   与 `list_directory` / `space_get_root` 同命：用户点「保存」时如果这条命令
  //   排在渲染进程连接池外，表现是「保存失败」**但其实已经存进去了**。
  'employeeCommands',
  'employeeGhostCommands',
  // ⭐ v1.0.38 / plan 166 W1-3 —— 空间页的**右栏面板**（反向链接 / 标签 / 大纲 / 图谱）
  //   与索引命令（`space_index_scan` / `space_index_status`）。
  //   它们与 `list_directory` / `space_get_root` 同命：空间页起来时如果这些查询排在
  //   池外，用户看到的是「右栏一直转圈且零报错」。⇒ 整族进旁路集。
  //   ⚠️ W1-1 当时漏了 `spaceIndexCommands`（索引命令还留在 fetch 通道上），
  //   本轮一并补上 —— 空间页现在真的会调它们。
  'spaceIndexCommands',
  'spaceLinkCommands',
  // ⭐ plan 166 W1-4 —— 向量层的开关 / 增量 / 检索（空间页的语义搜索面板会调）。
  'spaceVectorCommands',
];

/**
 * ⭐ 旁路集的**排除项** —— 每条都带**硬理由**（不是「以后再说」）。
 *
 * 键 = 命令名，值 = 排除理由（会写进生成物的注释里，便于 review 时判断）。
 */
export const NATIVE_BYPASS_EXCLUDE = new Map([
  [
    'read_file_binary',
    '返回 base64、上限 100MB ⇒ 过 IPC 要把 ~133MB 字符串**再 JSON 编码一次**（IPC 内部也是 JSON）⇒ 比 HTTP 更差',
  ],
  [
    'read_file_bytes_unrestricted',
    '同上（无 root 的裸读）',
  ],
  [
    'save_data_url_file',
    '**已有专用 IPC 通道**（plan 105 W6 的 `gateway_upload_file`）⇒ 再开一条就是同一机制两份实现（违 §10）',
  ],
  [
    'get_app_version',
    '**已有原生读法** `invokeNative(\'get_app_version\')`（Rust 的 `commands::system::get_app_version`）⇒ 不开第三条路径',
  ],
]);

/**
 * 从注册表源码里派生「原生旁路」命令集。
 *
 * ⚠️ 与 `parseImplementedCommands` **同一套** HANDLERS 块解析口径 ⇒
 *   「哪些命令存在」与「哪些命令走旁路」永远自洽。
 */
export function parseNativeBypassCommands(source) {
  const block = source.match(/const HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!block) throw new Error(`注册表里找不到 HANDLERS 块：${REGISTRY}`);
  const modules = NATIVE_BYPASS_SOURCE_MODULES.join('|');
  const re = new RegExp(`^\\s{2}([a-z_0-9]+):\\s*(?:${modules})\\.`, 'gm');
  const out = [];
  for (const m of block[1].matchAll(re)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.sort();
}

/** 去掉排除项（⇒ 它们留在渲染进程的 fetch 通道上）。 */
export function applyNativeBypassExclusions(commands) {
  return commands.filter((c) => !NATIVE_BYPASS_EXCLUDE.has(c));
}

/** ⭐ 旁路集（派生 + 排除）—— 生成物与守卫读的是**同一份**规则。 */
export function nativeBypassCommands(source) {
  return applyNativeBypassExclusions(parseNativeBypassCommands(source));
}

/** 从注册表源码里抠出「已实现的命令名」。 */
export function parseImplementedCommands(source) {
  const block = source.match(/const HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!block) throw new Error(`注册表里找不到 HANDLERS 块：${REGISTRY}`);
  const out = [];
  for (const m of block[1].matchAll(/^\s{2}([a-z_0-9]+):/gm)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.sort();
}

/** 从注册表源码里抠出「Tauri 原生能力命令名」。 */
export function parseNativeOnlyCommands(source) {
  const block = source.match(
    /NATIVE_ONLY_COMMANDS[^=]*=\s*new Set(?:<[^>]*>)?\(\[([\s\S]*?)\]\)/,
  );
  if (!block) throw new Error(`注册表里找不到 NATIVE_ONLY_COMMANDS 块：${REGISTRY}`);
  const out = [];
  for (const m of block[1].matchAll(/'([a-z_0-9]+)'/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.sort();
}

export function renderModule(implemented, nativeOnly, nativeBypass = []) {
  return `/**
 * ⛔ 本文件是**自动生成**的 —— 不要手改！
 *
 * 生成器：\`scripts/gen-gateway-commands.mjs\`
 * 数据源：\`packages/clawdao/src/server/commands/registry.ts\`（sidecar 的命令注册表）
 *
 * plan 076 W3/W4：业务逻辑正在从 Rust 搬到 sidecar ⇒ 前端要知道
 * 「这条命令现在该问 gateway 还是问 Tauri」。本表就是那张路由表。
 *
 * ⭐ 它是**构建期常量**（不是运行时拉取）—— 因为
 * \`postSidecarJson\` 那条 IPC 通道存在的全部理由就是「**不要走 fetch**」
 * （WKWebView 每主机连接池 6 条，SSE 占满后 fetch 会排队等一个永远不来的 socket）。
 *
 * ⭐⭐ v1.0.34 / plan 082 —— **\`gateway_post\` / \`gateway_prompt\` 被 denylist 排除**。
 *   它们存在的全部理由就是「不要走渲染进程的 fetch」⇒ 若被收进本表，
 *   \`invoke\` 会落回浏览器的 fetch ⇒ **通道名存实亡**（且没有任何报错）。
 *   ⇒ 生成器有 denylist（见 \`GATEWAY_ROUTING_DENYLIST\`）⇒ 它们走**原生 IPC**。
 *
 * ⭐⭐⭐ v1.0.36 / plan 135 —— **\`GATEWAY_NATIVE_BYPASS_COMMANDS\`（原生旁路表）**。
 *   桌面形态下，这批命令**必须**走 Rust 原生 IPC（\`gateway_cmd\`）⇒ Rust 用
 *   **自己独立的连接池** ⇒ 渲染进程的连接池被 SSE 占满时它们照样通。
 *   （真机 2026-11-20：webview 对 5291 恰好 6 条 SSE ⇒ 池占满 ⇒ 走 fetch 的
 *   \`list_directory\` 排队等死 ⇒ 右栏「空间」的目录树永远转圈、零报错。）
 *
 *   ⭐ 它是**派生**出来的（注册表里 handler 来自 fs 族 / 宿主信息族的命令）
 *     ⇒ sidecar 新增 fs 命令时**自动入表**，零漂移；
 *     排除项（\`NATIVE_BYPASS_EXCLUDE\`）各有硬理由，见生成器。
 *
 * ⭐ 守卫：\`packages/web/src/services/__tests__/gatewayCommands.test.ts\`
 *   断言本表与注册表**一致**（含 denylist 与旁路表）⇒ 不会漂移。
 */

/** 由 sidecar 托管的命令（走 gateway / HTTP）。 */
export const GATEWAY_HOSTED_COMMANDS: ReadonlySet<string> = new Set([
${implemented.map((c) => `  '${c}',`).join('\n')}
]);

/** Tauri 原生能力命令（浏览器形态**设计上**不可用 ⇒ 前端条件隐藏）。 */
export const TAURI_NATIVE_ONLY_COMMANDS: ReadonlySet<string> = new Set([
${nativeOnly.map((c) => `  '${c}',`).join('\n')}
]);

/**
 * ⭐ 桌面形态**必须走原生 IPC 通道**的命令（plan 135）。
 *
 * ⚠️ 它们**仍然**在 \`GATEWAY_HOSTED_COMMANDS\` 里 —— 浏览器形态没有 Rust，
 *   只能走 gateway 的 HTTP。⇒ 两张表**不互斥**，按形态分别取用。
 */
export const GATEWAY_NATIVE_BYPASS_COMMANDS: ReadonlySet<string> = new Set([
${nativeBypass.map((c) => `  '${c}',`).join('\n')}
]);
`;
}

/**
 * 读出三张表（**唯一知道「文件在哪」的地方**）。
 *
 * ⭐ 「已实现命令」在 `registry.ts`；「Tauri 原生能力清单」在 `native-only.ts`
 *   （2026-10-23 拆开：registry.ts 曾 839 行 ⇒ 撞 800 硬阻断）。
 *   ⇒ 这两个 parse 函数本来就是按 source 文本参数化的 ⇒ 只是喂不同的源。
 *
 * @returns {{implemented: string[], nativeOnly: string[], nativeBypass: string[]}}
 */
export function readRegistryTables() {
  const implemented = parseImplementedCommands(readFileSync(REGISTRY, 'utf8'));
  const nativeOnly = parseNativeOnlyCommands(readFileSync(NATIVE_ONLY_SRC, 'utf8'));
  // ⚠️ plan 082：denylist 在**这里**生效 ⇒ 生成物与守卫读的是**同一份**规则。
  return {
    implemented: applyRoutingDenylist(implemented),
    nativeOnly,
    // ⚠️ plan 135：旁路集同样是**派生 + 排除** ⇒ 与生成物同源。
    nativeBypass: nativeBypassCommands(readFileSync(REGISTRY, 'utf8')),
    denied: [...GATEWAY_ROUTING_DENYLIST],
  };
}

function main() {
  if (!existsSync(REGISTRY)) {
    console.error(`❌ 找不到注册表：${REGISTRY}`);
    process.exit(1);
  }
  const { implemented, nativeOnly, nativeBypass } = readRegistryTables();
  const next = renderModule(implemented, nativeOnly, nativeBypass);

  const check = process.argv.includes('--check');
  if (check) {
    const current = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
    // ⭐⭐⭐ v1.0.33 fix-20 —— 比较必须**忽略换行符差异**。
    //
    // 仓库 `core.autocrlf=true` ⇒ **工作树里的文本文件是 CRLF**；
    // 而生成器产出的是 **LF** ⇒ 逐字比较必然不等 ⇒
    // **这条闸门在任何 fresh checkout（CI、rebase、切分支）之后都是红的** ——
    // 实测 2026-10-23：刚 rebase 完就红了，而重新生成后 git diff **为空**
    // （内容其实完全一致，纯粹是换行符假阳性）。
    //
    // ⇒ 两侧都归一成 LF 再比 ⇒ 真正的内容漂移仍然会被抓到。
    const normalizeEol = (s) => s.replace(/\r\n/g, '\n');
    if (normalizeEol(current) !== next) {
      console.error(
        '❌ 前端的路由表与 sidecar 注册表**不一致** —— ' +
          '跑 `node scripts/gen-gateway-commands.mjs` 重新生成。',
      );
      process.exit(1);
    }
    console.log(
      `✅ 路由表与注册表一致（${implemented.length} 条已实现 / ${nativeOnly.length} 条原生能力 / ` +
        `${nativeBypass.length} 条原生旁路）`,
    );
    return;
  }

  writeFileSync(OUT, next, 'utf-8');
  console.log(
    `✅ 已生成 ${OUT}（${implemented.length} 条已实现 / ${nativeOnly.length} 条原生能力 / ` +
      `${nativeBypass.length} 条原生旁路）`,
  );
}

if (process.argv[1] && process.argv[1].endsWith('gen-gateway-commands.mjs')) {
  main();
}
