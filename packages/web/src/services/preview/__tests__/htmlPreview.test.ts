/**
 * 预览会话 URL 的守卫（fix-34）。
 *
 * ⭐ 这份测试钉的是「配置错误的 URL 会让功能静默失效」这一类问题：
 *   - `#` 不编码 ⇒ 浏览器把后面当 fragment ⇒ 请求到的是**另一个文件**；
 *   - 中文 / 空格不编码 ⇒ 部分引擎 404；
 *   - 把 `/` 也编码 ⇒ sidecar 按路径镜像目录的前提被破坏（相对资源全 404）。
 */

import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchWithAuth: vi.fn(),
  getGatewayUrl: vi.fn(() => 'http://127.0.0.1:5291'),
}));

vi.mock('../../http/gatewayService', () => ({ fetchWithAuth: mocks.fetchWithAuth }));
vi.mock('../../http/gatewayBase', () => ({ getGatewayUrl: mocks.getGatewayUrl }));

import { buildHtmlPreviewSrc, buildPreviewFileUrl, createPreviewSession } from '../htmlPreview';

describe('buildPreviewFileUrl', () => {
  it('⭐ 逐段编码但保留 `/`（sidecar 按路径镜像目录树）', () => {
    expect(buildPreviewFileUrl('http://127.0.0.1:5291', 'tok', 'sub/dir/index.html')).toBe(
      'http://127.0.0.1:5291/api/preview/tok/sub/dir/index.html',
    );
  });

  it('⭐ 空格 / 中文 / `#` 必须编码（否则请求到别的文件）', () => {
    const url = buildPreviewFileUrl('', 'tok', '亿检链 产品/index#1.html');
    expect(url).toBe(`/api/preview/tok/${encodeURIComponent('亿检链 产品')}/${encodeURIComponent('index#1.html')}`);
    expect(url).not.toContain('#');
    expect(url).not.toContain(' ');
  });

  it('baseUrl 末尾的 `/` 不会拼出双斜杠', () => {
    expect(buildPreviewFileUrl('http://127.0.0.1:5292/', 'tok', 'a.html')).toBe(
      'http://127.0.0.1:5292/api/preview/tok/a.html',
    );
  });

  it('token 本身也编码（防注入路径分隔符）', () => {
    expect(buildPreviewFileUrl('', 'a/b', 'x.html')).toBe('/api/preview/a%2Fb/x.html');
  });
});

describe('createPreviewSession', () => {
  it('返回 token / expiresAt', async () => {
    mocks.fetchWithAuth.mockResolvedValue(
      new Response(JSON.stringify({ token: 'tok', expiresAt: 123 }), { status: 200 }),
    );
    await expect(createPreviewSession('/root')).resolves.toEqual({ token: 'tok', expiresAt: 123 });
    expect(mocks.fetchWithAuth).toHaveBeenCalledWith(
      '/api/preview/session',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ root: '/root' }) }),
    );
  });

  it('非 2xx ⇒ 抛错（调用方据此降级）', async () => {
    mocks.fetchWithAuth.mockResolvedValue(new Response('nope', { status: 401 }));
    await expect(createPreviewSession('/root')).rejects.toThrow(/401/);
  });

  it('响应缺 token ⇒ 抛错', async () => {
    mocks.fetchWithAuth.mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    await expect(createPreviewSession('/root')).rejects.toThrow(/missing token/);
  });
});

describe('buildHtmlPreviewSrc', () => {
  it('拼出 gateway 绝对地址（Tauri 形态）', async () => {
    mocks.fetchWithAuth.mockResolvedValue(new Response(JSON.stringify({ token: 'tok' }), { status: 200 }));
    await expect(buildHtmlPreviewSrc('/root', 'a/index.html')).resolves.toBe(
      'http://127.0.0.1:5291/api/preview/tok/a/index.html',
    );
  });
});
