import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import { invoke } from '../../services/tauri';
import type { RootState } from '../index';
import type {
  Employee,
  CreateEmployeeInput,
  UpdateEmployeeInput,
} from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
// v1.0.27-pi D — cross-slice cleanup: listen to `removeModel` to clear
// any employee whose `modelProvider` was pointing at the deleted entry.
import { removeModel } from '../modelSlice';
// 官方算力总开关的条目 id —— 与 resolver / OfficialGatewaySwitch 同源（§10）。
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm/officialGateway';
// v1.0.32 / plan 065 Δ9 — master switch action, shared with modelSlice.
import { setOfficialGatewayMode } from '../officialGatewayMode';
// ⭐ 新建员工默认跟随 CEO（两列空串、不存快照）—— 单一真值。
import { withFollowCeoModelDefault } from '../../services/llm/employeeBinding';

export interface EmployeeState {
  items: Employee[];
  loading: boolean;
  error: string | null;
  activeEmployeeId: string | null;
}

const initialState: EmployeeState = {
  items: [],
  loading: false,
  error: null,
  activeEmployeeId: null,
};

export const fetchEmployees = createAsyncThunk(
  'employee/fetchEmployees',
  async (orgId: string, { rejectWithValue }) => {
    try {
      const employees = await invoke<Employee[]>('employee_list', { orgId });
      // v1.0.39 / plan 187 —— 老库里的 'vrm' / 'live2d' 在这里就收敛成 'none'，
      // 后续渲染层拿到的永远是当前可渲染的类型（不会白屏）。
      return employees.map(normalizeEmployeeAvatar);
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to fetch employees');
    }
  }
);

export const createEmployee = createAsyncThunk(
  'employee/createEmployee',
  async (input: CreateEmployeeInput, { rejectWithValue }) => {
    try {
      // ⭐ 新建员工的模型归属归一：**没指定引擎 ⇒ 跟随 CEO**（两列空串，
      //   不留半吊子 pin）。所有走 redux 的新建入口（模板 / 复制 / 向导 /
      //   设置面板 / 市场导入）都经过这里 ⇒ 默认值只有一份。
      const employee = await invoke<Employee>('employee_create', {
        input: withFollowCeoModelDefault(input),
      });
      // Phase 3 M3.1: auto-sync new employee → memory (fire-and-forget)
      void syncEmployeeMemory(employee).catch((e) => console.warn('[employee] memory sync failed:', e));
      return normalizeEmployeeAvatar(employee);
    } catch (err: any) {
      // Tauri invoke errors may be plain strings or Error objects
      const msg = typeof err === 'string' ? err : (err?.message || String(err));
      return rejectWithValue(msg || 'Failed to create employee');
    }
  }
);

export const updateEmployee = createAsyncThunk(
  'employee/updateEmployee',
  async (input: UpdateEmployeeInput, { rejectWithValue }) => {
    try {
      // 写入前收敛：历史值（'vrm' / 'live2d'）不允许再写回库，否则每次
      // 编辑无关字段都会把它复活一次。
      const normalized: UpdateEmployeeInput =
        input.avatarType === undefined
          ? input
          : { ...input, avatarType: normalizeAvatarType(input.avatarType) };
      const employee = await invoke<Employee>('employee_update', { input: normalized });
      // Phase 3 M3.1: re-sync on update → manager dedups by subject+predicate
      void syncEmployeeMemory(employee).catch((e) => console.warn('[employee] memory sync failed:', e));
      return normalizeEmployeeAvatar(employee);
    } catch (err: any) {
      return rejectWithValue(err?.message || 'Failed to update employee');
    }
  }
);

export const deleteEmployee = createAsyncThunk(
  'employee/deleteEmployee',
  async (id: string, { rejectWithValue, getState }) => {
    try {
      // Capture the employee name before we lose it from state
      const state = getState() as RootState;
      const employee = state.employee.items.find((e) => e.id === id);
      await invoke<void>('employee_delete', { id });
      console.log('[deleteEmployee] Deleted employee:', id);
      // Phase 3 M3.1: record removal in memory (do not delete history)
      if (employee) {
        void syncEmployeeRemovedMemory(id, employee.name).catch((e) =>
          console.warn('[employee] memory removal sync failed:', e),
        );
      }
      return id;
    } catch (err: any) {
      const msg = typeof err === 'string' ? err : (err?.message || String(err));
      console.error('[deleteEmployee] Failed to delete employee:', id, msg);
      return rejectWithValue(msg || 'Failed to delete employee');
    }
  }
);

