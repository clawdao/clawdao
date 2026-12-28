/**
 * v1.0.33 / fix-23 —— ⭐⭐⭐ **长回合的心跳保活**守卫。
 *
 * ## 它防的是什么（用户实测，2026-10-23）
 *
 * ```
 * 处理失败: [tauri/web] Command "gateway_prompt" failed: HTTP 400 — {"error":"gateway_prompt: request failed: The operation timed out."}
 * ```
 *
 * 回合跑到一半（截图里 19:56:11 还在跑 bash）⇒ **不是模型卡住，是请求被砍**。
 *
 * ## 根因（实测，不是推断）
 *
 * Bun 1.4.2 的客户端 `fetch` 的 `timeout` 是**空闲超时**（socket 多久没收到字节就砍）：
 *
 * ```
 * 服务端 20s 不发任何字节 + timeout: 5s          ⇒ ❌ TimeoutError
 * 服务端每 2s 发 1 个字节（共 20s）+ timeout: 5s ⇒ ✅ 20s 全程正常返回
 * ```
 *
 * ⇒ **只要响应体持续有字节，空闲预算就永远用不掉**。
 *
 * 而 `POST /api/employee/:id/prompt` 的响应体**在整个回合期间一个字节都不写**
 * ⇒ 调用方的 socket **必然全程空闲** ⇒ **必然**在 `timeout` 处被砍
 * （fix-21 把它从 360s 抬到 30min ⇒ 只是把悬崖从 6 分钟挪到 30 分钟）。
 *
 * ## 修法
 *
 * 回合进行中**持续往响应体写心跳字节** ⇒ socket 永不空闲 ⇒ 空闲超时永不触发
 * ⇒ **回合时长不再被任何魔法数字限制**（见 `src/server/http-keepalive.ts`）。
 *
 * ## ⭐⭐⭐ 本守卫为什么**自带对照组**
 *
 * 「量具只证明它声称的那件事」——
 * 如果只有「带心跳 ⇒ 成功」这一条，那么**在心跳根本没生效**的代码上它也可能绿
 * （Bun 的空闲超时**执行粒度约 8 秒**，比回合短 ⇒ 压根不会触发超时）。
 *
 * ⇒ 每一条行为断言都配一个**对照组**（同一份 handler，去掉心跳）：
 * 对照组**必须失败** ⇒ 才证明这条守卫真的抓得住这个 bug。
 */

import { describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';

import { withKeepalive } from '../http-keepalive';
import { findRouteSource } from './helpers/find-route-source';
import { getAuthToken } from '../auth';

const SIDECAR = resolve(import.meta.dir, '..');

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * ⭐ **对照组同款**的两个路由：同一个 handler，一个带心跳一个不带。
 *
 * 形状刻意与 `routes/employee.ts` 的真实实现一致（`withKeepalive` → 流式 Response）。
 */
function buildReplicaApp(handlerMs: number, intervalMs: number): Hono {
  const app = new Hono();

  // ✅ 修复后的形态：慢通道 ⇒ chunked 流 + 心跳字节。
  app.get('/keepalive', async (c) => {
    const run = (async () => {
      await delay(handlerMs);
      return { success: true, reply: 'done' };
    })();
    const outcome = await withKeepalive(run, { intervalMs });
    if (outcome.kind === 'streaming') {
      return new Response(outcome.stream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return c.json(outcome.value);
  });

  // ❌ 修复前的形态（对照组）：回合期间**一个字节都不写**。
  app.get('/plain', async (c) => {
    await delay(handlerMs);
    return c.json({ success: true, reply: 'done' });
  });

  return app;
}

function serve(app: Hono): { url: string; stop: () => void } {
  const server = Bun.serve({ port: 0, fetch: (req) => app.fetch(req) });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

describe('fix-23 · 长回合的心跳保活', () => {
  test('① 机制级：带心跳 ⇒ 首字节在任务结束前就到达；无心跳 ⇒ 必然等到任务结束（对照组）', async () => {
    const handlerMs = 1500;
    const app = buildReplicaApp(handlerMs, 200);
    const { url, stop } = serve(app);
    try {
      // ── 带心跳 ──
      const t1 = Date.now();
      const res1 = await fetch(`${url}/keepalive`);
      const reader1 = res1.body!.getReader();
      const first1 = await reader1.read();
      const elapsed1 = Date.now() - t1;
      await reader1.cancel().catch(() => {});
      expect(first1.done, 'keepalive 路由：第一个 chunk 不该是「流已结束」').toBe(false);
      expect(
        elapsed1,
        `带心跳却在 ${elapsed1}ms 才收到第一个字节（任务要 ${handlerMs}ms）⇒ 心跳没生效`,
      ).toBeLessThan(handlerMs / 2);

      // ── 对照组：没有心跳 ──
      const t2 = Date.now();
      const res2 = await fetch(`${url}/plain`);
      const reader2 = res2.body!.getReader();
      const first2 = await reader2.read();
      const elapsed2 = Date.now() - t2;
      await reader2.cancel().catch(() => {});
      expect(first2.done).toBe(false);
      expect(
        elapsed2,
        `对照组失效：不带心跳时第一个字节 ${elapsed2}ms 就到了（任务 ${handlerMs}ms）` +
          '⇒ 说明 Bun 的行为变了，这条守卫不再抓得住 bug',
      ).toBeGreaterThanOrEqual(handlerMs / 2);
    } finally {
      stop();
    }
  });

  test(
    '② ⭐ 产品级（真实 Bun 空闲超时）：带心跳扛过 12s 回合；无心跳必被砍（对照组）',
    async () => {
      // ⚠️ 回合必须**长于 Bun 空闲超时的执行粒度**（实测约 8 秒）
      //   ⇒ 否则「不超时」根本不是因为心跳，而是因为超时压根没触发。
      const handlerMs = 12_000;
      const app = buildReplicaApp(handlerMs, 200);
      const { url, stop } = serve(app);
      try {
        const [keep, plain] = await Promise.allSettled([
          fetch(`${url}/keepalive`, { timeout: 1000 } as RequestInit & { timeout: number }).then(
            async (r) => ({ status: r.status, body: await r.text() }),
          ),
          fetch(`${url}/plain`, { timeout: 1000 } as RequestInit & { timeout: number }).then(
            async (r) => ({ status: r.status, body: await r.text() }),
          ),
        ]);

        expect(
          keep.status,
          '带心跳 ⇒ 空闲预算 1s 也必须扛过 12s 的回合（用户实测：30 分钟的回合全丢）',
        ).toBe('fulfilled');
        if (keep.status === 'fulfilled') {
          // 心跳字节是空格 ⇒ 前导空白 ⇒ `JSON.parse` 仍能解析（消费方零改动的关键）
          expect(JSON.parse(keep.value.body)).toEqual({ success: true, reply: 'done' });
        }

        expect(
          plain.status,
          '对照组失效：不带心跳居然没被空闲超时砍 ⇒ 这条守卫抓不住 bug 了',
        ).toBe('rejected');
        if (plain.status === 'rejected') {
          const reason = plain.reason as { message?: string };
          expect(
            String(reason?.message ?? ''),
            '对照组应该以「The operation timed out.」失败（那是 Bun 空闲超时的原文）',
          ).toMatch(/timed out/i);
        }
      } finally {
        stop();
      }
    },
    40_000,
  );

  test('③ ⭐ 真端点：慢回合时返回**流式**响应，首字节早于任务结束（心跳真的接上了）', async () => {
    // ⭐ 打桩 `promptEmployee`（真实 pi-runtime 只 import 了类型 ⇒ 不影响 ws-bus）。
    //   ⚠️ 打桩是**全局**的 ⇒ 必须在 finally 里还原，否则会污染同进程的后续测试文件。
    const realPiRuntime = await import('../pi-runtime');
    process.env.CLAWDAO_KEEPALIVE_INTERVAL_MS = '100';
    mock.module('../pi-runtime', () => ({
      employeeIdToSessionKey: (id: string) => `clawdao:${id}`,
      getEmployeeEntry: () => undefined,
      promptEmployee: async () => {
        await delay(800);
        return { success: true, sessionKey: 's', employeeId: 'e', reply: 'done' };
      },
    }));
    try {
      const { registerEmployeeRoutes } = await import('../routes/employee');
      const app = new Hono();
      registerEmployeeRoutes(app);
      const { url, stop } = serve(app);
      try {
        const token = getAuthToken();
        const t0 = Date.now();
        const res = await fetch(`${url}/api/employee/test-employee/prompt`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ prompt: 'hi' }),
        });

        // ⚠️⚠️ **先读第一块，再谈别的** ——
        //   断言消息里写 `await res.clone().text()` 会**提前把整个 body 读完**
        //   （模板字符串是急求值的）⇒ 首字节的计时会从「响应结束之后」开始算
        //   ⇒ 明明心跳正常也会测成「首字节迟到」。
        //   （本守卫第一版就踩了这个 ⇒ 差点把好代码判成坏代码。）
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        const first = await reader.read();
        const elapsed = Date.now() - t0;
        expect(first.done, '真端点：第一个 chunk 不该是「流已结束」').toBe(false);
        expect(
          elapsed,
          `真端点的首字节 ${elapsed}ms 才到（任务 800ms）⇒ 心跳没接到真实路由上`,
        ).toBeLessThan(500);
        expect(res.status).toBe(200);

        // 读完剩余部分 ⇒ 最终 body 必须是可解析的 JSON（心跳字节是空格 ⇒ 前导空白无害）
        let text = decoder.decode(first.value);
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          text += decoder.decode(chunk.value);
        }
        expect(JSON.parse(text)).toMatchObject({ success: true, reply: 'done' });
      } finally {
        stop();
      }
    } finally {
      mock.module('../pi-runtime', () => realPiRuntime);
      delete process.env.CLAWDAO_KEEPALIVE_INTERVAL_MS;
    }
  });

  test('④ 契约：真路由必须接上心跳 helper（按契约找实现，不认文件位置）', () => {
    const route = findRouteSource("app.post('/api/employee/:id/prompt'");
    // ⚠️ 用**布尔断言**而不是 `toContain(整份源码)` ⇒ 失败时只打这一行，
    //   不会把整个路由文件 dump 出来（那种输出没人看得下去）。
    expect(
      route.src.includes('withKeepalive'),
      '路由实现里找不到 withKeepalive ⇒ 慢回合仍然是「零字节」⇒ 必然被空闲超时砍',
    ).toBe(true);
    expect(
      /new Response\(\s*outcome\.stream/.test(route.src),
      '路由必须把心跳流**真的返回出去**（new Response(stream)）⇒ 否则心跳写进了黑洞',
    ).toBe(true);
  });

  test('⑤ 兜底与 CLI：空闲兜底、整体截止、消费方的失败判定三件事都要在', () => {
    const read = (rel: string) => readFileSync(resolve(SIDECAR, rel), 'utf-8');

    // ① postSelf 必须带 `timeout`（空闲兜底；心跳失效时的唯一防线）
    const gateway = read('commands/gateway.ts');
    const postSelf = gateway.match(/async function postSelf[\s\S]*?\n}/);
    expect(postSelf, '没找到 postSelf —— 实现搬家了？').not.toBeNull();
    expect(postSelf![0], 'postSelf 的 fetch 没带 `timeout` ⇒ 会吃 Bun 的 360 秒默认空闲超时').toMatch(
      /timeout:\s*CLAWDAO_HTTP_LONG_TIMEOUT_MS/,
    );

    // ② 长任务的**整体截止**必须存在且 ≥ 2h
    //    （⚠️ 与空闲上限是**两套**机制：AbortController 压不住空闲超时，心跳也压不住整体截止）
    const timeouts = read('../shared/http-timeout.ts');
    const m = timeouts.match(/CLAWDAO_HTTP_LONG_DEADLINE_MS\s*=\s*([0-9\s\*]+);/);
    expect(m, '没找到 CLAWDAO_HTTP_LONG_DEADLINE_MS（长任务的整体截止）').not.toBeNull();
    const deadlineMs = m![1]
      .split('*')
      .map((part) => Number(part.trim()))
      .reduce((a, b) => a * b, 1);
    expect(
      deadlineMs,
      `长任务整体截止只有 ${deadlineMs / 3600000} 小时 —— 实测回合已到 33 分钟（fix-23）`,
    ).toBeGreaterThanOrEqual(2 * 60 * 60 * 1000);

    // ③ CLI 必须用这个整体截止（原来写死 30 分钟 ⇒ 30 分钟后照样被砍）
    const agent = read('../cli/commands/agent.ts');
    expect(agent, 'CLI 的 agent 命令没用长任务整体截止').toContain('CLAWDAO_HTTP_LONG_DEADLINE_MS');
    expect(agent, 'CLI 里还留着写死的 30 分钟 ⇒ 30 分钟后照样被砍').not.toMatch(
      /timeoutMs:\s*30\s*\*\s*60\s*\*\s*1000/,
    );

    // ④ ⭐ CLI 必须判 `success:false` —— 慢通道的失败是 **200**，不是 500
    //    ⇒ `client.post()` 只在 `status >= 400` 才抛 ⇒ 不补这条 ⇒ **失败被当成成功**。
    expect(
      agent,
      'CLI 没判 `result.success === false` ⇒ 慢通道的失败会静默当成成功（退出码 0）',
    ).toMatch(/result\??\.success\s*===\s*false/);
  });
});
