/**
 * plan 166 W1-9 —— **空间工具面**守卫。
 *
 * ## 它守什么
 *
 * 空间段（W1-8）在提示词里承诺了 5 个工具。这里钉住：
 *
 * 1. **5 个都真的注册**（且无条件 —— 不受 `CLAWDAO_PI_NATIVE_MCP` 影响）；
 * 2. **边界在工具层**（不是靠提示词自觉）：`..` / 绝对路径 / 软链逃逸都被拒；
 * 3. **删除进垃圾箱**（不是 `rmSync` 永久删除），且**拒绝删 `.trash` 里的东西**；
 * 4. `space_search` 按**内容**命中（文件名搜不到的词也能命中）；
 * 5. `space_read` 大文件如实回报截断；
 * 6. `space_list` 顶层不显示 `.trash`；
 * 7. 空间根不可用 ⇒ 工具返回可读错误，**不抛**（抛了会变成「工具坏了」而原因不明）。
 *
 * ⚠️ 全部用**临时目录**实测；DB 隔离形态照 `fs-trash.test.ts`（W0-5 踩过「单跑绿/全量红」）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { spaceSetRoot } from '../commands/space';
import { TRASH_DIR_NAME } from '../commands/trash';
import spaceToolsExtension, { SPACE_TOOL_EXECUTORS } from '../extensions/space-tools';
import { SPACE_TOOL_NAMES } from '../prompt/space-section';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'clawdao-space-tools-'));
  process.env.CLAWDAO_APP_DATA_DIR = join(base, 'appdata');
  _resetMainDbForTests();
  root = join(base, 'space');
  outside = join(base, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  spaceSetRoot({ rootPath: root });
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(base, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

function write(rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf-8');
  return abs;
}

/** 调工具 execute，拿到文本与 isError。 */
async function call(name: string, params: unknown): Promise<{ text: string; isError: boolean }> {
  const res = (await SPACE_TOOL_EXECUTORS[name](params)) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { text: res.content[0].text, isError: res.isError === true };
}

describe('⭐ 注册', () => {
  test('5 个工具都注册，且名字与空间段承诺的一致', () => {
    const registered: string[] = [];
    const pi = { registerTool: (t: { name: string }) => registered.push(t.name) };
    spaceToolsExtension(pi as never);

    expect(registered.sort()).toEqual([...SPACE_TOOL_NAMES].sort());
  });

  test('⭐ 无条件注册：pi-runtime 里不在原生 MCP 三元里', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'pi-runtime.ts'), 'utf-8');
    const idx = src.indexOf('spaceToolsExtension,');
    expect(idx).toBeGreaterThan(0);
    // 它出现在那个三元**之前**（三元里只有 mcp 桥 + web_search）
    //
    // ⭐ v1.0.39 / plan 172 W2-5 —— 判据锚点改了：开关判定收敛成
    //   `isNativeMcpEnabled(process.env)`（**唯一**实现点在
    //   `shared/mcp-native-toggle.ts`）⇒ 旧锚点（字面量 `=== '0'`）
    //   已不存在。这里改成锚那个调用；找不到就红（守卫不许恒绿）。
    const mcpTernary = src.indexOf('...(isNativeMcpEnabled(process.env)');
    expect(mcpTernary, 'pi-runtime 里找不到 MCP 三元（锚点漂了 ⇒ 守卫会恒绿）').toBeGreaterThan(0);
    expect(mcpTernary).toBeGreaterThan(idx);
  });
});