/** 读取边界：把库里的历史形象类型收敛成当前可渲染类型（'vrm' / 'live2d' → 'none'）。 */
function normalizeEmployeeAvatar(employee: Employee): Employee {
  const avatarType = normalizeAvatarType(employee.avatarType);
  return avatarType === employee.avatarType ? employee : { ...employee, avatarType };
}

// Dynamic import to avoid a circular dep at store-init time (autoSync pulls in
// memoryManager which pulls in storage which pulls in services/tauri).
async function syncEmployeeMemory(employee: Employee): Promise<void> {
  const mod = await import('../../services/memory/autoSync');
  await mod.syncEmployee(employee);
}
async function syncEmployeeRemovedMemory(id: string, name: string): Promise<void> {
  const mod = await import('../../services/memory/autoSync');
  await mod.syncEmployeeRemoved(id, name);
}

// Review fix #11: cache the last-seen org shape so re-fetches that change
// nothing skip the N×K IPC blast (~500-1000 manager.add calls per UI mount
// for a 50-employee org with 10 caps each). Hash is deliberately coarse —
// only fields that drive a memory write are included.
let _lastOrgSyncHash: string | null = null;

function hashOrgShape(employees: Employee[]): string {
  // Build a minimal canonical string that captures the inputs to syncOrg +
  // syncEmployee. Cheap and deterministic; SHA isn't necessary for cache
  // invalidation purposes.
  const parts: string[] = [];
  for (const e of [...employees].sort((a, b) => a.id.localeCompare(b.id))) {
    const caps = Array.isArray(e.capabilities) ? [...e.capabilities].sort().join(',') : '';
    parts.push(
      [
        e.id,
        e.name ?? '',
        e.roleTitle ?? e.title ?? '',
        e.department ?? '',
        e.personality ?? '',
        e.bio ?? '',
        e.roleGoal ?? '',
        caps,
      ].join('|'),
    );
  }
  return parts.join('\n');
}

async function syncOrgShape(employees: Employee[]): Promise<void> {
  try {
    const hash = hashOrgShape(employees);
    if (hash === _lastOrgSyncHash) return; // unchanged — skip
    const mod = await import('../../services/memory/autoSync');
    await mod.syncOrg(mod.summarizeOrg(employees));
    // Per-employee sync only when there's a real change. Manager's
    // subject+predicate dedup catches per-row duplicates, but skipping the
    // whole pass when nothing changed saves the IPC round-trip cost.
    for (const e of employees) {
      try {
        await mod.syncEmployee(e);
      } catch (err) {
        console.warn('[employee] per-employee sync failed:', e.id, err);
      }
    }
    _lastOrgSyncHash = hash;
  } catch (e) {
    console.warn('[employee] org sync failed:', e);
  }
}

