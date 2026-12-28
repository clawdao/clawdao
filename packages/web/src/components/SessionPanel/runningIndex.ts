/**
 * `components/SessionPanel/runningIndex.ts` —— ⭐ v1.0.39 / plan 195：
 * 应用分组头「运行中任务数」的**纯函数聚合**（批注 2）。
 *
 * ## 数据源（复用现有机制，不新造状态）
 *
 * 与侧栏会话行完全同源的两条：
 *   ① `chatTaskRegistry.isProcessing(sessionId)` —— 前端在飞回合
 *      （调用方以 `isSessionRunning` 注入，便于单测）；
 *   ② `dispatch.slice` 的在途派工（`isRunningDispatch` = running + queued，
 *      **全前端唯一判据**）—— 被 CEO 派工的任务会话不进 registry（fix-52）。
 *
 * ## 计数口径
 *
 * · registry 在跑的会话：一条会话算 1；
 * · 在途派工：**按单**数（与 `countRunningDispatches` / 员工 Tab 角标同口径）；
 * · 同一会话既被 registry 计过、又有在途派工 ⇒ 派工不重复计
 *   （镜像会话行 `runningDispatch && !isRunning` 的呈现判据）。
 *
 * ## 归属（分组键 = 应用路径 cwd）
 *
 * 派工优先用自带的 `projectPath`（fix-53 起任务会话继承应用）；
 * 没有时按 `employeeSessionKey` / `sessionKey` 回查会话→应用映射。
 * 归档会话不计（与侧栏归档区语义一致）。
 */
import { isRunningDispatch, type DispatchItem } from '../../store/slices/dispatch.slice';
import type { Session } from '../../store/sessionSlice';

export interface RunningIndexInput {
  /** 侧栏当前可见的全量会话（含归档；归档内部跳过）。 */
  sessions: readonly Session[];
  /** 会话 id → 应用路径（侧栏的 `projects` prop）。 */
  projectCwdBySessionId: Record<string, string>;
  /** `dispatch.items`（sidecar 事件投影）。 */
  dispatchItems?: readonly DispatchItem[] | null;
  /** registry 判据注入（生产传 `chatTaskRegistry.isProcessing`）。 */
  isSessionRunning: (sessionId: string) => boolean;
}

/** cwd → 运行中任务数（只含 > 0 的分组）。 */
export function indexRunningByProjectPath(opts: RunningIndexInput): Map<string, number> {
  const out = new Map<string, number>();
  const bump = (cwd: string) => out.set(cwd, (out.get(cwd) ?? 0) + 1);

  const sessionIds = new Set<string>();
  for (const s of opts.sessions) {
    sessionIds.add(s.id);
    if (s.archived) continue;
    const cwd = opts.projectCwdBySessionId[s.id];
    if (cwd && opts.isSessionRunning(s.id)) bump(cwd);
  }

  for (const d of opts.dispatchItems ?? []) {
    if (!isRunningDispatch(d)) continue;
    const targetId = d.employeeSessionKey || d.sessionKey;
    // 该会话已被 registry 计过 ⇒ 不重复计（镜像行级 `runningDispatch && !isRunning`）。
    if (targetId && sessionIds.has(targetId) && opts.isSessionRunning(targetId)) continue;
    const cwd =
      d.projectPath ||
      (d.employeeSessionKey ? opts.projectCwdBySessionId[d.employeeSessionKey] : undefined) ||
      (d.sessionKey ? opts.projectCwdBySessionId[d.sessionKey] : undefined);
    if (cwd) bump(cwd);
  }

  return out;
}