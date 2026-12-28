/**
 * install-app.test.ts — `install_app` 工具的守卫
 *
 * v1.0.33 / fix-09（Windows 兼容）
 *
 * ⚠️ 这个工具存在的全部理由是：Windows 上没有 POSIX shell，
 *   用户电脑也可能根本没装 Git —— 让 LLM 自己敲 `git clone` 必然失败
 *   （2026-10-20 用户实测：整轮安装什么都没干）。
 *
 * 所以这里钉住三件事：
 *   1. 工具名固定为 `install_app`（提示词里教的就是这个名字，改了就对不上）
 *   2. 它**必须**走 `install-app-request` 的 bus 往返（sidecar 不能直接调 Rust）
 *   3. 失败时必须把「人话 + 手动下载兜底」交给模型，不许只回一句干巴巴的 error
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';

import { __setInstallAppImpl } from '../install-app';
const requestDesktopCommand = vi.fn();

import installAppExtension, { INSTALL_APP_TOOL_NAME } from '../install-app';

type Registered = { name: string; description: string; execute: Function };

function mount(): Registered {
  let captured: Registered | null = null;
  const pi = {
    registerTool: (t: Registered) => {
      captured = t;
    },
  };
  installAppExtension(pi as any);
  if (!captured) throw new Error('扩展没有注册工具');
  return captured;
}

const textOf = (r: any): string => {
  const c = r?.content;
  if (Array.isArray(c)) {
    return c.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('');
  }
  return typeof r?.text === 'string' ? r.text : '';
};
const isErrorOf = (r: any): boolean =>
  typeof r?.isError === 'boolean' ? r.isError : r?.details?.error === true;

describe('install_app 工具（fix-09）', () => {
  let tool: Registered;

  beforeEach(() => {
    requestDesktopCommand.mockReset();
    __setInstallAppImpl(requestDesktopCommand as any);
    requestDesktopCommand.mockResolvedValue({ ok: true, path: '/tmp/app', method: 'archive' });
    tool = mount();
  });

  it('① ⭐⭐ 工具名固定为 install_app', () => {
    expect(tool.name).toBe(INSTALL_APP_TOOL_NAME);
    expect(tool.name).toBe('install_app');
  });

  it('② ⭐⭐ 走 install-app-request 的 bus 往返（sidecar 不能直接调 Rust）', async () => {
    const res = await tool.execute(
      'tc-1',
      { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(requestDesktopCommand).toHaveBeenCalledTimes(1);
    const [sessionKey, kind, payload] = requestDesktopCommand.mock.calls[0];
    expect(kind).toBe('install-app-request');
    expect(payload).toMatchObject({
      url: 'https://gitee.com/o/r',
      targetDir: '/tmp/app',
    });
    expect(typeof sessionKey).toBe('string');
    expect(isErrorOf(res)).toBe(false);
    expect(textOf(res)).toContain('/tmp/app');
  });

  it('③ ⭐⭐ 失败必须给出人话 + 手动下载兜底（不许干巴巴一句 error）', async () => {
    requestDesktopCommand.mockResolvedValue({
      ok: false,
      error: '本机没有安装 Git，且自动下载源码包失败。',
    });
    const res = await tool.execute(
      'tc-2',
      { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    expect(isErrorOf(res)).toBe(true);
    const text = textOf(res);
    expect(text).toContain('安装失败');
    expect(text).toContain('手动下载');
  });

  it('④ ⭐ 缺 url / targetDir 必须报错（不许自己挑目录）', async () => {
    const noUrl = await tool.execute('tc-3', {}, undefined, undefined, {});
    expect(isErrorOf(noUrl)).toBe(true);
    const noDir = await tool.execute(
      'tc-4',
      { url: 'https://gitee.com/o/r' },
      undefined,
      undefined,
      {},
    );
    expect(isErrorOf(noDir)).toBe(true);
    expect(textOf(noDir)).toContain('targetDir');
    expect(requestDesktopCommand).not.toHaveBeenCalled();
  });

  it('⑤ ⭐ 描述里必须写明「不需要 bash / git」', () => {
    expect(tool.description).toContain('安装到本地目录');
    expect(tool.description).toMatch(/不需要你本机有 bash/);
  });
});