const employeeSlice = createSlice({
  name: 'employee',
  initialState,
  reducers: {
    setEmployees: (state, action: PayloadAction<Employee[]>) => {
      state.items = action.payload;
    },
    addEmployee: (state, action: PayloadAction<Employee>) => {
      state.items.push(action.payload);
    },
    updateEmployeeStatus: (
      state,
      action: PayloadAction<{ id: string; status: Employee['status'] }>
    ) => {
      const idx = state.items.findIndex((e) => e.id === action.payload.id);
      if (idx !== -1) {
        state.items[idx].status = action.payload.status;
      }
    },
    removeEmployee: (state, action: PayloadAction<string>) => {
      state.items = state.items.filter((e: any) =>e.id !== action.payload);
    },
    setActiveEmployee: (state, action: PayloadAction<string | null>) => {
      state.activeEmployeeId = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      // v1.0.32 / plan 065 Δ9 — master switch, half 2 of 2.
      // `modelSlice` handles the same action for activeModelIds.llm, so a
      // single dispatch moves the LLM selection and every employee binding
      // together — no half-applied state visible to a re-render.
      .addCase(setOfficialGatewayMode, (state, action) => {
        const { entryId, enabled, previousEmployees } = action.payload;
        for (const emp of state.items) {
          if (enabled) {
            emp.modelProvider = entryId;
            // Clear the pinned model: a model name that belonged to the
            // previous provider does not exist on the gateway, and the
            // resolver treats a stale modelName as a reason to fall back.
            delete emp.modelName;
          } else {
            const prev = previousEmployees[ emp.id ];
            if (!prev) {
              // ⚠️ plan 065 Δ163：不在快照里，**且此刻绑的正是官方算力**。
              //
              //   这一支的含义只有一个：它是「开关开着期间新建、并在编辑器里
              //   选了官方算力」的那一个 —— 快照里当然没有它（快照是开启那一刻拍的）。
              //   没有诚实的「之前」可恢复，只能**清掉绑定**。
              //
              //   不清的后果（每段都查实过）：
              //     · 同一个 thunk 里 `updateModel({ ...entry, enabled: false })`
              //       已把官方算力置为 disabled；
              //     · `resolveModelConfig` 的 `matchesType`（`resolver.ts:125`）
              //       要求 `e.enabled` ⇒ 该条目在四步里全被跳过
              //       ⇒ 员工实际跑在 `activeModelIds.llm` 上；
              //     · 而 `employee-detail.tsx:309` 照着 `modelProvider` 显示
              //       「DDN 官方算力」⇒ **界面宣称了一个并不生效的绑定**。
              //
              //   与 `removeModel`（v1.0.27-pi D，删条目时清绑定）是同一套语义：
              //   绑到一个**用不了的**条目，等于没绑。
              //
              //   ⛔ 刻意**只**针对 `entryId` 这一个条目。绑在别处、且不在快照里的
              //   员工**不受影响**（既有那条第三方用例守的正是这件事）：
              //   「清掉所有无快照的绑定」会毁掉用户自己配的模型。
              if (emp.modelProvider !== entryId) continue;
              delete emp.modelProvider;
              delete emp.modelName;
              continue;
            }
            // ⚠️ plan 065 Δ163.2：restore 也**只**作用于「现在仍然指着官方算力」的员工。
            //
            //   快照是**开启那一刻**拍的。开关开着期间用户在员工编辑器里
            //   **手动**改过某个员工的模型 —— 那是一个**比快照新**的显式决定。
            //   旧代码无条件 restore，于是把那个决定**静默覆盖**回旧值：
            //   用户刚把员工改回 DeepSeek、关掉总开关，它自己又跳回开启前的 provider。
            //
            //   ⭐ 与上一支同源、方向相反：上一支是「该清的没清」，
            //     这一支是「不该写的写了」。两条合起来是同一条规则：
            //     **这个 reducer 只收拾 `entryId` 这一个条目，不动别的绑定。**
            //   判据也很直接：此刻 `modelProvider !== entryId`，
            //   说明它早就不在官方算力上了 —— 没什么可「恢复」的。
            if (emp.modelProvider !== entryId) continue;
            if (prev.modelProvider === undefined) {
              delete emp.modelProvider;
            } else {
              emp.modelProvider = prev.modelProvider;
            }
            if (prev.modelName === undefined) {
              delete emp.modelName;
            } else {
              emp.modelName = prev.modelName;
            }
          }
        }
      })
      .addCase(fetchEmployees.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchEmployees.fulfilled, (state, action) => {
        state.loading = false;
        // Merge by ID to preserve local-only fields (e.g. agentId)
        // that the Rust backend may not return yet.
        //
        // ⚠️⚠️ 2026-10-10：官方算力总开关开着时，`modelProvider` **不许**被
        // 后端覆盖（第二刀）。
        //
        //   开关打开时做的是一次**扇出**（`setOfficialGatewayEnabled` 把每个
        //   员工的 modelProvider 都改写成网关条目），但那次改写**只在 redux 里**。
        //   而这里 `{ ...existing, ...emp }` 的展开顺序决定：**后端值胜出**
        //   ——Rust `employee_list` 确实返回该字段（`commands/employee.rs:192`），
        //   而本 action 全仓 8 处 dispatch（App 启动 / 组织切换 / 成员面板 /
        //   右侧面板 / 各类向导…）。
        //   ⇒ 任何一次重新拉取都把扇出结果打回用户自有 Key。
        //
        //   为什么必须在这里也修：只改 resolver 只能保证**路由**正确，
        //   但 `employee.modelProvider` 仍是自有 Key ⇒
        //   `employee-detail.tsx` 的「模型」行继续显示自有 Key ——
        //   用户点开员工详情看到「MiniMax (CN)」，而聊天实际走网关，
        //   **同一个开关在两个界面上给出相反的事实**。
        //
        //   判据与 resolver、OfficialGatewaySwitch **逐字同源**
        //   （coding-standards §10：同一个开关只能有一个真相源）：
        //   `model.activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID`。
        const gatewayOn = (state as any).model?.activeModelIds?.llm === OFFICIAL_GATEWAY_ENTRY_ID;
        const incoming = action.payload;
        const merged = incoming.map((emp) => {
          const existing = state.items.find((e: any) =>e.id === emp.id);
          if (!existing) return emp;
          if (gatewayOn) {
            // 保留扇出结果（网关条目），其余字段照常按后端覆盖。
            const { modelProvider: _ignoredProvider, ...restIncoming } = emp as any;
            return { ...existing, ...restIncoming, modelProvider: existing.modelProvider };
          }
          return { ...existing, ...emp };
        });
        state.items = merged;
        // Phase 3 M3.2: opportunistic org-shape sync — runs once per fetch.
        // Keeps the org-level memory aligned with reality without a dedicated
        // event. Cheap when nothing changed (manager.add dedups).
        void syncOrgShape(merged);
      })
      .addCase(fetchEmployees.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload as string;
      })
      .addCase(createEmployee.fulfilled, (state, action) => {
        state.items.push(action.payload);
      })
      .addCase(createEmployee.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to create employee';
      })
      .addCase(updateEmployee.fulfilled, (state, action) => {
        const idx = state.items.findIndex((e) => e.id === action.payload.id);
        if (idx !== -1) {
          // Merge: preserve local-only fields (e.g. agentId) that
          // the Rust backend may not persist yet.
          state.items[idx] = { ...state.items[idx], ...action.payload };
        }
      })
      .addCase(updateEmployee.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to update employee';
      })
      .addCase(deleteEmployee.fulfilled, (state, action) => {
        state.items = state.items.filter((e: any) =>e.id !== action.payload);
      })
      .addCase(deleteEmployee.rejected, (state, action) => {
        state.error = (action.payload as string) || 'Failed to delete employee';
      })
      // v1.0.27-pi D — cross-slice orphan-id cleanup. When a ModelEntry
      // is removed (user clicked "删除" on a row in ModelTab, or the
      // auto-sync swapped it out), every employee whose `modelProvider`
      // pointed at the deleted id gets the binding cleared. Without
      // this, the user-reported M-1 incident ("MiniMax 配了却返回
      // DeepSeek") is guaranteed to repeat: the resolver would
      // continue honoring the dangling id forever.
      //
      // We only clear `modelProvider` / `modelName` here. The Rust
      // backend already has no record of this entry, so the next
      // `updateEmployee` from the chat panel will write null back
      // server-side.
      .addCase(removeModel, (state, action) => {
        const removedId = action.payload;
        for (const e of state.items as any[]) {
          if (e.modelProvider === removedId) {
            e.modelProvider = undefined;
            e.modelName = undefined;
          }
        }
      });
  },
});

