/**
 * `__tests__/upload-route.test.ts` —— v1.0.34 / plan 105 W6
 *
 * ## 守卫清单
 *
 * | # | 量什么 | 为什么 |
 * |---|---|---|
 * | G1 | 落盘**真的写到磁盘**，且内容与 data URL 逐字一致 | 功能本体 |
 * | G2 | 越界（`../`）被拒，**文件没被创建** | 越界防护是安全边界 |
 * | G3 | `root` 不存在 ⇒ 400 + 人话错误 | 与既有 `save_data_url_file` 语义一致 |
 * | G4 | 非 base64 的 data URL 被拒 | 不静默写出垃圾文件 |
 * | G5 | 缺字段 ⇒ 400 | — |
 * | G6 | **Rust 侧路径常量**与 sidecar 侧**逐字一致** | 跨语言契约，漂了就 404 |
 * | G7 | 桌面端 FE 落盘**优先走 IPC**（不是 HTTP） | 修法的本体：不挤连接池 |
 * | G8 | IPC 不可用 ⇒ **回落 HTTP**（功能不消失） | 老桌面端 / web 形态仍可用 |
 *
 * Run: `bun test src/server/__tests__/upload-route.test.ts` from `packages/clawdao`.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Hono } from 'hono';
import { registerUploadRoutes, UPLOAD_DATA_URL_FILE_PATH } from '../routes/uploads';
import { getAuthToken } from '../auth';
import { readFileSync as readTextFile } from 'fs';

/**
 * ⭐ 请求头（带鉴权）。
 *
 * `authMiddleware` 在**没有**配置 token 时放行（开发模式），但本机装了
 * sidecar ⇒ `~/.clawdao/agent-server.token` 存在 ⇒ token 非空 ⇒ 401。
 * ⇒ 有 token 就带上，没有也不带（两种环境都能跑）。
 * （与 `always-approve-realtime.test.ts` 同款做法。）
 */
function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

// ⭐ `packages/clawdao/src/server/__tests__/` → 上溯 5 级到**仓库根**
//   （__tests__ → server → clawdao → packages → clawdao(仓库根)）
const REPO_ROOT = join(import.meta.dir, '..', '..', '..', '..', '..');

/** 一个最小 data URL（内容 = 'hello'）。 */
const HELLO_DATA_URL = 'data:text/plain;base64,aGVsbG8=';

function makeApp(): Hono {
  const app = new Hono();
  registerUploadRoutes(app);
  return app;
}

describe('upload route · 基本行为', () => {
  test('G1: 落盘成功，文件内容与 data URL 逐字一致', async () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-upload-'));
    try {
      const app = makeApp();
      const res = await app.request(UPLOAD_DATA_URL_FILE_PATH, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root,
          path: '.clawdao-uploads/x.txt',
          dataUrl: HELLO_DATA_URL,
        }),
      });
      expect(res.status).toBe(200);
      const target = join(root, '.clawdao-uploads', 'x.txt');
      expect(existsSync(target)).toBe(true);
      expect(readFileSync(target, 'utf-8')).toBe('hello');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('G2: 越界（../）被拒，且文件没被创建', async () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-upload-'));
    const outside = mkdtempSync(join(tmpdir(), 'clawdao-outside-'));
    try {
      const app = makeApp();
      const res = await app.request(UPLOAD_DATA_URL_FILE_PATH, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root,
          path: `../${outside.split('/').pop()}/escape.txt`,
          dataUrl: HELLO_DATA_URL,
        }),
      });
      expect(res.status).toBe(400);
      // ⭐ 关键：文件**必须没被创建**（不能只报错却照样写出去）。
      expect(existsSync(join(outside, 'escape.txt'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('G3: root 不存在 ⇒ 400 + 人话错误', async () => {
    const app = makeApp();
    const res = await app.request(UPLOAD_DATA_URL_FILE_PATH, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        root: '/definitely/not/here/clawdao',
        path: 'a.txt',
        dataUrl: HELLO_DATA_URL,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('Invalid root directory');
  });

  test('G4: 非 base64 的 data URL 被拒', async () => {
    const root = mkdtempSync(join(tmpdir(), 'clawdao-upload-'));
    try {
      const app = makeApp();
      const res = await app.request(UPLOAD_DATA_URL_FILE_PATH, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ root, path: 'a.txt', dataUrl: 'data:text/plain,hello' }),
      });
      expect(res.status).toBe(400);
      expect(existsSync(join(root, 'a.txt'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('G5: 缺字段 ⇒ 400', async () => {
    const app = makeApp();
    for (const body of [
      { path: 'a.txt', dataUrl: HELLO_DATA_URL },
      { root: '/tmp', dataUrl: HELLO_DATA_URL },
      { root: '/tmp', path: 'a.txt' },
    ]) {
      const res = await app.request(UPLOAD_DATA_URL_FILE_PATH, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
  });
});

describe('upload route · 跨语言契约', () => {
  test('G6: Rust 侧 UPLOAD_PATH 与 sidecar 侧路径常量逐字一致', () => {
    const rust = readTextFile(
      join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'src', 'commands', 'gateway.rs'),
      'utf-8',
    );
    // ⭐ 两侧的字面量必须一致 ⇒ 漂了就 404（而且 404 极难联想到白名单）。
    expect(rust).toContain(`pub const UPLOAD_PATH: &str = "${UPLOAD_DATA_URL_FILE_PATH}"`);
  });
});

describe('upload route · 桌面端 FE 走 IPC（G7 / G8 · 源码级 · 剥注释）', () => {
  const FE_SRC = join(
    REPO_ROOT,
    'packages', 'web', 'src', 'services', 'chat', 'attachmentPrompt.ts',
  );

  test('G7: 落盘**优先**走 invokeNative("gateway_upload_file")', () => {
    const src = readTextFile(FE_SRC, 'utf-8');
    // ⭐ 先剥注释（fix-39 M5 的教训：源码级判据必须先剥注释）
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    expect(stripped.length).toBeGreaterThan(500); // 防空抽
    expect(stripped).toContain('gateway_upload_file');
    expect(stripped).toMatch(/invokeNative\s*<\s*string\s*>\s*\(\s*['"]gateway_upload_file['"]/);

    // ⭐⭐ **必须断言「被调用」，不只是「存在」**。
    //
    // 变异验证的教训（fix-39 M5 的同族坑）：只判 `invokeNative('gateway_upload_file')`
    // 这个**字符串出现过**，那么把调用换成 `const savedViaIpc = false;`（IPC 形同虚设）
    // 守卫**照样绿** ⇒ 恒绿的守卫等于没有守卫。
    //
    // ⇒ 这里断言**调用点确实在落盘路径上**：
    //   ① 调用的返回值必须被**用来决定**走哪条路（不是丢弃）；
    //   ② IPC 的结果必须**参与**分支判断。
    expect(stripped).toMatch(/const\s+savedViaIpc\s*=\s*await\s+saveDataUrlFileViaIpc\s*\(/);
    expect(stripped).toMatch(/if\s*\(\s*!savedViaIpc\s*\)/);
  });

  test('G8: IPC 不可用 ⇒ 回落 HTTP（功能不消失）', () => {
    const src = readTextFile(FE_SRC, 'utf-8');
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|\s)\/\/.*$/gm, '$1');
    // HTTP 回落路径必须还在
    expect(stripped).toContain('save_data_url_file');
    // 且必须是「IPC 失败 ⇒ 走 HTTP」的**条件结构**（不是二选一的硬替换）
    expect(stripped).toMatch(/if\s*\(\s*!savedViaIpc\s*\)/);
  });
});
