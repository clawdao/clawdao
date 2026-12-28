/**
 * Tests for grep skill —— v1.0.38 / plan 166 W0-5 重写。
 *
 * ## 为什么重写
 *
 * W0-5 之前这个 skill **自己**遍历 + 逐行匹配（且不带 `root` ⇒ 无越界防护）。
 * 现在匹配**只有 sidecar `search_content` 一份**，本文件只剩 schema / 校验 /
 * 错误码 / 输出形状 ⇒ 测试也分两层：
 *
 * - **工具层**（注入 transport）：参数转发、错误码、空结果 note、abort；
 * - **默认 transport**（桩掉 `searchContent`）：真的委托 sidecar，且把
 *   sidecar 的**相对路径拼回绝对路径**（调用方一直按绝对路径用 `file`）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { createGrepTool, createDefaultGrepTransport, type GrepTransport } from '../grep';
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
): GrepTransport & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async search(params) {
      calls.push(params);
      if (outcome.throws) throw outcome.throws;
      return {
        matches: outcome.matches ?? [{ file: '/root/a.ts', line: 2, text: 'TODO: fix bug' }],
        scannedFiles: outcome.scannedFiles ?? 2,
        truncated: outcome.truncated ?? false,
      };
    },
  };
}

async function run(tool: ReturnType<typeof createGrepTool>, params: unknown, signal?: AbortSignal) {
  const result = (await tool.execute('c1', params, signal)) as {
    content: Array<{ text: string }>;
    details: Record<string, unknown>;
  };
  return { payload: JSON.parse(result.content[0].text), details: result.details };
}

describe('createGrepTool（工具层）', () => {
  it('has the right name/label/description', () => {
    const tool = createGrepTool();
    expect(tool.name).toBe('grep');
    expect(tool.label).toBe('Grep');
    expect(tool.description.length).toBeGreaterThan(10);
  });

  it('⭐ 把参数原样转发给 transport.search（root 就是 path）', async () => {
    const transport = makeTransport();
    const tool = createGrepTool({ transport });

    const { payload } = await run(tool, {
      query: 'TODO',
      path: '/root',
      caseSensitive: false,
      maxFiles: 50,
      timeoutMs: 1234,
    });

    expect(transport.calls[0]).toMatchObject({
      root: '/root',
      query: 'TODO',
      caseSensitive: false,
      maxFiles: 50,
      timeoutMs: 1234,
      limit: 500,
    });
    expect(payload.matches).toEqual([{ file: '/root/a.ts', line: 2, text: 'TODO: fix bug' }]);
    expect(payload.stats).toEqual({ scannedFiles: 2, truncated: false, caseSensitive: false });
  });

  it('默认区分大小写 + 默认排除集 + 默认闸门', async () => {
    const transport = makeTransport();
    const tool = createGrepTool({ transport });
    await run(tool, { query: 'TODO', path: '/root' });

    expect(transport.calls[0]).toMatchObject({
      caseSensitive: true,
      exclude: ['.git', 'node_modules', 'dist', '.next', 'target', '.clawdao'],
      maxFiles: 1000,
      timeoutMs: 5000,
      limit: 500,
    });
  });

  it('自定义 exclude 生效', async () => {
    const transport = makeTransport();
    const tool = createGrepTool({ transport });
    await run(tool, { query: 'x', path: '/root', exclude: ['build', 42] });
    expect((transport.calls[0] as { exclude: string[] }).exclude).toEqual(['build']);
  });

  it('returns error content when query is missing', async () => {
    const { payload } = await run(createGrepTool({ transport: makeTransport() }), { path: '/root' });
    expect(payload.error).toBe('INVALID_QUERY');
  });

  it('returns error content when path is missing', async () => {
    const { payload } = await run(createGrepTool({ transport: makeTransport() }), { query: 'x' });
    expect(payload.error).toBe('INVALID_PATH');
  });

  it('transport 抛错 ⇒ GREP_FAILED（不 throw）', async () => {
    const tool = createGrepTool({ transport: makeTransport({ throws: new Error('EACCES') }) });
    const { payload } = await run(tool, { query: 'x', path: '/root' });
    expect(payload.error).toBe('GREP_FAILED');
    expect(payload.message).toMatch(/EACCES/);
  });

  it('没有可搜索的文件 ⇒ note（不是空数组加沉默）', async () => {
    const tool = createGrepTool({ transport: makeTransport({ matches: [], scannedFiles: 0 }) });
    const { payload } = await run(tool, { query: 'x', path: '/root' });
    expect(payload.matches).toEqual([]);
    expect(payload.note).toMatch(/未找到/);
  });

  it('开始前就被 abort ⇒ GREP_ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    const { payload } = await run(
      createGrepTool({ transport: makeTransport() }),
      { query: 'x', path: '/root' },
      controller.signal,
    );
    expect(payload.error).toBe('GREP_ABORTED');
  });
});

describe('createDefaultGrepTransport（⭐ 真的委托 sidecar）', () => {
  beforeEach(() => {
    searchContentMock.mockReset();
    searchContentMock.mockResolvedValue({
      matches: [{ path: 'notes/a.md', line: 3, text: '向量索引' }],
      stats: {
        scannedFiles: 7,
        matchedFiles: 1,
        truncated: true,
        truncatedBy: 'limit',
        caseSensitive: true,
        regex: false,
      },
    });
  });

  it('⭐ 调 search_content，并把相对路径拼回绝对路径', async () => {
    const transport = createDefaultGrepTransport();
    const outcome = await transport.search({
      root: '/ws/demo',
      query: '向量索引',
      caseSensitive: true,
      exclude: ['.git'],
      maxFiles: 100,
      timeoutMs: 5000,
      limit: 500,
    });

    expect(searchContentMock).toHaveBeenCalledWith({
      root: '/ws/demo',
      query: '向量索引',
      caseSensitive: true,
      exclude: ['.git'],
      maxFiles: 100,
      timeoutMs: 5000,
      limit: 500,
    });
    // ⭐ sidecar 给相对路径，grep 的 file 一直是绝对路径
    expect(outcome.matches).toEqual([{ file: '/ws/demo/notes/a.md', line: 3, text: '向量索引' }]);
    expect(outcome.scannedFiles).toBe(7);
    expect(outcome.truncated).toBe(true);
  });

  it('root 以 / 结尾时不产生双斜杠', async () => {
    const outcome = await createDefaultGrepTransport().search({
      root: '/ws/demo/',
      query: 'x',
      caseSensitive: true,
      exclude: [],
      maxFiles: 10,
      timeoutMs: 1000,
      limit: 10,
    });
    expect(outcome.matches[0].file).toBe('/ws/demo/notes/a.md');
  });

  it('abort 能真的取消等待', async () => {
    const controller = new AbortController();
    searchContentMock.mockImplementation(() => new Promise(() => {})); // 永不返回
    const p = createDefaultGrepTransport().search({
      root: '/ws/demo',
      query: 'x',
      caseSensitive: true,
      exclude: [],
      maxFiles: 10,
      timeoutMs: 1000,
      limit: 10,
      signal: controller.signal,
    });
    controller.abort();
    await expect(p).rejects.toThrow(/aborted/);
  });
});
