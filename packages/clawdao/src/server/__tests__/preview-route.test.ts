/**
 * HTML 预览端点（fix-34）的守卫 —— 「源隔离」方案的安全与契约。
 *
 * ## 这一组用例钉住的真问题（2026-10-27 用户实测）
 *
 * `srcDoc` 预览会**继承宿主 CSP**（`script-src 'self'`）⇒ 预览里的内联
 * `<script>` 全被拦 ⇒ 交互式 HTML 的按钮全哑。修复 = 预览改由 sidecar
 * 以**独立源**提供，并给它一条只对预览生效的宽松 CSP。
 *
 * ## 五条不变式（下面逐条守住）
 *
 * 1. **签发要鉴权**：`POST /api/preview/session` 无令牌 ⇒ 401（开放模式除外）；
 * 2. **令牌只对一个 root 有效**：`..` / 符号链接逃逸一律拒绝；
 * 3. **令牌不可伪造**：改一个字符 / 过期 ⇒ 403；
 * 4. **HTML 带自己的 CSP**：必须含 `'unsafe-inline'`（这就是修复本身），
 *    且**不含** `allow-same-origin` 那类放水；
 * 5. **资源按扩展名给 MIME**，未知扩展名绝不当成 HTML（防 XSS 面）。
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { app } from '../launcher';
import { getAuthToken } from '../auth';
import { PREVIEW_STORAGE_SHIM_MARKER_ATTR } from '../../shared/preview-storage';
import {
  PREVIEW_CSP,
  PREVIEW_SESSION_TTL_MS,
  issuePreviewToken,
  mimeForPreviewPath,
  resolvePreviewPath,
  verifyPreviewToken,
} from '../routes/preview';

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'clawdao-preview-test-'));
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><h1>hi</h1><script>document.title="ok"</script>');
  writeFileSync(join(root, 'sub', 'a b 中文.png'), 'PNGDATA');
  writeFileSync(join(root, 'hidden.txt'), 'nope');
  // 兄弟目录里的「机密」—— 用来验证 `..` 不能逃出 root
  writeFileSync(join(dirname(root), 'secret-preview-test.txt'), 'TOP-SECRET');
  return root;
}

const root = makeWorkspace();
const token = issuePreviewToken(root).token;

afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true });
    rmSync(join(dirname(root), 'secret-preview-test.txt'), { force: true });
  } catch {
    /* best-effort */
  }
});

const authHeader = (): Record<string, string> => {
  const t = getAuthToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
};

describe('预览令牌 —— 签发 / 校验', () => {
  test('往返：签发的令牌能解回同一个 root', () => {
    const issued = issuePreviewToken(root);
    expect(verifyPreviewToken(issued.token)).toEqual({ root });
    expect(issued.expiresAt).toBeGreaterThan(Date.now());
  });

  test('⭐ 改一个字符 ⇒ 校验失败（签名不可伪造）', () => {
    const { token: t } = issuePreviewToken(root);
    const tampered = t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A');
    expect(verifyPreviewToken(tampered)).toBeNull();
  });

  test('⭐ 过期 ⇒ 校验失败', () => {
    const { token: t } = issuePreviewToken(root, Date.now() - PREVIEW_SESSION_TTL_MS - 1_000);
    expect(verifyPreviewToken(t)).toBeNull();
  });

  test('签名里**不含**明文 root（payload 是 base64，但签名覆盖它）', () => {
    const { token: t } = issuePreviewToken(root);
    // 改 payload 但保留原签名 ⇒ 必须失败
    const [payload, sig] = [t.slice(0, t.lastIndexOf('.')), t.slice(t.lastIndexOf('.') + 1)];
    const forgedPayload = Buffer.from(JSON.stringify({ r: '/tmp', e: Date.now() + 99999 }), 'utf-8').toString('base64url');
    expect(verifyPreviewToken(`${forgedPayload}.${sig}`)).toBeNull();
    expect(payload.length).toBeGreaterThan(0);
  });
});

describe('resolvePreviewPath —— 唯一的安全边界', () => {
  test('root 内的文件 ⇒ 允许', () => {
    const r = resolvePreviewPath(root, 'index.html');
    expect(r.ok).toBe(true);
  });

  test('嵌套 + 中文/空格文件名 ⇒ 允许', () => {
    const r = resolvePreviewPath(root, 'sub/a b 中文.png');
    expect(r.ok).toBe(true);
  });

  test('⭐⭐ `..` 逃出 root ⇒ 拒绝', () => {
    const r = resolvePreviewPath(root, '../secret-preview-test.txt');
    expect(r).toEqual({ ok: false, reason: 'outside-root' });
  });

  test('⭐⭐ 符号链接指向 root 外 ⇒ 拒绝（realpath 之后比对前缀）', () => {
    const link = join(root, 'escape.link');
    try {
      symlinkSync(join(dirname(root), 'secret-preview-test.txt'), link);
    } catch {
      return; // 平台不支持符号链接 ⇒ 跳过
    }
    expect(resolvePreviewPath(root, 'escape.link')).toEqual({ ok: false, reason: 'outside-root' });
  });

  test('目录 ⇒ 拒绝（不列目录）', () => {
    expect(resolvePreviewPath(root, 'sub')).toEqual({ ok: false, reason: 'not-a-file' });
  });

  test('不存在的文件 ⇒ not-found', () => {
    expect(resolvePreviewPath(root, 'nope.html')).toEqual({ ok: false, reason: 'not-found' });
  });

  test('相对 root ⇒ 拒绝', () => {
    expect(resolvePreviewPath('relative/dir', 'index.html')).toEqual({ ok: false, reason: 'bad-root' });
  });
});

