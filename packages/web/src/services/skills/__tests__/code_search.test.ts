/**
 * Tests for code_search skill —— v1.0.38 / plan 166 W0-5 重写。
 *
 * ## ⭐ 这个 skill 以前是死的
 *
 * 默认 transport 是空桩（`listFiles: async () => []`）⇒ 任何调用都恒返回
 * 「未找到可搜索的文件」。W0-5 让它委托 sidecar `search_content`（`regex: true`），
 * 于是它**第一次真的能用**。测试因此必须钉住「真的调了 sidecar」，
 * 否则回归成空桩时不会有任何测试变红。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
  createCodeSearchTool,
  createDefaultCodeSearchTransport,
  type CodeSearchTransport,
} from '../code_search';
import { searchContent } from '../../search/contentSearch';

vi.mock('../../search/contentSearch', () => ({ searchContent: vi.fn() }));

const searchContentMock = vi.mocked(searchContent);

function makeTransport(
  outcome: {
    matches?: Array<{ file: string; line: number; text: string }>;
    scannedFiles?: number;
    truncated?: boolean;
    throws?: Error;
  } = {},
): CodeSearchTransport & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async search(params) {
      calls.push(params);
      if (outcome.throws) throw outcome.throws;
      return {
        matches: outcome.matches ?? [{ file: 'a.ts', line: 1, text: 'const foo = 1;' }],
        scannedFiles: outcome.scannedFiles ?? 1,
        truncated: outcome.truncated ?? false,
      };
    },
  };
}

async function run(tool: ReturnType<typeof createCodeSearchTool>, params: unknown, signal?: AbortSignal) {
  const result = (await tool.execute('c1', params, signal)) as {
    content: Array<{ text: string }>;
    details: Record<string, unknown>;
  };
  return { payload: JSON.parse(result.content[0].text), details: result.details };
}

describe('createCodeSearchTool（工具层）', () => {
  it('has the right name/label/description', () => {
    const tool = createCodeSearchTool();
    expect(tool.name).toBe('code_search');
    expect(tool.label).toBe('Code Search');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('⭐ 转发 pattern / root / 闸门，命中形状不变', async () => {
    const transport = makeTransport({
      matches: [
        { file: 'a.ts', line: 1, text: 'const foo = 1;' },
        { file: 'b.ts', line: 3, text: 'foo()' },
      ],
      scannedFiles: 2,
    });
    const { payload, details } = await run(createCodeSearchTool({ transport }), {
      pattern: 'foo',
      path: '/proj',
    });

    expect(transport.calls[0]).toMatchObject({
      root: '/proj',
      pattern: 'foo',
      exclude: ['.git', 'node_modules', 'dist', '.next', 'target', '.clawdao'],
      maxFiles: 1000,
      timeoutMs: 5000,
      limit: 500,
    });
    expect(payload.matches).toHaveLength(2);
    expect(payload.matches[0]).toEqual({ file: 'a.ts', line: 1, text: 'const foo = 1;' });
    expect(details.count).toBe(2);
  });

  it('pattern 缺失 / 为空 ⇒ INVALID_PATTERN', async () => {
    const { payload } = await run(createCodeSearchTool({ transport: makeTransport() }), {
      path: '/proj',
    });
    expect(payload.error).toBe('INVALID_PATTERN');
  });

  it('path 缺失 ⇒ INVALID_PATH', async () => {
    const { payload } = await run(createCodeSearchTool({ transport: makeTransport() }), {
      pattern: 'x',
    });
    expect(payload.error).toBe('INVALID_PATH');
  });

  it('⭐ 非法正则 ⇒ INVALID_REGEX（提前校验，不等 sidecar）', async () => {
    const transport = makeTransport();
    const { payload } = await run(createCodeSearchTool({ transport }), {
      pattern: '[unclosed',
      path: '/proj',
    });
    expect(payload.error).toBe('INVALID_REGEX');
    // ⭐ 校验失败时**不许**去调 transport（否则白跑一趟）
    expect(transport.calls).toHaveLength(0);
  });

  it('transport 抛错 ⇒ SEARCH_FAILED（不 throw）', async () => {
    const tool = createCodeSearchTool({ transport: makeTransport({ throws: new Error('EACCES') }) });
    const { payload } = await run(tool, { pattern: 'x', path: '/proj' });
    expect(payload.error).toBe('SEARCH_FAILED');
    expect(payload.message).toMatch(/EACCES/);
  });

  it('⭐ sidecar 的正则闸门错误映射回既有错误码', async () => {
    const tool = createCodeSearchTool({
      transport: makeTransport({ throws: new Error('search_content: INVALID_PATTERN 正则过长（501 > 500 字符）') }),
    });
    const { payload } = await run(tool, { pattern: 'x', path: '/proj' });
    expect(payload.error).toBe('INVALID_PATTERN');
  });

  it('没有可搜索的文件 ⇒ note', async () => {
    const tool = createCodeSearchTool({
      transport: makeTransport({ matches: [], scannedFiles: 0 }),
    });
    const { payload } = await run(tool, { pattern: 'x', path: '/proj' });
    expect(payload.matches).toEqual([]);
    expect(payload.note).toMatch(/未找到/);
  });

  it('开始前就被 abort ⇒ SEARCH_ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    const { payload } = await run(
      createCodeSearchTool({ transport: makeTransport() }),
      { pattern: 'x', path: '/proj' },
      controller.signal,
    );
    expect(payload.error).toBe('SEARCH_ABORTED');
  });
});

describe('createDefaultCodeSearchTransport（⭐ 真的委托 sidecar，不再是空桩）', () => {
  beforeEach(() => {
    searchContentMock.mockReset();
    searchContentMock.mockResolvedValue({
      matches: [{ path: 'src/a.ts', line: 1, text: 'const foo = 1;' }],
      stats: {
        scannedFiles: 12,
        matchedFiles: 1,
        truncated: false,
        truncatedBy: null,
        caseSensitive: true,
        regex: true,
      },
    });
  });

  it('⭐ 调 search_content 且 regex=true；file 保持相对 root', async () => {
    const outcome = await createDefaultCodeSearchTransport().search({
      root: '/proj',
      pattern: 'foo',
      exclude: ['.git'],
      maxFiles: 100,
      timeoutMs: 5000,
      limit: 500,
    });

    expect(searchContentMock).toHaveBeenCalledWith({
      root: '/proj',
      query: 'foo',
      regex: true,
      exclude: ['.git'],
      maxFiles: 100,
      timeoutMs: 5000,
      limit: 500,
    });
    expect(outcome.matches).toEqual([{ file: 'src/a.ts', line: 1, text: 'const foo = 1;' }]);
    expect(outcome.scannedFiles).toBe(12);
    expect(outcome.truncated).toBe(false);
  });

  it('⭐ 回归成空桩会变红：默认 transport 必须真的调 sidecar', async () => {
    await createDefaultCodeSearchTransport().search({
      root: '/proj',
      pattern: 'x',
      exclude: [],
      maxFiles: 1,
      timeoutMs: 1000,
      limit: 1,
    });
    expect(searchContentMock).toHaveBeenCalledTimes(1);
  });

  it('abort 能真的取消等待', async () => {
    const controller = new AbortController();
    searchContentMock.mockImplementation(() => new Promise(() => {}));
    const p = createDefaultCodeSearchTransport().search({
      root: '/proj',
      pattern: 'x',
      exclude: [],
      maxFiles: 1,
      timeoutMs: 1000,
      limit: 1,
      signal: controller.signal,
    });
    controller.abort();
    await expect(p).rejects.toThrow(/aborted/);
  });
});
