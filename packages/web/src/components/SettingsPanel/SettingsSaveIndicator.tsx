/**
 * SettingsSaveIndicator —— 设置面板的「已保存」提示（v1.0.37 / plan 150）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 *
 * 用户报（2026-11-25，图 4）：「设置页**没有保存按钮**，离开再回来就恢复了」。
 *
 * 修复方式不是加一个「保存」按钮，而是**改成自动保存**（用户已拍板）：
 * 改了就落盘（300ms 防抖 + 关窗时立即 flush）。
 * ⇒ 但自动保存有个副作用：**用户不知道到底存没存上**。
 *   ⇒ 这里给一个 1.6 秒的轻量提示：落盘完成 ⇒ 闪一下「已保存」。
 *
 * ⭐ 真值在 `store/settingsPersistence.ts` 的 `onSettingsSaved` 事件上 ——
 *   组件不关心落盘怎么实现的（单一机制）。
 */
import React, { useEffect, useRef, useState } from 'react';

import { onSettingsSaved } from '../../store/settingsPersistence';

/** 「已保存」提示停留时长（毫秒）。 */
const VISIBLE_MS = 1600;

export const SettingsSaveIndicator: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const unsubscribe = onSettingsSaved(() => {
      setVisible(true);
      // ⭐ 清掉上一个定时器 —— 否则连续两次保存时，第一次的定时器会
      //   提前把提示关掉（用户会看到「闪一下就没了」）。
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setVisible(false);
      }, VISIBLE_MS);
    });
    return () => {
      unsubscribe();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  if (!visible) return null;

  return (
    <span
      data-testid="settings-save-indicator"
      className="text-xs text-claude-textSecondary flex items-center gap-1"
      role="status"
      aria-live="polite"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-claude-accent" />
      已保存
    </span>
  );
};

export default SettingsSaveIndicator;
