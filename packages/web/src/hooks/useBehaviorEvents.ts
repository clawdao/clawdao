/**
 * `useBehaviorEvents` —— 把「用户实际在干什么」变成**可审计的事件**。
 *
 * ── 为什么需要它（plan 061 W1 / P-7）───────────────────────────────────
 *   plan 061 §1.5 **P-7** 记着：项目**没有 react-router**（导航是
 *   `App.tsx` 的 `useState<ViewType>`）⇒ 「`<Outlet/>` / `useLocation` 自动埋点」
 *   **不可实现** ⇒ 只能挂在 **view 切换处**。
 *
 *   ⭐ 而 view 切换的**调用点有 20 多处**（`setActiveView(...)` 遍布 App.tsx 与
 *   各面板）⇒ 逐个埋 = 漏一个就少一类事件 ⇒ **本 hook 只订阅 `activeView`
 *   这一个值** ⇒ 所有切换路径（按钮 / 事件监听 / 深链）**自动全覆盖**。
 *
 * ── 覆盖的事件（plan 061 §3.2 的 W1 行为集）──────────────────────────
 *   | 事件 | 何时 | payload |
 *   |---|---|---|
 *   | `session_start` | 应用挂载 | `view` |
 *   | `session_end` | 应用卸载 | — |
 *   | `page_view` | 切进某个 view | `page` / `from` |
 *   | `page_leave` | 离开某个 view | `page` / `duration_ms` |
 *   | `app_switch` | 切换当前应用 | `app_id` / `from` |
 *
 *   ⚠️ **W1 行为集里还有 `feature_used` / `interaction`** —— 那两类是
 *   「关键按钮 / 通用交互」，**散落在几十个组件里**，本轮**不做逐个埋**
 *   （061 的最小闭环 = 上表 5 类 + 已有的 `feature_used` 手动调用）。
 *
 * ── 出口 ────────────────────────────────────────────────────────────────
 *   全部走 `getBehaviorTracker()` ⇒ `audit_record` ⇒ sidecar ⇒ 审计 JSONL。
 *   ⇒ **单一机制**（不另开通道）。
 */
import { useEffect, useRef } from 'react';

import { getBehaviorTracker } from '../services/telemetry/behavior';
import { useAppSelector } from '../store/hooks';
import { selectActiveProject } from '../store/slices/project.slice';

/**
 * @param activeView 当前视图（`App.tsx` 的 `useState<ViewType>`）
 */
export function useBehaviorEvents(activeView: string): void {
  const activeProject = useAppSelector(selectActiveProject);
  const tracker = getBehaviorTracker();

  const prevViewRef = useRef<string | null>(null);
  const enteredAtRef = useRef<number>(Date.now());
  const prevProjectIdRef = useRef<string | null>(null);

  // ① session_start / session_end —— 挂载 / 卸载各一次。
  useEffect(() => {
    tracker.track({ type: 'session_start', properties: { view: activeView } });
    return () => {
      tracker.track({ type: 'session_end', properties: {} });
      // ⭐ 卸载时把还没发出去的事件再试一次（不保证成功，但尽力）。
      void tracker.flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker]);

  // ② page_leave / page_view —— 只在 view **真的变了**时记。
  useEffect(() => {
    const prev = prevViewRef.current;
    if (prev === null) {
      // 首次：只记「进入」，不记「离开」（没有上一个页面）。
      prevViewRef.current = activeView;
      enteredAtRef.current = Date.now();
      return;
    }
    if (prev === activeView) return;

    const durationMs = Date.now() - enteredAtRef.current;
    tracker.track({ type: 'page_leave', properties: { page: prev, duration_ms: durationMs } });
    tracker.track({ type: 'page_view', properties: { page: activeView, from: prev } });
    prevViewRef.current = activeView;
    enteredAtRef.current = Date.now();
  }, [activeView, tracker]);

  // ③ app_switch —— 当前应用变了就记一条。
  const projectId = activeProject?.id ?? null;
  useEffect(() => {
    const prev = prevProjectIdRef.current;
    if (prev === null) {
      prevProjectIdRef.current = projectId;
      return;
    }
    if (prev === projectId) return;
    tracker.track({
      type: 'app_switch',
      properties: { app_id: projectId ?? '', from: prev },
    });
    prevProjectIdRef.current = projectId;
  }, [projectId, tracker]);
}

export default useBehaviorEvents;
