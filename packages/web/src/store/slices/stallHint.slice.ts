/**
 * stallHint.slice.ts — v1.0.33 / plan 074 W4（停滞看门狗的前端状态）
 *
 * sidecar 的停滞看门狗只发一个 `session.stalled` 事件（**绝不 abort**），
 * 前端据此在「思考中」气泡上显示「模型仍在思考，已等待 N 分钟」。
 *
 * ⭐ 为什么是**独立 slice**而不是塞进 `ceoChat`：
 * 停滞提示是**按会话**的横切状态（CEO chat / SessionPanel 直连 / IM 触发
 * 都会产生），而 `ceoChat` 是「一条消息一个气泡」的消息流状态 ⇒ 混在一起
 * 会让两个生命周期不同的状态互相污染。
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export interface StallHint {
  sessionKey: string;
  /** 距最后一次输出的毫秒数（侧写给的权威值）。 */
  waitedMs: number;
  /** 距回合开始的毫秒数。 */
  turnElapsedMs: number;
  /** 第几次提醒（1 起）。 */
  alertCount: number;
  /** 侧写的告警阈值（毫秒）。 */
  thresholdMs: number;
  /** 事件到达时刻（ISO）。 */
  at: string;
}

export interface StallHintSliceState {
  /** 按 sessionKey 存最近一次停滞提示。 */
  bySession: Record<string, StallHint>;
}

const initialState: StallHintSliceState = { bySession: {} };

const stallHintSlice = createSlice({
  name: 'stallHint',
  initialState,
  reducers: {
    setStallHint(state, action: PayloadAction<StallHint>) {
      state.bySession[action.payload.sessionKey] = action.payload;
    },
    clearStallHint(state, action: PayloadAction<string>) {
      delete state.bySession[action.payload];
    },
  },
});

export const { setStallHint, clearStallHint } = stallHintSlice.actions;
export default stallHintSlice.reducer;

/** 取某会话的停滞提示（没有则 undefined）。 */
export function selectStallHint(
  state: { stallHint: StallHintSliceState },
  sessionKey: string,
): StallHint | undefined {
  if (!sessionKey) return undefined;
  return state.stallHint?.bySession?.[sessionKey];
}