export const { setEmployees, addEmployee, updateEmployeeStatus, removeEmployee, setActiveEmployee } =
  employeeSlice.actions;

// Selectors
export const selectEmployeeById = (id: string) => (state: RootState) =>
  state.employee.items.find((e: any) =>e.id === id);

/**
 * Plan 053 §3.4 — profile-only projection of an employee. Currently
 * a thin alias to `selectEmployeeById` because the full Employee
 * already carries every profile field the orchestrator + ceoTools
 * need (`maxConcurrentTasks`, `canRequestScaling`, `canDelegate`,
 * `canEscalate`). If we ever need to hide non-profile fields (to
 * keep a public-facing API thin), this is the seam.
 */
export const selectEmployeeProfileById = (id: string) => (state: RootState) => {
  const e = state.employee.items.find((emp: { id: string }) => emp.id === id) as
    | {
        id: string;
        maxConcurrentTasks?: number;
        canRequestScaling?: boolean;
        canDelegate?: boolean;
        canEscalate?: boolean;
      }
    | undefined;
  if (!e) return undefined;
  return {
    id: e.id,
    maxConcurrentTasks: e.maxConcurrentTasks,
    canRequestScaling: e.canRequestScaling,
    canDelegate: e.canDelegate,
    canEscalate: e.canEscalate,
  };
};

export const selectAllEmployees = (state: RootState) => state.employee.items;

export const selectEmployeesByOrg = (orgId: string) => (state: RootState) =>
  state.employee.items.filter((e: any) =>e.orgId === orgId);

export const selectActiveEmployeeId = (state: RootState) => state.employee.activeEmployeeId;

export const selectActiveEmployee = (state: RootState) => {
  const id = state.employee.activeEmployeeId;
  return id ? state.employee.items.find((e: any) =>e.id === id) : undefined;
};

export const selectSpotlightEmployee = (state: RootState) => {
  const spotlightId = state.stageRuntime.spotlightEmployeeId;
  return spotlightId ? state.employee.items.find((e: any) =>e.id === spotlightId) : undefined;
};

export default employeeSlice.reducer;
