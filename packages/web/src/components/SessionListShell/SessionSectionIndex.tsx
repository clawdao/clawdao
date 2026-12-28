/**
 * SessionSectionIndex —— 会话列的**类别导航条**（置顶 / 应用 / 任务 / 归档）。
 *
 * ⭐⭐ 设计目的（批注 2026-12-13 十次）：列表太长、窗口太小 ⇒ 类别之间切换很麻烦，
 *   要把大类别**固定**成可点的入口，点一下就跳到该类别的**头条位置**。
 *
 * ⭐ 批注（2026-12-13 十一次）修正了两处形态：
 *   · 位置放到**下面一行**（会话列底部，滚动区外面，`shrink-0`）；
 *   · 只显示**当前被隐藏的**类别 —— 已经在屏幕里的类别不需要入口（本来就看得到），
 *     列表滚到哪，这条导航就只列「此刻看不见、但想跳过去」的那几个。
 *     （列表短到一屏放得下 ⇒ 一个都不显示，导航条自动消失。）
 *
 * 注意这是**导航**，不是「吸顶 / 堆叠」：不参与滚动、不盖住会话行，
 * 点击 = 把该类别第一条滚到可视区顶部（`container.scrollTo`，平滑）。
 *
 * `data-section-key` 约定：宿主给每个类别的容器加这个属性，导航条靠它在
 * 滚动容器里定位。宿主与导航之间只有这一个契约。
 */
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface SessionSectionIndexItem {
  /** 与宿主 `data-section-key` 一致。 */
  key: string;
  label: string;
  count?: number;
}

export interface SessionSectionIndexProps {
  /** 按**内容顺序**给（置顶 → 应用 → 任务 → 归档）。 */
  sections: readonly SessionSectionIndexItem[];
  /** 会话列表的滚动容器（算可见性 + 跳转都要它）。 */
  scrollRef: React.RefObject<HTMLElement | null>;
  testId?: string;
}

export interface SectionRect {
  key: string;
  top: number;
  bottom: number;
}

/**
 * 纯函数：挑出**当前被隐藏**的类别（整块都在视口之外）。
 *
 * 判据 = 区块与 [viewportTop, viewportBottom) **没有交集**：
 *   · 整块滚到视口上方（`bottom <= viewportTop`）⇒ 隐藏；
 *   · 整块还在视口下方（`top >= viewportBottom`）⇒ 隐藏；
 *   · 有一条边在视口里 ⇒ 可见（哪怕只露出一行，也算「看得到」，不给入口 ——
 *     避免导航条随着 1px 的滚动在显隐之间抖动）。
 * 拿不到位置（元素还没渲染）⇒ 视为隐藏并保留入口（宁多不少）。
 */
export function pickHiddenSectionKeys(
  sections: readonly SessionSectionIndexItem[],
  rects: ReadonlyArray<SectionRect>,
  viewportTop: number,
  viewportBottom: number,
): string[] {
  const byKey = new Map(rects.map((r) => [r.key, r]));
  return sections
    .filter((s) => {
      const r = byKey.get(s.key);
      if (!r) return true;
      return r.bottom <= viewportTop || r.top >= viewportBottom;
    })
    .map((s) => s.key);
}

export const SessionSectionIndex: React.FC<SessionSectionIndexProps> = ({
  sections,
  scrollRef,
  testId = 'session-section-index',
}) => {
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([]);
  // 宿主每次渲染都会传新数组 ⇒ 用签名做依赖，避免 effect / 监听器每次渲染都重装。
  const signature = sections.map((s) => `${s.key}:${s.label}:${s.count ?? ''}`).join('|');
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  const measure = useCallback(() => {
    const list = sectionsRef.current;
    const container = scrollRef.current;
    if (!container) return;
    const box = container.getBoundingClientRect();
    const rects: SectionRect[] = list.map((s) => {
      const el = container.querySelector<HTMLElement>(`[data-section-key="${s.key}"]`);
      if (!el) return { key: s.key, top: Infinity, bottom: Infinity };
      const r = el.getBoundingClientRect();
      return { key: s.key, top: r.top, bottom: r.bottom };
    });
    const next = pickHiddenSectionKeys(list, rects, box.top, box.bottom);
    setHiddenKeys((prev) => {
      if (prev.length === next.length && prev.every((k, i) => k === next[i])) return prev;
      return next;
    });
  }, [scrollRef]);

  // `useLayoutEffect`：首帧测量在**绘制前**完成 ⇒ 导航条不会先闪一下再多出来/少掉一行。
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    measure();
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      container.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [measure, scrollRef, signature]);

  const jumpTo = useCallback(
    (key: string) => {
      const container = scrollRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`[data-section-key="${key}"]`);
      if (!el) return;
      const top =
        el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    },
    [scrollRef],
  );

  const visibleItems = sections.filter((s) => hiddenKeys.includes(s.key));
  // 没有「被隐藏的类别」⇒ 整条导航不渲染（列表一屏放得下时不该出现）。
  if (visibleItems.length === 0) return null;

  return (
    <nav
      // 会话列**下面一行**：滚动容器之外（`shrink-0`）⇒ 常驻、不遮会话行、不随列表滚走。
      className="shrink-0 flex items-center gap-1 px-2 py-1 border-t border-claude-border/60 bg-claude-surface overflow-x-auto"
      data-testid={testId}
      aria-label="跳到已隐藏的类别"
    >
      {visibleItems.map((s) => (
        <button
          key={s.key}
          type="button"
          onClick={() => jumpTo(s.key)}
          title={`跳到「${s.label}」的第一条`}
          className="shrink-0 flex items-center gap-1 px-2 py-[2px] rounded-full text-[11px] leading-4 whitespace-nowrap text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
          data-testid={`${testId}-item-${s.key}`}
        >
          <span className="truncate">{s.label}</span>
          {typeof s.count === 'number' && (
            <span className="text-[10px] opacity-70 tabular-nums">{s.count}</span>
          )}
        </button>
      ))}
    </nav>
  );
};

export default SessionSectionIndex;
