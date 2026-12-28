/**
 * __tests__/memory-search.test.ts —— 2026-11-30 记忆/梦境审计修复
 *
 * 覆盖 sidecar `memory_search` 扩展的三层：
 *   G1 makeMemorySearchExecute：参数校验 / 桌面往返 / 失败如实报错
 *   G2 parseSearchData + formatSearchReply：纯函数（data JSON 还原 + 文案）
 *   G3 注册名与描述（防「prompt 承诺的工具不存在」复发）
 */
import { describe, expect, test, afterEach } from 'bun:test';
import memorySearchExtension, {
  makeMemorySearchExecute,
  parseSearchData,
  formatSearchReply,
  __setMemorySearchImpl,
  __resetMemorySearchImpl,
} from '../memory-search';

afterEach(() => {
  __resetMemorySearchImpl();
});

describe('memory_search extension（sidecar）', () => {
  test('G1a 缺 query ⇒ 报错不往返', async () => {
    let called = false;
    __setMemorySearchImpl(async () => {
      called = true;
      return { ok: true };
    });
    const exec = makeMemorySearchExecute(() => 'clawdao:employee:x');
    const res = await exec('t1', {}, {}) as { content: Array<{ text: string }>; isError?: boolean };
    expect(called).toBe(false);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('query');
  });

  test('G1b 正常路径：payload 带查询与 limit，data 还原成文本', async () => {
    let seen: { kind?: string; payload?: Record<string, unknown> } = {};
    __setMemorySearchImpl(async (_sessionKey, kind, payload) => {
      seen = { kind, payload };
      return {
        ok: true,
        data: JSON.stringify({
          results: [
            { id: 'mem-1', type: 'fact', scope: 'global', content: 'OpenScreen 竖屏录屏配置配方', confidence: 0.9, importance: 0.6, createdAt: '' },
          ],
          dreams: [
            { text: '梦境候选行', durability: 'likely_durable', diaryDate: '2026-11-30' },
          ],
        }),
      };
    });
    const exec = makeMemorySearchExecute(() => 'clawdao:employee:x');
    const res = await exec('t2', { query: 'OpenScreen 配方', limit: 5 }, {}) as { content: Array<{ text: string }>; isError?: boolean };
    expect(seen.kind).toBe('memory-search-request');
    expect(seen.payload?.query).toBe('OpenScreen 配方');
    expect(seen.payload?.limit).toBe(5);
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain('OpenScreen 竖屏录屏配置配方');
    expect(res.content[0].text).toContain('梦境候选行');
    expect(res.content[0].text).toContain('尚未扎根');
  });

  test('G1c 桌面端失败 ⇒ isError 且带原因', async () => {
    __setMemorySearchImpl(async () => ({ ok: false, error: '桌面端未确认' }));
    const exec = makeMemorySearchExecute(() => 'clawdao:employee:x');
    const res = await exec('t3', { query: 'x' }, {}) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('桌面端未确认');
  });

  test('G1d 往返抛错（bus 不可用）⇒ isError 不外抛', async () => {
    __setMemorySearchImpl(async () => {
      throw new Error('ws bus 不可用');
    });
    const exec = makeMemorySearchExecute(() => 'clawdao:employee:x');
    const res = await exec('t4', { query: 'x' }, {}) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('ws bus 不可用');
  });

  test('G2 parseSearchData：畸形 data 安全返回空', () => {
    expect(parseSearchData(undefined)).toEqual({});
    expect(parseSearchData('not-json')).toEqual({});
    expect(parseSearchData('"str"')).toEqual({});
  });

  test('G2 formatSearchReply：空结果给明确文案', () => {
    const out = formatSearchReply({}, '任何词');
    expect(out).toContain('没有');
    expect(out).toContain('任何词');
  });

  test('G3 注册名 / 描述存在（prompt 承诺的工具必须真的存在）', () => {
    const holder: { registered: { name?: string; description?: string } | null } = {
      registered: null,
    };
    const fakePi = {
      registerTool: (t: unknown) => {
        holder.registered = t as { name: string; description: string };
      },
    };
    memorySearchExtension(fakePi as never, 'clawdao:employee:x');
    expect(holder.registered?.name).toBe('memory_search');
    expect(holder.registered?.description).toContain('记忆');
  });
});
