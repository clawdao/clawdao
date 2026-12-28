/**
 * `features/task-center/components/StatCards.tsx` —— 统计卡区（**永不换行** + 溢出指示）
 *
 * ## 用户 2026-11-15 批注原话（必须满足的三条）
 *
 * > ① 「**今日完成和本周完成合并到一个里面**」
 * > ② 「**显示在一行，如果装窄就用 scroll-x，也不要出现两行**」
 * > ③ 「**滑到头的时候，应该出现 `《` 或 `》` 显示还有内容**」
 *
 * ## 落法（设计底稿 §5① 第 1~4 条 + demo v9 实测形态）
 *
 * 1. `.stat-grid` 用 `flex-wrap: nowrap` + `overflow-x: auto` ⇒ **绝不出现第二行**
 *    （第二行会被误读成「还有一组不同的数据」）。
 * 2. 每张卡 `flex: 1 0 152px` ⇒ 宽屏平铺一行，窄屏横向滚动。
 * 3. ⭐ **溢出指示**：左边还有内容 ⇒ 左缘 `《`；右边还有内容 ⇒ 右缘 `》`；
 *    **滑到头该侧消失**（滚到最左 ⇒ `《` 消失；滚到最右 ⇒ `》` 消失）。
 *    - 两侧各一个，**各按自己的方向消失**（只做半边 ⇒ 滚到另一头就无从知道还有内容）；
 *    - 箭头**只压在卡片内边距上**（`-11px` < 15px padding）⇒ **不遮任何文字**；
 *    - 配**渐隐遮罩** ⇒ 被裁的那张卡是「淡出」而不是「被压住」；
 *    - 可点击 ⇒ 按 `0.8 × clientWidth` 平滑滚动；带 `title` + `aria-label`。
 * 4. ⭐ **两个区域都要有**：任务中心 `statGrid` 与 Issue 工作台 `fbStats`
 *    **各自独立**判断溢出 ⇒ 本组件是**通用**的，每个实例各自持 ref。
 *
 * @module features/task-center/components/StatCards
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/** 一张统计卡。 */
export interface StatCard {
  /** 稳定 key（也是 `data-testid` 后缀）。 */
  key: string;
  /** 标题（如「运行中」）。 */
  label: string;
  /** 单值展示。与 `values` 二选一。 */
  value?: string | number;
  /**
   * ⭐ 多周期值（「今日 · 本周完成」用）—— 一张卡里并排两个数，
   * **同源同聚合**，不拆成两张卡。
   */
  values?: Array<{ label: string; value: string | number }>;
  /** 副标题（数据来源说明，一句话）。 */
  hint?: string;
  /** 强调色：`blue` / `amber` / `green` / `red` / `neutral`。 */
  tone?: 'blue' | 'amber' | 'green' | 'red' | 'neutral' | 'purple';
}

const TONE_CLASS: Record<string, { value: string; dot: string }> = {
  blue: { value: 'text-claude-blue', dot: 'bg-claude-blue' },
  amber: { value: 'text-claude-warning', dot: 'bg-claude-warning' },
  green: { value: 'text-claude-accent', dot: 'bg-claude-accent' },
  red: { value: 'text-claude-error', dot: 'bg-claude-error' },
  purple: { value: 'text-claude-purple', dot: 'bg-claude-purple' },
  neutral: { value: 'text-claude-text', dot: 'bg-claude-textTertiary' },
};

export interface StatCardsProps {
  cards: StatCard[];
  /** 区域标识（`data-testid` 用；任务中心 `statGrid` / Issue 工作台 `fbStats`）。 */
  testId?: string;
  /** 无障碍分组名（`aria-label`）。 */
  ariaLabel?: string;
}

/**
 * 统计卡区。
 *
 * ⚠️ 溢出判断**只看这两个值**：`scrollWidth - clientWidth > 2`（容差防亚像素抖动）与
 *   `scrollLeft` 的边缘位置 —— 与 demo v9 的 `syncStatHints()` 逐条一致。
 */
