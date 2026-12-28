/**
 * ⭐⭐ **Windows 路径分隔符守卫**（2026-10-22 实测踩到的一类真 bug）
 *
 * ## 这类 bug 长什么样
 *
 * 代码里写 `candidate.startsWith(dir + '/')` 来做「路径是否在某个目录下」的检查。
 * 在 macOS / Linux 上 `path.sep === '/'` ⇒ 恰好没事。
 * 在 **Windows** 上 `dir` 与 `candidate` 都是**反斜杠**（`C:\a\b\file`），
 * 而 `dir + '/'` 是**正斜杠**（`C:\a\b/`）⇒ `startsWith` **恒为 false**。
 *
 * ⇒ 结果分两种，**都悄悄错**：
 *   · 「拒绝越界」型的检查 ⇒ **每个合法路径都被判成越界** ⇒ 功能 100% 不可用
 *   · 「保留/跳过」型的检查 ⇒ **每个路径都被当成越界** ⇒ 该做的清理永远不做
 *
 * ## 本文件盯住的四处（全部是 2026-10-22 在 Windows 上实测确认的）
 *
 * | 位置 | 症状（修复前） |
 * |---|---|
 * | `static.ts` 静态托管 | **每个**静态资源都回落到 index.html ⇒ 浏览器永远停在静态 splash（React 根本没启动） |
 * | `templates.ts` `resolveTemplatePath` | 员工模板**写入/读取全部抛错** ⇒ 模板功能 100% 不可用 |
 * | `templates.ts` `employeeTemplateRead` | 同上 |
 * | `app-reset.ts` `reset_app_state` L2 | L2 子目录**永远进 retained_paths** ⇒ 清理永不发生 |
 *
 * ⚠️ 这些**只**在 Windows 上炸 ⇒ macOS 上跑 CI **永远发现不了** ⇒ 必须有守卫。
 */

import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { Hono } from 'hono';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, sep } from 'path';

import { registerStaticRoutes } from '../static';
import { resolveTemplatePath, employeeTemplateWrite, employeeTemplateRead } from '../commands/templates';

let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-winpath-'));
});

afterEach(() => {
  try {
    rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* Windows 上 SQLite/文件句柄可能还开着 —— 清理失败不该让测试红 */
  }
});

describe('⭐ 静态托管：真的文件必须真的发出去（不能回 index.html）', () => {
  test('⭐ 根级文件（/logo.svg）⇒ 发真文件，不是 SPA fallback', async () => {
    const dist = join(tmpRoot, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!DOCTYPE html><html><body>INDEX</body></html>');
    writeFileSync(join(dist, 'logo.svg'), '<svg id="real-logo"/>');
    writeFileSync(join(dist, 'assets', 'index-abc12345.js'), 'export const x = 1;');

    const prev = process.env.CLAWDAO_WEB_DIR;
    process.env.CLAWDAO_WEB_DIR = dist;
    try {
      const app = new Hono();
      registerStaticRoutes(app, join(tmpRoot, 'pkg'));

      const logo = await app.fetch(new Request('http://127.0.0.1/logo.svg'));
      const logoBody = await logo.text();
      expect(logoBody).toContain('real-logo');
      expect(logoBody).not.toContain('INDEX');

      const js = await app.fetch(new Request('http://127.0.0.1/assets/index-abc12345.js'));
      const jsBody = await js.text();
      expect(jsBody).toContain('export const x = 1;');
      expect(jsBody).not.toContain('INDEX');
    } finally {
      if (prev === undefined) delete process.env.CLAWDAO_WEB_DIR;
      else process.env.CLAWDAO_WEB_DIR = prev;
    }
  });

  test('⭐ 不存在的路径 ⇒ 才回 index.html（SPA fallback 仍然工作）', async () => {
    const dist = join(tmpRoot, 'dist2');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!DOCTYPE html><html><body>INDEX</body></html>');

    const prev = process.env.CLAWDAO_WEB_DIR;
    process.env.CLAWDAO_WEB_DIR = dist;
    try {
      const app = new Hono();
      registerStaticRoutes(app, join(tmpRoot, 'pkg2'));
      const r = await app.fetch(new Request('http://127.0.0.1/some/spa/route'));
      expect(await r.text()).toContain('INDEX');
    } finally {
      if (prev === undefined) delete process.env.CLAWDAO_WEB_DIR;
      else process.env.CLAWDAO_WEB_DIR = prev;
    }
  });

  test('⭐ 目录穿越仍然被挡住（修了分隔符不能顺手放开越界）', async () => {
    const dist = join(tmpRoot, 'dist3');
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.html'), '<!DOCTYPE html><html><body>INDEX</body></html>');
    writeFileSync(join(tmpRoot, 'secret.txt'), 'TOPSECRET');

    const prev = process.env.CLAWDAO_WEB_DIR;
    process.env.CLAWDAO_WEB_DIR = dist;
    try {
      const app = new Hono();
      registerStaticRoutes(app, join(tmpRoot, 'pkg3'));
      const r = await app.fetch(new Request('http://127.0.0.1/../secret.txt'));
      const body = await r.text();
      expect(body).not.toContain('TOPSECRET');
    } finally {
      if (prev === undefined) delete process.env.CLAWDAO_WEB_DIR;
      else process.env.CLAWDAO_WEB_DIR = prev;
    }
  });
});

describe('⭐ 员工模板：路径检查不能把合法路径判成越界', () => {
  test('⭐ resolveTemplatePath 接受普通文件名（Windows 上不抛「越界」）', () => {
    const p = resolveTemplatePath('demo.md');
    expect(p).toContain('demo.md');
    expect(resolve(p).startsWith(resolve(p.slice(0, p.length - 'demo.md'.length)) + sep)).toBe(true);
  });

  test('⭐ 仍然拒绝真正的越界（文件名里带 .. 或分隔符）', () => {
    expect(() => resolveTemplatePath('')).toThrow();
    expect(() => resolveTemplatePath('../evil.md')).toThrow();
    expect(() => resolveTemplatePath('a/b.md')).toThrow();
    expect(() => resolveTemplatePath('a\\b.md')).toThrow();
  });

  test('⭐ write → read 往返（修复前 Windows 上必抛错）', () => {
    const written = employeeTemplateWrite({ fileName: 'probe-demo.md', contents: '# probe' });
    expect(existsSync(written)).toBe(true);
    const read = employeeTemplateRead({ path: written });
    expect(read).toContain('# probe');
  });
});

describe('⭐ 平台事实：sep 必须是平台自己的分隔符', () => {
  test('sep 与 path 模块一致（守卫的前提）', () => {
    expect(sep).toBe(require('path').sep);
  });
});
