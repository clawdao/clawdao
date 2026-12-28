/**
 * SessionSectionIndex.test.tsx — 批注（2026-12-13 十一次）守卫
 *
 * 设计目的（用户原话）：「列表太长、窗口又很小，在不同类别之间切换会非常麻烦 ⇒
 * 把大的类别分组固定下来，点击就能快速进入那个分组的头条位置」。
 * 形态（十一次确认）：放在会话列**下面一行**，且**只显示当前被隐藏的**类别
 * （已经在屏幕里的不需要入口）。
 *
 *   I1 只列「被隐藏」的类别：整块滚出视口（上或下）才算隐藏；露一行就算可见。
 *   I2 顺序 = 内容顺序（置顶 → 应用 → 任务 → 归档）。
 *   I3 点一下 ⇒ 滚动容器 scrollTo 到该类别顶部（跳到头条位置）。
 *   I4 全部可见 / 空清单 ⇒ 整条导航不渲染。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SessionSectionIndex, pickHiddenSectionKeys } from '../SessionSectionIndex';

const SECTIONS = [
  { key: 'pinned', label: '置顶', count: 2 },
  { key: 'apps', label: '应用', count: 3 },
  { key: 'tasks', label: '任务', count: 1 },
  { key: 'archived', label: '归档', count: 4 },
];

type Rect = { top: number; bottom: number };

function rect(top: number, height = 100): Rect {
  return { top, bottom: top + height };
}

describe('pickHiddenSectionKeys（只挑被隐藏的类别）', () => {
  it('I1a 整块在视口下方 ⇒ 隐藏；整块在上方 ⇒ 隐藏', () => {
    expect(
      pickHiddenSectionKeys(
        SECTIONS,
        [
          { key: 'pinned', ...rect(-300) },
          { key: 'apps', ...rect(-100) },
          { key: 'tasks', ...rect(900) },
          { key: 'archived', ...rect(1200) },
        ],
        0,
        500,
      ),
    ).toEqual(['pinned', 'apps', 'tasks', 'archived']);
  });

  it('I1b 只要有一条边在视口里 ⇒ 可见（不给入口，避免 1px 抖动）', () => {
    expect(
      pickHiddenSectionKeys(
        SECTIONS,
        [
          { key: 'pinned', ...rect(-50) }, // 底部 50 在视口内
          { key: 'apps', ...rect(450) }, // 顶部 450 在视口内
          { key: 'tasks', ...rect(600) }, // 完全在下面
          { key: 'archived', ...rect(900) },
        ],
        0,
        500,
      ),
    ).toEqual(['tasks', 'archived']);
  });

  it('I1c 拿不到位置（元素还没渲染）⇒ 保留入口，宁多不少', () => {
    expect(pickHiddenSectionKeys(SECTIONS, [{ key: 'pinned', ...rect(0) }], 0, 500)).toEqual([
      'apps',
      'tasks',
      'archived',
    ]);
  });

  it('I2 顺序 = 内容顺序（已归档 → 归档 在最末）', () => {
    const keys = pickHiddenSectionKeys(
      SECTIONS,
      SECTIONS.map((s, i) => ({ key: s.key, ...rect(-1000 + i) })),
      0,
      500,
    );
    expect(keys).toEqual(['pinned', 'apps', 'tasks', 'archived']);
  });

  it('I4 全可见 ⇒ 空数组', () => {
    expect(
      pickHiddenSectionKeys(
        SECTIONS,
        SECTIONS.map((s) => ({ key: s.key, ...rect(100) })),
        0,
        500,
      ),
    ).toEqual([]);
  });
});

/** 造一个带 `[data-section-key]` 子节点的"滚动容器"（不依赖真实布局）。 */
function makeContainer(tops: Record<string, number>) {
  const container = document.createElement('div');
  container.scrollTop = 0;
  container.getBoundingClientRect = () => ({ top: 0, bottom: 500 } as DOMRect);
  for (const [key, top] of Object.entries(tops)) {
    const el = document.createElement('div');
    el.setAttribute('data-section-key', key);
    el.getBoundingClientRect = () => ({ top, bottom: top + 100 } as DOMRect);
    container.appendChild(el);
  }
  const scrollTo = vi.fn();
  container.scrollTo = scrollTo as unknown as typeof container.scrollTo;
  return { container, scrollTo };
}

beforeEach(() => cleanup());
afterEach(() => cleanup());

describe('SessionSectionIndex（会话列下面一行的类别导航）', () => {
  it('I1 只渲染被隐藏的类别（可见的不给入口），顺序保持内容顺序', () => {
    const { container } = makeContainer({
      pinned: 100, // 可见
      apps: -300, // 滚到上方 ⇒ 隐藏
      tasks: 800, // 还在下方 ⇒ 隐藏
      archived: 1200,
    });
    render(<SessionSectionIndex sections={SECTIONS} scrollRef={{ current: container }} testId="idx" />);

    const items = screen.getAllByTestId(/^idx-item-/);
    expect(items.map((el) => el.getAttribute('data-testid'))).toEqual([
      'idx-item-apps',
      'idx-item-tasks',
      'idx-item-archived',
    ]);
    expect(screen.queryByTestId('idx-item-pinned')).toBeNull();
    expect(items[0].textContent).toContain('应用');
    expect(items[0].textContent).toContain('3');
  });

  it('I3 点「任务」⇒ 滚动容器 scrollTo 到该类别顶部', () => {
    const { container, scrollTo } = makeContainer({ tasks: 800 });
    render(<SessionSectionIndex sections={SECTIONS} scrollRef={{ current: container }} testId="idx" />);

    fireEvent.click(screen.getByTestId('idx-item-tasks'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0][0]).toMatchObject({ top: 800, behavior: 'smooth' });
  });

  it('I4 全部可见 ⇒ 整条导航不渲染', () => {
    const { container } = makeContainer({ pinned: 0, apps: 100, tasks: 200, archived: 300 });
    const { container: dom } = render(
      <SessionSectionIndex sections={SECTIONS} scrollRef={{ current: container }} testId="idx" />,
    );
    expect(dom.firstElementChild).toBeNull();
    expect(screen.queryByTestId('idx')).toBeNull();
  });

  it('I4b 空清单 ⇒ 不渲染', () => {
    const { container } = makeContainer({});
    const { container: dom } = render(
      <SessionSectionIndex sections={[]} scrollRef={{ current: container }} testId="idx" />,
    );
    expect(dom.firstElementChild).toBeNull();
  });
});
