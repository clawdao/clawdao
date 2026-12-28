/**
 * Official-gateway master switch — "全部使用官方算力".
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (entry-point design, E-1 ~ E-4), ADR-043 / ADR-045.
 *
 * ── Why a dedicated action instead of two dispatches ────────────────────────
 *   The switch has to move THREE things at once: the LLM active model, every
 *   employee's `modelProvider`, and (on the way back) their previous
 *   providers. Dispatching those as separate actions leaves a window where
 *   the CEO runs on the official gateway while employees still run on the
 *   user's own key — the user sees a half-applied switch and no error.
 *
 *   So this is ONE `createAction` that both `modelSlice` and
 *   `employeeSlice` handle in their `extraReducers`. Redux applies every
 *   reducer for a dispatch in one transaction, which makes the switch
 *   genuinely atomic. This mirrors the existing cross-slice precedent
 *   (`employee.slice` already listens to `removeModel` from `modelSlice`).
 *
 * ── Why the snapshot travels in the payload ────────────────────────────────
 *   Turning the switch back off must restore what each employee had BEFORE.
 *   Keeping that snapshot in reducer state would mean adding a rollback
 *   record to two slices and a rule for when to discard it. Reading the
 *   current state in the thunk and shipping it with the action keeps the
 *   slices dumb, makes the action self-contained (loggable / replayable in
 *   devtools), and makes the round trip exact.
 */
import { createAction } from '@reduxjs/toolkit';
// plan 065 Δ220 —— `EmployeeModelSnapshot` 的**唯一定义**在 `services/llm/storage.ts`
// （与 `OfficialGatewaySnapshot` 同处，持久化形态的类型就该住在存它的地方）。
// 这里曾复制过一份，两处**没有任何类型关联** ⇒ 任一侧加字段都不会报错，
// 只会让另一侧静默丢字段（重复实现的典型漂移形态）。现在改为 type-only 引用：
// 编译期擦除 ⇒ 不会与 storage.ts 对 store 桶的依赖构成运行环。
// 刻意**不**在此 re-export：re-export 会造出第二条同名路径，正是要消灭的东西。
import type { EmployeeModelSnapshot } from '../services/llm/storage';

export interface OfficialGatewayModePayload {
  /** ModelEntry id of the official gateway. */
  entryId: string;
  /** true = route everything through the gateway; false = restore. */
  enabled: boolean;
  /**
   * The LLM entry that was active before enabling, restored on disable.
   * `null` means there was none — the resolver then falls through to the
   * first enabled entry, which is the honest "no explicit selection" state.
   */
  previousLlmEntryId: string | null;
  /**
   * Per-employee bindings captured at enable time, keyed by employee id.
   * Applied verbatim on disable so the round trip is lossless.
   */
  previousEmployees: Record<string, EmployeeModelSnapshot>;
}

/**
 * The single action both slices react to.
 *
 * Declared here (not in either slice) so neither slice has to import the
 * other — same pattern as `removeModel`, but pointing the other way.
 */
export const setOfficialGatewayMode = createAction<OfficialGatewayModePayload>(
  'officialGateway/setMode',
);
