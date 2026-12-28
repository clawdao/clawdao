/**
 * plan 076 W0 —— 命令注册表 + 移植的 `resolvePath` 越界防护守卫。
 *
 * ⭐ 这份测试的**核心断言**是安全属性：
 *   「sidecar 代管 fs 命令之后，**越界读/写必须仍然被拒**」。
 *   ADR-046 §「实施风险」第 4 条点名了这个回归：
 *   “`commands/skills.rs` 855 行 → `src/tauri-fallback.ts:16-48`
 *    —— TS 版**丢了路径校验** ⇒ 直接让 sidecar 接管会引入**越权读文件回归**”。
 *
 * ⇒ 本文件把那层校验**补回来**（`commands/fs-path.ts`），并用测试钉住。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { resolvePath, isWithin, PathTraversalError } from '../commands/fs-path';
import {
  runCommand,
  implementedCommands,
  isNativeOnly,
  NATIVE_ONLY_COMMANDS,
} from '../commands/registry';

let root: string;
let outside: string;

beforeEach(() => {
  const base = mkdtempSync(join(tmpdir(), 'clawdao-w0-'));
  root = join(base, 'root');
  outside = join(base, 'outside');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, 'inside.txt'), 'inside');
  writeFileSync(join(outside, 'secret.txt'), 'SECRET');
});

afterEach(() => {
  try {
    rmSync(resolve(root, '..'), { recursive: true, force: true });
  } catch {
    /* 清理失败不影响断言 */
  }
});

describe('resolvePath —— Rust commands/fs.rs:29-88 的移植', () => {
  test('① root 内的相对路径 → 解析成绝对路径', () => {
    const p = resolvePath(root, 'inside.txt');
    expect(p).toBe(join(realpathSync(root), 'inside.txt'));
  });

  test('② "." 与空串 → root 自身（不是进程 CWD）', () => {
    expect(resolvePath(root, '.')).toBe(realpathSync(root));
    expect(resolvePath(root, '')).toBe(realpathSync(root));
  });

  test('③ ⭐ `..` 逃逸被拒', () => {
    expect(() => resolvePath(root, '../outside/secret.txt')).toThrow(PathTraversalError);
    expect(() => resolvePath(root, '../../etc/passwd')).toThrow(PathTraversalError);
  });

  test('④ ⭐ 绝对路径指向 root 外被拒', () => {
    expect(() => resolvePath(root, join(outside, 'secret.txt'))).toThrow(PathTraversalError);
  });

  test('⑤ ⭐⭐ 符号链接逃逸被拒（这正是「只做词法归一」会漏的那一类）', () => {
    // root/link → outside（一个**合法存在**的符号链接，指向 root 之外）
    symlinkSync(outside, join(root, 'link'));
    // 词法归一会认为 `root/link/secret.txt` 在 root 内 ⇒ 真实路径却在外面。
    expect(() => resolvePath(root, 'link/secret.txt')).toThrow(PathTraversalError);
  });

  test('⑥ 不存在但**在 root 内**的路径 → 允许（要新建的文件）', () => {
    const p = resolvePath(root, 'new/sub/file.txt');
    expect(p.startsWith(realpathSync(root))).toBe(true);
  });

  test('⑦ 不存在且**用 `..` 逃出**的路径 → 拒绝', () => {
    expect(() => resolvePath(root, '../newfile.txt')).toThrow(PathTraversalError);
  });

  test('⑧ root 不存在 → 报错（不是静默放行）', () => {
    expect(() => resolvePath(join(root, 'no-such-root'), 'x.txt')).toThrow(/Invalid root directory/);
  });

  test('⑨ ⭐⭐ 新建文件**经软链写穿**被拒（真机 2026-12-06：旧实现只做词法归一 ⇒ 逃逸成功）', () => {
    // root/link → outside；目标文件**不存在**（= 要新建）⇒ 旧实现走词法归一分支
    symlinkSync(outside, join(root, 'link'));
    expect(() => resolvePath(root, 'link/new.txt')).toThrow(PathTraversalError);
    // 更深一层同样不能逃
    expect(() => resolvePath(root, 'link/deep/new.txt')).toThrow(PathTraversalError);
  });

  test('⑩ ⭐ broken 软链指向 root 外 ⇒ 也被拒（writeFileSync 会顺着它把文件建到外面）', () => {
    symlinkSync(join(outside, 'missing-dir', 'x.txt'), join(root, 'broken'));
    expect(() => resolvePath(root, 'broken')).toThrow(PathTraversalError);
  });

  test('⑪ root 内的软链（指向 root 内）⇒ 照常允许（不误伤正常用法）', () => {
    mkdirSync(join(root, 'real'), { recursive: true });
    symlinkSync(join(root, 'real'), join(root, 'alias'));
    const p = resolvePath(root, 'alias/new.txt');
    expect(p.startsWith(realpathSync(root))).toBe(true);
  });

  test('⑫ 深层不存在路径仍允许（回归：⑥ 的能力不能被修掉）', () => {
    const p = resolvePath(root, 'new/sub/file.txt');
    expect(p.startsWith(realpathSync(root))).toBe(true);
  });

  test('⑬ ⭐ 剩余段**顺序**必须原样接回（只查前缀会漏掉顺序写反）', () => {
    const p = resolvePath(root, 'new/sub/file.txt');
    expect(p).toBe(join(realpathSync(root), 'new', 'sub', 'file.txt'));
  });
});

