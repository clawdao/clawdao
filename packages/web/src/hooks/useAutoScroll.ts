/**
 * useAutoScroll — 智能自动滚动 hook
 *
 * 实现 Codex-style 自动滚动行为：
 * - 新消息到来 → 自动滚到底部
 * - 用户手动上翻（查看历史）→ 暂停 auto-scroll
 * - 暂停期间新消息到来 → 不抢滚动，右下角出现 ⬇️ 按钮
 * - 用户点击 ⬇️ 按钮或手动滚到底部 → 恢复 auto-scroll
 *
 * v1.0.25 — 立即执行 (27-service-separation-plan.md §13)
 */

import { useState, useRef, useEffect, useCallback } from 'react';

interface UseAutoScrollOptions {
  /** 依赖值变化时触发 auto-scroll（如 messages.length, stream chunk） */
  deps: unknown[];
  /** 是否默认启用（默认 true） */
  enabled?: boolean;
  /** 底部判定阈值 px（默认 100） */
  threshold?: number;
}

interface UseAutoScrollReturn {
  /** 绑定到消息列表容器的 ref */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** 绑定到末尾锚点的 ref */
  anchorRef: React.RefObject<HTMLDivElement | null>;
  /** 手动滚动到底部 */
  scrollToBottom: (smooth?: boolean) => void;
  /** 是否暂停 auto-scroll（用户手动上滚时 true） */
  isPaused: boolean;
  /** 滚动到底部的按钮（用户上滚后出现） */
  showScrollButton: boolean;
}

export function useAutoScroll({
  deps,
  enabled = true,
  threshold = 100,
}: UseAutoScrollOptions): UseAutoScrollReturn {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const isPausedRef = useRef(false);

  // 检测用户是否在底部
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
      isPausedRef.current = !atBottom;
      setIsPaused(!atBottom);
      if (atBottom) {
        setShowScrollButton(false);
      }
    };

    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => el.removeEventListener('scroll', handleScroll);
  }, [threshold]);

  // 新消息到来时自动滚到底部（除非用户手动上翻）
  useEffect(() => {
    if (!enabled || isPausedRef.current) return;
    anchorRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [...deps, enabled]);

  const scrollToBottom = useCallback((smooth = true) => {
    anchorRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
    isPausedRef.current = false;
    setIsPaused(false);
    setShowScrollButton(false);
  }, []);

  // 当有新消息且用户暂停滚动时，显示 ⬇️ 按钮
  useEffect(() => {
    if (isPaused && deps.some((d) => d !== undefined)) {
      setShowScrollButton(true);
    }
  }, [deps, isPaused]);

  return {
    containerRef,
    anchorRef,
    scrollToBottom,
    isPaused,
    showScrollButton,
  };
}
