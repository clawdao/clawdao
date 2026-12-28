/**
 * SessionSectionHeader.test.tsx — 批注（2026-12-13 八次）守卫
 *
 * 用户原话：「这个分组名称应该始终显示出来，也就是说，当下拉的时候，
 * 『已归档』就 fixed 最底部 …… 以此类推」。
 *
 * 八次批注做过「标签吸顶」；**十二次撤掉**：吸顶的不透明底色会盖住上一段最后一行
 * （截图里就是「只剩标题 + 一条空白带」= 用户说的「缝隙」）。类别跳转改由列底
 * 导航条（`SessionSectionIndex`）负责。
 *
 * 这里钉两件事：
 *   H1 默认**不吸顶**、不带铺底（普通流式标签，不覆盖任何会话行）。
 *   H2 `sticky` 仍是可选开关（默认关），开了才有 `sticky top-0` + 底色。
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SessionSectionHeader } from '../SessionSectionHeader';

describe('SessionSectionHeader — 分组名称始终可见', () => {
  it('H1 默认不吸顶、不铺底色（标签不覆盖任何会话行）', () => {
    const { container } = render(<SessionSectionHeader label="应用" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.textContent).toContain('应用');
    expect(el.className).not.toContain('sticky');
    expect(el.className).not.toContain('bg-claude-surface');
  });

  it('H1b rightSlot 仍在标签同一行（+ 新建应用 / 应用操作按钮不受影响）', () => {
    const { container } = render(
      <SessionSectionHeader label="应用" rightSlot={<button data-testid="slot">+</button>} />,
    );
    const el = container.firstElementChild as HTMLElement;
    expect(el.querySelector('[data-testid="slot"]')).toBeTruthy();
    expect(el.className).toContain('justify-between');
  });

  it('H2 sticky 是可选开关：只有显式打开才吸附 + 铺底色', () => {
    const { container } = render(<SessionSectionHeader label="任务" sticky />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.className).toContain('sticky');
    expect(el.className).toContain('top-0');
    expect(el.className).toContain('bg-claude-surface');
  });
});