describe('⭐ 边界在工具层（不是靠提示词自觉）', () => {
  test('`..` 逃逸被拒', async () => {
    writeFileSync(join(outside, 'secret.md'), '机密', 'utf-8');
    const r = await call('space_read', { path: '../outside/secret.md' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/traversal|越界|outside root/i);
    expect(readFileSync(join(outside, 'secret.md'), 'utf-8')).toBe('机密');
  });

  test('⭐ 绝对路径显式拒绝（含 Windows 盘符），不是静默当相对路径', async () => {
    for (const p of ['/etc/passwd', 'C:\\Windows\\win.ini']) {
      const r = await call('space_read', { path: p });
      expect(r.isError).toBe(true);
      expect(r.text).toContain('相对路径');
    }
    const w = await call('space_write', { path: '/tmp/pwned.md', content: 'x' });
    expect(w.isError).toBe(true);
    expect(existsSync('/tmp/pwned.md')).toBe(false);
  });

  test('软链逃逸被拒（空间内的链接指向空间外）', async () => {
    writeFileSync(join(outside, 'secret.md'), '机密', 'utf-8');
    symlinkSync(outside, join(root, 'link'));
    const r = await call('space_read', { path: 'link/secret.md' });
    expect(r.isError).toBe(true);
  });

  test('⭐⭐ 软链逃逸：**新建文件**经软链写穿也被拒（真机 2026-12-06 抓到）', async () => {
    symlinkSync(outside, join(root, 'link2'));
    const w = await call('space_write', { path: 'link2/evil.md', content: 'x' });
    expect(w.isError).toBe(true);
    // ⭐ 外部文件真的没被创建
    expect(existsSync(join(outside, 'evil.md'))).toBe(false);
  });

  test('space_list 顶层不显示 .trash', async () => {
    write('a.md', 'a');
    await call('space_trash', { action: 'delete', path: 'a.md' });
    const r = await call('space_list', {});
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain(TRASH_DIR_NAME);
  });
});

describe('⭐ 删除进垃圾箱（不是永久删除）', () => {
  test('delete ⇒ 原位置消失、进 .trash、list 看得到、restore 能还原', async () => {
    write('notes/a.md', '你好，空间');

    const del = await call('space_trash', { action: 'delete', path: 'notes/a.md' });
    expect(del.isError).toBe(false);
    expect(del.text).toContain('垃圾箱');
    expect(existsSync(join(root, 'notes/a.md'))).toBe(false);

    const list = await call('space_trash', { action: 'list' });
    expect(list.text).toContain('notes/a.md');
    const id = /trash-[0-9a-f-]+/.exec(list.text)?.[0];
    expect(id).toBeTruthy();

    const restored = await call('space_trash', { action: 'restore', id });
    expect(restored.isError).toBe(false);
    expect(readFileSync(join(root, 'notes/a.md'), 'utf-8')).toBe('你好，空间');
  });

  test('⭐ 拒绝删 .trash 里的东西（那等于绕过垃圾箱做永久删除）', async () => {
    write('a.md', 'a');
    await call('space_trash', { action: 'delete', path: 'a.md' });
    const r = await call('space_trash', { action: 'delete', path: `${TRASH_DIR_NAME}/x` });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('拒绝');
  });

  test('不认识的 action ⇒ 可读错误', async () => {
    const r = await call('space_trash', { action: 'nuke' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('delete / list / restore');
  });
});

describe('⭐ 读写与检索', () => {
  test('space_write 写进去、space_read 读回来（父目录自动建）', async () => {
    const w = await call('space_write', { path: 'deep/nested/note.md', content: '内容 A' });
    expect(w.isError).toBe(false);
    const r = await call('space_read', { path: 'deep/nested/note.md' });
    expect(r.text).toContain('内容 A');
  });

  test('⭐ space_search 按内容命中（文件名里没有这个词）', async () => {
    write('2026-12-05.md', '今天定了空间方案');
    const r = await call('space_search', { query: '空间方案' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('2026-12-05.md');
  });

  test('space_search 搜不到时如实说明局限（不许模型断言「空间里没有」）', async () => {
    write('a.md', 'x');
    const r = await call('space_search', { query: '不存在的词' });
    expect(r.text).toContain('不能据此断言空间里没有');
  });

  test('⭐ space_read 大文件如实回报截断', async () => {
    write('big.md', 'x'.repeat(5000));
    const r = await call('space_read', { path: 'big.md', maxBytes: 100 });
    expect(r.text).toContain('已截断');
    expect(r.text).toContain('5000');
  });

  test('缺参数 ⇒ 可读错误（不抛）', async () => {
    expect((await call('space_read', {})).isError).toBe(true);
    expect((await call('space_search', {})).isError).toBe(true);
    expect((await call('space_write', { path: 'a.md' })).isError).toBe(false); // 空内容合法
    expect((await call('space_trash', { action: 'restore' })).isError).toBe(true);
  });
});
