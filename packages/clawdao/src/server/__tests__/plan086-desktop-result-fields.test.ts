/**
 * __tests__/plan086-desktop-result-fields.test.ts —— v1.0.34 / plan 086
 *
 * ## 这条守卫在防什么（084 §3 #7）
 *
 * 桌面端回填 `/api/desktop-command/result` 时，路由**手抄**了 4 个字段
 * `{ ok, id, name, error }`，而 `DesktopCommandResult` 有 **8** 个
 * ⇒ `errorCode` / `method` / `path` / `manualDownloadUrl` **全被静默丢掉**
 * ⇒ `install_app` 的两个错误分支（`NOT_APPROVED` / `TARGET_NOT_ALLOWED`）
 *   **永远不命中**，安装方式文案恒为「下载源码包」。
 *
 * ⚠️ 这是典型的「**静默丢信息**」缺陷：没有异常、没有日志，
 *   只有一句不准确的文案 —— 靠人眼几乎不可能发现。
 *
 * ## 守卫三层
 *
 *   G1 字段集的**唯一真相源**（常量 == 类型 == 路由用法）；
 *   G2 **行为级**端到端：真 POST 路由 → 真 resolve 那个挂起的 Promise
 *      ⇒ 每个字段都到了，未知字段被丢弃（白名单，不是 `...rest`）；
 *   G3 `install_app` 的错误分支 / 安装方式文案**可达**（喂 `errorCode` /
 *      `method` ⇒ 输出必须相应变化；`method` 缺失时**不许**猜「下载源码包」）。
 *
 * 静态扫描**先剥注释再匹配**（本仓在同坑栽过三次）。
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import {
  DESKTOP_COMMAND_RESULT_FIELDS,
  normalizeDesktopCommandResult,
  requestDesktopCommand,
} from '../extensions/desktop-command';
import {
  __resetInstallAppImpl,
  __setInstallAppImpl,
  describeInstallMethod,
} from '../extensions/install-app';
import installAppExtension from '../extensions/install-app';
import { registerApprovalRoutes } from '../routes/approval';
import { getAuthToken } from '../auth';
import { busSubscribe, _resetBusForTests } from '../ws-bus';
import { stripComments } from './helpers/strip-comments';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROUTE_SRC = join(HERE, '..', 'routes', 'approval.ts');

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/* ───────────────────────── G1 · 唯一真相源 ───────────────────────── */

describe('G1 —— 回执字段集是**唯一**真相源', () => {
  test('⭐ 字段清单被冻结成字面量（加/删字段必须同时改这里与类型）', () => {
    // ⚠️ 故意写成**字面量**、不 import：这样「从常量里删一个字段」
    //   （= ABAB 变异 M1）会让本断言**转红**，而不是跟着常量一起漂。
    expect([...DESKTOP_COMMAND_RESULT_FIELDS]).toEqual([
      'ok',
      'id',
      'name',
      'error',
      'path',
      'method',
      'errorCode',
      'manualDownloadUrl',
      // ⭐ 2026-11-30 记忆/梦境审计修复 —— memory_search 往返的结构化结果
      //   （JSON 字符串；白名单只收 string ⇒ 复杂载荷序列化后走这里）。
      'data',
    ]);
  });

  test('⭐⭐ 路由**只**通过 normalizeDesktopCommandResult 构结果（不许手抄字段）', () => {
    const src = stripComments(readFileSync(ROUTE_SRC, 'utf-8'));
    expect(src).toContain('normalizeDesktopCommandResult(body.result)');
    // 旧实现的四种手抄形状一个都不许回来。
    expect(src).not.toContain('ok: body.result.ok !== false');
    expect(src).not.toContain('id: body.result.id');
    expect(src).not.toContain('...body.result');
  });

  test('自证：剥注释真的生效（路由注释里也提到过旧字段形状）', () => {
    const raw = readFileSync(ROUTE_SRC, 'utf-8');
    // 注释里保留了 084 的取证（`{ ok, id, name, error }`）⇒ 若剥注释坏了，
    // 上面的 not.toContain 会**命中注释**而不是代码。
    expect(raw).toContain('ok, id, name, error');
  });
});

