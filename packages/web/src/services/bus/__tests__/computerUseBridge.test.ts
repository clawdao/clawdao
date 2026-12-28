/**
 * computerUseBridge.test.ts —— 桌面端对 computer-use 请求的应答契约（plan 197 §19 B6）
 *
 * 钉住：
 *   1. 缺 callId ⇒ 静默丢弃（sidecar 会自己超时，不该在这里编造回执）；
 *   2. 未知 op ⇒ **如实回填失败**（不是静默丢弃）；
 *   3. 正常路径 ⇒ `invoke('computer_use_*', { req })` + 回填 `data`（JSON 字符串）；
 *   4. **幂等**：同一个 callId 第二次到达不再执行（注入输入绝不能因 SSE 重放跑两次）；
 *   5. Rust 抛错 ⇒ ok:false 带原因（不外抛）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const postSidecarJson = vi.hoisted(() => vi.fn(async () => ({ ok: true, status: 200 })));

vi.mock('../../tauri', () => ({ invoke }));
vi.mock('../../http/sidecarPost', () => ({ postSidecarJson }));

import {
  __resetComputerUseBridge,
  handleComputerUseEvent,
  handledComputerUseCount,
} from '../computerUseBridge';

beforeEach(() => {
  invoke.mockClear();
  postSidecarJson.mockClear();
  __resetComputerUseBridge();
});

/** 取最后一次回填给 sidecar 的 result。 */
function lastSubmitted(): any {
  const calls = postSidecarJson.mock.calls as unknown as Array<[string, { result: unknown }]>;
  const body = calls[calls.length - 1]?.[1];
  return body ? (body as { result: unknown }).result : undefined;
}

describe('computerUseBridge', () => {
  it('缺 callId ⇒ 不回填、不调 Rust', async () => {
    await handleComputerUseEvent({ op: 'pointer' });
    expect(invoke).not.toHaveBeenCalled();
    expect(postSidecarJson).not.toHaveBeenCalled();
  });

  it('未知 op ⇒ 如实回填失败', async () => {
    await handleComputerUseEvent({ callId: 'c1', op: 'explode' });
    expect(invoke).not.toHaveBeenCalled();
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('explode');
  });

  it('pointer ⇒ invoke 收到包在 req 里的入参 + 回填 data', async () => {
    invoke.mockResolvedValueOnce({ done: true });
    await handleComputerUseEvent({
      callId: 'c2',
      op: 'pointer',
      action: 'click',
      x: 500,
      y: 250,
      dy: 12,
    });
    expect(invoke).toHaveBeenCalledWith('computer_use_pointer', {
      req: { action: 'click', x: 500, y: 250, dy: 12 },
    });
    const res = lastSubmitted();
    expect(res.ok).toBe(true);
    expect(JSON.parse(res.data)).toEqual({ done: true });
  });

  it('缺数值字段 ⇒ 传 -1（让 Rust 侧如实报越界，而不是我们替它猜 0）', async () => {
    await handleComputerUseEvent({ callId: 'c3', op: 'pointer', action: 'click' });
    expect(invoke).toHaveBeenCalledWith('computer_use_pointer', {
      req: { action: 'click', x: -1, y: -1, dy: null },
    });
  });

  it('⭐ 同一个 callId 重复到达 ⇒ 只执行一次', async () => {
    const evt = { callId: 'c4', op: 'keyboard', action: 'press', combo: 'enter' };
    await handleComputerUseEvent(evt);
    await handleComputerUseEvent(evt);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(handledComputerUseCount()).toBe(1);
  });

  it('Rust 抛错 ⇒ ok:false 带原因（不外抛）', async () => {
    invoke.mockRejectedValueOnce(new Error('没有辅助功能授权'));
    await handleComputerUseEvent({ callId: 'c5', op: 'ui_tree' });
    const res = lastSubmitted();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('辅助功能');
  });

  it('capabilities / screen_capture / sample_region 各走各的命令', async () => {
    await handleComputerUseEvent({ callId: 'c6', op: 'capabilities' });
    await handleComputerUseEvent({ callId: 'c7', op: 'screen_capture', maxEdge: 800 });
    await handleComputerUseEvent({ callId: 'c8', op: 'sample_region', x: 10, y: 20 });
    expect(invoke.mock.calls.map((c) => c[0])).toEqual([
      'computer_use_capabilities',
      'computer_use_screen_capture',
      'computer_use_sample_region',
    ]);
    expect(invoke.mock.calls[1][1]).toEqual({ req: { maxEdge: 800 } });
    expect(invoke.mock.calls[2][1]).toEqual({ req: { x: 10, y: 20 } });
  });
});
