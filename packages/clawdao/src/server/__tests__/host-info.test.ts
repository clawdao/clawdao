/**
 * ⭐⭐⭐ **宿主环境信息族**守卫（v1.0.33 fix-16）。
 *
 * ## 为什么这 4 条必须有 sidecar 实现
 *
 * 2026-10-23 用户实测：浏览器形态进「空间」页**整页白屏**
 * （React error #31：object with keys {__fallbackToNative, status, detail}）。
 *
 * 根因链第 1 层：sidecar **没实现** `get_clawdao_home` ⇒ 浏览器形态 gateway
 * 回 **501** ⇒ 前端拿到一个**对象**而不是错误 ⇒ 它被当成「工作区根目录」
 * ⇒ 渲染 `{rootPath}` ⇒ React #31。
 *
 * 这 4 条**都是纯计算**（路径 / 版本 / 平台）⇒ **浏览器形态本就该可用**
 * ⇒ 必须由 sidecar 实现（sidecar 与浏览器同机 ⇒ 答案最准）。
 *
 * ## 这里守住的
 *
 * 1. 四条命令**已注册**且**已实现**（不是 native-only ⇒ web 形态可用）；
 * 2. 口径与 Rust **逐字一致**（路径根 / 版本 / os+arch 的取值域）；
 * 3. `CLAWDAO_HOME` 覆盖生效。
 */

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'fs';
import { join } from 'path';

import {
  getAppVersion,
  getClawdaoConfigHomeCommand,
  getClawdaoHomeCommand,
  getSystemInfo,
} from '../commands/host-info';
import { getClawdaoConfigHome, getClawdaoHome } from '../paths';
import { commandRoutingTable, handlerFor } from '../commands/registry';
import { resolvePackageRoot } from '../schema';

describe('宿主环境信息族（v1.0.33 fix-16）', () => {
  test('① 四条命令都已实现（⇒ 浏览器形态可用，不是 native-only）', () => {
    const table = commandRoutingTable();
    for (const cmd of [
      'get_clawdao_home',
      'get_clawdao_config_home',
      'get_app_version',
      'get_system_info',
    ]) {
      expect(table.implemented).toContain(cmd);
      expect(table.nativeOnly).not.toContain(cmd);
      expect(typeof handlerFor(cmd)).toBe('function');
    }
  });

  test('② get_clawdao_home 与 paths.ts 的口径完全一致（同一个家目录 + ClawDao 子目录）', () => {
    expect(getClawdaoHomeCommand()).toBe(getClawdaoHome());
    expect(getClawdaoHomeCommand()).toContain('ClawDao');
  });

  test('② get_clawdao_config_home 与 paths.ts 的口径完全一致（~/.clawdao）', () => {
    expect(getClawdaoConfigHomeCommand()).toBe(getClawdaoConfigHome());
    expect(getClawdaoConfigHomeCommand()).toContain('.clawdao');
  });

  test('② CLAWDAO_HOME 覆盖生效（用户数据根跟着环境变量走）', () => {
    const saved = process.env.CLAWDAO_HOME;
    const custom = join(process.env.USERPROFILE ?? process.env.HOME ?? '', 'custom-clawdao-home');
    try {
      process.env.CLAWDAO_HOME = custom;
      expect(getClawdaoHomeCommand()).toBe(custom);
    } finally {
      if (saved === undefined) delete process.env.CLAWDAO_HOME;
      else process.env.CLAWDAO_HOME = saved;
    }
  });

  test('③ get_app_version 读的是**包根**的 package.json（三种形态都对）', () => {
    const pkgPath = join(resolvePackageRoot(), 'package.json');
    expect(existsSync(pkgPath)).toBe(true);
    const pkg = JSON.parse(require('fs').readFileSync(pkgPath, 'utf-8')) as { version?: string };
    // ⭐ v1.0.35 —— `version` 在 JSON 里**可能没有** ⇒ 先兜成空串再比
    //   （直接 `toBe(pkg.version)` 会把 `string|undefined` 塞进 `toBe(string)`）。
    const version = pkg.version ?? '';
    expect(getAppVersion()).toBe(version);
    // 版本号形状必须是 x.y.z（前端「关于」面板直接显示它）
    expect(getAppVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  test('④ get_system_info 的 os / arch 取值域与 Rust 一致', () => {
    const info = getSystemInfo();
    // Rust `std::env::consts::OS` ⇒ windows / macos / linux
    expect(['windows', 'macos', 'linux']).toContain(info.os);
    // Rust `std::env::consts::ARCH` ⇒ x86_64 / aarch64 / x86
    expect(['x86_64', 'aarch64', 'x86', 'arm']).toContain(info.arch);
    // 形状必须是 camelCase 的两个字段（前端 ModelTab 的 SystemInfo 接口）
    expect(Object.keys(info).sort()).toEqual(['arch', 'os']);
  });
});
