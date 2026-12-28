/**
 * `clawdao agent` 的 CLI 侧守卫（2026-10-22）。
 *
 * ⭐⭐⭐ **本文件守的三个洞，都是「从未被跑过的功能」那一类**：
 *
 * ① **SSE 订阅不带 `?token=` ⇒ 恒 401**
 *    `/api/sse/:topic` **不走 authMiddleware**（EventSource 不能带自定义头）
 *    ⇒ 只认「会话 cookie」或「`?token=` 查询参数」
 *    ⇒ CLI 原来只设了 `Authorization` 头 ⇒ **SSE 永远 401**
 *    ⇒ ⇒ CLI 的流式输出、**审批闸门**、**向用户提问**三条交互回路
 *    ⇒   **一个事件都收不到**
 *    ⇒ ⇒ 表现：工具调用被 headless 规则**自动放行**
 *    ⇒   （日志：`[approval-gate] ... no interactive subscriber — allowing (headless)`）
 *    ⇒ ⇒ **审批闸门在 CLI 里形同虚设** ⇒ A16/A17 实际不成立。
 *
 * ② **CLI 没处理 `session.token_usage` 事件 ⇒ 用量永远是「服务端未返回」**
 *    ⇒ A18 不成立。
 *
 * ③ **跨端形状漂移**：服务端发的是**扁平**结构（不在 `payload` 里），
 *    CLI 若按 `evt.payload` 读 ⇒ 永远读不到。
 *    ⇒ 这里加一条**契约守卫**：直接读**服务端源码**确认它发的字段名，
 *    与 CLI 的解析对齐 ⇒ 服务端改形状时 CI 会红。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { GatewayClient } from '../http';
import { extractUsageFromEvent, sessionTopic } from '../commands/agent';
import { findRouteSource } from '../../server/__tests__/helpers/find-route-source';

describe('⭐⭐ SSE 订阅 URL 必须带 ?token=（否则恒 401，三条交互回路全断）', () => {
  test('① 有 token ⇒ URL 带 ?token=', () => {
    const c = new GatewayClient({ baseUrl: 'http://127.0.0.1:5291', token: 'tok-123' });
    const url = c.sseUrl('clawdao:employee:ceo');
    expect(url).toContain('/api/sse/clawdao%3Aemployee%3Aceo');
    expect(url).toContain('token=tok-123');
  });

  test('② ⭐ token 里的特殊字符要转义（否则 URL 会被截断/改义）', () => {
    const c = new GatewayClient({ baseUrl: 'http://x', token: 'a b&c=d' });
    expect(c.sseUrl('t')).toContain('token=a%20b%26c%3Dd');
  });

  test('③ 没有 token ⇒ 不加 ?token=（开放模式；服务端此时才不校验）', () => {
    const c = new GatewayClient({ baseUrl: 'http://x', token: null });
    expect(c.sseUrl('t')).not.toContain('token=');
  });

  test('④ ⭐ topic 要 URL 编码（topic 里有冒号）', () => {
    const c = new GatewayClient({ baseUrl: 'http://x', token: 't' });
    expect(c.sseUrl(sessionTopic('ceo'))).toContain('clawdao%3Aemployee%3Aceo');
  });
});

describe('⭐⭐ 用量事件解析（A18）', () => {
  test('① ⭐ 服务端的**扁平**形状能解析出用量', () => {
    // ⭐ 这是 pi-runtime.ts 里 busPublish 的**真实形状**（扁平，不在 payload 里）
    const evt = {
      type: 'session.token_usage',
      sessionKey: 'clawdao:employee:ceo',
      promptTokens: 1234,
      completionTokens: 567,
      totalTokens: 1801,
      at: '2026-10-22T00:00:00.000Z',
    };
    const usage = extractUsageFromEvent(evt as never);
    expect(usage).toEqual({ input: 1234, output: 567, total: 1801 });
  });

  test('② 包在 payload 里的形状也能解析（两种形状都认）', () => {
    const evt = {
      type: 'session.token_usage',
      payload: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    };
    expect(extractUsageFromEvent(evt as never)).toEqual({ input: 10, output: 5, total: 15 });
  });

  test('③ ⭐ 缺 totalTokens 时兜底成 input + output（与服务端一致）', () => {
    const evt = { type: 'session.token_usage', promptTokens: 7, completionTokens: 3 };
    expect(extractUsageFromEvent(evt as never)).toEqual({ input: 7, output: 3, total: 10 });
  });

  test('④ 非用量事件 ⇒ 返回 undefined', () => {
    expect(extractUsageFromEvent({ type: 'text', payload: { text: 'hi' } } as never)).toBeUndefined();
  });
});

describe('⭐⭐⭐ 跨端契约：CLI 解析的字段名 == 服务端发布的字段名', () => {
  test('① 服务端源码里 publish 的就是 promptTokens/completionTokens/totalTokens', () => {
    // ⭐ 服务端改了形状 ⇒ 这里会红 ⇒ 提醒同步改 CLI 的解析。
    const src = readFileSync(
      join(import.meta.dir, '..', '..', 'server', 'pi-runtime.ts'),
      'utf-8',
    );
    const idx = src.indexOf("type: 'session.token_usage'");
    expect(idx).toBeGreaterThanOrEqual(0);
    const seg = src.slice(idx, idx + 400);
    expect(seg).toContain('promptTokens');
    expect(seg).toContain('completionTokens');
    expect(seg).toContain('totalTokens');
    // ⭐ 且它**不是**包在 payload 里（扁平）⇒ CLI 不能只读 evt.payload
    expect(seg).not.toContain('payload:');
  });

  test('② ⭐ 服务端的 SSE 端点确实只认 cookie 或 ?token=（CLI 必须走后者）', () => {
    // ⭐⭐ 按**契约**找实现（不认文件位置）⇒ 路由搬家时守卫不用改。
    const src = findRouteSource("app.get('/api/sse/:topic'").src;
    const idx = src.indexOf("app.get('/api/sse/:topic'");
    expect(idx).toBeGreaterThanOrEqual(0);
    const seg = src.slice(idx, idx + 2000);
    expect(seg).toContain("c.req.query('token')");
    // ⭐ SSE 路由**没有**挂 authMiddleware ⇒ 只设 Authorization 头是不够的
    //   （⚠️ 不能用 `not.toContain('authMiddleware')` —— **注释里**也提到这个词）
    //   ⇒ 断言**注册表达式**里没有 auth 中间件参数。
    const registration = seg.slice(0, seg.indexOf('=>'));
    expect(registration).not.toMatch(/,\s*auth\b/);
    expect(registration).toContain("app.get('/api/sse/:topic'");
  });
});
