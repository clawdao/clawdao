/**
 * resolveLocalImages.ts — percent-encoding regression test
 *
 * v1.0.x bug: marked 默认对 <img> src 做 percent-encoding (防 XSS / RFC 3986),
 * 把 `001-第一种安装方式.png` 编码成 `001-%E7%AC%AC%E4%B8%80...png`。
 * Rust `read_file_bytes_unrestricted` 拿 encoded 路径去读盘,找不到真实中文
 * 文件名的文件 → blob URL 创建失败 → 走 webview 自己的 asset 解析 → 404 → 破图。
 *
 * 修复:resolveLocalImageUrl 内部先 `decodeURIComponent(src)`,把路径回到磁盘
 * 真实文件名后再传给 readFileToBlobUrl。本测试锁住「encoded src 也要能 resolve」
 * 这条契约。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../fileBlobUrl', () => ({
  readFileToBlobUrl: vi.fn(),
}));

import { readFileToBlobUrl } from '../../fileBlobUrl';
import { resolveHtmlLocalImages } from '../resolveLocalImages';

const ROOT = '/Users/devuser/ClawDao';
const FILE = 'outputs/clawdao-install-doc/document.md';

describe('resolveHtmlLocalImages', () => {
  beforeEach(() => {
    vi.mocked(readFileToBlobUrl).mockReset();
    vi.mocked(readFileToBlobUrl).mockImplementation(async (p: string) => `blob:fake/${encodeURIComponent(p)}`);
  });

  it('decodes percent-encoded Chinese filename before reading from disk', async () => {
    // marked v5+ 默认输出:中文文件名被 percent-encoded 成 %E7%AC%AC%E4%B8%80...
    const html = '<p><img src="images/001-%E7%AC%AC%E4%B8%80%E7%A7%8D%E5%AE%89%E8%A3%85%E6%96%B9%E5%BC%8F-%E4%BB%8E%E5%BA%94%E7%94%A8%E5%B8%82%E5%9C%BA%E5%AE%89%E8%A3%85-01.png" alt="x"></p>';

    const out = await resolveHtmlLocalImages(html, ROOT, FILE);

    // 验证:readFileToBlobUrl 收到的 path 是中文真实路径(已 decode),
    // 不是 percent-encoded 路径
    expect(readFileToBlobUrl).toHaveBeenCalledTimes(1);
    const calledPath = vi.mocked(readFileToBlobUrl).mock.calls[0][0];
    expect(calledPath).toBe('/Users/devuser/ClawDao/outputs/clawdao-install-doc/images/001-第一种安装方式-从应用市场安装-01.png');
    expect(calledPath).not.toContain('%');

    // 验证:输出的 HTML 里 <img src> 已经被替换成 blob URL
    expect(out).toContain('blob:fake/');
    expect(out).toContain('alt="x"');
  });

  it('leaves English-filename paths alone (no spurious decode failure)', async () => {
    const html = '<img src="images/preview.png" alt="x">';

    const out = await resolveHtmlLocalImages(html, ROOT, FILE);

    expect(readFileToBlobUrl).toHaveBeenCalledWith(
      '/Users/devuser/ClawDao/outputs/clawdao-install-doc/images/preview.png',
    );
    expect(out).toContain('blob:fake/');
  });

  it('passes through remote URLs without invoking the file reader', async () => {
    const html = '<img src="https://example.com/x.png" alt="x">';

    const out = await resolveHtmlLocalImages(html, ROOT, FILE);

    expect(readFileToBlobUrl).not.toHaveBeenCalled();
    expect(out).toContain('src="https://example.com/x.png"');
  });

  it('passes through blob / data / asset URLs without invoking the file reader', async () => {
    const html = '<img src="blob:abc/123" alt="a"><img src="data:image/png;base64,xxx" alt="b"><img src="asset://localhost/x.png" alt="c">';

    const out = await resolveHtmlLocalImages(html, ROOT, FILE);

    expect(readFileToBlobUrl).not.toHaveBeenCalled();
    expect(out).toContain('blob:abc/123');
    expect(out).toContain('data:image/png');
  });

  it('returns html unchanged when there are no <img> tags', async () => {
    const html = '<p>plain text, no images</p>';

    const out = await resolveHtmlLocalImages(html, ROOT, FILE);

    expect(out).toBe(html);
    expect(readFileToBlobUrl).not.toHaveBeenCalled();
  });

  it('handles absolute local paths (decodes percent-encoding but keeps the leading slash)', async () => {
    const html = '<img src="/abs/path/%E4%B8%AD%E6%96%87.png" alt="x">';

    await resolveHtmlLocalImages(html, ROOT, FILE);

    expect(readFileToBlobUrl).toHaveBeenCalledWith('/abs/path/中文.png');
  });
});
