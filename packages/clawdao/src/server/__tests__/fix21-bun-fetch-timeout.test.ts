/**
 * v1.0.33 / fix-21 —— ⭐⭐⭐ **Bun 的 360 秒 `fetch` 天花板**守卫。
 *
 * ## 它防的是什么
 *
 * Bun 1.4.2 的客户端 `fetch` 有**两条互相独立**的超时机制：
 *
 * | 机制 | 写法 | 管什么 | 默认 |
 * |---|---|---|---|
 * | **空闲超时**（socket idle） | `fetch(url, { timeout: ms })` | socket 多久没收到字节就砍 | **360 秒**（实测） |
 * | **整体截止**（whole-request） | `fetch(url, { signal: AbortSignal.timeout(ms) })` | 从发起到响应体读完 | 无 |
 *
 * ⚠️⚠️ **两者互不干涉** —— 实测（Bun 1.4.2，服务端延迟 400s）：
 *
 * ```
 * fetch(url)                                          → ❌ 360141ms TimeoutError
 * fetch(url, { signal: AbortSignal.timeout(900_000) }) → ❌ 360134ms TimeoutError  ← ★ signal 压不住！
 * fetch(url, { timeout: 900_000 })                    → ✅ OK after 400005ms
 * ```
 *
 * ⇒ **只加 `AbortSignal.timeout()` 是无效修复**（看着像加了保护，实际 360 秒照砍）。
 * ⇒ **要抬掉 360 秒天花板，只能用 `fetch(url, { timeout: ms })`。**
 *
 * ## 为什么这条会咬人
 *
 * `POST /api/employee/:id/prompt` 要**等整个 agentic 回合跑完**才返回
 * （实测真实回合时长：`101s / 217s / 359s / 468s / 566s`，最长约 9 分钟）
 * ⇒ **359s < 360s 侥幸能过，468s / 566s 必挂** ⇒ 不是「偶发」，是**回合一长就必挂**。
 *
 * 用户实测症状（2026-10-23）：
 * `[tauri/web] Command "pi_gateway_prompt" failed: HTTP 400 — {"error":"...: The operation timed out."}`
 *
 * ## 本守卫的判据
 *
 * 凡是**要等整个 AI 回合**的 `fetch`：
 * 1. **必须**带 `timeout`（否则吃 360s 默认值）；
 * 2. `timeout` 的值 **必须 ≥ 长任务上限**（30 分钟）。
 *
 * ⭐ 并且**显式断言「用了 `signal` 但没给 `timeout`」这种无效写法不存在** ——
 * 因为它**看起来**像加了保护，实际 360 秒照砍（最容易骗过 code review 的形态）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const SIDECAR = resolve(REPO_ROOT, 'packages/clawdao/src/server');

/** 读源码（剥掉注释，免得注释里的示例被当成真代码）。 */
function readSource(rel: string): string {
  return readFileSync(resolve(SIDECAR, rel), 'utf-8');
}

/** 剥掉行注释与块注释。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
}

describe('⭐ Bun 的 360 秒 fetch 天花板（fix-21）', () => {
  it('① sidecar 的自代理 fetch 必须带 timeout —— 否则长回合在 360s 被砍', () => {
    const src = stripComments(readSource('commands/gateway.ts'));
    // 定位 postSelf 里那个 fetch
    const postSelf = src.match(/async function postSelf[\s\S]*?\n}/);
    expect(postSelf, '没找到 postSelf —— 实现搬家了？先确认再去改这条测试').not.toBeNull();
    expect(
      postSelf![0],
      'postSelf 的 fetch 没带 `timeout` ⇒ 会吃 Bun 的 360 秒默认空闲超时 ' +
        '（实测 Bun 1.4.2：signal 压不住它，只有 timeout 能抬）',
    ).toMatch(/timeout:\s*CLAWDAO_HTTP_LONG_TIMEOUT_MS/);
  });

  it('② 长任务上限 ≥ 30 分钟 —— 覆盖实测最长回合 566s 的 3 倍余量', () => {
    const src = readSource('../shared/http-timeout.ts');
    // ⭐ v1.0.33 fix-23：常量从 `30 * 60 * 1000` 改成 `2 * 60 * 60 * 1000`（兜底 2h）
    //   ⇒ **不能**再用固定正则去匹配某个形状 ⇒ 改成「取表达式求值」。
    const m = src.match(/CLAWDAO_HTTP_LONG_TIMEOUT_MS\s*=\s*([0-9\s\*]+);/);
    expect(m, '没找到 CLAWDAO_HTTP_LONG_TIMEOUT_MS 的定义（形状变了？）').not.toBeNull();
    const ms = m![1]
      .split('*')
      .map((part) => Number(part.trim()))
      .reduce((a, b) => a * b, 1);
    expect(
      ms,
      `长任务上限只有 ${ms / 60000} 分钟 —— 实测真实回合已到 33 分钟（fix-23 实测），` +
        '太小 ⇒ 回合一长就必挂',
    ).toBeGreaterThanOrEqual(30 * 60 * 1000);
  });

  it('③ ⭐ 禁止「只加 signal 不加 timeout」这种无效保护', () => {
    // 判据：**长任务路径上**出现 AbortSignal.timeout 却没在同一处给 timeout。
    const src = stripComments(readSource('commands/gateway.ts'));
    const postSelf = src.match(/async function postSelf[\s\S]*?\n}/);
    expect(postSelf).not.toBeNull();
    const body = postSelf![0];
    if (/AbortSignal\.timeout/.test(body)) {
      expect(
        body,
        'postSelf 用了 AbortSignal.timeout 但没给 `timeout` ⇒ ' +
          '这是**无效修复**：实测 Bun 1.4.2 里 signal 压不住 360s 空闲超时',
      ).toMatch(/timeout:\s*CLAWDAO_HTTP_LONG_TIMEOUT_MS/);
    }
  });

  it('④ CLI 的 http 客户端同样要带 timeout（同一个坑的第二处）', () => {
    const src = stripComments(readSource('../cli/http.ts'));
    const request = src.match(/async request<T[\s\S]*?\n  \}/);
    expect(request, '没找到 GatewayClient.request —— 实现搬家了？').not.toBeNull();
    expect(
      request![0],
      'GatewayClient.request 的 fetch 没带 `timeout` ⇒ ' +
        'CLI 侧给 30 分钟预算也没用，仍会在 360s 被 Bun 砍断',
    ).toMatch(/timeout:\s*timeoutMs\s*\?\?\s*this\.timeoutMs/);
  });

  it('⑤ 共享常量被两处都引用（不许各自抄一个魔数）', () => {
    const gateway = stripComments(readSource('commands/gateway.ts'));
    const cli = stripComments(readSource('../cli/http.ts'));
    expect(gateway).toContain('CLAWDAO_HTTP_LONG_TIMEOUT_MS');
    expect(cli).toMatch(/timeout:\s*timeoutMs\s*\?\?\s*this\.timeoutMs/);
  });
});
