/**
 * plan 166 W2-3 —— **L2 / L3 脚本契约**守卫（`space-ai-classify.mjs` / `space-ai-organize.mjs`）。
 *
 * ## 它守的是四件事（评审指出的「预算被脚本写死削回去」就是第 1 条）
 *
 * 1. ⭐ **输入预算读 `input.budget`**，不写死：deep 的宽预算（400 字摘要 / 8000 输出 token）
 *    必须真的到达模型；标准档也必须按自己的预算截断。
 * 2. ⭐ **`mode === 'deep'` 换用 `space-ai-deep.skill.md`**（L3 与 L4 只差预算与 skill，
 *    提案白名单仍是同一套）。
 * 3. **没有凭据就跳过**，不去打硬编码端点（`skipped: no-credentials`）。
 * 4. **`usage` 缺失就是 `null`**（不许写 0 冒充）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';

import { runScript } from '../script-runner';

const originalFetch = globalThis.fetch;
const savedTokenEnv = process.env.PI_GATEWAY_TOKEN;
let capturedBody: Record<string, unknown> | null = null;

function stubFetch(text: string): void {
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    try {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
    } catch {
      capturedBody = null;
    }
    return { ok: true, json: async () => ({ text }) } as Response;
  }) as typeof fetch;
}

function systemPrompt(): string {
  const messages = (capturedBody?.messages ?? []) as Array<{ role: string; content: string }>;
  return messages.find((m) => m.role === 'system')?.content ?? '';
}

function userPayload(): { files: Array<Record<string, unknown>> } {
  const messages = (capturedBody?.messages ?? []) as Array<{ role: string; content: string }>;
  const raw = messages.find((m) => m.role === 'user')?.content ?? '{}';
  return JSON.parse(raw) as { files: Array<Record<string, unknown>> };
}

const CREDS = { provider: 'test', model: 'test-model', apiKey: 'k' };

beforeEach(() => {
  capturedBody = null;
  process.env.PI_GATEWAY_TOKEN = 'test-gateway-token';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (savedTokenEnv === undefined) delete process.env.PI_GATEWAY_TOKEN;
  else process.env.PI_GATEWAY_TOKEN = savedTokenEnv;
});

/* ───────────────────────────── L2 分类脚本 ───────────────────────────── */

describe('space-ai-classify 脚本', () => {
  test('① ⭐ 预算原样生效：摘录 / 大纲 / 标签按 budget 截断，maxTokens 跟 budget', async () => {
    stubFetch('{"items":[]}');
    const res = await runScript('space-ai-classify', {
      ...CREDS,
      files: [
        {
          path: 'a.md',
          title: 'A',
          headings: ['h1', 'h2', 'h3', 'h4'],
          tags: ['t1', 't2', 't3'],
          excerpt: 'x'.repeat(500),
        },
      ],
      budget: { maxHeadings: 2, maxTags: 1, excerptChars: 10, maxOutputTokens: 1234 },
    });
    expect(res.success).toBe(true);
    const f = userPayload().files[0];
    expect(String(f.excerpt)).toHaveLength(10);
    expect(f.headings).toEqual(['h1', 'h2']);
    expect(f.tags).toEqual(['t1']);
    expect(capturedBody?.maxTokens).toBe(1234);
    // 系统提示词是 L2 的那份 skill
    expect(systemPrompt()).toContain('空间知识库分类');
  });

  test('② 没预算 ⇒ 用兜底（不炸、不喂全文）', async () => {
    stubFetch('{"items":[]}');
    const res = await runScript('space-ai-classify', {
      ...CREDS,
      files: [{ path: 'a.md', title: 'A', excerpt: 'y'.repeat(900) }],
    });
    expect(res.success).toBe(true);
    expect(String(userPayload().files[0].excerpt)).toHaveLength(400);
  });

  test('③ 没有凭据 ⇒ 跳过，不打任何端点', async () => {
    let called = 0;
    globalThis.fetch = (async () => {
      called++;
      return { ok: true, json: async () => ({ text: '{}' }) } as Response;
    }) as typeof fetch;
    const res = await runScript('space-ai-classify', {
      files: [{ path: 'a.md', title: 'A', excerpt: 'x' }],
    });
    expect(res.success).toBe(true);
    expect(called).toBe(0);
    expect((res.data as { notes?: string }).notes).toBe('skipped: no-credentials');
  });

  test('④ usage 缺失 ⇒ null（不许写 0）；items 原样回传', async () => {
    stubFetch('{"items":[{"path":"a.md","category":"note","summary":"s"}],"notes":"n"}');
    const res = await runScript('space-ai-classify', {
      ...CREDS,
      files: [{ path: 'a.md', title: 'A', excerpt: 'x' }],
    });
    const data = res.data as { items: unknown[]; usage: unknown; notes?: string };
    expect(data.usage).toBeNull();
    expect(data.items).toEqual([{ path: 'a.md', category: 'note', summary: 's' }]);
    expect(data.notes).toBe('n');
  });

  test('⑤ 模型输出不是 JSON ⇒ 回 `error`（渲染侧据此记 failed），不假装成功', async () => {
    stubFetch('抱歉，我无法完成');
    const res = await runScript('space-ai-classify', {
      ...CREDS,
      files: [{ path: 'a.md', title: 'A', excerpt: 'x' }],
    });
    const data = res.data as { items: unknown[]; notes?: string; error?: string };
    expect(data.items).toEqual([]);
    // ⭐ 不再是 `notes`（那会被渲染侧当成「成功 + 0 条」写进运行记录）
    expect(data.error).toBe('unable to parse LLM response');
    expect(data.notes).toBeUndefined();
  });

  test('⑤b ⭐ 串内裸引号（真机 2026-12-06 取证）⇒ 修复后照常解析出 items', async () => {
    // 模型原样输出：中文串里直接写了裸双引号 ⇒ 严格 JSON.parse 必炸
    stubFetch(
      '{"items":[{"path":"a.md","category":"note","summary":"仅"space"标签太宽泛"}],"notes":"n"}',
    );
    const res = await runScript('space-ai-classify', {
      ...CREDS,
      files: [{ path: 'a.md', title: 'A', excerpt: 'x' }],
    });
    const data = res.data as { items: Array<Record<string, unknown>>; error?: string };
    expect(data.error).toBeUndefined();
    expect(data.items).toHaveLength(1);
    expect(data.items[0].path).toBe('a.md');
    expect(data.items[0].category).toBe('note');
    expect(String(data.items[0].summary)).toContain('space');
  });
});

