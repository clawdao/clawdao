import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type { EmployeeStatus } from '@clawdao/shared-types';

export type OrgRuntimeStatus = 'dormant' | 'active' | 'running' | 'paused' | 'archived';
export type OrgHealth = 'healthy' | 'degraded' | 'unhealthy';

export interface NodeRuntimeSnapshot {
  status: EmployeeStatus;
  currentTaskId?: string | null;
  pendingTasks: number;
  delegatedTasks: number;
  lastHeartbeatAt?: string;
}

export interface DelegationChainSnapshot {
  rootTaskId: string;
  chain: string[];
  status: 'active' | 'completed' | 'failed';
  startedAt: string;
  updatedAt: string;
}

export interface TeamActivity {
  id: string;
  title: string;
  detail?: string;
  level: 'info' | 'success' | 'warn' | 'error';
  nodeId?: string;
  at: string;
}

export interface TeamRuntimeState {
  orgStatus: OrgRuntimeStatus;
  orgHealth: OrgHealth;
  nodeStatuses: Record<string, NodeRuntimeSnapshot>;
  delegationChains: DelegationChainSnapshot[];
  activities: TeamActivity[];
}

const initialState: TeamRuntimeState = {
  orgStatus: 'dormant',
  orgHealth: 'healthy',
  nodeStatuses: {},
  delegationChains: [],
  activities: [],
};

const MAX_ACTIVITIES = 100;

const teamRuntimeSlice = createSlice({
  name: 'teamRuntime',
  initialState,
  reducers: {
    setOrgStatus: (state, action: PayloadAction<OrgRuntimeStatus>) => {
      state.orgStatus = action.payload;
    },
    setOrgHealth: (state, action: PayloadAction<OrgHealth>) => {
      state.orgHealth = action.payload;
    },
    updateNodeStatus: (
      state,
      action: PayloadAction<{ employeeId: string; status: EmployeeStatus; currentTaskId?: string | null }>,
    ) => {
      const { employeeId, status, currentTaskId } = action.payload;
      const prev = state.nodeStatuses[employeeId];
      state.nodeStatuses[employeeId] = {
        status,
        currentTaskId: currentTaskId ?? prev?.currentTaskId ?? null,
        pendingTasks: prev?.pendingTasks ?? 0,
        delegatedTasks: prev?.delegatedTasks ?? 0,
        lastHeartbeatAt: new Date().toISOString(),
      };
    },
    setNodePendingTasks: (
      state,
      action: PayloadAction<{ employeeId: string; pendingTasks: number }>,
    ) => {
      const { employeeId, pendingTasks } = action.payload;
      const prev = state.nodeStatuses[employeeId] ?? {
        status: 'idle',
        pendingTasks: 0,
        delegatedTasks: 0,
      };
      state.nodeStatuses[employeeId] = { ...prev, pendingTasks };
    },
    /**
     * 「这个员工又派出去一个任务」—— **只表达"又发生了一次"，不带数字**。
     *
     * ⚠️ plan 065 Δ97：原来是 `setNodeDelegatedTasks({ employeeId, delegatedTasks })`，
     *   由调用方算出 `prev?.delegatedTasks ?? 0 + 1` 再传进来。那是个**真缺陷**：
     *   `+` 的优先级高于 `??`，所以 `x ?? 0 + 1` 实际是 `x ?? (0 + 1)` = `x ?? 1`
     *   ⇒ 只要 `x` 存在（哪怕是 0），计数就**永远不增**。
     *
     *   为什么改成把算术搬进 reducer，而不是「补一对括号」：
     *   · 计数**应该**由持有该状态的 reducer 独占（coding-standards §10）；
     *   · 调用方在 dispatch 之前读 `getState()` 再算，等于一次跨 dispatch 的
     *     读-改-写，中间件里那个 `state` 是**闭包快照**、可能已经过期；
     *   · 搬进来之后，中间件里**不再有任何算术**，
     *     这一类「括号写错就静默算错」的缺陷**从根上没有了**。
     *
     * ⚠️ 后果的准确说法（实测，不是推测）：因为 `updateNodeStatus` 会把
     *   `delegatedTasks` 初始化成 **0**，而 `0` 不是 nullish，
     *   所以 `0 ?? 1 === 0` ⇒ 真实路径下计数**冻结在 0** ——
     *   派过工的员工仍然显示「从未委派过任何任务」。
     *   （只有当那个员工**还没有**节点状态时才会走 `undefined ?? 1` = 1，
     *   然后同样冻结在 1。但派工方几乎总是先拿到过任务 ⇒ 走的是 0 那条。）
     */
    incrementNodeDelegatedTasks: (
      state,
      action: PayloadAction<{ employeeId: string }>,
    ) => {
      const { employeeId } = action.payload;
      const prev = state.nodeStatuses[employeeId] ?? {
        status: 'idle',
        pendingTasks: 0,
        delegatedTasks: 0,
      };
      state.nodeStatuses[employeeId] = {
        ...prev,
        delegatedTasks: (prev.delegatedTasks ?? 0) + 1,
      };
    },
    upsertDelegationChain: (state, action: PayloadAction<DelegationChainSnapshot>) => {
      const idx = state.delegationChains.findIndex(
        (c) => c.rootTaskId === action.payload.rootTaskId,
      );
      if (idx === -1) state.delegationChains.unshift(action.payload);
      else state.delegationChains[idx] = action.payload;
    },
    removeDelegationChain: (state, action: PayloadAction<string>) => {
      state.delegationChains = state.delegationChains.filter(
        (c) => c.rootTaskId !== action.payload,
      );
    },
    pushActivity: (state, action: PayloadAction<Omit<TeamActivity, 'at'> & { at?: string }>) => {
      const entry: TeamActivity = {
        ...action.payload,
        at: action.payload.at ?? new Date().toISOString(),
      };
      state.activities.unshift(entry);
      if (state.activities.length > MAX_ACTIVITIES) {
        state.activities = state.activities.slice(0, MAX_ACTIVITIES);
      }
    },
    clearActivities: (state) => {
      state.activities = [];
    },
    resetRuntime: () => initialState,
  },
});

export const {
  setOrgStatus,
  setOrgHealth,
  updateNodeStatus,
  setNodePendingTasks,
  incrementNodeDelegatedTasks,
  upsertDelegationChain,
  removeDelegationChain,
  pushActivity,
  clearActivities,
  resetRuntime,
} = teamRuntimeSlice.actions;

export const selectTeamRuntime = (state: RootState) => state.teamRuntime;
export const selectOrgStatus = (state: RootState) => state.teamRuntime.orgStatus;
export const selectOrgHealth = (state: RootState) => state.teamRuntime.orgHealth;
export const selectNodeStatuses = (state: RootState) => state.teamRuntime.nodeStatuses;
export const selectNodeStatusById = (employeeId: string) => (state: RootState) =>
  state.teamRuntime.nodeStatuses[employeeId];
export const selectDelegationChains = (state: RootState) => state.teamRuntime.delegationChains;
export const selectTeamActivities = (state: RootState) => state.teamRuntime.activities;

export default teamRuntimeSlice.reducer;
