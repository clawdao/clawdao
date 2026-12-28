/**
 * `hooks/usePendingQuestions.ts` —— ⭐ v1.0.37 / plan 147：
 * **全局待答问题清单**的轮询拉取。
 *
 * ## 为什么需要它（病根）
 *
 * `ask_user_question` 的弹窗事件只发到**提问所在会话**的 topic，
 * 而桌面端只为**当前打开的会话**持有 SSE ⇒ 用户不在那个员工任务会话时
 * **收不到事件** ⇒ 弹窗不出现（真机 2026-11-24：员工明说
 * 「弹窗没送到你那边」，只好把 A/B/C 手写进正文）。
 *
 * ⇒ sidecar 额外投一份给「发起派工的 CEO 会话」是**快路径**；
 *   本 hook 拉 `GET /api/ask-user-question/pending` 是**兜底路径**
 *   —— 用户不在 CEO 会话时，靠它把问题补回队列 + 挂上三级徽标。
 *
 * ## 范式（照抄 `useDispatchFeed`）
 *
 * · 8s 轮询（与派工列表同一节奏）；
 * · 页面隐藏时**不刷**（省电 + 不给 sidecar 加压）；
 * · 页面重新可见时**立刻补拉**一次；
 * · 拉取失败**不清空**已有清单（网络抖动不该让提示消失）。
 *
 * @module hooks/usePendingQuestions
 */

import { useEffect } from 'react';
import { useAppDispatch } from '../store/hooks';
import { syncPendingQuestions } from '../store/slices/askQuestion.slice';
import { listPendingQuestions } from '../services/http/gatewayService';

/** 与 `useDispatchFeed` 同一节奏（8s）。 */
const POLL_INTERVAL_MS = 8_000;

export function usePendingQuestions(): void {
  const dispatch = useAppDispatch();

  useEffect(() => {
    let disposed = false;

    const pull = async (): Promise<void> => {
      try {
        const { questions } = await listPendingQuestions();
        if (disposed) return;
        dispatch(syncPendingQuestions({ questions: questions ?? [] }));
      } catch (err) {
        // ⚠️ 拉取失败**不清空**清单（网络抖动不该让「有问题需要回答」消失）。
        if (import.meta.env.DEV) {
          console.warn('[usePendingQuestions] 拉取待答清单失败:', err);
        }
      }
    };

    // 首帧立即拉一次（刷新页面后恢复提示）
    void pull();
    const timer = window.setInterval(() => {
      // 页面隐藏时不打扰 sidecar（回来时立刻补一次）
      if (document.visibilityState === 'hidden') return;
      void pull();
    }, POLL_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [dispatch]);
}

export default usePendingQuestions;
