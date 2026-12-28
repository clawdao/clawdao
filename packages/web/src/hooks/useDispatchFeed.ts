/**
 * `hooks/useDispatchFeed.ts` —— 派工列表的**全局刷新** + 任务会话入库。
 *
 * ⭐ v1.0.33 / fix-52：任务 Tab 与员工会话的「执行中」徽章都不该依赖
 * 「用户正好在看 CEO 会话」—— SSE 只订阅了当前打开的 topic，
 * 切走就收不到 `dispatch.started`。
 *
 * ⇒ 这里用一个**低频轮询**兜底（8s），加上 SSE（`dispatchBridge`）的即时插入：
 *   · SSE 在线 ⇒ 立刻出现 / 立刻收敛；
 *   · SSE 不在线（别的页面 / 刚刷新）⇒ 下一次轮询补上。
 *
 * ⭐⭐ v1.0.33 / fix-53 —— 还要把**任务会话**拉进 Redux：
 * 派工现在每次新建 `clawdao:employee:<id>:<sid>`，而前端会话列表来自
 * `/api/sessions`（只在启动时全量加载一次）⇒ 新会话不会自己出现。
 * 这里对每条派工做一次幂等的 `ensureSessionLoaded`（带应用 hint），
 * 侧栏就能**立刻**看到这次任务并按应用分组。
 *
 * ⚠️ 轮询失败**不清空**列表（网络抖动不该让任务消失）——
 *   见 `dispatch.slice` 的 rejected 分支。
 *
 * @module hooks/useDispatchFeed
 */

import { useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';
import { useAppDispatch } from '../store/hooks';
import { refreshDispatches } from '../store/slices/dispatch.slice';
import type { DispatchItem } from '../store/slices/dispatch.slice';
import { ensureSessionLoaded, refreshSessionExecSteps } from '../store/sessionSlice';
import type { RootState } from '../store';

const REFRESH_INTERVAL_MS = 8_000;

/**
 * ⭐ v1.0.34 / plan 089 —— 派工**运行中**刷新任务会话执行步骤的节奏。
 *
 * ⚠️ 为什么是 3s 而不是复用上面那个 8s：8s 是「派工**列表**」的刷新节奏
 * （列表变化很慢），而执行步骤是用户**盯着看**的东西 ⇒ 8s 的延迟会被读成「卡住」。
 *
 * ⚠️ 页面隐藏时不刷（省电 + 不打扰 sidecar；回来时 8s 那条会补）。
 */
const REFRESH_STEPS_INTERVAL_MS = 3_000;

/** 稳定空数组（`?? []` 每次都会新建引用 ⇒ 无 `dispatch` 切片时会渲染死循环）。 */
const NO_DISPATCHES: DispatchItem[] = [];

export function useDispatchFeed(): void {
  const dispatch = useAppDispatch();
  const items = useSelector((state: RootState) => state.dispatch?.items ?? NO_DISPATCHES);
  const sessions = useSelector((state: RootState) => state.session.sessions);
  /** 已经尝试入库过的会话 key（避免每条派工每帧重复打 HTTP）。 */
  const attempted = useRef(new Set<string>());

  useEffect(() => {
    // 首帧立即拉一次（刷新后恢复「正在执行」）
    void dispatch(refreshDispatches());
    const timer = window.setInterval(() => {
      // 页面隐藏时不打扰 sidecar（回来时立刻补一次）
      if (document.visibilityState === 'hidden') return;
      void dispatch(refreshDispatches());
    }, REFRESH_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void dispatch(refreshDispatches());
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [dispatch]);

  // ⭐ fix-53 —— 派工的任务会话入库（幂等：同一 key 只尝试一次）。
  //
  // ⚠️ 只依赖 `items`：SSE / 轮询每次替换数组 ⇒ 新派工立刻被看到。
  //   `sessions` 只用于判断「是不是已经在列表里」，避免无谓请求；
  //   把它放进依赖会让每加一条消息都重跑这个 effect。
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  useEffect(() => {
    const known = new Set(sessionsRef.current.map((s) => s.id));
    const now = Date.now();
    for (const item of items as DispatchItem[]) {
      const key = item.employeeSessionKey;
      if (!key) continue;
      const running = item.status === 'running' || item.status === 'queued';
      // ⚠️ 只处理**刚发生**的派工：轮询会带回 24h 内的历史条目（最多 50 条），
      //   而那些会话早就在磁盘上、启动时的 `loadSessions` 已经列进侧栏了
      //   ⇒ 再逐条 `ensureSessionLoaded` = 启动时几十次全量扫描 + hydrate。
      const endedRecently =
        !running && !!item.endedAt && now - new Date(item.endedAt).getTime() < 5 * 60 * 1000;
      if (!running && !endedRecently) continue;
      if (known.has(key) && running) continue;
      // ⭐ 状态换档（running → done/failed）时**再试一次**：
      //   派工刚启动那一刻会话文件可能还没落盘 ⇒ 第一次只拿到壳
      //   （标题是「与 <id> 的会话」）⇒ 完成后补真实标题 / 消息 / 分组。
      const attemptKey = `${key}|${item.status}`;
      if (attempted.current.has(attemptKey)) continue;
      attempted.current.add(attemptKey);
      // ⭐⭐ v1.0.39 —— **失败必须能重试**。
      //
      // 真机 2026-12-11 21:13：CEO 派了 3 单 ⇒ 磁盘上有 3 个任务会话文件、
      // `GET /api/sessions` 也返回它们，但员工页**一条都没有**
      // （webview 的 localStorage 里连这些会话的痕迹都没有 ⇒ 前端从未入库）。
      //
      // 旧实现把水位记在**尝试之前** ⇒ 那一次 `ensureSessionLoaded` 一旦失败
      // （sidecar 读不到 / 网络抖动 / 会话文件还没落盘）
      // ⇒ 这一单**永远**不会再入库 ⇒ 员工页永远看不见它。
      // ⇒ 现在：失败就把水位撤掉 ⇒ 下一轮（8s 后）再试 ⇒ 不会「一次错过就永久错过」。
      void dispatch(
        ensureSessionLoaded({
          sessionKey: key,
          projectId: item.projectId ?? null,
          projectPath: item.projectPath ?? null,
        }),
      )
        .unwrap()
        .catch(() => {
          attempted.current.delete(attemptKey);
        });
    }
  }, [items, dispatch]);

  // ⭐ v1.0.34 / plan 089 —— **派工运行中周期刷新任务会话的执行步骤**（断点 B）。
  //
  //   没有它 ⇒ 任务会话的执行步骤只会被 hydrate 一次（派工刚起、文件还是空的）
  //   ⇒ **被派工的会话看不到执行步骤**（用户 2026-11-04 截图反馈）。
  //
  //   ⚠️ 用 ref 读最新 items：定时器**只建一次**（items 每 8s 换一次数组引用，
  //   若放进依赖 ⇒ 定时器会被反复重建 ⇒ 计时器漂移）。
  const itemsRef = useRef(items);
  itemsRef.current = items;
  /** 正在刷新中的任务会话（防重叠：一次 hydrate 慢于 3s 时不再叠加请求）。 */
  const refreshing = useRef(new Set<string>());

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      for (const item of itemsRef.current as DispatchItem[]) {
        if (item.status !== 'running' && item.status !== 'queued') continue;
        const key = item.employeeSessionKey;
        if (!key) continue;
        if (refreshing.current.has(key)) continue;
        refreshing.current.add(key);
        void dispatch(refreshSessionExecSteps(key)).finally(() => {
          refreshing.current.delete(key);
        });
      }
    }, REFRESH_STEPS_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [dispatch]);
}
