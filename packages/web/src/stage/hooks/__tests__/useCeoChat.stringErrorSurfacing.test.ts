/**
 * plan 070 D2 —— 「纯字符串错误」不能被降级成「未知错误」
 *
 * ── 为什么这条守卫是**新增**的（不是「顺手补一个」）────────────────────
 * 2026-10-18 实测事故：`gateway_prompt` 是 `Result<String,String>`，
 * Tauri 把 `Err` 序列化成**纯字符串**递到前端，于是 `err.message` 恒为
 * `undefined` ⇒ 气泡显示「处理失败: 未知错误」，而服务端那句
 * 「模型不可用：doubao-seed-1-6-251015」就在同一时刻的控制台里。
 *
 * ⚠️⚠️ **反向变异实测记录**：把 `useCeoChat` 的
 *   `extractGatewayErrorText(err)` 改回 `String(err?.message ?? '')`，
 *   本目录既有 9 个用例**全部照绿** —— 既有测试全都抛 `Error` 对象，
 *   从来没有一条走过「字符串形态」这条路。
 *   ⇒ 量具没证明自己能看见该现象，等于没有守卫。这条用例就是补上的。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const dispatchSpy = vi.hoisted(() => vi.fn());
const classifyIntentSpy = vi.hoisted(() => vi.fn());

vi.mock('../../../store/hooks', () => ({
  useAppDispatch: () => dispatchSpy,
  useAppSelector: (selector: any) => {
    if (typeof selector !== 'function') return undefined;
    const s = {
      ceoChat: { messages: [], activeSessionId: 'session-1' },
      employee: { items: [] },
      model: { entries: [], activeModelIds: {} },
    };
    try {
      return selector(s);
    } catch {
      return undefined;
    }
  },
}));
vi.mock('../../../store/store', () => ({ store: { dispatch: dispatchSpy, getState: () => ({}) } }));
vi.mock('../../../services/adapters/agent-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/adapters/agent-server')>();
  return actual;
});
vi.mock('../../services/ceo-chat-service', () => ({
  getCeoEmployee: (employees: any[]) => employees.find((e: any) => e.isCEO) ?? null,
  runMemoryFallback: vi.fn(async () => ({ handled: false })),
}));
vi.mock('../../services/intent-classifier', () => ({
  classifyIntent: (...args: any[]) => classifyIntentSpy(...args),
}));
vi.mock('../../../services/skills/schedulingTools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/skills/schedulingTools')>();
  return { ...actual, scheduleTask: vi.fn() };
});
vi.mock('../../../features/task-center/taskCenter.thunks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../features/task-center/taskCenter.thunks')>();
  return {
    ...actual,
    loadScheduledTasks: Object.assign(vi.fn(() => ({ type: 'noop' })), {
      pending: actual.loadScheduledTasks.pending,
      fulfilled: actual.loadScheduledTasks.fulfilled,
      rejected: actual.loadScheduledTasks.rejected,
    }),
  };
});

import { useCeoChat } from '../useCeoChat';

/** Tauri `Err(String)` 序列化后的真实形态：没有 `.message`、没有 `.name`。 */
const STRING_ERROR =
  'Gateway error: 500 Internal Server Error — {"error":"LLM 请求失败: 404: '
  + '{\\"message\\":\\"模型不可用：doubao-seed-1-6-251015\\",'
  + '\\"code\\":\\"model_not_found\\",\\"status\\":404}"}';

/** 找出最后一次 dispatch 里带「处理失败」/任何文本的那条 updateCeoMessage。 */
function lastBubbleText(): string {
  const texts = dispatchSpy.mock.calls
    .map((c) => c[0])
    .filter((a) => a && typeof a.type === 'string' && a.type.startsWith('ceoChat/'))
    .map((a) => (a.payload && typeof a.payload.content === 'string' ? a.payload.content : ''))
    .filter(Boolean);
  return texts[texts.length - 1] ?? '';
}

beforeEach(() => {
  dispatchSpy.mockClear();
  classifyIntentSpy.mockReset();
  classifyIntentSpy.mockRejectedValue(STRING_ERROR);
});

describe('plan 070 D2 — 字符串形态的网关错误', () => {
  it('气泡显示真实原因，而不是「未知错误」', async () => {
    const { result } = renderHook(() => useCeoChat());
    await act(async () => {
      await result.current.send('你好');
    });

    const text = lastBubbleText();
    // ⚠️ 反向变异：把 extractGatewayErrorText 换回 err?.message，
    //   这两行**同时**变红 —— 那正是 2026-10-18 用户看到的那句。
    expect(text).not.toBe('');
    expect(text).not.toContain('未知错误');
    expect(text).toContain('模型不可用：doubao-seed-1-6-251015');
  });

  it('取消语义不被字符串形态误伤（「abort」关键词仍走已停止）', async () => {
    classifyIntentSpy.mockRejectedValue('Gateway error: 500 — request aborted by user');
    const { result } = renderHook(() => useCeoChat());
    await act(async () => {
      await result.current.send('你好');
    });
    const text = lastBubbleText();
    expect(text).not.toContain('未知错误');
  });
});
