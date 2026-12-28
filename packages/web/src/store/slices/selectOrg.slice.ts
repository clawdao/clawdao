/**
 * selectOrg.slice.ts — plan 159
 *
 * `select_tenant` 工具的组织选择队列（单真值）。sidecar 发 `ask:select-org`
 * → bridge 从服务端取组织列表 → dispatch pushSelectOrg → SelectOrgModal 渲染
 * → 用户选 → submitSelectOrgAnswer → popSelectOrg。
 *
 * 刻意保持简单：组织选择一次只处理一个（队列上限 1），因为它是写操作前的
 * 串行决策点，并发多个组织选择没有意义。
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export interface SelectOrgOption {
  daoId: string;
  daoName: string;
  roleLabel?: string;
}

export interface SelectOrgRequest {
  callId: string;
  sessionKey: string;
  /** 用户提示词里指明的组织名（可选，用于预高亮） */
  hint?: string;
  /** 服务端返回的可选组织（选项只来自服务端，防 AI 编造） */
  options: SelectOrgOption[];
  timeoutMs?: number;
  publishedAt?: number;
  receivedAt: string;
}

export type SelectOrgAnswer =
  | { kind: 'selected'; daoId: string; daoName: string }
  | { kind: 'cancelled' }
  | { kind: 'timeout' };

export interface SelectOrgSliceState {
  current: SelectOrgRequest | null;
  /** 已处理过的 callId（SSE replay 幂等），保留最近 200 个 */
  handledCallIds: string[];
}

const HANDLED_CAP = 200;
const initialState: SelectOrgSliceState = { current: null, handledCallIds: [] };

const slice = createSlice({
  name: 'selectOrg',
  initialState,
  reducers: {
    pushSelectOrg(state, action: PayloadAction<SelectOrgRequest>) {
      const req = action.payload;
      if (state.handledCallIds.includes(req.callId)) return;
      if (state.current && state.current.callId !== req.callId) return; // 一次只处理一个
      state.current = req;
    },
    popSelectOrg(state, action: PayloadAction<{ callId: string }>) {
      if (state.current?.callId !== action.payload.callId) return;
      state.current = null;
      state.handledCallIds.push(action.payload.callId);
      if (state.handledCallIds.length > HANDLED_CAP) {
        state.handledCallIds = state.handledCallIds.slice(-HANDLED_CAP);
      }
    },
    clearSelectOrg(state) {
      state.current = null;
    },
  },
});

export const { pushSelectOrg, popSelectOrg, clearSelectOrg } = slice.actions;
export const selectOrgReducer = slice.reducer;
export const selectActiveSelectOrg = (state: { selectOrg: SelectOrgSliceState }) => state.selectOrg.current;
