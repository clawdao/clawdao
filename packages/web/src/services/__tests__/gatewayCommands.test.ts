/**
 * plan 076 W3/W4 —— ⭐ **路由表不许漂移**守卫。
 *
 * 前端的路由表（`services/gatewayCommands.ts`）是**自动生成**的，
 * 数据源是 sidecar 的命令注册表（`packages/clawdao/src/server/commands/registry.ts`）。
 *
 * ⭐ 为什么必须有这条守卫：
 *   路由表是**构建期常量**（不是运行时拉取 —— 理由见 `services/tauri.ts`），
 *   所以它**会**过期：sidecar 加了命令而前端没重新生成 ⇒
 *   前端仍然走原生 IPC ⇒ 浏览器形态下那条命令**用不了**，而且**没有任何报错**。
 *
 *   ⇒ 这条守卫断言「生成物 == 数据源」⇒ 漂移在 CI 上就红。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// ⭐⭐ v1.0.34 / plan 082 —— denylist **从生成器那份**导入（**不复制一份**）。
//
//   `gateway_post` / `gateway_prompt` 存在的全部理由就是「不要走渲染进程的
//   fetch」⇒ 若它们进了路由表，`invoke` 就落回浏览器的 fetch ⇒ 通道名存实亡。
//   ⇒ 生成器排除它们 ⇒ 这里必须用**同一份**规则比对，否则这条守卫会红。
//
// ⭐⭐⭐ v1.0.36 / plan 135 —— **原生旁路表**同样从生成器那份导入。
//   桌面形态下 fs 命令族必须走 Rust 原生 IPC（绕开 WKWebView 连接池）。
import {
  GATEWAY_ROUTING_DENYLIST,
  applyRoutingDenylist,
  nativeBypassCommands,
  NATIVE_BYPASS_EXCLUDE,
} from '../../../../../scripts/gen-gateway-commands.mjs';

import {
  GATEWAY_HOSTED_COMMANDS,
  GATEWAY_NATIVE_BYPASS_COMMANDS,
  TAURI_NATIVE_ONLY_COMMANDS,
} from '../gatewayCommands';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const REGISTRY = resolve(
  REPO_ROOT,
  'packages/clawdao/src/server/commands/registry.ts',
);
// 「原生能力」清单已拆到独立文件（2026-10-23）⇒ 单独读、单独喂 parse
const NATIVE_ONLY_SRC = resolve(
  REPO_ROOT,
  'packages/clawdao/src/server/commands/native-only.ts',
);

/** 从注册表源码里抠出「已实现的命令名」（与生成器同一套逻辑）。 */
function parseImplemented(source: string): string[] {
  const block = source.match(/const HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (!block) throw new Error('注册表里找不到 HANDLERS 块');
  const out: string[] = [];
  for (const m of block[1].matchAll(/^\s{2}([a-z_0-9]+):/gm)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.sort();
}

function parseNativeOnly(source: string): string[] {
  const block = source.match(
    /NATIVE_ONLY_COMMANDS[^=]*=\s*new Set(?:<[^>]*>)?\(\[([\s\S]*?)\]\)/,
  );
  if (!block) throw new Error('注册表里找不到 NATIVE_ONLY_COMMANDS 块');
  const out: string[] = [];
  for (const m of block[1].matchAll(/'([a-z_0-9]+)'/g)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out.sort();
}

describe('路由表不许漂移（生成物 == 数据源）', () => {
  const source = readFileSync(REGISTRY, 'utf-8');
  const nativeOnlySource = readFileSync(NATIVE_ONLY_SRC, 'utf-8');

  it('① 已实现命令集与 sidecar 注册表**完全一致**（扣除 denylist）', () => {
    const expected = applyRoutingDenylist(parseImplemented(source));
    expect([...GATEWAY_HOSTED_COMMANDS].sort()).toEqual(expected);
  });

  it('⭐ ② denylist 里的命令**不得**出现在路由表（plan 082：它们必须走原生 IPC）', () => {
    for (const cmd of GATEWAY_ROUTING_DENYLIST) {
      expect(
        GATEWAY_HOSTED_COMMANDS.has(cmd),
        `${cmd} 进了「gateway 托管」路由表 ⇒ invoke 会落回浏览器的 fetch ⇒ ` +
          '「绕开连接池」这条通道名存实亡（plan 082 §0.4）',
      ).toBe(false);
    }
  });

  it('③ 原生能力命令集与 sidecar 注册表**完全一致**', () => {
    const expected = parseNativeOnly(nativeOnlySource);
    expect([...TAURI_NATIVE_ONLY_COMMANDS].sort()).toEqual(expected);
  });

  it('④ 两类**不得重叠**（一条命令不能既说 sidecar 托管又说只有 Tauri 有）', () => {
    for (const cmd of GATEWAY_HOSTED_COMMANDS) {
      expect(TAURI_NATIVE_ONLY_COMMANDS.has(cmd)).toBe(false);
    }
  });

  it('⑤ 生成的表**非空**（空表 ⇒ 路由逻辑等于没接）', () => {
    expect(GATEWAY_HOSTED_COMMANDS.size).toBeGreaterThan(0);
    expect(TAURI_NATIVE_ONLY_COMMANDS.size).toBeGreaterThan(0);
  });

  // ── plan 135：原生旁路表 ────────────────────────────────────────────

  it('⭐ ⑥ 原生旁路集与**派生规则**完全一致（生成物 == 数据源）', () => {
    const expected = nativeBypassCommands(source);
    expect([...GATEWAY_NATIVE_BYPASS_COMMANDS].sort()).toEqual(expected);
    expect(GATEWAY_NATIVE_BYPASS_COMMANDS.size).toBeGreaterThan(0);
  });

  it('⭐ ⑦ 旁路集**必须**是 gateway 托管集的子集（浏览器形态仍要能走 HTTP）', () => {
    for (const cmd of GATEWAY_NATIVE_BYPASS_COMMANDS) {
      expect(
        GATEWAY_HOSTED_COMMANDS.has(cmd),
        `${cmd} 不在「gateway 托管」路由表里 ⇒ 浏览器形态直接用不了这条命令`,
      ).toBe(true);
    }
  });

  it('⭐ ⑧ 文件面板的**关键命令**一条都不能漏（漏一条 = 那个按钮又走 fetch）', () => {
    // ⭐ 这份清单是「用户会点到的按钮」的最小集 —— 少一条就是一处复发。
    const must = [
      // 目录树
      'list_directory',
      'read_text_file',
      'write_text_file',
      'create_directory',
      'ensure_directory',
      'remove_directory',
      'delete_entry',
      'rename_entry',
      'get_metadata',
      'resolve_relative_path',
      'search_files',
      'path_exists',
      'home_directory',
      // ⭐ 目录树的 rootPath 从哪来（漏了它 ⇒ 目录树根本起不来）
      'get_clawdao_home',
      'get_clawdao_config_home',
      // ⭐⭐ v1.0.39 / plan 186 W1 —— 数字员工族（保存 / 新建 / 删除）。
      //   真机事故（2026-12-11）：「给数字员工更换模型 ⇒ 点保存」报
      //   `[tauri/web] Command "employee_update" timed out after 20000ms`，
      //   而 sidecar 15ms 就干完了、**写也确实落库了** ⇒
      //   请求卡在渲染进程的每主机 6 条连接池里（SSE / 长回合占满）。
      'employee_update',
      'employee_create',
      'employee_delete',
    ];
    for (const cmd of must) {
      expect(
        GATEWAY_NATIVE_BYPASS_COMMANDS.has(cmd),
        `${cmd} 不在原生旁路集里 ⇒ 桌面端它仍走渲染进程的 fetch ⇒ ` +
          '连接池被 SSE 占满时它会排队等死（plan 135 §0）',
      ).toBe(true);
    }
  });

  it('⭐ ⑨ 排除项确实**不在**旁路集里（各带硬理由，见生成器）', () => {
    for (const cmd of NATIVE_BYPASS_EXCLUDE.keys()) {
      expect(
        GATEWAY_NATIVE_BYPASS_COMMANDS.has(cmd),
        `${cmd} 被加进旁路集了 ⇒ 它的排除理由（${NATIVE_BYPASS_EXCLUDE.get(cmd)}）失效`,
      ).toBe(false);
    }
  });

  it('⑨b 排除项各有**硬理由**（防止有人随手删掉理由）', () => {
    for (const [cmd, reason] of NATIVE_BYPASS_EXCLUDE) {
      expect(reason.length, `${cmd} 的排除理由是空的`).toBeGreaterThan(10);
    }
  });
});
