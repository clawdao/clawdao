/**
 * Task processor service.
 * Event-driven queue processing with polling backup.
 * Dispatches the Redux processNextTask thunk which executes tasks
 * via real AgentRuntime adapters with dependency ordering.
 *
 * ponytail: v1.0.34 — the polling loop used to live in
 * `stage/components/main-stage.tsx`'s useEffect, so the loop only
 * ran while the user was on the stage (CEO) view. If a scheduled
 * task fired while the user was on task-center / app / 发现,
 * `task:scheduled:due` was added to the queue but `processNextTask`
 * never ran — the task stayed `pending` forever. Now the loop is
 * started lazily on first `ensureTaskProcessorStarted()` call and
 * bound to the App lifecycle (call it once in App.tsx).
 */

import { store } from '../../store';
import { processNextTask as processNextTaskThunk } from '../../store/slices/taskQueue.slice';

let processorInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Process one pending task from the queue by dispatching the Redux thunk.
 * The thunk handles dependency resolution, adapter execution, and
 * completion/failure actions.
 */
async function processNextTask(): Promise<void> {
  await store.dispatch(processNextTaskThunk());
}

/**
 * Start the task processor polling loop exactly once. Subsequent
 * calls are no-ops (idempotent). Bound to the App lifecycle
 * (called once from App.tsx) so the processor runs regardless of
 * which view the user is on.
 */
export function ensureTaskProcessorStarted(intervalMs = 5000): void {
  if (processorInterval) {
    return;
  }
  console.log('[TaskProcessor] Started');
  processorInterval = setInterval(() => {
    processNextTask().catch((e) =>
      console.error('[TaskProcessor] Error in processNextTask:', e)
    );
  }, intervalMs);
}

/**
 * @deprecated — kept as no-op shim for the old MainStage callers.
 * The polling loop is now App-scoped, not view-scoped, so there's
 * nothing to stop when leaving the stage view. Will be removed
 * after v1.0.34 once all call sites are migrated.
 */
export function startTaskProcessor(intervalMs = 5000): void {
  console.warn(
    '[TaskProcessor] startTaskProcessor() is deprecated as of v1.0.34. ' +
    'The polling loop is now App-scoped (ensureTaskProcessorStarted()). ' +
    'This call is a no-op.',
  );
  void intervalMs;
}

/**
 * @deprecated — see startTaskProcessor(). Kept for back-compat.
 */
export function stopTaskProcessor(): void {
  console.warn(
    '[TaskProcessor] stopTaskProcessor() is deprecated as of v1.0.34. ' +
    'This call is a no-op.',
  );
}

/**
 * Check if the task processor is running.
 */
export function isTaskProcessorRunning(): boolean {
  return processorInterval !== null;
}