/* ───────────────────── G2 · 端到端：字段真的到了 ───────────────────── */

describe('G2 —— 真 POST 回填路由 ⇒ 挂起的 Promise 收到**完整**结果', () => {
  afterEach(() => {
    _resetBusForTests();
  });

  test('⭐⭐⭐ 八个字段逐个送到；未知字段被丢弃（白名单）', async () => {
    _resetBusForTests();
    const TOPIC = 'clawdao:ceo:plan086-e2e';
    const app = new Hono();
    registerApprovalRoutes(app);

    const events: Array<{ kind?: string; payload?: { callId?: string } }> = [];
    const unsub = busSubscribe(TOPIC, (e) => events.push(e as never));
    const pending = requestDesktopCommand(TOPIC, 'install-app-request', {}, 5_000);

    const evt = events.find((e) => e.kind === 'install-app-request');
    const callId = evt?.payload?.callId;
    expect(callId, 'sidecar 没有发 install-app-request（守卫取样失败）').toBeTruthy();

    const res = await app.request('/api/desktop-command/result', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        callId,
        result: {
          ok: true,
          id: 'emp-1',
          name: 'Alex',
          error: 'boom',
          path: '/tmp/app',
          method: 'git',
          errorCode: 'NOT_APPROVED',
          manualDownloadUrl: 'https://example.com/a.zip',
          // ⭐ 2026-11-30 —— memory_search 往返的结构化结果（JSON 字符串）。
          data: '{"results":[],"dreams":[]}',
          // 未知字段：渲染进程塞进来的 ⇒ 必须被白名单丢掉（G-3）。
          injected: 'must-not-survive',
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const settled = (await pending) as unknown as Record<string, unknown>;
    for (const field of DESKTOP_COMMAND_RESULT_FIELDS) {
      expect(settled[field], `字段 ${field} 被回执路由丢掉了`).toBeDefined();
    }
    expect(settled.path).toBe('/tmp/app');
    expect(settled.method).toBe('git');
    expect(settled.errorCode).toBe('NOT_APPROVED');
    expect(settled.manualDownloadUrl).toBe('https://example.com/a.zip');
    expect(settled).not.toHaveProperty('injected');
    unsub();
  });

  test('ok=false 仍然如实传下去（不因缺省逻辑被翻成 true）', async () => {
    _resetBusForTests();
    const TOPIC = 'clawdao:ceo:plan086-e2e-fail';
    const app = new Hono();
    registerApprovalRoutes(app);
    const events: Array<{ kind?: string; payload?: { callId?: string } }> = [];
    const unsub = busSubscribe(TOPIC, (e) => events.push(e as never));
    const pending = requestDesktopCommand(TOPIC, 'install-app-request', {}, 5_000);
    const callId = events.find((e) => e.kind === 'install-app-request')?.payload?.callId;

    await app.request('/api/desktop-command/result', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        callId,
        result: { ok: false, error: '没装 Git', errorCode: 'NO_ARCHIVE_AVAILABLE' },
      }),
    });
    const settled = (await pending) as unknown as Record<string, unknown>;
    expect(settled.ok).toBe(false);
    expect(settled.errorCode).toBe('NO_ARCHIVE_AVAILABLE');
    unsub();
  });

  test('normalize 对畸形输入也不炸（渲染进程可能传任意 JSON）', () => {
    expect(normalizeDesktopCommandResult(null).ok).toBe(true);
    expect(normalizeDesktopCommandResult({ ok: false }).ok).toBe(false);
    // 类型不对 ⇒ 丢掉（不让 number 混进 DesktopCommandResult）
    const r = normalizeDesktopCommandResult({ method: 123, path: {} });
    expect(r.method).toBeUndefined();
    expect(r.path).toBeUndefined();
  });
});

/* ─────────── G3 · install_app 的分支 / 文案**可达**（行为级） ─────────── */

type Registered = { name: string; execute: Function };

function mount(): Registered {
  let captured: Registered | null = null;
  installAppExtension({
    registerTool: (t: Registered) => {
      captured = t;
    },
  } as never);
  if (!captured) throw new Error('扩展没有注册工具');
  return captured;
}