/* ───────────────────────────── L3 深度（复用 organize 脚本） ───────────────────────────── */

describe('space-ai-organize 脚本（L4 标准 / L3 deep）', () => {
  const files = [
    {
      path: 'a.md',
      title: 'A',
      summary: 's'.repeat(500),
      headings: ['h1', 'h2', 'h3'],
      tags: ['t1', 't2'],
      links: ['l1', 'l2', 'l3'],
      rating: null,
      readOnly: false,
    },
  ];

  test('⑥ 标准档：预算按 budget 生效，用 L4 的 skill', async () => {
    stubFetch('{"proposals":[]}');
    const res = await runScript('space-ai-organize', {
      ...CREDS,
      files,
      mode: 'standard',
      budget: {
        summaryChars: 160,
        maxHeadings: 5,
        maxLinks: 8,
        maxTags: 8,
        maxOutputTokens: 4000,
      },
    });
    expect(res.success).toBe(true);
    const f = userPayload().files[0];
    expect(String(f.summary)).toHaveLength(160);
    expect(f.headings).toEqual(['h1', 'h2', 'h3']);
    expect(capturedBody?.maxTokens).toBe(4000);
    expect(systemPrompt()).toContain('空间知识库整理');
    expect(systemPrompt()).not.toContain('深度整理的判断顺序');
  });

  test('⑦ ⭐ deep 档：宽预算真的到达模型，且换用 deep skill', async () => {
    stubFetch('{"proposals":[]}');
    const res = await runScript('space-ai-organize', {
      ...CREDS,
      files,
      mode: 'deep',
      budget: {
        summaryChars: 400,
        maxHeadings: 12,
        maxLinks: 20,
        maxTags: 12,
        maxOutputTokens: 8000,
      },
    });
    expect(res.success).toBe(true);
    const f = userPayload().files[0];
    expect(String(f.summary)).toHaveLength(400);
    expect(capturedBody?.maxTokens).toBe(8000);
    expect(systemPrompt()).toContain('深度整理的判断顺序');
    // 提案白名单仍是同一套（deep 不许自己发明 kind）
    expect(systemPrompt()).toContain('create-topic-page');
  });

  test('⑧ 没预算 ⇒ 兜底标准档（不炸）', async () => {
    stubFetch('{"proposals":[]}');
    const res = await runScript('space-ai-organize', { ...CREDS, files });
    expect(res.success).toBe(true);
    expect(String(userPayload().files[0].summary)).toHaveLength(160);
    expect(capturedBody?.maxTokens).toBe(4000);
  });

  test('⑨ ⭐ 串内裸引号（真机取证）⇒ 修复后照常拿到提案，不再零提案', async () => {
    stubFetch(
      '{"proposals":[{"kind":"add-tags","title":"补标签","reason":"仅"space"标签太宽泛","files":["a.md"],"payload":{"tags":["火箭"]}}]}',
    );
    const res = await runScript('space-ai-organize', { ...CREDS, files });
    const data = res.data as { proposals: Array<Record<string, unknown>>; error?: string };
    expect(data.error).toBeUndefined();
    expect(data.proposals).toHaveLength(1);
    expect(data.proposals[0].kind).toBe('add-tags');
    expect(data.proposals[0].files).toEqual(['a.md']);
  });

  test('⑩ 解析不出来 ⇒ 回 `error`（不许写成「成功 + 0 条提案」）', async () => {
    stubFetch('我需要更多上下文');
    const res = await runScript('space-ai-organize', { ...CREDS, files });
    const data = res.data as { proposals: unknown[]; notes?: string; error?: string };
    expect(data.proposals).toEqual([]);
    expect(data.error).toBe('unable to parse LLM response');
    expect(data.notes).toBeUndefined();
  });
});
