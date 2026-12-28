/**
 * v1.0.33 / fix-15 —— `home_directory` 命令的守卫。
 *
 * ⭐ 这条命令为什么存在：
 *   浏览器形态的前端要算「默认项目目录」（`~/ClawDao/projects`）并给目录浏览器
 *   一个起始位置，而 `@tauri-apps/api/path` 的 `homeDir()` 是 **Tauri 原生插件**
 *   ⇒ 浏览器里直接抛错 ⇒ 默认路径恒为空 ⇒「创建应用」弹窗打开即残废
 *   （实测：路径框显示 `/应用名称`，因为 `path` 变量是空串）。
 *
 *   sidecar 与浏览器**同机** ⇒ 由它回答「家目录在哪」最准。
 *
 * 盯的是**能力**（「浏览器形态能拿到家目录的绝对路径」），
 * 不是某一行实现 —— 换实现方式时这条守卫应当仍然成立。
 */

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'fs';
import { isAbsolute } from 'path';

import { runCommand } from '../commands/registry';
import { expandHomeDir } from '../paths';

describe('home_directory —— 浏览器形态的「家目录从哪来」', () => {
  test('命令已注册（走注册表 ⇒ 顺带证明不是「写了函数但没接上」）', async () => {
    const result = await runCommand('home_directory', {});
    expect(result.kind).toBe('ok');
  });

  test('返回**绝对路径**，且该目录真实存在', async () => {
    const result = await runCommand('home_directory', {});
    expect(result.kind).toBe('ok');
    // ⭐ v1.0.35 —— `value` 只存在于 `kind:'ok'` 分支 ⇒ 必须**先窄化**
    //   （旧写法直接读 `result.value` ⇒ TS2339）。
    if (result.kind !== 'ok') throw new Error(`unexpected kind: ${result.kind}`);
    const dir = result.value as string;
    expect(typeof dir).toBe('string');
    expect(isAbsolute(dir)).toBe(true);
    expect(existsSync(dir)).toBe(true);
  });

  test('与 `expandHomeDir` 同口径（`~/x` 展开后一定落在这个目录里）', async () => {
    const result = await runCommand('home_directory', {});
    if (result.kind !== 'ok') throw new Error(`unexpected kind: ${result.kind}`);
    const home = result.value as string;
    const expanded = expandHomeDir('~/probe');
    expect(expanded.startsWith(home)).toBe(true);
  });
});