describe('GET /api/preview/<token>/<rel> —— 文件本体', () => {
  test('⭐ HTML ⇒ 200 + 自己的 CSP（含 unsafe-inline，这正是修复点）', async () => {
    const res = await app.request(`/api/preview/${token}/index.html`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("default-src 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toContain('<h1>hi</h1>');
  });

  test('⭐ 非 HTML 资源 ⇒ 按扩展名给 MIME，且**不带** HTML 的 CSP', async () => {
    const res = await app.request(`/api/preview/${token}/sub/${encodeURIComponent('a b 中文.png')}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-security-policy')).toBeNull();
  });

  test('⭐⭐ HTML 预览 ⇒ 注入存储兜底脚本，且**在页面自己的脚本之前**', async () => {
    // 背景：预览 iframe 是 sandbox（无 allow-same-origin）⇒ 文档是**不透明源**
    //      ⇒ `localStorage` 直接抛 SecurityError ⇒ 页面渲染第一行就崩
    //      （2026-12-02 实测：预览里列表永远 0、状态栏停在「正在读取…」）。
    const res = await app.request(`/api/preview/${token}/index.html`);
    const body = await res.text();
    expect(body).toContain(PREVIEW_STORAGE_SHIM_MARKER_ATTR);

    const shimAt = body.indexOf(PREVIEW_STORAGE_SHIM_MARKER_ATTR);
    const pageScriptAt = body.indexOf('document.title="ok"');
    expect(shimAt).toBeGreaterThan(-1);
    expect(shimAt).toBeLessThan(pageScriptAt);
  });

  test('⭐ 预览文件 ⇒ 允许跨源读取（不透明源里的 fetch 否则被 CORS 拦掉）', async () => {
    const html = await app.request(`/api/preview/${token}/index.html`);
    expect(html.headers.get('access-control-allow-origin')).toBe('*');

    const asset = await app.request(`/api/preview/${token}/sub/${encodeURIComponent('a b 中文.png')}`);
    expect(asset.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('⭐⭐ 伪造令牌 ⇒ 403', async () => {
    const res = await app.request(`/api/preview/not-a-token/index.html`);
    expect(res.status).toBe(403);
  });

  test('⭐⭐ 过期令牌 ⇒ 403', async () => {
    const expired = issuePreviewToken(root, Date.now() - PREVIEW_SESSION_TTL_MS - 1_000).token;
    const res = await app.request(`/api/preview/${expired}/index.html`);
    expect(res.status).toBe(403);
  });

  test('⭐⭐ 用 `%2E%2E%2F` 做路径穿越 ⇒ 403（不返回 root 外的文件）', async () => {
    const res = await app.request(`/api/preview/${token}/%2E%2E%2Fsecret-preview-test.txt`);
    expect([403, 404]).toContain(res.status);
    expect(await res.text()).not.toContain('TOP-SECRET');
  });

  test('不存在的文件 ⇒ 404', async () => {
    const res = await app.request(`/api/preview/${token}/missing.html`);
    expect(res.status).toBe(404);
  });
});

describe('POST /api/preview/session —— 签发要鉴权', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.request('/api/preview/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  test('⭐ 已鉴权 ⇒ 200 + token', async () => {
    const res = await post({ root }, authHeader());
    expect(res.status).toBe(200);
    const data = (await res.json()) as { token?: string; expiresAt?: number };
    expect(typeof data.token).toBe('string');
    // 服务端会先 realpath（macOS 的 /var ⇒ /private/var）
    expect(verifyPreviewToken(data.token!)).toEqual({ root: realpathSync(root) });
  });

  test('⭐⭐ 未鉴权 ⇒ 401（令牌不是人人可拿的）', async () => {
    if (!getAuthToken()) return; // 开放模式（没有配置 token）⇒ 这道门不存在
    const res = await post({ root });
    expect(res.status).toBe(401);
  });

  test('相对路径 root ⇒ 400', async () => {
    const res = await post({ root: 'relative/dir' }, authHeader());
    expect(res.status).toBe(400);
  });

  test('不存在的 root ⇒ 400', async () => {
    const res = await post({ root: join(root, 'nope-dir') }, authHeader());
    expect(res.status).toBe(400);
  });
});

describe('预览 CSP 与 MIME 的契约', () => {
  test('CSP 必须放开内联脚本；且不含 allow-same-origin', () => {
    expect(PREVIEW_CSP).toContain("script-src 'self' 'unsafe-inline'");
    expect(PREVIEW_CSP).toContain("connect-src 'self'");
    expect(PREVIEW_CSP).not.toContain('allow-same-origin');
    expect(PREVIEW_CSP).not.toContain("script-src *");
  });

  test('未知扩展名 ⇒ octet-stream（绝不猜成 HTML）', () => {
    expect(mimeForPreviewPath('/a/b.bin')).toBe('application/octet-stream');
    expect(mimeForPreviewPath('/a/b.html')).toContain('text/html');
    expect(mimeForPreviewPath('/a/b.HTML')).toContain('text/html');
  });
});