describe('isWithin —— 路径段级的前缀判断', () => {
  test('字符串前缀会把兄弟目录误判成在根内 ⇒ 必须按路径段比', () => {
    expect(isWithin('/a/root', '/a/root/file')).toBe(true);
    expect(isWithin('/a/root', '/a/root')).toBe(true);
    expect(isWithin('/a/root', '/a/root-evil/file')).toBe(false);
  });
});

describe('命令注册表 —— 三类结果的分工', () => {
  test('① fs 命令真的能跑（不再是「转发到不存在的通道」）', async () => {
    const listed = await runCommand('list_directory', { root, path: '.' });
    expect(listed.kind).toBe('ok');
    const entries = listed.kind === 'ok' ? (listed.value as Array<{ name: string }>) : [];
    expect(entries.map((e) => e.name)).toContain('inside.txt');
  });

  test('② ⭐⭐ 越界读被拒 —— sidecar 代管 fs 之后的安全属性没有丢', async () => {
    const res = await runCommand('read_text_file', {
      root,
      path: '../outside/secret.txt',
    });
    expect(res.kind).toBe('error');
    if (res.kind === 'error') {
      expect(res.message).toMatch(/traversal|outside root/i);
    }
  });

  test('②b ⭐⭐ 写穿软链被拒（新建文件经 root 内软链逃到 root 外）', async () => {
    symlinkSync(outside, join(root, 'link'));
    const res = await runCommand('write_text_file', {
      root,
      path: 'link/pwned-new.txt',
      content: 'x',
    });
    expect(res.kind).toBe('error');
    // ⭐ 外部文件**真的没被创建**（不只是「返回了错误」）
    expect(existsSync(join(outside, 'pwned-new.txt'))).toBe(false);
  });

  test('③ ⭐⭐ 越界写被拒', async () => {
    const res = await runCommand('write_text_file', {
      root,
      path: '../outside/pwned.txt',
      content: 'x',
    });
    expect(res.kind).toBe('error');
    expect(existsSync(join(outside, 'pwned.txt'))).toBe(false);
  });

  test('④ Tauri 原生能力 ⇒ native-only（⇒ 路由层给 503）', async () => {
    const res = await runCommand('update_tray_menu', {});
    expect(res.kind).toBe('native-only');
    expect(isNativeOnly('update_tray_menu')).toBe(true);
  });

  test('⑤ 还没搬过来的命令 ⇒ not-implemented（⇒ 路由层给 501，与 native-only 区分）', async () => {
    // ⭐ **动态挑一个当前确实没实现的命令** —— 写死命令名会在它被搬过来那天
    //   让这条测试变成「假失败」（实测踩过：`db_save_agent` 搬完就红了）。
    const implemented = new Set(implementedCommands());
    // 前端确实在调、但 sidecar 还没实现的命令（来自功能对账表的待迁清单）。
    const candidates = [
      'employee_create',
      'scheduled_task_create',
      'kb_create',
      'agent_preset_list',
      'goal_create',
      'stage_update',
    ];
    const pending = candidates.find((c) => !implemented.has(c));
    expect(pending).toBeDefined();
    const res = await runCommand(pending!, {});
    expect(res.kind).toBe('not-implemented');
  });

  test('⑥ 原生能力表里的每一条都真的不可实现（不是空表）', () => {
    expect(NATIVE_ONLY_COMMANDS.size).toBeGreaterThan(10);
  });

  test('⑦ 已实现清单非空且不含原生能力命令（两类不得重叠）', () => {
    const implemented = implementedCommands();
    expect(implemented.length).toBeGreaterThan(10);
    for (const cmd of implemented) {
      expect(NATIVE_ONLY_COMMANDS.has(cmd)).toBe(false);
    }
  });

  test('⑧ 旧形状（无 root）仍然可用 —— 与迁移前的 web 兜底行为一致（零回归）', async () => {
    const res = await runCommand('read_text_file', { path: join(outside, 'secret.txt') });
    // 旧形状没有 root ⇒ 没有边界（与迁移前一致）。
    // ⭐ 这条断言在「有人给旧形状也加上边界」时会红 —— 那是有意的行为收紧，
    //   届时应同步改前端调用点（plan 076 W1），而不是让守卫悄悄放过。
    expect(res.kind).toBe('ok');
  });
});
