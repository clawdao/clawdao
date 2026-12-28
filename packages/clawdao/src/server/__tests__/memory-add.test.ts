/**
 * memory-add.test.ts — v1.0.33 / plan 075 W6（sidecar 的 memory_add 工具）
 *
 * 覆盖：
 *   1. 工具名固定为 `memory_add`
 *   2. 缺 content ⇒ isError（不是抛异常）
 *   3. ⭐ 走 **bus 往返**（`memory-add-request`）—— sidecar 不能直接写
 *      记忆库（只能经 Tauri 命令 `memv2_upsert` ⇒ 只有桌面端能写）
 *   4. 桌面端回 ok ⇒ 成功文案；回失败 ⇒ isError + 人话错误
 *   5. 往返异常 ⇒ isError（不许把异常抛给 LLM 之外的通道）
 *   6. 参数归一：非法 type/scope/priority ⇒ 回落默认值
 */
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { makeMemoryAddExecute, MEMORY_ADD_TOOL_NAME } from '../extensions/memory-add';

import { __setMemoryAddImpl, __resetMemoryAddImpl } from '../extensions/memory-add';

const calls: Array<{ sessionKey: string; kind: string; payload: Record<string, unknown> }> = [];

beforeEach(() => {
  calls.length = 0;
  __setMemoryAddImpl((async (sessionKey: string, kind: string, payload: Record<string, unknown>) => {
    calls.push({ sessionKey, kind, payload });
    return { ok: true, id: 'mem-1' };
  }) as never);
});

afterEach(() => {
  __resetMemoryAddImpl();
});

describe('memory_add 工具', () => {
  test('工具名固定为 memory_add', () => {
    expect(MEMORY_ADD_TOOL_NAME).toBe('memory_add');
  });

  test('缺 content ⇒ isError 结果（不抛异常）', async () => {
    const exec = makeMemoryAddExecute(() => 'k');
    const res = (await exec('c1', {})) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('content');
  });

  test('⭐ 走 bus 往返：kind=memory-add-request', async () => {
    calls.length = 0;
    const exec = makeMemoryAddExecute(() => 'clawdao:ceo:x');
    await exec('c1', { content: '  记住：部署在周五  ' });
    expect(calls.length).toBe(1);
    expect(calls[0]!.kind).toBe('memory-add-request');
    expect(calls[0]!.sessionKey).toBe('clawdao:ceo:x');
    expect(calls[0]!.payload.content).toBe('记住：部署在周五');
  });

  test('参数归一：非法 type/scope/priority ⇒ 默认值', async () => {
    calls.length = 0;
    const exec = makeMemoryAddExecute(() => 'k');
    await exec('c1', { content: 'x', type: 'bogus', scope: 'bogus', priority: 'bogus' });
    expect(calls.length).toBe(1);
    const last = calls[0]!;
    expect(last.payload.type).toBe('fact');
    expect(last.payload.scope).toBe('global');
    expect(last.payload.priority).toBe('short_term');
  });

  test('桌面端回 ok ⇒ 成功文案', async () => {
    __setMemoryAddImpl((async () => ({ ok: true, id: 'mem-42' })) as never);
    const exec = makeMemoryAddExecute(() => 'k');
    const res = (await exec('c1', { content: '我喜欢用中文' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(res.isError).toBeFalsy();
    expect(res.content[0]!.text).toContain('已记住');
  });

  test('桌面端回失败 ⇒ isError + 人话错误', async () => {
    __setMemoryAddImpl((async () => ({ ok: false, error: '数据库忙' })) as never);
    const exec = makeMemoryAddExecute(() => 'k');
    const res = (await exec('c1', { content: 'x' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('数据库忙');
  });

  test('往返抛异常 ⇒ isError（不炸穿调用方）', async () => {
    __setMemoryAddImpl((async () => {
      throw new Error('bus 挂了');
    }) as never);
    const exec = makeMemoryAddExecute(() => 'k');
    const res = (await exec('c1', { content: 'x' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('bus 挂了');
  });
});
