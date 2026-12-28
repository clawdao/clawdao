/**
 * v1.0.33 / fix-21 —— ⭐ **命名不许回潮**守卫。
 *
 * ## 它防的是什么
 *
 * 用户 2026-10-23 指出：「按照规范，**不能出现组件或功能的名称**」，
 * 并要求「扫描检查类似的命名问题，包括但不限于 `pi_`，列出清单，逐一重命名」。
 *
 * ⇒ `pi_gateway_*`（`pi` = 已登记的废弃旧名，见 entity-naming-dictionary §3.45）
 * 全部改成 `gateway_*`。
 * ⇒ 但**改名不会自动防复发** —— 下一个写代码的人随时可能又写出一个 `pi_gateway_xxx`。
 *
 * ## 判据（分三层，别搞混）
 *
 * | 层 | 规则 | 例子 |
 * |---|---|---|
 * | **我们自己**的实体 | ⛔ 禁止组件名 / 产品名前缀 | `pi_gateway_*`、`PiGateway*`、`piId`、`piSession` |
 * | **第三方 Pi SDK** | ✅ 合法（那**就是**它的真名） | `pi-runtime.ts`、`pi-chat.ts`、`services/pi/`、`piAiMessage` |
 * | **被集成的第三方对象** | ✅ 合法 | `im_gateway_*`（IM 业务域）、`feishu_qr_login_*`（飞书渠道）、`airi_bus_*`（模块总线协议） |
 *
 * ⭐ 本守卫**只管第一层**（我们自己）⇒ 不会误伤第二、三层。
 *
 * ## 为什么扫「代码 + 文档」
 *
 * 文档里的旧命令名会被读者当成**现行 API** ⇒ 名字漂移会从文档重新渗回代码。
 * ⇒ 两边一起扫。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, extname } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../../../..');

/** 扫源码与文档的根目录。 */
const SCAN_ROOTS = [
  'packages/clawdao/src',
  'packages/web/src',
  'apps/desktop/src-tauri/src',
  'docs',
  'scripts',
];

/** 不扫的目录（构建产物 / vendored 第三方 / 依赖）。 */
const SKIP_DIRS = new Set([
  'node_modules', 'target', 'dist', '.git', 'build', 'coverage',
  '__tests__', '__snapshots__',
]);

/** 扫的文件后缀。 */
const EXTS = new Set(['.ts', '.tsx', '.rs', '.mjs', '.js', '.md', '.json', '.yml', '.yaml']);

/** 合法残留白名单：每条都要写清理由。 */
const ALLOW: { pattern: RegExp; reason: string }[] = [
  {
    // localStorage 的历史脏数据清理靶子 —— 改 key 会让老浏览器的脏 token 永远清不掉
    pattern: /pi_gateway_token/,
    reason:
      'localStorage 里的**历史** key（值曾被写成 "[object Object]"）⇒ ' +
      '改 key 会让老浏览器的脏数据永远清不掉 ⇒ 保留原 key，只改常量名。',
  },
  {
    // 指真正的第三方 Pi SDK
    pattern: /pi-runtime|pi-chat|pi-chat-utils|piRuntimeManager|piAiMessage|pi-ai|pi-coding-agent/,
    reason:
      '这些 `pi` 指的是**第三方 Pi SDK**（@earendil-works/pi-coding-agent / pi-ai）⇒ ' +
      '那**就是**它的真名，不是我们的组件名 ⇒ 合法。',
  },
];

/**
 * 路径级豁免：整类文件允许出现旧名。
 *
 * ⚠️ 每条都必须写清理由 —— 无理由的豁免等于把守卫关掉。
 */
const ALLOW_PATHS: { prefix: string; reason: string }[] = [
  {
    prefix: 'docs/plans/',
    reason:
      '**历史 plan 记录** —— 记录的是「当时」的事实（当时命令确实叫 `pi_gateway_*`）。' +
      '改写它们等于篡改历史。字典 §3.45 也明确写了旧名允许出现在 git history / 已合并 commit 里。',
  },
  {
    prefix: 'docs/conventions/entity-naming-dictionary.md',
    reason:
      '**命名字典本身** —— 它的职责就是**登记已废弃的别名**（§3.45 就是专门写 `piGateway` ❌ 的）。' +
      '要它不许提旧名，等于不许它记录「什么是旧名」。',
  },
  {
    prefix: 'docs/release-notes/',
    reason:
      '**已发版的 release notes** —— 记录的是「那一版发布时」的事实（当时命令确实叫 `pi_gateway_*`）。',
  },
  {
    prefix: 'docs/release.md',
    reason:
      '**发版节奏的历史记录**（v1.0.23 ~ v1.0.27）—— 同样记录「当时」的事实。',
  },
  {
    prefix: 'docs/agents/version-status-history.md',
    reason:
      '**版本沿革档案**（2026-11-17 从 `AGENTS.md` 头部拆出）—— 逐条记录每个 fix 的实施取证，' +
      '其中 **fix-21 本身就是「`pi_gateway_*` → `gateway_*` 那次改名**的记录 ⇒ ' +
      '它必然引用旧名。与 `docs/plans/` 同类：**记录「当时」的事实，改写等于篡改历史**。',
  },
];

