/**
 * `stage/components/dispatchTaskActions.ts` —— 老板页右栏「任务」Tab 的**派工跳转动作**。
 *
 * ── 为什么抽出来（v1.0.39 · 真机 2026-12-11 21:13）──────────────────────────
 *
 * 用户现场：右栏「任务」Tab 里派工条目**看得见**（Codey / Rusty「进行中」），
 * 但点「查看执行 →」**点了没反应**（用户批注 1）。
 *
 * 旧实现（`right-panel.tsx` 内联的两个 `useCallback`）有两个致命点：
 *   ① `await ensureSessionLoaded(...)` **在前**、`handleViewSession(...)` **在后**
 *      ⇒ 拉数据慢/失败时，视图迟迟不切 ⇒ 用户看到的就是「点了没反应」；
 *   ② 缺 `employeeSessionKey` 时 `if (!key) return;` —— **静默**返回
 *      ⇒ 用户永远不知道为什么点不动。
 *
 * ⇒ 修法（把「点了有反应」这件事变成**可测的纯动作**）：
 *   · **先切视图 + 选中**，再补数据（补数据失败也已经有反馈了）；
 *   · 缺 key ⇒ **可见提示**，不再无声无息；
 *   · 切视图走**窗口导航的唯一机制**（`requestNavigateToSessions`，
 *     注册点 `app/windowNavigation.ts`）⇒ 不再依赖 Tauri 事件往返。
 *
 * ── 为什么用「注入依赖」而不是直接 import store ──────────────────────────────
 *
 * 本仓的既有惯例（`ceoSessionTitle` / `ceoSessionWaiting` / `deleteCeoSessionWithFeedback`）：
 * **纯逻辑抽出来 + 薄组件接线** ⇒ 逻辑能被单测钉住，组件只负责渲染。
 * 这里把「切视图 / 入库 / 提示」三个副作用作为依赖注入 ⇒
 * 测试里可以断言**调用顺序**（先切视图后补数据），这是本 bug 的核心。
 *
 * @module stage/components/dispatchTaskActions
 */

import type { DispatchItem } from '../../store/slices/dispatch.slice';

/** 跳转动作需要的三样能力（由调用方接线）。 */
export interface DispatchTaskActionDeps {
  /** 选中会话（`switchActiveSession`）。 */
  switchSession: (sessionId: string) => void;
  /** 把会话拉进 store（入库 + 按应用分组 + 水合正文）。 */
  ensureLoaded: (arg: {
    sessionKey: string;
    projectId: string | null;
    projectPath: string | null;
  }) => Promise<void>;
  /** 切到「员工」页（窗口导航的唯一机制）。 */
  navigateToSessions: () => void;
  /** 可见提示（`showAppToast`）。 */
  notify: (message: string, kind: 'info' | 'error') => void;
}

/** 「查看执行过程 →」需要的两样能力（工作流任务那条路径用）。 */
export type DispatchTaskViewDeps = Pick<
  DispatchTaskActionDeps,
  'switchSession' | 'navigateToSessions'
>;

/**
 * 打开**派工条目**对应的员工会话（右栏「任务」Tab 的「查看执行 →」）。
 *
 * ⚠️ 顺序是**契约**：先 `switchSession` + `navigateToSessions`（用户立刻看到变化），
 *   再 `await ensureLoaded`（补数据）。
 *   反过来就是「点了半天没反应」——真机 2026-12-11 的原始症状。
 */
export async function openDispatchTaskSession(
  item: DispatchItem,
  deps: DispatchTaskActionDeps,
): Promise<void> {
  const key = item.employeeSessionKey;
  if (!key) {
    // ⭐ 不再静默 return（真机：用户点了完全不知道为什么没反应）。
    deps.notify('这条派工没有关联的员工会话（员工还没启动）', 'error');
    return;
  }
  // ① 先切视图 + 选中（保证「点了有反应」）。
  deps.switchSession(key);
  deps.navigateToSessions();
  try {
    // ② 再把会话拉进 store（入库 + 按应用分组 + 水合正文）。
    //   ⭐ fix-53 —— 带上派工快照里的应用信息：该会话可能是 sidecar 刚建的
    //     （文件尚未落盘 ⇒ /api/sessions 还查不到），这时用快照兜底分组。
    await deps.ensureLoaded({
      sessionKey: key,
      projectId: item.projectId ?? null,
      projectPath: item.projectPath ?? null,
    });
  } catch (e) {
    console.warn('[dispatchTaskActions] ensureSessionLoaded failed:', e);
    // 视图已经切过去了 ⇒ 用户至少看得见「切到员工页了」；再补一条可见提示。
    deps.notify('员工会话暂时打不开（后端还没读到这条会话）', 'error');
  }
}

/**
 * 打开一条**已有**会话（工作流任务「查看执行过程 →」那条路径）。
 *
 * ⭐ 同样会切视图 —— 旧实现只 `switchActiveSession` + 发 Tauri 事件，
 *   事件丢了就是「点了没反应」。
 */
export function viewTaskSession(sessionId: string, deps: DispatchTaskViewDeps): void {
  deps.switchSession(sessionId);
  deps.navigateToSessions();
}