const textOf = (r: unknown): string => {
  const content = (r as { content?: Array<{ text?: string }> })?.content;
  return Array.isArray(content) ? content.map((b) => b?.text ?? '').join('') : '';
};
const isErrorOf = (r: unknown): boolean =>
  (r as { isError?: boolean })?.isError === true ||
  (r as { details?: { error?: boolean } })?.details?.error === true;

async function runInstall(result: Record<string, unknown>): Promise<{
  text: string;
  isError: boolean;
}> {
  const impl = async () => result as never;
  __setInstallAppImpl(impl as never);
  const tool = mount();
  const res = await tool.execute(
    'tc-plan086',
    { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
    undefined,
    undefined,
    { sessionKey: 'clawdao:ceo:test' },
  );
  return { text: textOf(res), isError: isErrorOf(res) };
}

describe('G3 —— install_app 的错误分支 / 安装方式文案不再死路', () => {
  afterEach(() => {
    __resetInstallAppImpl();
  });

  test('⭐ errorCode=NOT_APPROVED ⇒ 「未获授权」（旧实现永远走不到）', async () => {
    const { text, isError } = await runInstall({
      ok: false,
      error: '用户没有批准',
      errorCode: 'NOT_APPROVED',
    });
    expect(isError).toBe(true);
    expect(text).toContain('安装未获授权');
  });

  test('⭐ errorCode=TARGET_NOT_ALLOWED ⇒ 「安装目录不被允许」', async () => {
    const { text, isError } = await runInstall({
      ok: false,
      error: '越界',
      errorCode: 'TARGET_NOT_ALLOWED',
    });
    expect(isError).toBe(true);
    expect(text).toContain('安装目录不被允许');
  });

  test('⭐ method=git ⇒ 文案说「Git 克隆」，不再恒为「下载源码包」', async () => {
    const { text, isError } = await runInstall({
      ok: true,
      path: '/tmp/app',
      method: 'git',
    });
    expect(isError).toBe(false);
    expect(text).toContain('Git 克隆');
    expect(text).toContain('git pull');
    expect(text).not.toContain('下载源码包');
  });

  test('method=archive ⇒ 「下载源码包」', async () => {
    const { text } = await runInstall({ ok: true, path: '/tmp/app', method: 'archive' });
    expect(text).toContain('下载源码包');
  });

  test('method=symlink ⇒ 「软链接」', async () => {
    const { text } = await runInstall({ ok: true, path: '/tmp/app', method: 'symlink' });
    expect(text).toContain('软链接');
  });

  test('⭐⭐ method 缺失 ⇒ **不猜**（不许默认说「下载源码包」）', async () => {
    const { text } = await runInstall({ ok: true, path: '/tmp/app' });
    expect(text).toContain('已完成安装');
    expect(text).not.toContain('下载源码包');
  });

  test('纯函数：四种方式 + 未知值', () => {
    expect(describeInstallMethod('git').how).toBe('Git 克隆');
    expect(describeInstallMethod('archive').how).toBe('下载源码包');
    expect(describeInstallMethod('symlink').how).toBe('软链接');
    expect(describeInstallMethod(undefined).how).toBe('已完成安装');
    expect(describeInstallMethod('whatever').how).toBe('已完成安装');
  });

  test('⭐ 线协议：install-app-request 必须带 timeoutMs（085 W3 的自毁时长来源）', async () => {
    const seen: Array<{ kind?: string; payload?: Record<string, unknown> }> = [];
    const impl = async (_topic: string, kind: string, payload: Record<string, unknown>) => {
      seen.push({ kind, payload });
      return { ok: true, path: '/tmp/app', method: 'git' } as never;
    };
    __setInstallAppImpl(impl as never);
    const tool = mount();
    await tool.execute(
      'tc-plan086-timeout',
      { url: 'https://gitee.com/o/r', targetDir: '/tmp/app' },
      undefined,
      undefined,
      { sessionKey: 'clawdao:ceo:test' },
    );
    const evt = seen.find((s) => s.kind === 'install-app-request');
    expect(evt?.payload?.timeoutMs).toBe(5 * 60 * 1000);
  });
});