/** 这个文件路径是否在路径级豁免里。 */
function pathExempt(relPath: string): boolean {
  return ALLOW_PATHS.some((a) => relPath.startsWith(a.prefix));
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) yield* walk(full);
    else if (EXTS.has(extname(full))) yield full;
  }
}

function collectFiles(): string[] {
  const out: string[] = [];
  for (const root of SCAN_ROOTS) {
    const abs = resolve(REPO_ROOT, root);
    try {
      out.push(...walk(abs));
    } catch {
      // 目录不存在 ⇒ 跳过（不因环境差异误红）
    }
  }
  return out;
}

describe('⭐ 命名不许回潮（fix-21）', () => {
  const files = collectFiles();

  it('① 扫得到文件（守卫本身没坏）', () => {
    expect(files.length, '一个文件都没扫到 —— 路径写错了？').toBeGreaterThan(100);
  });

  it('② 我们的实体不再带 `pi_gateway_` 前缀', () => {
    const hits: string[] = [];
    for (const f of files) {
      const rel = relative(REPO_ROOT, f);
      if (pathExempt(rel)) continue;
      const src = readFileSync(f, 'utf-8');
      for (const m of src.matchAll(/\bpi_gateway_[a-z_]+/g)) {
        if (ALLOW.some((a) => a.pattern.test(m[0]))) continue;
        hits.push(`${rel}: ${m[0]}`);
      }
    }
    expect(
      hits,
      '这些位置又出现了 `pi_gateway_*` ⇒ `pi` 是已登记的废弃旧名' +
        '（entity-naming-dictionary §3.45）⇒ 正确名是 `gateway_*`',
    ).toEqual([]);
  });

  it('③ 我们的类型不再带 `PiGateway` 前缀', () => {
    const hits: string[] = [];
    for (const f of files) {
      const rel = relative(REPO_ROOT, f);
      if (pathExempt(rel)) continue;
      const src = readFileSync(f, 'utf-8');
      for (const m of src.matchAll(/\bPiGateway[A-Za-z]*/g)) {
        if (ALLOW.some((a) => a.pattern.test(m[0]))) continue;
        hits.push(`${rel}: ${m[0]}`);
      }
    }
    expect(
      hits,
      '这些类型名又带 `PiGateway` 前缀 ⇒ 应为 `Gateway*`（`GatewayInfo` / ' +
        '`GatewayStartResult` / `GatewayService` / `GatewayWs` / `GatewayCard`）',
    ).toEqual([]);
  });

  it('④ 8 条命令确实都叫 `gateway_*`（改名没漏）', () => {
    const expected = [
      'gateway_prompt',
      'gateway_post',
      'gateway_start',
      'gateway_status',
      'gateway_stop',
      'gateway_restart',
      'gateway_get_token',
      'gateway_get_status',
    ];
    const registry = readFileSync(
      resolve(REPO_ROOT, 'packages/clawdao/src/server/commands/registry.ts'),
      'utf-8',
    );
    const nativeOnly = readFileSync(
      resolve(REPO_ROOT, 'packages/clawdao/src/server/commands/native-only.ts'),
      'utf-8',
    );
    const all = registry + nativeOnly;
    for (const cmd of expected) {
      expect(all, `命令 ${cmd} 不见了 —— 改名漏了？`).toContain(cmd);
    }
  });

  it('⑤ 路由表（自动生成）与注册表一致 —— 改名后不能漂移', () => {
    const gen = readFileSync(
      resolve(REPO_ROOT, 'packages/clawdao/src/server/commands/registry.ts'),
      'utf-8',
    );
    const table = readFileSync(
      resolve(REPO_ROOT, 'packages/web/src/services/gatewayCommands.ts'),
      'utf-8',
    );
    // ⭐⭐ v1.0.34 / plan 082 —— 路由表**排除** denylist 里的命令
    //   （`gateway_post` / `gateway_prompt` 走**原生 IPC**，不进「gateway 托管」）。
    //   ⇒ 这里必须用**同一份** denylist（从生成器源码读，不复制一份）。
    const genSrc = readFileSync(
      resolve(REPO_ROOT, 'scripts/gen-gateway-commands.mjs'),
      'utf-8',
    );
    const dlBlock = genSrc.match(/GATEWAY_ROUTING_DENYLIST\s*=\s*\[([^\]]*)\]/);
    expect(dlBlock, '生成器里找不到 GATEWAY_ROUTING_DENYLIST —— 改名了吗？').not.toBeNull();
    const denylist = [...dlBlock![1].matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]);
    const block = gen.match(/const HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
    expect(block).not.toBeNull();
    const names = [...block![1].matchAll(/^\s{2}([a-z_0-9]+):/gm)].map((m) => m[1]);
    for (const n of names) {
      if (denylist.includes(n)) continue;   // 它们走原生 IPC，不进路由表
      expect(table, `路由表缺 ${n} ⇒ 跑 \`yarn run check:gateway-commands\` 重新生成`).toContain(`'${n}'`);
    }
  });
});
