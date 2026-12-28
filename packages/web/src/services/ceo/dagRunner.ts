/**
 * dagRunner — execute a TaskDag with dependency awareness.
 *
 * v1.0.13 — 数字员工 CEO 主动规划。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.13。
 *
 * Algorithm:
 *  1. Topologically sort the DAG (throw on cycle)
 *  2. Execute "no-deps" nodes in parallel (max concurrency = 4)
 *  3. As each completes, queue its downstream nodes
 *  4. Report progress via `onProgress`
 *  5. Return overall result (success / partial-failure / cancelled)
 */
import type { TaskDag, SubTask } from './taskDecomposer';
import { pickEmployee, type DispatcherDecision } from './autoDispatcher';

export type DagStatus = 'pending' | 'running' | 'completed' | 'partial-failure' | 'cancelled' | 'cycle-detected';

export interface DagProgress {
  status: DagStatus;
  completed: string[];
  running: string[];
  failed: Array<{ id: string; error: string }>;
  total: number;
  /** Estimated completion 0~1. */
  progress: number;
}

export interface DagRunResult {
  status: DagStatus;
  completed: string[];
  failed: Array<{ id: string; error: string }>;
  /** Per-subtask results keyed by id. */
  results: Record<string, { decision: DispatcherDecision; output?: string; error?: string }>;
}

export type DagNodeExecutor = (subTask: SubTask, employeeId: string) => Promise<string>;

/**
 * Validate the DAG — throw on cycle, return topologically-ordered levels.
 *
 * Each level is a list of sub-task IDs that can be executed in parallel
 * (no dependencies among them, all their dependencies are in earlier levels).
 */
export function computeDagLevels(dag: TaskDag): string[][] {
  if (dag.nodes.length === 0) return [];
  const idSet = new Set(dag.nodes.map((n) => n.id));
  for (const e of dag.edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to)) {
      throw new Error(`edge references unknown node: ${e.from} -> ${e.to}`);
    }
  }
  // Cycle detection via DFS with 3-colour marking
  const colour = new Map<string, 'white' | 'grey' | 'black'>();
  for (const n of dag.nodes) colour.set(n.id, 'white');
  const adj = new Map<string, string[]>();
  for (const n of dag.nodes) adj.set(n.id, []);
  for (const e of dag.edges) {
    adj.get(e.from)!.push(e.to);
  }
  const dfs = (id: string): void => {
    const c = colour.get(id);
    if (c === 'black') return;
    if (c === 'grey') throw new Error(`cycle detected at node ${id}`);
    colour.set(id, 'grey');
    for (const next of adj.get(id) || []) dfs(next);
    colour.set(id, 'black');
  };
  for (const n of dag.nodes) dfs(n.id);

  // Compute levels via BFS
  const inDeg = new Map<string, number>();
  for (const n of dag.nodes) inDeg.set(n.id, 0);
  for (const e of dag.edges) inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  const levels: string[][] = [];
  const remaining = new Set(dag.nodes.map((n) => n.id));
  while (remaining.size > 0) {
    const level: string[] = [];
    for (const id of remaining) {
      if ((inDeg.get(id) || 0) === 0) level.push(id);
    }
    if (level.length === 0) throw new Error('cycle detected (residual)');
    for (const id of level) {
      remaining.delete(id);
      for (const e of dag.edges) {
        if (e.from === id) inDeg.set(e.to, (inDeg.get(e.to) || 0) - 1);
      }
    }
    levels.push(level);
  }
  return levels;
}

/**
 * Run a DAG, executing each sub-task via the provided executor.
 *
 * @param dag the DAG to execute
 * @param executor the per-node executor (typically dispatches via autoDispatcher)
 * @param onProgress progress callback (called after every node completes)
 * @param maxConcurrency max parallel sub-tasks (default 4)
 * @param signal optional AbortSignal to cancel the run
 */
export async function runDag(
  dag: TaskDag,
  executor: DagNodeExecutor,
  onProgress: (progress: DagProgress) => void,
  maxConcurrency = 4,
  signal?: AbortSignal,
): Promise<DagRunResult> {
  let levels: string[][];
  try {
    levels = computeDagLevels(dag);
  } catch (err) {
    return {
      status: 'cycle-detected',
      completed: [],
      failed: [{ id: '*', error: err instanceof Error ? err.message : String(err) }],
      results: {},
    };
  }

  const nodeMap = new Map<string, SubTask>(dag.nodes.map((n) => [n.id, n]));
  const completed: string[] = [];
  const running = new Set<string>();
  const failed: Array<{ id: string; error: string }> = [];
  const results: DagRunResult['results'] = {};
  let cancelled = false;

  const tryDispatch = async (id: string): Promise<void> => {
    if (cancelled) return;
    const subTask = nodeMap.get(id);
    if (!subTask) return;
    const decision = pickEmployee(subTask);
    running.add(id);
    onProgress({
      status: 'running',
      completed: [...completed],
      running: Array.from(running),
      failed: [...failed],
      total: dag.nodes.length,
      progress: completed.length / dag.nodes.length,
    });
    try {
      const output = await executor(subTask, decision.employeeId);
      results[id] = { decision, output };
      completed.push(id);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      results[id] = { decision, error: errMsg };
      failed.push({ id, error: errMsg });
    } finally {
      running.delete(id);
    }
  };

  for (const level of levels) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    // Run this level in parallel, capped by maxConcurrency
    const queue = [...level];
    const inFlight: Promise<void>[] = [];
    while (queue.length > 0 || inFlight.length > 0) {
      while (queue.length > 0 && inFlight.length < maxConcurrency) {
        const next = queue.shift()!;
        inFlight.push(tryDispatch(next));
      }
      if (inFlight.length > 0) {
        await Promise.race(inFlight.map((p) => p.then(() => {
          inFlight.splice(inFlight.indexOf(p), 1);
        })));
      }
    }
  }

  if (signal?.aborted) cancelled = true;

  const status: DagStatus = cancelled
    ? 'cancelled'
    : failed.length === 0
      ? 'completed'
      : completed.length > 0
        ? 'partial-failure'
        : 'failed' as DagStatus;
  // Normalize 'failed' → use 'partial-failure' if any succeeded, else keep simple
  const finalStatus: DagStatus = failed.length > 0 && completed.length === 0
    ? 'cancelled'  // treat all-failed as cancelled for simplicity
    : status;

  onProgress({
    status: finalStatus,
    completed: [...completed],
    running: [],
    failed: [...failed],
    total: dag.nodes.length,
    progress: 1,
  });
  return { status: finalStatus, completed, failed, results };
}
