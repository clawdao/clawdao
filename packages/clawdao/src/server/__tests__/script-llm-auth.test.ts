/**
 * 进程内脚本回调 `/api/llm/chat` 的鉴权守卫。
 *
 * 真机事故：plan 076 给 LLM 路由补了 authMiddleware，但记忆/整理脚本
 * 用裸 fetch 打本机 gateway ⇒ 401「Missing Authorization header」
 * ⇒ REM 永久 skipped、DREAMS.md 从不写入、Deep 打分门永远不过。
 *
 * 钉住两件事：
 *   1. ScriptRunner 注入内部令牌（且覆盖调用方伪造的同名字段）；
 *   2. 令牌只发给本机 gateway，LLM_PROXY_URL 指向外部时不泄露。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import { runScript } from '../script-runner';
import { getAuthToken } from '../auth';

// ⚠️ v1.0.37 / plan 163 —— `llm-auth.mjs` 是 **.mjs** ⇒ tsc（allowJs: false）
//   读不到它的导出 ⇒ 静态 import 会被判成「没有该导出」。
//   ⇒ 按 plan 080 的**既有约定**（`plan080-skill-path.test.ts`）：在 import 处
//      cast 出真实签名，而不是去改 tsconfig。
const { llmHeaders, resolveLlmEndpoint } = (await import('../scripts/llm-auth.mjs')) as unknown as {
  llmHeaders(input: Record<string, unknown>, endpoint?: string): Record<string, string>;
  resolveLlmEndpoint(): string;
};

const savedTokenEnv = process.env.PI_GATEWAY_TOKEN;
const savedPortEnv = process.env.PORT;
const savedProxyEnv = process.env.LLM_PROXY_URL;

beforeEach(() => {
  process.env.PI_GATEWAY_TOKEN = 'test-gateway-token';
  delete process.env.PORT;
  delete process.env.LLM_PROXY_URL;
});

afterEach(() => {
  if (savedTokenEnv === undefined) delete process.env.PI_GATEWAY_TOKEN;
  else process.env.PI_GATEWAY_TOKEN = savedTokenEnv;
  if (savedPortEnv === undefined) delete process.env.PORT;
  else process.env.PORT = savedPortEnv;
  if (savedProxyEnv === undefined) delete process.env.LLM_PROXY_URL;
  else process.env.LLM_PROXY_URL = savedProxyEnv;
});

describe('llmHeaders', () => {
  test('本机 gateway 带 Bearer 令牌', () => {
    const headers = llmHeaders(
      { __gatewayAuthToken: 'tok-1' },
      'http://127.0.0.1:5291/api/llm/chat',
    );
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers.Authorization).toBe('Bearer tok-1');
  });

  test('外部端点不带令牌，避免泄露 gateway token', () => {
    const headers = llmHeaders(
      { __gatewayAuthToken: 'tok-1' },
      'https://example.com/api/llm/chat',
    );
    expect(headers.Authorization).toBeUndefined();
  });

  test('无注入令牌时不加 Authorization 头', () => {
    expect(llmHeaders({}, 'http://127.0.0.1:5291/api/llm/chat').Authorization).toBeUndefined();
  });
});

describe('resolveLlmEndpoint', () => {
  test('未设 PORT 时回退到生产端口 5291', () => {
    expect(resolveLlmEndpoint()).toBe('http://127.0.0.1:5291/api/llm/chat');
  });

  test('dev 形态注入 PORT=5292 时端点跟随到 5292', () => {
    process.env.PORT = '5292';
    expect(resolveLlmEndpoint()).toBe('http://127.0.0.1:5292/api/llm/chat');
  });

  test('LLM_PROXY_URL 显式指定时优先（外部端点）', () => {
    process.env.PORT = '5292';
    process.env.LLM_PROXY_URL = 'https://llm.example.com/v1/chat';
    expect(resolveLlmEndpoint()).toBe('https://llm.example.com/v1/chat');
  });
});

describe('runScript 注入', () => {
  const originalFetch = globalThis.fetch;
  let capturedHeaders: Record<string, string> | null = null;
  let capturedBody: Record<string, unknown> | null = null;

  beforeEach(() => {
    capturedHeaders = null;
    capturedBody = null;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      try { capturedBody = JSON.parse(String(init?.body ?? '{}')); } catch { capturedBody = null; }
      return {
        ok: true,
        json: async () => ({ text: '{"themes":[],"scores":{},"diary":null}' }),
      } as Response;
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('dreaming-reflect 调用 LLM 时带上 gateway 令牌', async () => {
    const result = await runScript('dreaming-reflect', {
      date: '2026-11-29',
      provider: 'test',
      model: 'test-model',
      apiKey: 'test-key',
      candidates: [{ memoryId: 'm1', snippet: 'a durable fact', recallCount: 3 }],
    });

    expect(result.success).toBe(true);
    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.Authorization).toBe(`Bearer ${getAuthToken()}`);
  });

  test('调用方伪造的同名字段被服务端令牌覆盖', async () => {
    await runScript('dreaming-reflect', {
      __gatewayAuthToken: 'forged',
      date: '2026-11-29',
      provider: 'test',
      model: 'test-model',
      apiKey: 'test-key',
      candidates: [{ memoryId: 'm1', snippet: 'a durable fact', recallCount: 3 }],
    });

    expect(capturedHeaders!.Authorization).toBe('Bearer test-gateway-token');
  });

  test('六个脚本都把 baseUrl/api 透传给 /api/llm/chat（ollama 回归）', async () => {
    const baseInput = {
      provider: 'ollama (local)',
      model: 'qwen2.5',
      apiKey: 'k',
      baseUrl: 'http://127.0.0.1:11434/v1',
      api: 'openai-completions',
    };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['daily-consolidate', { memories: [{ id: 'm1', content: 'fact' }] }],
      ['memory-extract', { sessionId: 's1', messages: [{ role: 'user', content: 'hi' }] }],
      ['dreaming-reflect', { date: '2026-11-29', candidates: [{ memoryId: 'm1', snippet: 'fact', recallCount: 3 }] }],
      ['dreaming-promote', { memories: [{ id: 'm1', content: 'fact' }] }],
      // v1.0.38 / plan 166 W2-6 —— 第 5 个脚本：空间 L4 整理
      ['space-ai-organize', { files: [{ path: 'a.md', title: 'A', summary: 's', readOnly: false }] }],
      // v1.0.38 / plan 166 W2-3 —— 第 6 个脚本：空间 L2 轻量分类
      ['space-ai-classify', { files: [{ path: 'a.md', title: 'A', excerpt: 'x' }] }],
    ];
    for (const [name, extra] of cases) {
      capturedBody = null;
      const res = await runScript(name, { ...baseInput, ...extra });
      expect(res.success).toBe(true);
      // ⚠️ v1.0.37 / plan 163 —— `capturedBody` 的真实赋值发生在 fetch stub 的**回调**里
      //   ⇒ TS 的控制流分析看不见 ⇒ 此刻它仍被窄化成 `null`
      //   ⇒ `capturedBody?.baseUrl` 会落到 `never` 上报错。
      //   ⇒ 显式拓宽回声明类型（运行时行为不变，只修类型口径）。
      const body = capturedBody as Record<string, unknown> | null;
      expect(body?.baseUrl).toBe('http://127.0.0.1:11434/v1');
      expect(body?.api).toBe('openai-completions');
    }
  });
});