export function StatCards({ cards, testId = 'statGrid', ariaLabel = '统计' }: StatCardsProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [hasLeft, setHasLeft] = useState(false);
  const [hasRight, setHasRight] = useState(false);

  /** 重算溢出指示（滚动 / 尺寸变化 / 卡片内容变化都要调）。 */
  const sync = useCallback(() => {
    const el = gridRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const over = max > 2;
    // ⭐ 滑到头该侧消失：最左 ⇒ 左缘没有；最右 ⇒ 右缘没有
    setHasLeft(over && el.scrollLeft > 2);
    setHasRight(over && el.scrollLeft < max - 2);
  }, []);

  // 布局后先算一次（首帧就有正确的指示），再挂滚动/尺寸监听
  useLayoutEffect(() => {
    sync();
  }, [sync, cards]);

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    el.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    // 卡片数量/文案变化 ⇒ 溢出情况要重算（demo v9 的 `renderStats()` 末尾也调了）
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => sync());
      observer.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', sync);
      window.removeEventListener('resize', sync);
      observer?.disconnect();
    };
  }, [sync]);

  /** 点箭头 ⇒ 按 0.8 × clientWidth 平滑滚动（demo v9 逐字一致）。 */
  const scrollByDir = useCallback((dir: -1 | 1) => {
    const el = gridRef.current;
    if (!el) return;
    const delta = Math.round(el.clientWidth * 0.8);
    el.scrollBy({ left: dir * delta, behavior: 'smooth' });
  }, []);

  if (!cards || cards.length === 0) return null;

  return (
    <div className="relative mb-4" data-testid={`${testId}-wrap`}>
      {/* 渐隐遮罩：被裁掉的卡是「淡出」而不是「被压住」 */}
      <div
        aria-hidden="true"
        data-testid={`${testId}-fade-left`}
        data-on={hasLeft ? 'true' : 'false'}
        className={`pointer-events-none absolute left-0 top-0 bottom-1 w-[38px] z-[2] transition-opacity duration-150 from-claude-surface via-claude-surface/75 to-transparent bg-gradient-to-r ${
          hasLeft ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <div
        aria-hidden="true"
        data-testid={`${testId}-fade-right`}
        data-on={hasRight ? 'true' : 'false'}
        className={`pointer-events-none absolute right-0 top-0 bottom-1 w-[38px] z-[2] transition-opacity duration-150 from-claude-surface via-claude-surface/75 to-transparent bg-gradient-to-l ${
          hasRight ? 'opacity-100' : 'opacity-0'
        }`}
      />

      {/* ⭐ 一行，永不换行；装不下就横向滚动 */}
      <div
        ref={gridRef}
        role="list"
        aria-label={ariaLabel}
        data-testid={testId}
        data-stat-count={cards.length}
        className="flex flex-nowrap gap-[11px] overflow-x-auto pb-1"
        style={{ scrollbarWidth: 'thin' }}
      >
        {cards.map(card => {
          const tone = TONE_CLASS[card.tone || 'neutral'] || TONE_CLASS.neutral;
          return (
            <div
              key={card.key}
              role="listitem"
              data-testid={`${testId}-card`}
              data-card-key={card.key}
              className="flex flex-col gap-1 rounded-xl border border-claude-border bg-claude-surface px-4 py-3 min-w-0"
              // ⭐ `flex: 1 0 152px` —— 可压缩但不塌（demo v9 `.stat`）
              style={{ flex: '1 0 152px' }}
            >
              <div className="flex items-center gap-1.5 text-[11px] text-claude-textSecondary whitespace-nowrap">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} />
                {card.label}
              </div>
              {card.values && card.values.length > 0 ? (
                <div className="flex items-baseline gap-3 whitespace-nowrap" data-testid={`${testId}-v2`}>
                  {card.values.map(entry => (
                    <div key={entry.label} className="flex items-baseline gap-1">
                      <b className={`text-[19px] font-semibold tabular-nums ${tone.value}`}>{entry.value}</b>
                      <span className="text-[10.5px] text-claude-textTertiary">{entry.label}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  className={`text-[19px] font-semibold tabular-nums whitespace-nowrap ${tone.value}`}
                >
                  {card.value ?? '—'}
                </div>
              )}
              {card.hint ? (
                <div className="text-[10.5px] text-claude-textTertiary whitespace-nowrap truncate" title={card.hint}>
                  {card.hint}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* ⭐ 溢出指示（左缘《 / 右缘》），滑到头该侧消失 */}
      <button
        type="button"
        data-testid={`${testId}-hint-left`}
        data-show={hasLeft ? 'true' : 'false'}
        title="向左查看更多"
        aria-label="向左查看更多"
        tabIndex={hasLeft ? 0 : -1}
        aria-hidden={hasLeft ? undefined : 'true'}
        onClick={() => scrollByDir(-1)}
        className={`absolute left-[-11px] top-1/2 -translate-y-1/2 z-[4] h-[22px] w-[22px] items-center justify-center rounded-full border border-claude-border bg-claude-surface text-[13px] font-bold leading-none text-claude-textSecondary shadow-sm hover:text-claude-text ${
          hasLeft ? 'flex' : 'hidden'
        }`}
      >
        《
      </button>
      <button
        type="button"
        data-testid={`${testId}-hint-right`}
        data-show={hasRight ? 'true' : 'false'}
        title="向右查看更多"
        aria-label="向右查看更多"
        tabIndex={hasRight ? 0 : -1}
        aria-hidden={hasRight ? undefined : 'true'}
        onClick={() => scrollByDir(1)}
        className={`absolute right-[-11px] top-1/2 -translate-y-1/2 z-[4] h-[22px] w-[22px] items-center justify-center rounded-full border border-claude-border bg-claude-surface text-[13px] font-bold leading-none text-claude-textSecondary shadow-sm hover:text-claude-text ${
          hasRight ? 'flex' : 'hidden'
        }`}
      >
        》
      </button>
    </div>
  );
}

export default StatCards;
