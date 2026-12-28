/**
 * Global task cancellation registry.
 * Bridges TaskCenterTab "stop" clicks to the actual async operations
 * (e.g. CosyVoice TTS polling loops) without coupling components.
 */

type CancelFn = () => void;

const registry = new Map<string, CancelFn>();

/** Register a cancellation function for a task. */
export function registerTaskCancellation(taskId: string, cancelFn: CancelFn): void {
  registry.set(taskId, cancelFn);
}

/** Unregister when the task finishes or is cleaned up. */
export function unregisterTaskCancellation(taskId: string): void {
  registry.delete(taskId);
}

/** Cancel a task by its ID. Returns true if a cancellation was triggered. */
export function cancelTaskById(taskId: string): boolean {
  const fn = registry.get(taskId);
  if (fn) {
    fn();
    return true;
  }
  return false;
}

/** Check if a task has a registered cancellation function. */
export function hasTaskCancellation(taskId: string): boolean {
  return registry.has(taskId);
}
