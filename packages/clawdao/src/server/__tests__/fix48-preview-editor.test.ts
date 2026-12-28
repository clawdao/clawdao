/**
 * fix-48 —— 预览会话携带「编辑器脚本」的守卫。
 *
 * ## 这一组用例钉住的真问题
 *
 * 画布编辑器（slide-editor）必须**跑在预览文档里**（它要操作被编辑的 DOM）
 * ⇒ 脚本必须由**预览同源**提供 ⇒ sidecar 得能：
 *   1. 接受前端送上来的编辑器脚本（**只在已鉴权的建会话接口**）；
 *   2. 在返回 HTML 时**注入** `<script data-clawdao-editor="1" …>`；
 *   3. 在 `/api/preview/<token>/__clawdao_editor.js` 提供脚本本体。
 *
 * ## 四条不变式
 *
 * 1. ⭐ **注入发生在「响应」里** ⇒ 磁盘上的源文件**始终是干净的**；
 * 2. ⭐ **注入标签带 `data-clawdao-editor="1"`** ⇒ 宿主导出时能精确剔除
 *    （上游 `exportClean()` 只认 `textContent`，`<script src>` 的正文是空串 ⇒ 会漏）；
 * 3. ⭐ **没带 editor 的会话不受影响** ⇒ 普通预览的响应**逐字不变**；
 * 4. ⭐ **只有已鉴权的建会话接口能带脚本** ⇒ 第三方页面拿不到令牌，
 *    也就无法往别人的预览里注入脚本。
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { app } from '../launcher';
import { getAuthToken } from '../auth';
import {
  EDITOR_SCRIPT_NAME,
  MAX_EDITOR_SCRIPT_BYTES,
  injectEditorScript,
  issuePreviewToken,
  pruneEditorPayloads,
} from '../routes/preview';

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'clawdao-preview-editor-test-'));
  writeFileSync(
    join(root, 'deck.html'),
    '<!doctype html><html><body><div id="deck"><section class="slide bg-deep active">A</section></div></body></html>',
  );
  return root;
}

const root = makeWorkspace();

afterAll(() => {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

const authHeader = (): Record<string, string> => {
  const t = getAuthToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
};

const postSession = (body: unknown) =>
  app.request('/api/preview/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify(body),
  });

describe('预览令牌 —— 每次签发都必须唯一', () => {
  test('⭐⭐ 同一毫秒内签发的两个令牌**必须不同**', () => {
    // ⭐ 为什么：令牌是**能力凭证**，且 fix-48 之后**编辑器脚本按令牌存**
    //   ⇒ 令牌撞车 ⇒ 两次会话互相可见、编辑器载荷互相覆盖
    //   （实测症状：测试随机红 —— 「我明明没带编辑器，却拿到了别人的编辑器脚本」）。
    const now = Date.now();
    const a = issuePreviewToken(root, now).token;
    const b = issuePreviewToken(root, now).token;
    expect(a).not.toBe(b);
  });

  test('⭐ 连签 100 次 ⇒ 100 个不同的令牌', () => {
    const now = Date.now();
    const set = new Set<string>();
    for (let i = 0; i < 100; i += 1) set.add(issuePreviewToken(root, now).token);
    expect(set.size).toBe(100);
  });
});

describe('pruneEditorPayloads —— 过期载荷必须被清掉', () => {
  test('⭐⭐ 过期条目被删、存活条目留下、返回值是删掉几条', () => {
    const store = new Map<string, { script: string; expiresAt: number }>([
      ['live', { script: 'x', expiresAt: 2_000 }],
      ['dead', { script: 'x', expiresAt: 1_000 }],
    ]);
    const removed = pruneEditorPayloads(store, 1_500);
    expect(removed).toBe(1);
    expect(store.has('live')).toBe(true);
    expect(store.has('dead')).toBe(false);
  });

  test('⭐ 没有过期条目 ⇒ 一条都不删', () => {
    const store = new Map<string, { script: string; expiresAt: number }>([
      ['a', { script: 'x', expiresAt: 3_000 }],
    ]);
    expect(pruneEditorPayloads(store, 1_000)).toBe(0);
    expect(store.size).toBe(1);
  });
});

describe('injectEditorScript —— 纯函数', () => {
  test('⭐ 注入到 </body> 之前，且带 data-clawdao-editor 标记', () => {
    const out = injectEditorScript('<html><body><p>x</p></body></html>', 'TOK');
    expect(out).toContain('<p>x</p><script data-clawdao-editor="1"');
    expect(out).toContain('src="/api/preview/TOK/__clawdao_editor.js"');
    expect(out.indexOf('__clawdao_editor.js')).toBeLessThan(out.indexOf('</body>'));
  });

  test('没有 </body> 时追加到末尾（不丢内容）', () => {
    const out = injectEditorScript('<p>x</p>', 'TOK');
    expect(out.startsWith('<p>x</p>')).toBe(true);
    expect(out).toContain('data-clawdao-editor="1"');
  });

  test('⭐ 令牌里的特殊字符被编码（不会拼出坏 URL）', () => {
    const out = injectEditorScript('<body></body>', 'a/b+c');
    expect(out).toContain('/api/preview/a%2Fb%2Bc/__clawdao_editor.js');
  });
});

describe('POST /api/preview/session —— 携带编辑器脚本', () => {
  test('⭐⭐ 带 editor ⇒ 脚本能被取到，且逐字一致', async () => {
    const script = '/* hello */ window.__CLAWDAO_EDITOR_TOKEN = "t1";';
    const res = await postSession({ root, editor: { script } });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };

    const js = await app.request(`/api/preview/${token}/${EDITOR_SCRIPT_NAME}`);
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(await js.text()).toBe(script);
  });

  test('⭐⭐ HTML 响应里被注入脚本标签（源文件本身没被改）', async () => {
    const res = await postSession({ root, editor: { script: 'x' } });
    const { token } = (await res.json()) as { token: string };

    const html = await app.request(`/api/preview/${token}/deck.html`);
    const body = await html.text();
    expect(body).toContain(`data-clawdao-editor="1"`);
    expect(body).toContain(`/api/preview/${token}/${EDITOR_SCRIPT_NAME}`);
    // ⭐ 注入的是**响应**，磁盘上的文件没被动过。
    const onDisk = await Bun.file(join(root, 'deck.html')).text();
    expect(onDisk).not.toContain('data-clawdao-editor');
  });

  test('⭐⭐ 没带 editor ⇒ 普通预览的 HTML **逐字不变**', async () => {
    const res = await postSession({ root });
    const { token } = (await res.json()) as { token: string };

    const html = await app.request(`/api/preview/${token}/deck.html`);
    const body = await html.text();
    expect(body).not.toContain('data-clawdao-editor');
    expect(body).not.toContain(EDITOR_SCRIPT_NAME);
  });

  test('⭐⭐ 没带 editor ⇒ 取编辑器脚本 ⇒ 404（不能凭空拿到脚本）', async () => {
    const res = await postSession({ root });
    const { token } = (await res.json()) as { token: string };
    const js = await app.request(`/api/preview/${token}/${EDITOR_SCRIPT_NAME}`);
    expect(js.status).toBe(404);
  });

  test('⭐⭐ 伪造令牌取编辑器脚本 ⇒ 403', async () => {
    const js = await app.request(`/api/preview/not-a-token/${EDITOR_SCRIPT_NAME}`);
    expect(js.status).toBe(403);
  });

  test('⭐ 脚本超长 ⇒ 413（挡住滥用）', async () => {
    const script = 'x'.repeat(MAX_EDITOR_SCRIPT_BYTES + 1);
    const res = await postSession({ root, editor: { script } });
    expect(res.status).toBe(413);
  });

  test('⭐ editor 不是对象 / script 不是字符串 ⇒ 忽略（不报错）', async () => {
    const res = await postSession({ root, editor: { script: 123 } });
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const js = await app.request(`/api/preview/${token}/${EDITOR_SCRIPT_NAME}`);
    expect(js.status).toBe(404);
  });

  test('⭐⭐ 未鉴权 ⇒ 401（第三方页面不能往预览注入脚本）', async () => {
    if (!getAuthToken()) return; // 开放模式 ⇒ 这道门不存在
    const res = await app.request('/api/preview/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root, editor: { script: 'alert(1)' } }),
    });
    expect(res.status).toBe(401);
  });
});
