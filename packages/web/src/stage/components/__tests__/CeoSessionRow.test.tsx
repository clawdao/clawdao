/**
 * CeoSessionRow.test.tsx — v1.0.33 / fix-36 守卫
 *
 * ⭐⭐⭐ 为什么这个文件存在：右栏那个会话列表原本埋在 1200+ 行的
 *   `right-panel.tsx` 里（依赖十来个 slice）⇒ **没有任何能点、能打字、
 *   能断言的量具** ⇒ 「重命名点了没反应」这种 bug 可以一直躺着。
 *   ⇒ 把行抽成纯展示组件（`CeoSessionRow`，不碰 store/dispatch）之后，
 *   这里就能把**用户真实走的那条链路**钉死。
 *
 * ── 这个文件守什么 ────────────────────────────────────────────────────
 *   G1 点「重命名」按钮 ⇒ 进入重命名态，**且不会**误触发「选中会话」。
 *   G2 重命名态下输入新名字 + Enter ⇒ 提交的**就是刚输入的那个名字**。
 *   G3 ⭐⭐ 输入框**不得**嵌套在 `<button>` 里
 *      （HTML 规定 button 内不得有交互元素；嵌套会让按钮的 activation
 *        behavior 在点输入框时被再次触发、焦点归属也变得含糊）。
 *   G4 非重命名态显示展示名；点标题 ⇒ 选中会话。
 *   G5 Esc 取消重命名（不提交）。
 *   G6 blur 提交（与员工侧 SessionSidebar 的行为一致）。
 */
import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { CeoSessionRow } from '../CeoSessionRow';
import type { CeoChatSession } from '../../../store/slices/ceoChat.slice';

function makeSession(partial: Partial<CeoChatSession> = {}): CeoChatSession {
  return {
    id: 'ceo-1',
    title: '新会话 10/28 09:23',
    createdAt: '2026-10-28T00:00:00.000Z',
    updatedAt: '2026-10-28T00:00:00.000Z',
    messages: [
      { id: 'm1', role: 'user', content: '帮我看下这个报错' },
    ] as any,
    ...partial,
  } as CeoChatSession;
}

/** 受控的草稿 + 重命名态，模拟父组件（right-panel）真实持有的那两个 state。 */
function Harness({
  initialDraft = '',
  initiallyRenaming = false,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onSelect,
  onTogglePin,
  onDelete,
  ...rest
}: {
  initialDraft?: string;
  initiallyRenaming?: boolean;
  onCommitRename?: (title: string) => void;
  onCancelRename?: () => void;
  onStartRename?: () => void;
  onSelect?: () => void;
  onTogglePin?: () => void;
  onDelete?: () => void;
} & Partial<React.ComponentProps<typeof CeoSessionRow>>) {
  const [renaming, setRenaming] = useState(initiallyRenaming);
  const [draft, setDraft] = useState(initialDraft);
  return (
    <CeoSessionRow
      session={makeSession()}
      displayTitle="帮我看下这个报错"
      isActive={false}
      isRunning={false}
      isPinned={false}
      isRenaming={renaming}
      renameDraft={draft}
      onRenameDraftChange={setDraft}
      onStartRename={() => {
        setDraft('帮我看下这个报错');
        setRenaming(true);
        onStartRename?.();
      }}
      onCancelRename={() => {
        setRenaming(false);
        onCancelRename?.();
      }}
      onCommitRename={(title) => {
        onCommitRename?.(title);
        setRenaming(false);
      }}
      onSelect={() => onSelect?.()}
      onTogglePin={() => onTogglePin?.()}
      onDelete={() => onDelete?.()}
      {...rest}
    />
  );
}

/**
 * 批注（2026-12-13 二次）—— 行简化后，置顶 / 重命名 / 删除收进了右侧
 * 悬停 **⋯ 菜单**（员工页 SessionRow 同款）。所有菜单项用例先点
 * `ceo-session-menu` 把菜单打开，再点具体项。
 */
const openMenu = () => {
  fireEvent.click(screen.getByTestId('ceo-session-menu'));
};

