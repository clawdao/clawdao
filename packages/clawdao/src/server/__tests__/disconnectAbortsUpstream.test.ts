/**
 * Δ226 —— 钉住「客户端断开 ⇒ 中止上游厂商调用」这条链的**仓库内两跳**。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * 客户端 `client.ts` 有两处注释白纸黑字承诺：
 *   「断连后 sidecar 的 `c.req.raw.signal` 会触发，中止上游 provider 调用」
 *   「`c.req.raw.signal` 会随之触发，把上游那次调用一并中止 —— **三层闭环**」
 * ⛔ 而 `/api/llm/chat` **从未把 signal 传给 `chat()`** ⇒ `opts.signal` 恒为 `undefined`
 * ⇒ pi-ai 的 `...(options?.signal ? {signal} : {})` 拿不到信号
 * ⇒ **用户点「停止」/断网后，厂商那次生成照跑到底，官方网关照计费，
 *   而这段输出一个人都没收到。**
 *
 * ── 注释声称的机制不是文档，是**断言** ───────────────────────────────
 * 与 Δ214 同族：注释里对机制的描述必须能被自己的实验证伪。
 * 本文件就是那个证伪器 —— 注释还在，但它承诺的闭环曾经**根本不存在**。
 *
 * ── 为什么是静态守卫 ────────────────────────────────────────────────
 * `launcher.ts` 的 `main()` 在模块加载时无条件执行，**导入即启动服务**
 * ⇒ 拿不到行为级测试。这与 `idempotencyHeaderSeam.test.ts` 记的是同一件事
 * （给它加 `import.meta.main` 守卫的判错后果是「整个 sidecar 起不来」，
 *  收益不抵风险，**故意不做**）。本守卫只钉**接线形状**，不跑服务。
 *
 * ⭐ **能力边界**：只证明「signal 从请求一路传到了 pi-ai 的调用参数」；
 *   **不**证明 pi-ai 真的会中止 HTTP（那是第三方 dist 的事）、
 *   **不**证明断连一定能被观测到、**不**证明中止后账单一定归零
 *   （厂商可能已对已生成部分计费，那是另一层现实）。
 *
 * 运行：`bun test src/__tests__/disconnectAbortsUpstream.test.ts`（在 agent-server 根目录）
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

// ⭐⭐ 按**契约**找实现（不认文件位置）⇒ 路由搬家时守卫不用改。
import { findRouteSource } from './helpers/find-route-source';
const ROUTE_FILE = findRouteSource("app.post('/api/llm/chat'").abs;
const PI_CHAT = path.resolve(__dirname, '..', 'pi-chat.ts');
const LLM_SSE = path.resolve(__dirname, '..', 'llm-sse.ts');

/** 剥注释（保留行数），否则注释里提到 signal 会造出假命中。 */
function codeOf(file: string): string {
  return readFileSync(file, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** 从 anchor 行起，取到 `});` 收尾的那一段。 */
function blockFrom(code: string, anchor: string, closer: RegExp): string {
  const start = code.indexOf(anchor);
  if (start === -1) return '';
  const rest = code.slice(start);
  const m = closer.exec(rest);
  return m ? rest.slice(0, m.index + m[0].length) : '';
}

describe('Δ226 · 断连会中止上游调用（仓库内两跳）', () => {
  test('防空抽：两个源文件都在，且两处锚点都找得到', () => {
    expect(existsSync(ROUTE_FILE)).toBe(true);
    expect(existsSync(PI_CHAT)).toBe(true);
    const launcher = codeOf(ROUTE_FILE);
    expect(launcher, '找不到 /api/llm/chat 端点').toContain("app.post('/api/llm/chat'");
    // ⭐ 唯一性：锚点出现多次时，守卫会检视到**错误的**调用却照样看起来在工作
    //（第一版就踩了：抽取「到第一个 return c.json( 为止」，而 handler 里有个
    //  提前的 400 校验守卫在 chat({ 之前 ⇒ 根本没走到要看的那段，红得莫名其妙）。
    const count = (launcher.match(/await chat\(\{/g) || []).length;
    expect(
      count,
      `await chat({ 在路由实现文件里出现 ${count} 次（应为 1）—— 锚点不唯一，守卫会检视到错误的调用`,
    ).toBe(1);
  });

  test('第②跳：/api/llm/chat 把请求的 signal 传进 chat()', () => {
    const call = blockFrom(codeOf(ROUTE_FILE), 'await chat({', /\}\);/);
    expect(call.length, '找不到 chat({...}) 调用').toBeGreaterThan(10);
    expect(
      /signal:\s*c\.req\.raw\.signal/.test(call),
      'chat() 的实参里没有 signal: c.req.raw.signal ⇒ 断连不会中止上游，'
        + '用户点了「停止」厂商还在烧 token。',
    ).toBe(true);
  });

  test('第③跳：chat() 把 opts.signal 交给 pi-ai 的 streamSimple', () => {
    const src = codeOf(PI_CHAT);
    const fn = blockFrom(src, 'export async function chat(', /^}/m);
    expect(fn.length, '找不到 chat() 函数体').toBeGreaterThan(50);
    const call = blockFrom(fn, 'apiProvider.streamSimple(', /\}\);/);
    expect(call.length, '找不到 streamSimple 调用').toBeGreaterThan(10);
    expect(
      /signal:\s*opts\.signal/.test(call),
      'chat() 没把 opts.signal 交给 streamSimple ⇒ signal 在这一跳又断了。',
    ).toBe(true);
  });

  test('流式路径：createSseResponse 自己注入断连 signal（它不在调用方字面量里）', () => {
    // ⭐ 为什么单独钉这一条：`/api/llm/chat` 的流式分支是
    //   `createSseResponse(c, {…字段…}, streamChat)` —— 断连信号由 llm-sse.ts
    //   **从 `c.req.raw.signal` 自己取并注入上游 opts**（Δ115 修的），
    //   所以它**不会**出现在调用方的对象字面量里。
    // ⇒ 正因为它不在字面量里，Δ155 那条「两个转发点字段集必须一致」**看不见它**，
    //   删掉那行 = 流式路径静默回归而没有任何测试会红。
    //   本条就是补上这份覆盖（在把 signal 从「字段集一致」里排除之前）。
    const code = codeOf(LLM_SSE);
    expect(
      /c\.req\.raw\.signal/.test(code),
      'llm-sse.ts 不再从 c.req.raw.signal 取断连信号 ⇒ 流式路径没有中止来源',
    ).toBe(true);
    expect(
      /signal:\s*abort\.signal/.test(code),
      'llm-sse.ts 不再把 signal 注入上游 opts ⇒ 流式路径断连不再中止厂商调用（Δ115 的修复被回退）',
    ).toBe(true);
  });
});
