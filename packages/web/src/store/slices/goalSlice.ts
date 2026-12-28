/**
 * v1.0.26 — Goal Redux Slice（plan 29 §Stage 1 S1-4）。
 *
 * 职责：把 Rust `session_goals` 的状态镜像到 Redux，供 GoalPanel /
 * GoalIndicator / BossPage 等 UI 消费。
 *
 * 数据流：UI 调 thunk → GoalService (invoke) → Rust → emit goal:updated →
 *  thunk 内 dispatch upsert。持久化唯一来源是 Rust SQLite，Redux 只是镜像。
 *
 * @module store/slices/goalSlice
 */

import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import { goalService } from '../../services/goal/GoalService';
import type { SessionGoal, SessionGoalStatus } from '../../services/goal/types';
import type { PlanItem } from '@clawdao/shared-types';

export interface GoalState {
  /** sessionId → goal；无 goal 的 session 不在 map 中 */
  bySession: Record<string, SessionGoal>;
  /** 正在进行的异步操作（按 sessionId 计） */
  pending: Record<string, boolean>;
  error: string | null;
}

const initialState: GoalState = {
  bySession: {},
  pending: {},
  error: null,
};

function runOp<T>(
  typePrefix: string,
  op: (sessionId: string, payload?: T) => Promise<SessionGoal | null>,
) {
  return createAsyncThunk(
    typePrefix,
    async (
      arg: { sessionId: string; payload?: T },
    ): Promise<{ sessionId: string; goal: SessionGoal | null }> => {
      const goal = await op(arg.sessionId, arg.payload);
      return { sessionId: arg.sessionId, goal };
    },
  );
}

export const fetchGoal = runOp<void>('goal/fetch', (sessionId) =>
  goalService.getGoal(sessionId),
);

/** 全量拉取（BossPage 目标管理 / Sidebar 指示器挂载时调用一次）。 */
export const fetchAllGoals = createAsyncThunk(
  'goal/fetchAll',
  async (): Promise<SessionGoal[]> => await goalService.listGoals(),
);

export const createGoal = runOp<{
  objective: string;
  tokenBudget?: number;
  planSteps?: PlanItem[];
}>('goal/create', (sessionId, payload) =>
  goalService.createGoal(
    sessionId,
    payload!.objective,
    payload!.tokenBudget,
    payload!.planSteps,
  ),
);

export const pauseGoal = runOp<void>('goal/pause', (sessionId) =>
  goalService.pauseGoal(sessionId),
);

export const resumeGoal = runOp<void>('goal/resume', (sessionId) =>
  goalService.resumeGoal(sessionId),
);

export const updateGoalStatus = runOp<{
  status: SessionGoalStatus;
  expectedGoalId: string;
}>('goal/updateStatus', (sessionId, payload) =>
  goalService.updateGoal(sessionId, payload!.status, payload!.expectedGoalId),
);

export const updateGoalObjective = runOp<{ objective: string }>(
  'goal/updateObjective',
  (sessionId, payload) => goalService.updateObjective(sessionId, payload!.objective),
);

export const clearGoal = runOp<void>('goal/clear', async (sessionId) => {
  await goalService.clearGoal(sessionId);
  return null;
});

const goalSlice = createSlice({
  name: 'goal',
  initialState,
  reducers: {
    /** 供 GoalService 事件订阅直接镜像（不经过 thunk 的更新路径）。 */
    goalUpserted(
      state,
      action: { payload: { sessionId: string; goal: SessionGoal | null } },
    ) {
      const { sessionId, goal } = action.payload;
      if (goal) {
        state.bySession[sessionId] = goal;
      } else {
        delete state.bySession[sessionId];
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchAllGoals.fulfilled, (state, action) => {
      for (const goal of action.payload) {
        state.bySession[goal.sessionId] = goal;
      }
    });
    const ops = [
      fetchGoal,
      createGoal,
      pauseGoal,
      resumeGoal,
      updateGoalStatus,
      updateGoalObjective,
      clearGoal,
    ] as const;
    for (const op of ops) {
      builder.addCase(op.pending, (state, action) => {
        state.pending[action.meta.arg.sessionId] = true;
        state.error = null;
      });
      builder.addCase(op.fulfilled, (state, action) => {
        state.pending[action.payload.sessionId] = false;
        if (action.payload.goal) {
          state.bySession[action.payload.sessionId] = action.payload.goal;
        } else {
          delete state.bySession[action.payload.sessionId];
        }
      });
      builder.addCase(op.rejected, (state, action) => {
        state.pending[action.meta.arg.sessionId] = false;
        state.error = action.error.message ?? 'goal operation failed';
      });
    }
  },
});

export const { goalUpserted } = goalSlice.actions;

// RootState 在 store/index.ts 是宽松的 {[key: string]: any}，
// 这里用可选键以兼容该声明。
export const selectGoalBySession = (
  state: { goal?: GoalState },
  sessionId: string,
): SessionGoal | null => state.goal?.bySession[sessionId] ?? null;

export default goalSlice.reducer;

// ── v1.0.27 v7.4 — GoalService → Redux 同步监听 ──
// GoalService 已经在 createGoal / updateObjective 等成功后 this.emit(sessionId, goal)，
// 这里挂一个一次性 listener：把事件直接 dispatch 到 goalUpserted，让 bySession 实时同步。
// 在 Tauri 模式下后端 goal:updated SSE 事件也是走这个 listener 路径。
let goalListenerRegistered = false;
export function ensureGoalServiceListener(dispatch: (action: unknown) => void): void {
  if (goalListenerRegistered) return;
  goalListenerRegistered = true;
  goalService.subscribe(({ sessionId, goal }) => {
    dispatch(goalUpserted({ sessionId, goal }));
  });
}