describe('CeoSessionRow — CEO 会话行（v1.0.33 / fix-36）', () => {
  it('G1 点「重命名」⇒ 进入重命名态，且不会误触发选中', () => {
    const onStartRename = vi.fn();
    const onSelect = vi.fn();
    render(<Harness onStartRename={onStartRename} onSelect={onSelect} />);

    openMenu();
    fireEvent.click(screen.getByTestId('ceo-session-rename'));
    expect(onStartRename).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    // 重命名态 ⇒ 输入框出现
    expect(
      screen.getByTestId('ceo-session-row').querySelector('[data-ceo-rename]'),
    ).toBeTruthy();
  });

  it('G2 ⭐ 重命名态：输入新名字 + Enter ⇒ 提交的正是刚输入的名字', () => {
    const onCommitRename = vi.fn();
    render(<Harness initiallyRenaming onCommitRename={onCommitRename} />);

    const input = screen.getByTestId('ceo-session-row').querySelector('[data-ceo-rename]')!;
    fireEvent.change(input, { target: { value: '发布会预演' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommitRename).toHaveBeenCalledTimes(1);
    expect(onCommitRename).toHaveBeenCalledWith('发布会预演');
  });

  it('G3 ⭐⭐ 输入框不得嵌套在 <button> 里（HTML 非法嵌套）', () => {
    render(<Harness initiallyRenaming />);
    const input = screen.getByTestId('ceo-session-row').querySelector('[data-ceo-rename]')!;
    expect(input).toBeTruthy();
    // 祖先里不许出现 <button> —— 这就是本次一并修掉的第二处问题。
    expect(input.closest('button')).toBeNull();
  });

  it('G4 非重命名态显示展示名；点标题 ⇒ 选中会话', () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} displayTitle="季度复盘" />);
    expect(screen.getByText('季度复盘')).toBeInTheDocument();
    fireEvent.click(screen.getByText('季度复盘'));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('G5 Esc 取消重命名（不提交）', () => {
    const onCommitRename = vi.fn();
    const onCancelRename = vi.fn();
    render(
      <Harness initiallyRenaming onCommitRename={onCommitRename} onCancelRename={onCancelRename} />,
    );
    const input = screen.getByTestId('ceo-session-row').querySelector('[data-ceo-rename]')!;
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancelRename).toHaveBeenCalledTimes(1);
    expect(onCommitRename).not.toHaveBeenCalled();
  });

  it('G6 blur 提交（与员工侧 SessionSidebar 行为一致）', () => {
    const onCommitRename = vi.fn();
    render(<Harness initiallyRenaming onCommitRename={onCommitRename} />);
    const input = screen.getByTestId('ceo-session-row').querySelector('[data-ceo-rename]')!;
    fireEvent.change(input, { target: { value: '改完就 blur' } });
    fireEvent.blur(input);
    expect(onCommitRename).toHaveBeenCalledWith('改完就 blur');
  });

  it('G7 置顶 / 删除 各自独立触发（⋯ 菜单），且不冒泡成「选中会话」', () => {
    const onTogglePin = vi.fn();
    const onDelete = vi.fn();
    const onSelect = vi.fn();
    render(<Harness onTogglePin={onTogglePin} onDelete={onDelete} onSelect={onSelect} />);

    // ⋯ 菜单：置顶项
    openMenu();
    fireEvent.click(screen.getByTestId('ceo-session-pin'));
    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();

    // 菜单点置顶后会收起 ⇒ 重新打开再点删除项
    openMenu();
    fireEvent.click(screen.getByTestId('ceo-session-delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  /**
   * G8（v1.0.34）—— 删除中状态的行为契约。
   *
   * ⭐ 这个用例守的是用户实测的那个 bug 的一半：「点了删除没反应」。
   *   修复的可见性部分 = 点下去**立刻**变「删除中…」+ 禁用按钮。
   *   行为上必须同时成立三件事：
   *     ① 标题变成「删除中…」（行内可见反馈，不依赖 alert）；
   *     ② 按钮 disabled（浏览器层面就不能再点）；
   *     ③ 即使有人硬点（fireEvent / 键盘激活），也**不会**再触发 onDelete
   *        ⇒ 防重复 DELETE。
   */
  it('G8 ⭐ 删除中：菜单项变「删除中…」，disabled，再点不会重复触发 onDelete', () => {
    const onDelete = vi.fn();
    render(<Harness isDeleting onDelete={onDelete} />);

    openMenu();
    const btn = screen.getByTestId('ceo-session-delete') as HTMLButtonElement;
    expect(btn.getAttribute('title')).toBe('删除中…');
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('aria-busy')).toBe('true');

    fireEvent.click(btn);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('G8b 非删除中：菜单项是「删除」且可点（2026-12-13 批注：去掉「会话」二字）', () => {
    const onDelete = vi.fn();
    render(<Harness onDelete={onDelete} />);
    openMenu();
    const btn = screen.getByTestId('ceo-session-delete') as HTMLButtonElement;
    expect(btn.getAttribute('title')).toBe('删除');
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
  /**
   * ⭐ 批注（2026-12-13 五次）——「归档任务」改成「归档会话」，从**应用**
   *   下拉挪到**会话**下拉。
   *
   *   G9  未归档行：菜单里有「归档会话」，点它调用 onArchive，且**不会**
   *       顺带触发 onSelect / onDelete。
   *   G10 已归档行：菜单只留「恢复 / 删除」——置顶、重命名、归档会话都不该
   *       出现（归档态重复归档 / 改名都没有意义）；点「恢复」调用 onRestore。
   */
  it('G9 未归档行：菜单有「归档会话」，点了只调 onArchive', () => {
    const onArchive = vi.fn();
    const onSelect = vi.fn();
    const onDelete = vi.fn();
    render(<Harness onArchive={onArchive} onSelect={onSelect} onDelete={onDelete} />);

    openMenu();
    const btn = screen.getByTestId('ceo-session-archive');
    expect(btn.textContent?.trim()).toBe('归档会话');
    fireEvent.click(btn);

    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('G10 已归档行：只有「恢复 / 删除」，点恢复调 onRestore', () => {
    const onRestore = vi.fn();
    const onArchive = vi.fn();
    render(<Harness archived onRestore={onRestore} onArchive={onArchive} />);

    openMenu();
    expect(screen.queryByTestId('ceo-session-pin')).toBeNull();
    expect(screen.queryByTestId('ceo-session-rename')).toBeNull();
    expect(screen.queryByTestId('ceo-session-archive')).toBeNull();
    const restore = screen.getByTestId('ceo-session-restore');
    expect(restore.textContent?.trim()).toBe('恢复');
    // 删除仍在（归档行也要能永久删除）
    expect(screen.getByTestId('ceo-session-delete')).toBeTruthy();

    fireEvent.click(restore);
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onArchive).not.toHaveBeenCalled();
  });
});
