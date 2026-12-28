/**
 * lifecycle/CloseConfirmationDialog.tsx — Plan 045 (v1.0.29)
 *
 * The 3-option dialog that the graceful-close handshake shows
 * when the user clicks the X button with in-flight chat tasks.
 *
 * Wired by the parent (`<App>`) as a top-level component, so the
 * dialog persists across in-app navigation. Visibility is
 * controlled by the `closeConfirmation` Redux slice: when
 * `activeCount` is `null` the dialog is hidden, otherwise it
 * renders the message + the 3 buttons.
 *
 * Buttons (in display order, in priority order):
 *   1. 取消  — default-focused, plain danger-secondary styling. The
 *             "safe" choice — a user who mashed X probably didn't
 *             mean to lose work.
 *   2. 确认退出(任务将在后台继续,下次启动恢复)
 *             — secondary. Confirms the user understands the
 *             model: the in-flight task is dropped client-side
 *             but the bus-events SQLite overflow log + the
 *             post-restart EventSource replay will pick up where
 *             the run left off. (We currently don't actually
 *             restart-resume — that's Day 5 P1 — but the copy
 *             matches the contract we promise.)
 *   3. 停止所有任务并退出
 *             — danger. Aborts every chat task via
 *             `chatTaskRegistry.abort(sessionId)`, then confirms
 *             the close. Use this if the user is done and the
 *             app is in a wedged state.
 */
import React, { useEffect, useRef } from 'react';
import { Modal, Button } from 'antd';
import { useAppSelector } from '../store/hooks';
import { answerCloseRequest } from './window-close';
import { DIALOG_LAYERS } from '../components/common/dialog-layers';
import { CLOSE_CONFIRM_FALLBACK_MS } from './close-fallback';

export function CloseConfirmationDialog(): React.ReactElement | null {
  const activeCount = useAppSelector((s) => s.closeConfirmation?.activeCount ?? null);
  // Plan 062 W1.1.4 — 任何 close 请求都弹框,文案分两档。
  // activeCount !== null 即打开;0 = 无 chat task 但有后台 cron / 循环。
  const open = activeCount !== null;
  const answeredRef = useRef(false);

  // ⭐⭐ v1.0.34 / plan 085 W2 —— **10s 兜底**：弹窗画不出来（React 崩了 /
  //   层级被遮罩吃掉 / 用户不在）时，窗口不能永远关不掉。
  //   到点按**最安全默认**走：「后台继续并退出」（不丢正在跑的工作）。
  //   Rust 侧还有一份同样的兜底（前端整个挂掉时也要能关），见 `lifecycle.rs`。
  useEffect(() => {
    if (!open) {
      answeredRef.current = false;
      return;
    }
    answeredRef.current = false;
    const timer = setTimeout(() => {
      if (answeredRef.current) return;
      answeredRef.current = true;
      console.warn(
        `[close] 关闭确认 ${CLOSE_CONFIRM_FALLBACK_MS}ms 无回答 —— 按「后台继续并退出」兜底`,
      );
      void answerCloseRequest('allow-background');
    }, CLOSE_CONFIRM_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [open, activeCount]);

  if (!open || activeCount === null) return null;

  const hasTasks = activeCount > 0;

  /** 用户点了按钮 ⇒ 标记已回答，让兜底定时器闭嘴。 */
  const answer = (decision: 'cancel' | 'allow-background' | 'allow-stop') => {
    answeredRef.current = true;
    void answerCloseRequest(decision);
  };

  return (
    <Modal
      open={open}
      title={hasTasks ? `有 ${activeCount} 个会话正在运行` : '确定要退出吗'}
      footer={null}
      closable={false}
      maskClosable={false}
      keyboard={false}
      centered
      width={hasTasks ? 420 : 360}
      // ⭐ v1.0.34 / plan 085 W1 —— 关闭确认必须**盖住一切**（084 #11：
      //   antd 默认 1000，被 9900 的决策点遮罩压在下面 ⇒ 用户看不见）。
      zIndex={DIALOG_LAYERS.system}
    >
      <p style={{ marginTop: 0, color: 'var(--ant-color-text-secondary)', fontSize: 13 }}>
        {hasTasks
          ? '会话将在后台继续,下次启动恢复;或立即停止所有任务。'
          : '正在运行的后台任务(cron / 循环)将停止。'}
      </p>
      <p style={{ margin: '4px 0 0', color: 'var(--ant-color-text-tertiary)', fontSize: 12 }}>
        {CLOSE_CONFIRM_FALLBACK_MS / 1000} 秒内不选择,将自动按「后台继续」退出。
      </p>
      <div style={{ display: 'flex', gap: 8, marginTop: 20 }}>
        <Button
          block
          autoFocus
          onClick={() => answer('cancel')}
        >
          取消
        </Button>
        <Button
          block
          type="primary"
          onClick={() => answer('allow-background')}
        >
          {hasTasks ? '后台继续' : '退出'}
        </Button>
        {hasTasks && (
          <Button
            block
            danger
            type="text"
            onClick={() => answer('allow-stop')}
          >
            停止并退出
          </Button>
        )}
      </div>
    </Modal>
  );
}
