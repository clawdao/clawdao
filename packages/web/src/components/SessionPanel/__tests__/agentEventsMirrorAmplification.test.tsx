/**
 * `components/SessionPanel/__tests__/agentEventsMirrorAmplification.test.tsx`
 * —— v1.0.34 / plan 091：**写放大**的行为级守卫。
 *
 * ## 它守什么
 *
 * 2026-11-05 生产崩溃（`E3-19yvc1v` / React #185
 * "Maximum update depth exceeded"）的根因链末端是：
 *
 *   SSE 每个 token 一帧 ⇒ `agentEvents/record` 每帧给该 topic 写一个**新对象**
 *   ⇒ 订阅 `lastByTopic[topic]` 的徽章**每帧重渲染**
 *   ⇒ React 追不上 ⇒ 每次提交后仍有 SyncLane 待办
 *   ⇒ `nestedUpdateCount` 只增不减 ⇒ 连续 51 次 ⇒ #185。
 *
 * ⇒ 这里用**真实的 store + 真实的 slice + 真实的合并器**灌入 N 帧，
 *   断言「订阅者的重渲染次数**有界**」。
 *
 * ## 为什么必须是行为级（而不是源码正则）
 *
 * 源码能证明的只是「没写 `store.dispatch`」；**证明不了**「重渲染次数有界」。
 * 而 #185 的判定依据恰恰是「每次提交后还有没有 Sync 待办」——
 * 那是运行时的事实。所以量具必须跑真 React。
 *
 * ⭐ 本文件是**自证**的：把合并器换成「逐帧直发」（ABAB 变异），
 *   G2 立刻转红 —— 见 plan 091 的变异记录。
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, act } from '@testing-library/react';
import { Provider, useSelector } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { agentEventsReducer, type DisplayableEventType } from '../../../store/slices/agentEvents.slice';
import { createMirrorWriter, type MirrorRecord } from '../../../services/agent-events-mirror';

/** 与 `SessionStatusBadge` 同款的订阅方式：订阅该 topic 的**最后一条事件对象**。 */
let renderCount = 0;
function Badge({ topic }: { topic: string }) {
  const last = useSelector(
    (s: { agentEvents: { lastByTopic: Record<string, { type: string; receivedAt: number }> } }) =>
      s.agentEvents.lastByTopic[topic],
  );
  renderCount += 1;
  return <div data-testid="badge">{last ? last.type : 'none'}</div>;
}

function makeStore() {
  return configureStore({
    reducer: { agentEvents: agentEventsReducer } as any,
  });
}

/** 灌 N 帧 SSE（sidecar 每个 token 一帧）。 */
function pumpFrames(
  writer: ReturnType<typeof createMirrorWriter>,
  store: ReturnType<typeof makeStore>,
  frames: number,
  type: DisplayableEventType | 'other',
) {
  for (let i = 1; i <= frames; i += 1) {
    const rec: MirrorRecord = { topic: 't1', type, seq: i };
    writer.record(rec);
    // 合并器是「按窗口」写出的；这里不推进时钟，断言的是
    // 「**缓冲阶段**重渲染次数为 0」⇒ 合并器必须**不在每帧写 store」。
  }
}

describe('agentEvents 镜像写放大（plan 091 · #185 根因守卫）', () => {
  it('G1 —— 1000 帧 token 增量 ⇒ store **一次都没写** ⇒ 徽章零重渲染', () => {
    const store = makeStore();
    const written: MirrorRecord[] = [];
    const writer = createMirrorWriter({
      dispatch: (r) => {
        written.push(r);
        store.dispatch({ type: 'agentEvents/record', payload: r });
      },
    });

    renderCount = 0;
    render(
      <Provider store={store}>
        <Badge topic="t1" />
      </Provider>,
    );
    const baseline = renderCount;

    act(() => {
      pumpFrames(writer, store, 1000, 'other');
    });

    expect(written).toHaveLength(0);
    expect(renderCount - baseline).toBe(0);
  });

  it('G2 —— ⭐1000 帧 thinking ⇒ 重渲染次数**有界**（不是 1000）', () => {
    const store = makeStore();
    const written: MirrorRecord[] = [];
    const writer = createMirrorWriter({
      dispatch: (r) => {
        written.push(r);
        store.dispatch({ type: 'agentEvents/record', payload: r });
      },
    });

    renderCount = 0;
    render(
      <Provider store={store}>
        <Badge topic="t1" />
      </Provider>,
    );
    const baseline = renderCount;

    act(() => {
      pumpFrames(writer, store, 1000, 'thinking');
    });

    // ⭐ 合并窗口内只写一条 ⇒ 徽章最多重渲染 1 次。
    //   旧实现（逐帧直发）会是 1000 次 ⇒ 这条断言就是量具的「抓手」。
    expect(written.length).toBeLessThanOrEqual(1);
    expect(renderCount - baseline).toBeLessThanOrEqual(1);
  });

  it('G3 —— 连续灌帧**不得**触发 React #185（Maximum update depth exceeded）', () => {
    const store = makeStore();
    const writer = createMirrorWriter({
      dispatch: (r) => {
        store.dispatch({ type: 'agentEvents/record', payload: r });
      },
    });

    render(
      <Provider store={store}>
        <Badge topic="t1" />
      </Provider>,
    );

    let err: unknown = null;
    try {
      for (let i = 1; i <= 200; i += 1) {
        // ⭐ 每个 SSE 帧是**独立任务**（生产里 EventSource onmessage 就是），
        //   所以这里逐帧 act —— 同一任务内的多次 dispatch 会被 React 批处理，
        //   那样就复现不出「提交链」的形态了。
        // eslint-disable-next-line no-await-in-loop
        act(() => {
          writer.record({ topic: 't1', type: 'thinking', seq: i });
        });
      }
    } catch (e) {
      err = e;
    }
    expect(err).toBeNull();
  });

  it('G4 —— 终态事件立即到达（合并不能把「完成 / 失败」也拖住）', () => {
    const store = makeStore();
    const writer = createMirrorWriter({
      dispatch: (r) => {
        store.dispatch({ type: 'agentEvents/record', payload: r });
      },
    });

    render(
      <Provider store={store}>
        <Badge topic="t1" />
      </Provider>,
    );

    act(() => {
      writer.record({ topic: 't1', type: 'complete', seq: 9 });
    });
    expect(store.getState().agentEvents.lastByTopic.t1?.type).toBe('complete');
  });
});
